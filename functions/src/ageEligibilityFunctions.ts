import {isDeepStrictEqual} from "node:util";
import * as admin from "firebase-admin";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";
import type {AgeRegionSchema} from "../../src/db/schemas/AgeRegionSchema";
import type {
  UserAgeDeclarationSchema,
  UserAgeEligibilitySchema,
  UserAgeSchema,
  UserSchema,
} from "../../src/db/schemas/UserSchema";
import {
  AgeEligibilityDecision,
  activeAgeRegionEntry,
  ageDeclarationChange,
  evaluateAgeEligibility,
  isDeclaredAgeBand,
  restrictListSuspension,
} from "../../src/db/utils/age-eligibility";
import type {IsoRegion} from "../../src/db/utils/iso-region-codes";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";
import {
  ageEligibilityWrites,
  ageRegionFromDocument,
  ageSelfDeclarationEnabled,
  geoTokenSecret,
  loadAgeRegions,
  userAgeRef,
} from "./adultFeatureEligibility";
import {parseAgeLocationSignals} from "./ageLocationSignals";
import {APPLE_AGE_APP_ID} from "./appleAgeBinding";

const ANDROID_APP_ID = "1:294969617102:android:7dc490ae0f078f00313e9f";
/** App Check app ids that may report store and platform signals. */
const NATIVE_APP_IDS = new Set([ANDROID_APP_ID, APPLE_AGE_APP_ID]);
/** Platform flags the native apps report when the platform check ran. */
const PLATFORM_FLAGS = [
  "mandatorySharing",
  "isEligibleForAgeFeatures",
  "requiredRegulatoryFeatures",
];
const RESTRICT_PAGE_SIZE = 300;
const RESTRICT_MAX_PAGES = 20;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requireUid = (request: {auth?: {uid: string}}): string => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }
  return uid;
};

const profileMissing = (): HttpsError =>
  new HttpsError("failed-precondition", "The profile does not exist yet.");

/**
 * Compares decisions without their timestamps.
 * @param {UserAgeEligibilitySchema|undefined} stored Stored decision.
 * @param {AgeEligibilityDecision} next New decision.
 * @return {boolean} Whether they say the same thing.
 */
function sameDecision(
  stored: UserAgeEligibilitySchema | undefined,
  next: AgeEligibilityDecision,
): boolean {
  if (!stored) return false;
  const withoutTime = (value: object): Record<string, unknown> => {
    const copy: Record<string, unknown> = {...value};
    delete copy["evaluated_at"];
    delete copy["evaluated_at_raw_ms"];
    return copy;
  };
  return isDeepStrictEqual(withoutTime(stored), withoutTime(next));
}

/**
 * Records a self-declared age band (13–15, 16–17 or 18+). No birth date is
 * collected. Moving down takes effect at once and turns public profile
 * output off; moving up is possible one cooldown after the last declaration.
 * Under 13 never reaches the server: the app blocks sign-up, and an existing
 * account that says it is under 13 is stored as 13–15 and offered deletion.
 */
export const setAgeDeclaration = onCall(
  {enforceAppCheck: true, cors: true},
  async (request) => {
    const uid = requireUid(request);
    const data = isRecord(request.data) ? request.data : {};
    const band = data["band"];
    if (!isDeclaredAgeBand(band)) {
      throw new HttpsError("invalid-argument", "Invalid age band.");
    }
    if (data["confirmed"] !== true) {
      throw new HttpsError("invalid-argument", "Confirmation is required.");
    }

    const userRef = admin.firestore().doc(`users/${uid}`);
    const ageRef = userAgeRef(uid);
    const regions = await loadAgeRegions(Date.now());
    return admin.firestore().runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const nowMs = Date.now();
      const change = ageDeclarationChange(age.age_declaration, band, nowMs);
      if (!change.allowed) {
        // A normal result, not an error: the app shows when to try again.
        return {
          ok: false as const,
          reason: change.reason,
          retry_at_ms: change.retryAtMs,
        };
      }

      const declaration: UserAgeDeclarationSchema =
        change.direction === "same" && age.age_declaration ?
          age.age_declaration :
          {
            band,
            source: "pkspot_self_declaration",
            declared_at_raw_ms: nowMs,
            version: 1,
          };
      // No new location evidence here: an existing decision is kept or, for
      // a minor band, withdrawn. The next refresh can establish one.
      const decision = evaluateAgeEligibility({
        user: {...user, ...age, age_declaration: declaration},
        context: "action",
        location: {},
        regions,
        nowMs,
      });
      const becameMinor =
        band !== "18_plus" &&
        (change.direction === "down" || change.direction === "initial");

      const writes = ageEligibilityWrites(decision, user.self_declared_adult);
      transaction.set(ageRef, {
        age_declaration: {
          band: declaration.band,
          source: declaration.source,
          declared_at: admin.firestore.Timestamp.fromMillis(
            declaration.declared_at_raw_ms,
          ),
          declared_at_raw_ms: declaration.declared_at_raw_ms,
          version: 1,
        },
        ...writes.age,
      }, {merge: true});
      const userUpdate = {
        ...writes.user,
        // Same default as an unverified platform result: a minor's account
        // starts private and leaves public search.
        ...(becameMinor ? profileAccessFieldsForPrivacy("private", false) : {}),
      };
      if (Object.keys(userUpdate).length > 0) {
        transaction.update(userRef, userUpdate);
      }
      return {
        ok: true as const,
        declaration: {
          band: declaration.band,
          declared_at_raw_ms: declaration.declared_at_raw_ms,
        },
        change: change.direction,
        self_declaration_enabled: ageSelfDeclarationEnabled.value(),
      };
    });
  },
);

