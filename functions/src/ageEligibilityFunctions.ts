import * as admin from "firebase-admin";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";
import type {AgeRegionSchema} from "../../src/db/schemas/AgeRegionSchema";
import type {
  UserAgeDeclarationSchema,
  UserAgeSchema,
  UserSchema,
} from "../../src/db/schemas/UserSchema";
import {
  activeAgeRegionEntry,
  ageDeclarationChange,
  consentAgeConfirmed,
  evaluateAgeEligibility,
  hasVerifiedAdultAgePolicy,
  isDeclaredAgeBand,
  restrictListDecision,
  storeAgeBand,
} from "../../src/db/utils/age-eligibility";
import type {IsoRegion} from "../../src/db/utils/iso-region-codes";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";
import {
  ageEligibilityWrites,
  ageRegionFromDocument,
  ageSelfDeclarationEnabled,
  geoTokenSecret,
  loadAgeRegions,
  replaceAgeFields,
  residenceLockStarts,
  stageAgeDecision,
  userAgeRef,
} from "./adultFeatureEligibility";
import {parseAgeLocationSignals} from "./ageLocationSignals";
import {APPLE_AGE_APP_ID} from "./appleAgeBinding";
import {
  publicCommunityEventsQuery,
  unlistedCommunityEventFields,
} from "./communityEventUnlisting";
import {withdrawLocalLegend} from "./trainingSummaryFunctions";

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
/** An account that declared under 13 is deleted this long after it did. */
export const UNDER_13_DELETION_MS = 30 * 24 * 60 * 60 * 1000;
/** Moderation states an under-13 hold may replace; stronger ones stay. */
const HOLDABLE_MODERATION = new Set(["active", "profile_restricted"]);
const RESTRICT_MAX_PAGES = 20;
/**
 * A reported store country is re-stamped at most this often, so an app open
 * does not write the age record every time.
 */
const STORE_COUNTRY_RESTAMP_MS = 24 * 60 * 60 * 1000;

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
 * Records a self-declared age band (13–15, 16–17 or 18+). No birth date is
 * collected. Moving down takes effect at once, turns public profile output
 * off and unlists the person's public community events in the same
 * transaction (links keep working, and they can still cancel them); moving
 * up is possible one cooldown after the last declaration.
 * The app blocks sign-up for under 13. An existing account that declares
 * under 13 is suspended at once (private, no participation), can still
 * export or delete its data, and is deleted after 30 days; only support can
 * correct the range. Declaring under 16 also withdraws Local Legend.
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
    const db = admin.firestore();
    const result = await db.runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const nowMs = Date.now();
      const change = ageDeclarationChange(age.age_declaration, band, nowMs);
      if (!change.allowed) {
        // A normal result, not an error: the app explains it.
        return change.reason === "cooldown" ?
          {ok: false as const, reason: change.reason,
            retry_at_ms: change.retryAtMs} :
          {ok: false as const, reason: change.reason};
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
      // A residence lock can start here too: the stored store country may
      // have joined the restrict list since the last check.
      const locked = residenceLockStarts(decision, age.age_eligibility, user);
      // Read before any write. A minor range or a residence lock has no 18+
      // access and no public profile, so the events leave discovery too.
      const publicCommunityEvents = becameMinor || locked ?
        await transaction.get(publicCommunityEventsQuery(uid)) :
        undefined;

      const under13 = band === "under_13" && change.direction !== "same";
      const writes = ageEligibilityWrites(decision, user.adult_features);
      const ageUpdate = {
        age_declaration: {
          band: declaration.band,
          source: declaration.source,
          declared_at: Timestamp.fromMillis(
            declaration.declared_at_raw_ms,
          ),
          declared_at_raw_ms: declaration.declared_at_raw_ms,
          version: 1,
          // Re-derived on every save; the map is replaced whole, so a later
          // mismatch clears it.
          ...(storeAgeBand(user.age_policy) === declaration.band ?
            {matches_store: true} :
            {}),
        },
        ...writes.age,
        ...(under13 ? {deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS} : {}),
        // Region checks run only for a declared 18+ range, so the store
        // country is not kept for any other range.
        ...(declaration.band !== "18_plus" && age.store_country !== undefined ?
          {
            store_country: FieldValue.delete(),
            store_country_observed_at_raw_ms: FieldValue.delete(),
          } :
          {}),
      };
      transaction.set(ageRef, ageUpdate, replaceAgeFields(ageUpdate));
      const moderation = user.moderation_state?.status ?? "active";
      const userUpdate = {
        ...writes.user,
        // Same default as an unverified platform result: a minor's account
        // starts private and leaves public search.
        ...(becameMinor || locked ?
          profileAccessFieldsForPrivacy("private", false) :
          {}),
        // The existing suspension already stops participation and hides
        // the profile everywhere; support lifts it if this was a mistake.
        ...(under13 && HOLDABLE_MODERATION.has(moderation) ?
          {moderation_state: {
            status: "suspended",
            applied_at: Timestamp.fromMillis(nowMs),
          }} :
          {}),
      };
      if (Object.keys(userUpdate).length > 0) {
        transaction.update(userRef, userUpdate);
      }
      for (const document of publicCommunityEvents?.docs ?? []) {
        transaction.update(document.ref, unlistedCommunityEventFields(uid));
      }
      return {
        ok: true as const,
        declaration: {
          band: declaration.band,
          declared_at_raw_ms: declaration.declared_at_raw_ms,
        },
        change: change.direction,
        self_declaration_enabled: ageSelfDeclarationEnabled.value(),
        ...(under13 ?
          {deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS} :
          {}),
      };
    });
    if (result.ok && !consentAgeConfirmed(band) &&
      (result.change === "initial" || result.change === "down")) {
      // Local Legend is consent-based: under 16 cannot take part.
      await withdrawLocalLegend(uid);
    }
    return result;
  },
);

