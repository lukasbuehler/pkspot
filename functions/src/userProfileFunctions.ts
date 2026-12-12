import { isDeepStrictEqual } from "node:util";
import {leaderboardSyncNeeded, syncUserLeaderboards} from "./leaderboards";
import * as admin from "firebase-admin";
import { FieldValue } from "firebase-admin/firestore";
import { onDocumentWritten } from "firebase-functions/v2/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import {
  buildFullUserProfile,
  buildLimitedUserProfile,
  buildPublicUserProfile,
  profileAudienceForUser,
  publicProfileSyncAction,
} from "./userProfileProjection";
import type { UserAgePolicySchema } from "../../src/db/schemas/UserSchema";
import { consentAgeAllowed, followsAllowed } from "../../src/db/utils/age-eligibility";

const db = admin.firestore();
const PUBLIC_PROFILE_COLLECTION = "public_user_profiles";
const PROJECTION_STATE_PATH = "maintenance/user-profile-projection";
const PRIVACY_CUTOVER_PATH = "maintenance/user-profile-privacy";

type UserProfileRequest = {
  user_id?: unknown;
};

type ProfileBackfillRequest = {
  dry_run?: unknown;
};

type ProfileCutoverRequest = {
  confirmation?: unknown;
  minimum_supported_client_version?: unknown;
};

const assertAdmin = async (uid: string | undefined): Promise<string> => {
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in required.");
  }
  const user = await db.doc(`users/${uid}`).get();
  if (user.data()?.["is_admin"] !== true) {
    throw new HttpsError("permission-denied", "Admin access required.");
  }
  return uid;
};

const userIdFromRequest = (value: unknown): string => {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/u.test(value)
  ) {
    throw new HttpsError("invalid-argument", "Invalid user id.");
  }
  return value;
};

const canViewerReadFullProfile = async (
  viewerId: string | undefined,
  userId: string,
  user: Record<string, unknown>
): Promise<boolean> => {
  if (viewerId === userId || profileAudienceForUser(user) === "public") {
    return true;
  }
  if (!viewerId) return false;

  const viewer = await db.doc(`users/${viewerId}`).get();
  if (viewer.data()?.["is_admin"] === true) return true;

  const audience = profileAudienceForUser(user);
  if (audience === "owner") return false;

  const follower = await db
    .doc(`users/${userId}/followers/${viewerId}`)
    .get();
  if (!follower.exists) return false;
  if (audience === "followers") return true;

  const followedByTarget = await db
    .doc(`users/${userId}/following/${viewerId}`)
    .get();
  return followedByTarget.exists;
};

/**
 * Returns a viewer-specific, field-level projection. Firestore rules cannot
 * redact fields inside a document, so non-owner profile reads use this server
 * boundary after the legacy `/users` read cutover.
 */
export const getUserProfile = onCall<UserProfileRequest>(
  { cors: true, invoker: "public" },
  async (request) => {
    const userId = userIdFromRequest(request.data.user_id);
    const user = await db.doc(`users/${userId}`).get();
    if (!user.exists) {
      throw new HttpsError("not-found", "User profile not found.");
    }

    const userData = user.data() ?? {};
    const canReadFull = await canViewerReadFullProfile(
      request.auth?.uid,
      userId,
      userData
    );
    if (!canReadFull) {
      // An account whose known age is under 16 takes no part in follows, so
      // nobody else has a use for its profile card. It answers like a
      // profile that does not exist, which also keeps its age range private.
      const age = await db.doc(`user_age/${userId}`).get();
      if (!followsAllowed(
        age.get("age_declaration.band"),
        userData["age_policy"] as UserAgePolicySchema | undefined
      )) {
        throw new HttpsError("not-found", "User profile not found.");
      }
    }
    return {
      uid: userId,
      ...(canReadFull
        ? buildFullUserProfile(userData)
        : buildLimitedUserProfile(userData)),
    };
  }
);