/**
 * Re-evaluates 18+ access from fresh location evidence. The native app calls
 * it on open with a signed IP region, the store country, optional coarse GPS
 * and Apple/Google age-law flags; the web calls it with the IP region only.
 * Whether a call is native is decided by its App Check app id, never by the
 * payload, so a browser cannot supply a store country or platform flags.
 *
 * A call without evidence only reports the release switch and changes
 * nothing; the app makes it first and collects evidence only when the switch
 * is on. While the switch is off, nothing is evaluated or written.
 */
export const refreshAgeEligibility = onCall(
  {enforceAppCheck: true, cors: true, secrets: [geoTokenSecret]},
  async (request) => {
    const uid = requireUid(request);
    if (!ageSelfDeclarationEnabled.value()) {
      return {self_declaration_enabled: false};
    }
    const native = NATIVE_APP_IDS.has(request.app?.appId ?? "");
    const nowMs = Date.now();
    const parsed = await parseAgeLocationSignals(
      request.data,
      geoTokenSecret.value(),
      nowMs,
    );
    // An empty `platform` object means the platform check did not run (for
    // example the API failed), which must not clear a known requirement.
    const platform = isRecord(request.data) ? request.data["platform"] : null;
    const reportedPlatform = native && isRecord(platform) &&
      PLATFORM_FLAGS.some((flag) => flag in platform);
    if (!parsed.ip && !parsed.store && !parsed.gps && !reportedPlatform) {
      return {self_declaration_enabled: true};
    }
    const regions = await loadAgeRegions(nowMs);
    const userRef = admin.firestore().doc(`users/${uid}`);
    const ageRef = userAgeRef(uid);

    return admin.firestore().runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const policy = user.age_policy ?? {};
      const requirement = reportedPlatform ?
        parsed.platformRequirement :
        policy.platform_age_requirement;
      const agePolicy = {...policy};
      if (requirement) {
        agePolicy.platform_age_requirement = requirement;
      } else {
        delete agePolicy.platform_age_requirement;
      }
      const decision = evaluateAgeEligibility({
        user: {...user, ...age, age_policy: agePolicy},
        context: native ? "native" : "web",
        location: {
          ip: parsed.ip,
          ...(native ? {store: parsed.store} : {}),
          gps: parsed.gps,
        },
        regions,
        nowMs,
      });

      const userUpdate: Record<string, unknown> = {};
      if (
        reportedPlatform &&
        requirement !== policy.platform_age_requirement
      ) {
        userUpdate["age_policy.platform_age_requirement"] = requirement ??
          admin.firestore.FieldValue.delete();
      }
      // Decisions do not expire, so an unchanged one is not rewritten.
      if (!sameDecision(age.age_eligibility, decision)) {
        const writes = ageEligibilityWrites(decision, user.self_declared_adult);
        transaction.set(ageRef, writes.age, {merge: true});
        Object.assign(userUpdate, writes.user);
      }
      if (Object.keys(userUpdate).length > 0) {
        transaction.update(userRef, userUpdate);
      }
      return {self_declaration_enabled: true};
    });
  },
);