/**
 * Re-evaluates 18+ access from fresh location evidence. The native app calls
 * it on open with a signed IP region, the store country, optional coarse GPS
 * and Apple/Google age-law flags; the web calls it with the IP region only.
 * Whether a call is native is decided by its App Check app id, never by the
 * payload, so a browser cannot supply a store country or platform flags.
 *
 * A native call also stores the reported store country (owner-only, for a
 * declared 18+ range only): it stands for where the person lives, so web
 * checks and restrict-list changes can tell residents (locked) from
 * travellers (paused).
 *
 * A call without evidence only reports the release switch and changes
 * nothing; the app makes it first and collects evidence only when the switch
 * is on. While the switch is off, nothing is evaluated or written; the daily
 * maintenance clears self-declared flags instead. After the switch is on
 * again, the next call with evidence restores the flag from the kept
 * decision.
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
      // Region evidence only matters for a declared 18+ range; for anyone
      // else it can change nothing, so it is neither evaluated nor stored.
      if (age.age_declaration?.band !== "18_plus") {
        return {self_declaration_enabled: true};
      }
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
      const store = native ? parsed.store : undefined;
      const decision = evaluateAgeEligibility({
        user: {...user, ...age, age_policy: agePolicy},
        context: native ? "native" : "web",
        location: {
          ip: parsed.ip,
          ...(store ? {store} : {}),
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
          FieldValue.delete();
      }
      const restamp = store && (
        store.country !== age.store_country ||
        nowMs - (age.store_country_observed_at_raw_ms ?? 0) >=
          STORE_COUNTRY_RESTAMP_MS
      );
      await stageAgeDecision(transaction, {
        uid,
        user,
        age,
        decision,
        userUpdate,
        ageUpdate: restamp ?
          {
            store_country: store.country,
            store_country_observed_at_raw_ms: nowMs,
          } :
          {},
      });
      return {self_declaration_enabled: true};
    });
  },
);

/**
 * Applies one restricted region to stored self-declared decisions.
 *
 * Residents and travellers are handled differently on purpose. Accounts
 * whose stored store country is the region are residents: a law change
 * applies to them, so they are locked at once (flag cleared, profile
 * private, public community events unlisted). Accounts whose last IP
 * region is the region may just be travelling or using a VPN: they are only
 * paused, which keeps everything they published and refuses new 18+
 * actions until a check from an allowed region or verification lifts it.
 * Store countries are country codes, so a subdivision entry (`US-CA`) can
 * only ever pause.
 *
 * This never resumes. A decision that changed since it was read is
 * re-evaluated inside the transaction; changed accounts leave the queries,
 * so the next run continues.
 * @param {AgeRegionSchema} entry Restricted region entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {Promise<{locked: number, paused: number}>} Accounts changed.
 */
