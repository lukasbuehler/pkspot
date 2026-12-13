import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";
import {randomUUID} from "node:crypto";
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import {
  PkSpotAgeBand,
  ageBandForRange,
  buildServerAgePolicy,
  sanitizeNativeAgeSignal,
  storeAgePolicyWrite,
} from "./agePolicy";
import {hasConsentRevocation} from "./ageConsentRevocation";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";

type AgeParticipationState =
  | "allowed"
  | "read_only_age_restricted"
  | "needs_age_signal"
  | "needs_parental_consent"
  | "age_signal_declined_required"
  | "platform_signal_unavailable";

type AgePolicyPayload = {
  participation_state?: AgeParticipationState;
  source?: string;
  platform?: string;
  reason?: string;
  /** Derived from a sent range; the range itself is never stored. */
  age_band?: PkSpotAgeBand;
  required_regulatory_features?: string[];
};

const allowedParticipationStates = new Set<AgeParticipationState>([
  "allowed",
  "read_only_age_restricted",
  "needs_age_signal",
  "needs_parental_consent",
  "age_signal_declined_required",
  "platform_signal_unavailable",
]);

const allowedAgePolicySources = new Set([
  "android_play_age_signals",
  "ios_declared_age_range",
  "web_tos",
  "manual",
]);

const allowedAgePolicyPlatforms = new Set(["android", "ios", "web"]);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const toStringArray = (value: unknown): string[] | undefined => {
  if (!Array.isArray(value)) {
    return undefined;
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.slice(0, 120))
    .slice(0, 10);
};

const sanitizeAgePolicy = (value: unknown): AgePolicyPayload => {
  if (!isPlainObject(value)) {
    throw new HttpsError("invalid-argument", "policy must be an object");
  }

  const participationState = value["participation_state"];
  if (
    typeof participationState !== "string" ||
    !allowedParticipationStates.has(participationState as AgeParticipationState)
  ) {
    throw new HttpsError("invalid-argument", "invalid participation state");
  }

  const source = value["source"];
  if (typeof source !== "string" || !allowedAgePolicySources.has(source)) {
    throw new HttpsError("invalid-argument", "invalid policy source");
  }

  const platform = value["platform"];
  if (
    typeof platform !== "string" ||
    !allowedAgePolicyPlatforms.has(platform)
  ) {
    throw new HttpsError("invalid-argument", "invalid policy platform");
  }

  const sanitized: AgePolicyPayload = {
    participation_state: participationState as AgeParticipationState,
    source,
    platform,
  };

  if (typeof value["reason"] === "string") {
    sanitized.reason = value["reason"].slice(0, 500);
  }

  // Older apps send the store's range; keep only the band it implies.
  const ageRange = value["age_range"];
  if (isPlainObject(ageRange)) {
    const bound = (field: unknown) =>
      typeof field === "number" && Number.isFinite(field)
        ? Math.trunc(field)
        : undefined;
    sanitized.age_band = ageBandForRange(
      bound(ageRange["lower"]),
      bound(ageRange["upper"])
    );
  }

  const regulatoryFeatures = toStringArray(
    value["required_regulatory_features"]
  );
  if (regulatoryFeatures?.length) {
    sanitized.required_regulatory_features = regulatoryFeatures;
  }

  return sanitized;
};

export const updateAgePolicy = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required");
  }

  const data = isPlainObject(request.data) ? request.data : {};
  const policy = sanitizeAgePolicy(data["policy"]);

  await admin.firestore().collection("users").doc(uid).set(
    {
      age_policy: {
        ...policy,
        age_range: FieldValue.delete(),
        adult_eligibility: "not_verified",
        assurance: {
          signal_version: 1,
          evidence_strength: "unknown",
          client_integrity: "unverified_client",
          limitation: "legacy_client_asserted_policy",
          age_range_source: FieldValue.delete(),
          age_range_declaration: FieldValue.delete(),
        },
        signal_updated_at: admin.firestore.FieldValue.serverTimestamp(),
      },
      ...profileAccessFieldsForPrivacy("private", false),
    },
    { merge: true }
  );

  return { ok: true };
});

const NATIVE_APP_IDS = {
  android: "1:294969617102:android:7dc490ae0f078f00313e9f",
  ios: "1:294969617102:ios:09f0254997b55369313e9f",
} as const;

/**
 * Compatibility endpoint for native platform signals. Android remains
 * restriction-only unless it uses the request-bound v3 flow. Unbound Apple
 * responses also cannot grant adulthood; the App Attest flow binds age fields.
 */
