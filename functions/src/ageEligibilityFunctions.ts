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
  UserSchema,
} from "../../src/db/schemas/UserSchema";
import {
  AgeEligibilityDecision,
  AgeEligibilityUser,
  activeAgeRegionEntry,
  ageDeclarationChange,
  evaluateAgeEligibility,
  isDeclaredAgeBand,
  restrictListSuspension,
} from "../../src/db/utils/age-eligibility";
import type {IsoRegion} from "../../src/db/utils/iso-region-codes";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";
import {
  ageRegionFromDocument,
  ageSelfDeclarationEnabled,
  geoTokenSecret,
  loadAgeRegions,
  storedAgeEligibility,
} from "./adultFeatureEligibility";
import {parseAgeLocationSignals} from "./ageLocationSignals";
import {APPLE_AGE_APP_ID} from "./appleAgeBinding";

const ANDROID_APP_ID = "1:294969617102:android:7dc490ae0f078f00313e9f";
/** App Check app ids that may report store and platform signals. */
const NATIVE_APP_IDS = new Set([ANDROID_APP_ID, APPLE_AGE_APP_ID]);
/** An unchanged decision is rewritten at most this often. */
const UNCHANGED_REWRITE_MS = 24 * 60 * 60 * 1000;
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
 * The decision as returned to the app. Region and signal states help the app
 * explain a gate; nothing here is new to the person who sent the signals.
 * @param {AgeEligibilityDecision} decision Decision.
 * @return {Record<string, unknown>} Response payload.
 */
function eligibilityResponse(
  decision: AgeEligibilityDecision,
): Record<string, unknown> {
  return {
    self_declaration_enabled: ageSelfDeclarationEnabled.value(),
    eligibility: decision,
  };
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
    const regions = await loadAgeRegions(Date.now());
    return admin.firestore().runTransaction(async (transaction) => {
      const snapshot = await transaction.get(userRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const nowMs = Date.now();
      const change = ageDeclarationChange(user.age_declaration, band, nowMs);
      if (!change.allowed) {
        // A normal result, not an error: the app shows when to try again.
        return {
          ok: false as const,
          reason: change.reason,
          retry_at_ms: change.retryAtMs,
        };
      }

      const declaration: UserAgeDeclarationSchema =
        change.direction === "same" && user.age_declaration ?
          user.age_declaration :
          {
            band,
            source: "pkspot_self_declaration",
            declared_at_raw_ms: nowMs,
            version: 1,
          };
      // No new location evidence here: an existing decision is kept or, for
      // a minor band, withdrawn. The next refresh can establish one.
      const decision = evaluateAgeEligibility({
        user: {...user, age_declaration: declaration} as AgeEligibilityUser,
        context: "action",
        location: {},
        regions,
        nowMs,
      });
      const becameMinor =
        band !== "18_plus" &&
        (change.direction === "down" || change.direction === "initial");

      transaction.update(userRef, {
        age_declaration: {
          band: declaration.band,
          source: declaration.source,
          declared_at: admin.firestore.Timestamp.fromMillis(
            declaration.declared_at_raw_ms,
          ),
          declared_at_raw_ms: declaration.declared_at_raw_ms,
          version: 1,
        },
        age_eligibility: storedAgeEligibility(decision),
        // Same default as an unverified platform result: a minor's account
        // starts private and leaves public search.
        ...(becameMinor ? profileAccessFieldsForPrivacy("private", false) : {}),
      });
      return {
        ok: true as const,
        declaration: {
          band: declaration.band,
          declared_at_raw_ms: declaration.declared_at_raw_ms,
        },
        change: change.direction,
        ...eligibilityResponse(decision),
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
 */
export const refreshAgeEligibility = onCall(
  {enforceAppCheck: true, cors: true, secrets: [geoTokenSecret]},
  async (request) => {
    const uid = requireUid(request);
    const native = NATIVE_APP_IDS.has(request.app?.appId ?? "");
    const nowMs = Date.now();
    const parsed = await parseAgeLocationSignals(
      request.data,
      geoTokenSecret.value(),
      nowMs,
    );
    const reportedPlatform =
      native && isRecord(request.data) && isRecord(request.data["platform"]);
    const regions = await loadAgeRegions(nowMs);
    const userRef = admin.firestore().doc(`users/${uid}`);

    return admin.firestore().runTransaction(async (transaction) => {
      const snapshot = await transaction.get(userRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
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
        user: {...user, age_policy: agePolicy} as AgeEligibilityUser,
        context: native ? "native" : "web",
        location: {
          ip: parsed.ip,
          ...(native ? {store: parsed.store} : {}),
          gps: parsed.gps,
        },
        regions,
        nowMs,
      });

      const update: Record<string, unknown> = {};
      if (
        reportedPlatform &&
        requirement !== policy.platform_age_requirement
      ) {
        update["age_policy.platform_age_requirement"] = requirement ??
          admin.firestore.FieldValue.delete();
      }
      const stored = user.age_eligibility;
      if (
        !sameDecision(stored, decision) ||
        nowMs - (stored?.evaluated_at_raw_ms ?? 0) >= UNCHANGED_REWRITE_MS
      ) {
        update["age_eligibility"] = storedAgeEligibility(decision);
      }
      if (Object.keys(update).length > 0) transaction.update(userRef, update);
      return eligibilityResponse(decision);
    });
  },
);

/**
 * Suspends stored self-declared decisions in one restricted region. Lifting
 * a restrict-list suspension needs a clean native refresh, so this only ever
 * suspends. Each user write also updates the public profile projection.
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
  const baseQuery = admin.firestore().collection("users")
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
    const batch = admin.firestore().batch();
    let writes = 0;
    for (const document of snapshot.docs) {
      const decision = restrictListSuspension(
        (document.data() as UserSchema).age_eligibility,
        regions,
        nowMs,
      );
      if (!decision) continue;
      batch.update(document.ref, {
        age_eligibility: storedAgeEligibility(decision),
      });
      writes++;
    }
    if (writes > 0) await batch.commit();
    suspended += writes;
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