export async function applyAgeRegionRestriction(
  entry: AgeRegionSchema,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<{locked: number; paused: number}> {
  const subdivision = entry.code.includes("-");
  const collection = admin.firestore().collection("user_age");
  const selfDeclared = (
    query: admin.firestore.Query,
    state: "allowed" | "paused",
  ): admin.firestore.Query => query
    .where("age_eligibility.adult_features", "==", state)
    .where("age_eligibility.basis", "==", "self_declared")
    .orderBy(FieldPath.documentId())
    .limit(RESTRICT_PAGE_SIZE);
  const queries = [
    // Residents: allowed and paused accounts are locked.
    ...(subdivision ? [] : (["allowed", "paused"] as const).map((state) =>
      selfDeclared(collection.where("store_country", "==", entry.code), state),
    )),
    // Last seen there: allowed accounts are paused.
    selfDeclared(collection.where(
      subdivision ?
        "age_eligibility.region.subdivision" :
        "age_eligibility.region.country",
      "==",
      entry.code,
    ), "allowed"),
  ];

  const counts = {locked: 0, paused: 0};
  for (const baseQuery of queries) {
    let after: admin.firestore.QueryDocumentSnapshot | undefined;
    for (let page = 0; page < RESTRICT_MAX_PAGES; page++) {
      const snapshot = await (after ? baseQuery.startAfter(after) : baseQuery)
        .get();
      if (snapshot.empty) break;
      const results = await Promise.all(snapshot.docs.map((document) =>
        applyRestrictListToAccount(document.id, regions, nowMs)));
      for (const result of results) {
        if (result) counts[result]++;
      }
      if (snapshot.size < RESTRICT_PAGE_SIZE) break;
      after = snapshot.docs[snapshot.docs.length - 1];
      if (page === RESTRICT_MAX_PAGES - 1) {
        logger.warn("Restrict-list pass stopped at the page limit.", {
          code: entry.code,
          ...counts,
        });
      }
    }
  }
  return counts;
}

/**
 * Re-checks one account against the restrict list, in a transaction.
 * @param {string} uid User id.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {Promise<"locked"|"paused"|undefined>} What changed.
 */
async function applyRestrictListToAccount(
  uid: string,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<"locked" | "paused" | undefined> {
  const userRef = admin.firestore().doc(`users/${uid}`);
  try {
    return await admin.firestore().runTransaction(async (transaction) => {
      const [userSnapshot, ageSnapshot] =
        await transaction.getAll(userRef, userAgeRef(uid));
      if (!userSnapshot.exists) return undefined;
      const user = userSnapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const decision = restrictListDecision(age, regions, nowMs);
      if (!decision) return undefined;
      await stageAgeDecision(transaction, {uid, user, age, decision});
      return decision.adult_features === "suspended" ? "locked" : "paused";
    });
  } catch (error) {
    logger.info("Skipped an account in the restrict-list pass.", {error});
    return undefined;
  }
}

/**
 * A new or changed `verification_required` entry locks residents and pauses
 * people last seen there at once. An entry that becomes effective later is
 * picked up by the daily job.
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
      await applyAgeRegionRestriction(entry, regions, nowMs);
    }
  },
);

/**
 * Accounts that declared under 13 and whose 30 days have passed.
 * @param {number} nowMs Current time.
 * @return {Promise<string[]>} User ids to delete, at most 200 per run.
 */
export async function dueUnder13Accounts(nowMs: number): Promise<string[]> {
  const snapshot = await admin.firestore().collection("user_age")
    .where("deletion_due_raw_ms", "<=", nowMs)
    .limit(200)
    .get();
  return snapshot.docs.map((document) => document.id);
}

/**
 * Clears 18+ access that rests only on a self-declared age. Run it only
 * while the release switch is off: then a self-declared age does not count
 * ("we don't know how old you are"). Every `users/{uid}` with
 * `adult_features` but without verified 18+ evidence loses the flag, and its
 * profile goes private and leaves public search, as when someone declares a
 * lower range; the profile trigger then removes the public projection. Their
 * public community events are unlisted in the same write, as when someone
 * declares a lower range.
 * `user_age/{uid}` keeps the declaration and the decision, so the next
 * refresh after switching back on restores the flag. A user changed since it
 * was read is skipped; the next run catches it.
 * @param {object} options `apply: false` only counts; `maxPages` bounds one
 *   run at `maxPages * 300` users with the flag.
 * @return {Promise<number>} Users cleared, or to clear without `apply`.
 */
export async function revokeSelfDeclaredAdultFeatures(
  {apply = true, maxPages = RESTRICT_MAX_PAGES}:
    {apply?: boolean; maxPages?: number} = {},
): Promise<number> {
  const baseQuery = admin.firestore().collection("users")
    .where("adult_features", "==", true)
    .orderBy(FieldPath.documentId())
    .limit(RESTRICT_PAGE_SIZE);
  let revoked = 0;
  let after: admin.firestore.QueryDocumentSnapshot | undefined;
  for (let page = 0; page < maxPages; page++) {
    const snapshot = await (after ? baseQuery.startAfter(after) : baseQuery)
      .get();
    if (snapshot.empty) return revoked;
    const results = await Promise.all(snapshot.docs.map(async (document) => {
      const user = document.data() as UserSchema;
      if (hasVerifiedAdultAgePolicy(user.age_policy)) return 0;
      if (!apply) return 1;
      try {
        const events = await publicCommunityEventsQuery(document.id).get();
        const batch = admin.firestore().batch();
        // Fails if the user changed after this read (for example new
        // verified evidence arrived); then the events stay as they are too.
        batch.update(document.ref, {
          adult_features: FieldValue.delete(),
          ...profileAccessFieldsForPrivacy("private", false),
        }, {lastUpdateTime: document.updateTime});
        for (const event of events.docs) {
          batch.update(event.ref, unlistedCommunityEventFields(document.id));
        }
        await batch.commit();
        return 1;
      } catch (error) {
        logger.info("Skipped a changed user while revoking 18+ access.", {
          error,
        });
        return 0;
      }
    }));
    revoked += results.reduce<number>((sum, count) => sum + count, 0);
    if (snapshot.size < RESTRICT_PAGE_SIZE) return revoked;
    after = snapshot.docs[snapshot.docs.length - 1];
  }
  logger.warn("Self-declared 18+ revocation stopped at the page limit.", {
    revoked,
  });
  return revoked;
}

/**
 * Daily: deletes under-13 accounts whose grace period ended (the account
 * deletion cleanup removes their data), clears self-declared 18+ access
 * while the release switch is off, then catches restrict-list entries
 * whose `effective_from` has passed and missed triggers.
 */
export const dailyAgeMaintenance = onSchedule(
  {schedule: "41 2 * * *", timeZone: "Europe/Zurich"},
  async () => {
    const nowMs = Date.now();
    for (const uid of await dueUnder13Accounts(nowMs)) {
      try {
        await admin.auth().deleteUser(uid);
      } catch (error) {
        logger.error("Could not delete an under-13 account.", {uid, error});
      }
    }
    if (!ageSelfDeclarationEnabled.value()) {
      const revoked = await revokeSelfDeclaredAdultFeatures();
      if (revoked > 0) {
        logger.info("Cleared self-declared 18+ access.", {revoked});
      }
    }
    const regions = await loadAgeRegions(nowMs, true);
    for (const entry of regions) {
      if (isActiveRestriction(entry, regions, nowMs)) {
        await applyAgeRegionRestriction(entry, regions, nowMs);
      }
    }
  },
);

/**
 * Re-evaluates the stored decision without new location evidence after
 * `age_policy` changed (for example after Apple, Google or OneID
 * verification), so `users/{uid}.adult_features` matches the evidence.
 * @param {string} uid User id.
 * @return {Promise<void>} Resolves when stored.
 */
export async function reconcileAgeEligibility(uid: string): Promise<void> {
  const userRef = admin.firestore().doc(`users/${uid}`);
  const ageRef = userAgeRef(uid);
  const nowMs = Date.now();
  const regions = await loadAgeRegions(nowMs);
  await admin.firestore().runTransaction(async (transaction) => {
    const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
    if (!snapshot.exists) return;
    const user = snapshot.data() as UserSchema;
    const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
    const decision = evaluateAgeEligibility({
      user: {...user, ...age},
      context: "action",
      location: {},
      regions,
      nowMs,
    });
    // For example verified evidence lapsed while the stored store country
    // is restricted: the lock and its consequences apply then.
    await stageAgeDecision(transaction, {uid, user, age, decision});
  });
}

/**
 * Whether an entry is the effective `verification_required` rule for its own
 * region right now (not yet effective, expired or overridden entries are not).
 * @param {AgeRegionSchema} entry Entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {boolean} Whether to apply it to users in that region.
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