export const updateAgePolicyV2 = onCall(
  { enforceAppCheck: true },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "Authentication is required");
    }
    const appId = request.app?.appId;
    if (!appId) {
      throw new HttpsError(
        "failed-precondition",
        "Verified native app installation is required"
      );
    }

    const data = isPlainObject(request.data) ? request.data : {};
    const signal = sanitizeNativeAgeSignal(data["signal"]);
    if (NATIVE_APP_IDS[signal.platform] !== appId) {
      throw new HttpsError(
        "permission-denied",
        "Age signal platform does not match the verified app"
      );
    }

    const policy = buildServerAgePolicy(signal, {
      appId,
      signalVersion: 2,
      clientIntegrity: "firebase_app_check",
      cryptographicallyBound: false,
    });
    const evaluatedAt = admin.firestore.Timestamp.now();
    const verificationId = randomUUID();
    const assurance = {
      ...policy.assurance,
      verification_id: verificationId,
      status: "active",
      evaluated_at: evaluatedAt,
      ...(policy.adult_eligibility === "verified" ? {verified_at: evaluatedAt} : {}),
    };
    const assuranceForUser = {
      ...assurance,
      ...(policy.adult_eligibility === "verified" ? {} : {
        approval_basis: admin.firestore.FieldValue.delete(),
      }),
    };
    const userRef = admin.firestore().collection("users").doc(uid);
    const recordRef = userRef.collection("age_assurance_records").doc(verificationId);
    // This flow is not request-bound, so it never ends a parent's withdrawn
    // approval: only the bound store check can.
    let revocationStands = false;
    await admin.firestore().runTransaction(async (transaction) => {
      const existing = await transaction.get(userRef);
      revocationStands = hasConsentRevocation(existing.data()?.["age_policy"]);
      const previousAssurance = existing.data()?.["age_policy"]?.["assurance"];
      const previousVerificationId =
        previousAssurance && typeof previousAssurance["verification_id"] === "string" ?
          previousAssurance["verification_id"] : undefined;
      transaction.set(userRef, {
        age_policy: storeAgePolicyWrite(policy, assuranceForUser, evaluatedAt, {
          keepConsentRevocation: revocationStands,
        }),
        ...(policy.adult_eligibility === "verified" && !revocationStands ?
          {} : profileAccessFieldsForPrivacy("private", false)),
      }, {merge: true});
      transaction.create(recordRef, {
        verification_id: verificationId,
        user_id: uid,
        status: "active",
        outcome: policy.adult_eligibility,
        age_band: policy.age_band,
        participation_state: policy.participation_state,
        assurance,
        source: policy.source,
        platform: policy.platform,
        created_at: evaluatedAt,
      });
      if (previousVerificationId && previousVerificationId !== verificationId) {
        transaction.set(userRef.collection("age_assurance_records").doc(previousVerificationId), {
          status: "superseded", superseded_at: evaluatedAt, superseded_by: verificationId,
        }, {merge: true});
      }
    });

    return {
      ok: true,
      participation_state: revocationStands ?
        "needs_parental_consent" : policy.participation_state,
      adult_eligibility: revocationStands ?
        "not_verified" : policy.adult_eligibility,
      evidence_strength: policy.assurance.evidence_strength,
    };
  }
);

export const onCheckInCreate = onDocumentCreated(
  "users/{userId}/check_ins/{checkInId}",
  async (event) => {
    const userId = event.params.userId;
    const snapshot = event.data;

    if (!snapshot) {
      console.error("No data associated with the event");
      return;
    }

    const checkInData = snapshot.data();
    const spotId = checkInData["spot_id"];

    if (!spotId) {
      console.error(`Check-in ${event.params.checkInId} missing spot_id`);
      return;
    }

    // Write to private_data subcollection instead of the public user document
    const privateDataRef = admin
      .firestore()
      .collection("users")
      .doc(userId)
      .collection("private_data")
      .doc("main");
    const legacyVisitRef = admin
      .firestore()
      .collection("users")
      .doc(userId)
      .collection("legacy_check_in_spot_index")
      .doc(spotId);

    try {
      await Promise.all([
        privateDataRef.set(
          {
            visited_spots: FieldValue.arrayUnion(spotId),
          },
          { merge: true }
        ),
        legacyVisitRef.set({legacy_visited: true}, {merge: true}),
      ]);
      console.log(`Added spot ${spotId} to visited_spots for user ${userId}`);
    } catch (error) {
      console.error(`Error updating visited_spots for user ${userId}:`, error);
    }
  }
);

export const syncVisitedSpotsCountOnPrivateDataWrite = onDocumentWritten(
  "users/{userId}/private_data/main",
  async (event) => {
    const userId = event.params.userId;
    const afterData = event.data?.after?.data() as
      | { visited_spots?: unknown }
      | undefined;

    const visitedSpotsRaw = Array.isArray(afterData?.visited_spots)
      ? afterData.visited_spots
      : [];
    const visitedSpotsCount = new Set(
      visitedSpotsRaw.filter(
        (spotId): spotId is string =>
          typeof spotId === "string" && spotId.trim().length > 0
      )
    ).size;

    const userRef = admin.firestore().collection("users").doc(userId);
    try {
      await userRef.update({
        visited_spots_count: visitedSpotsCount,
      });
      console.log(
        `Updated visited_spots_count for user ${userId} to ${visitedSpotsCount}`
      );
    } catch (error) {
      console.error(
        `Failed to update visited_spots_count for user ${userId}:`,
        error
      );
    }
  }
);