/**
 * Suspends stored self-declared decisions in one restricted region. Lifting
 * a restrict-list suspension needs a clean native refresh, so this only ever
 * suspends. Clearing `users/{uid}.self_declared_adult` also updates the
 * public profile projection. A decision that changed since it was read is
 * skipped; suspended accounts leave the query, so the next run continues.
 * @param {AgeRegionSchema} entry Restricted region entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {Promise<number>} Number of suspended users.
 */
export async function suspendSelfDeclaredUsersInRegion(
  entry: AgeRegionSchema,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<number> {
  const subdivision = entry.code.includes("-");
  const baseQuery = admin.firestore().collection("user_age")
    .where(
      subdivision ?
        "age_eligibility.region.subdivision" :
        "age_eligibility.region.country",
      "==",
      entry.code,
    )
    .where("age_eligibility.adult_features", "==", "allowed")
    .where("age_eligibility.basis", "==", "self_declared")
    .orderBy(admin.firestore.FieldPath.documentId())
    .limit(RESTRICT_PAGE_SIZE);

  let suspended = 0;
  let after: admin.firestore.QueryDocumentSnapshot | undefined;
  for (let page = 0; page < RESTRICT_MAX_PAGES; page++) {
    const snapshot = await (after ? baseQuery.startAfter(after) : baseQuery)
      .get();
    if (snapshot.empty) return suspended;
    const results = await Promise.all(snapshot.docs.map(async (document) => {
      const decision = restrictListSuspension(
        (document.data() as UserAgeSchema).age_eligibility,
        regions,
        nowMs,
      );
      if (!decision) return 0;
      const writes = ageEligibilityWrites(decision, true);
      const batch = admin.firestore().batch();
      // Fails if a refresh wrote a newer decision after this read.
      batch.update(document.ref, writes.age, {
        lastUpdateTime: document.updateTime,
      });
      if (writes.user) {
        batch.update(
          admin.firestore().doc(`users/${document.id}`),
          writes.user,
        );
      }
      try {
        await batch.commit();
        return 1;
      } catch (error) {
        logger.info("Skipped a changed age decision.", {error});
        return 0;
      }
    }));
    suspended += results.reduce<number>((sum, count) => sum + count, 0);
    if (snapshot.size < RESTRICT_PAGE_SIZE) return suspended;
    after = snapshot.docs[snapshot.docs.length - 1];
  }
  logger.warn("Restrict-list suspension stopped at the page limit.", {
    code: entry.code,
    suspended,
  });
  return suspended;
}

/**
 * A new or changed `verification_required` entry suspends matching users at
 * once. An entry that becomes effective later is picked up by the daily job.
 */
export const onAgeRegionWritten = onDocumentWritten(
  {document: "age_regions/{code}", retry: true},
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const entry = ageRegionFromDocument(event.params.code, after.data());
    if (!entry || entry.status !== "verification_required") return;
    const nowMs = Date.now();
    const regions = await loadAgeRegions(nowMs, true);
    if (isActiveRestriction(entry, regions, nowMs)) {
      await suspendSelfDeclaredUsersInRegion(entry, regions, nowMs);
    }
  },
);

/** Catches entries whose `effective_from` has passed, and missed triggers. */
export const reevaluateAgeRegions = onSchedule(
  {schedule: "41 2 * * *", timeZone: "Europe/Zurich"},
  async () => {
    const nowMs = Date.now();
    const regions = await loadAgeRegions(nowMs, true);
    for (const entry of regions) {
      if (isActiveRestriction(entry, regions, nowMs)) {
        await suspendSelfDeclaredUsersInRegion(entry, regions, nowMs);
      }
    }
  },
);

/**
 * Whether an entry is the effective `verification_required` rule for its own
 * region right now (not yet effective, expired or overridden entries are not).
 * @param {AgeRegionSchema} entry Entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {boolean} Whether to suspend users in that region.
 */
function isActiveRestriction(
  entry: AgeRegionSchema,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): boolean {
  const active = activeAgeRegionEntry(regions, regionOf(entry), nowMs);
  return (
    active?.code === entry.code &&
    active.status === "verification_required"
  );
}

/**
 * The region an entry code names.
 * @param {AgeRegionSchema} entry Entry.
 * @return {IsoRegion} Region.
 */
function regionOf(entry: AgeRegionSchema): IsoRegion {
  const [country] = entry.code.split("-");
  return entry.code.includes("-") ?
    {country, subdivision: entry.code} :
    {country};
}