export const syncPublicUserProfileOnWrite = onDocumentWritten(
  "users/{userId}",
  async (event) => {
    const userId = event.params.userId;
    const agePolicyBefore = event.data?.before?.data()?.["age_policy"];
    const agePolicyAfter = event.data?.after?.data()?.["age_policy"];
    if (event.data?.after?.exists &&
      !isDeepStrictEqual(agePolicyBefore, agePolicyAfter)) {
      // New platform or provider evidence can open or close 18+ features;
      // a changed adult_features flag runs this trigger again.
      const {reconcileAgeEligibility} = await import("./ageEligibilityFunctions");
      await reconcileAgeEligibility(userId);
      // Apple or Google newly report an age under 16: following and being
      // followed are for 16 and over, so the follows from before go. A
      // declared range under 16 is handled when it is declared.
      if (followsAllowed(undefined, agePolicyBefore) &&
        !followsAllowed(undefined, agePolicyAfter)) {
        const {removeAllFollowsOf} = await import("./followEdgeFunctions");
        await removeAllFollowsOf(userId);
      }
      // Apple or Google newly report an age that is, or may be, under 16:
      // Local Legend is consent-based and ends. A declared range under 16
      // is handled when it is declared.
      if (consentAgeAllowed("18_plus", agePolicyBefore) &&
        !consentAgeAllowed("18_plus", agePolicyAfter)) {
        const {withdrawLocalLegend} = await import("./trainingSummaryFunctions");
        await withdrawLocalLegend(userId);
      }
    }
    const userRef = db.doc(`users/${userId}`);
    const publicProfileRef = db.doc(
      `${PUBLIC_PROFILE_COLLECTION}/${userId}`
    );

    await db.runTransaction(async (transaction) => {
      const [user, persistedProfile] = await Promise.all([
        transaction.get(userRef),
        transaction.get(publicProfileRef),
      ]);
      const action = publicProfileSyncAction(
        user.exists ? user.data() ?? {} : null,
        persistedProfile.exists ? persistedProfile.data() ?? {} : null,
      );
      if (action.type === "none") return;

      if (action.type === "delete") {
        transaction.delete(publicProfileRef);
        return;
      }
      transaction.set(publicProfileRef, action.profile);
    });

    // Opt-in leaderboards follow the user document: counts, name, picture,
    // the opt-in itself and 18+ eligibility. A deleted user leaves them.
    const before = event.data?.before?.exists ? event.data.before.data() : null;
    const after = event.data?.after?.exists ? event.data.after.data() : null;
    if (leaderboardSyncNeeded(before, after)) {
      await syncUserLeaderboards(db, userId, after);
    }
  }
);

/**
 * Creates the adult opt-in public projection before any client or rules
 * cutover. Dry-run is the default so an accidental invocation is read-only.
 */
export const backfillPublicUserProfiles = onCall<ProfileBackfillRequest>(
  async (request) => {
    const adminUid = await assertAdmin(request.auth?.uid);
    const dryRun = request.data.dry_run !== false;
    const [users, existingProfiles] = await Promise.all([
      db.collection("users").get(),
      db.collection(PUBLIC_PROFILE_COLLECTION).get(),
    ]);
    const projected = new Map<string, Record<string, unknown>>();

    for (const user of users.docs) {
      const profile = buildPublicUserProfile(user.data());
      if (profile) projected.set(user.id, profile);
    }

    const staleProfileIds = existingProfiles.docs
      .map((profile) => profile.id)
      .filter((userId) => !projected.has(userId));

    if (!dryRun) {
      const writer = db.bulkWriter();
      for (const [userId, profile] of projected) {
        writer.set(db.doc(`${PUBLIC_PROFILE_COLLECTION}/${userId}`), profile);
      }
      for (const userId of staleProfileIds) {
        writer.delete(db.doc(`${PUBLIC_PROFILE_COLLECTION}/${userId}`));
      }
      await writer.close();

      await db.doc(PROJECTION_STATE_PATH).set({
        completed: true,
        source_user_count: users.size,
        public_profile_count: projected.size,
        stale_profiles_removed: staleProfileIds.length,
        completed_at: FieldValue.serverTimestamp(),
        completed_by: adminUid,
      });
    }

    return {
      dry_run: dryRun,
      users_scanned: users.size,
      public_profiles: projected.size,
      stale_profiles: staleProfileIds.length,
    };
  }
);

/**
 * Final legacy-read cutover. This remains a separate, deliberately explicit
 * operation because released clients must support getUserProfile first.
 */
export const activateUserProfilePrivacyCutover =
  onCall<ProfileCutoverRequest>(async (request) => {
    const adminUid = await assertAdmin(request.auth?.uid);
    if (
      request.data.confirmation !==
      "restrict-legacy-user-profile-reads"
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Exact profile privacy cutover confirmation is required."
      );
    }
    const minimumVersion = request.data.minimum_supported_client_version;
    if (
      typeof minimumVersion !== "string" ||
      !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/u.test(minimumVersion)
    ) {
      throw new HttpsError(
        "invalid-argument",
        "A semantic minimum supported client version is required."
      );
    }

    const projectionState = await db.doc(PROJECTION_STATE_PATH).get();
    if (projectionState.data()?.["completed"] !== true) {
      throw new HttpsError(
        "failed-precondition",
        "The public profile backfill must complete first."
      );
    }

    await db.doc(PRIVACY_CUTOVER_PATH).set({
      completed: true,
      minimum_supported_client_version: minimumVersion,
      completed_at: FieldValue.serverTimestamp(),
      completed_by: adminUid,
    });

    return { ok: true };
  });
