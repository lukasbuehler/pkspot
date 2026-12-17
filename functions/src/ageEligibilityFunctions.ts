import * as admin from "firebase-admin";
import {FieldPath, FieldValue, Timestamp} from "firebase-admin/firestore";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import * as logger from "firebase-functions/logger";
import type {AgeRegionSchema} from "../../src/db/schemas/AgeRegionSchema";
import type {
  AgeHoldReason,
  UserAgeDeclarationSchema,
  UserAgeSchema,
  UserSchema,
} from "../../src/db/schemas/UserSchema";
import {
  AgeEligibilityDecision,
  AgeHoldChange,
  activeAgeRegionEntry,
  ageDeclarationChange,
  checkedAgeEvidence,
  ageHoldChange,
  ageHoldReason,
  consentAgeAllowed,
  evaluateAgeEligibility,
  followsAllowed,
  hasVerifiedAdultAgePolicy,
  isDeclaredAgeBand,
  holdCorrectionEvidence,
  minimumAgeCheck,
  restrictListDecision,
  restrictionLiftedDecision,
  storeAgeBand,
  upcomingVerificationRequirement,
} from "../../src/db/utils/age-eligibility";
import type {IsoRegion} from "../../src/db/utils/iso-region-codes";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";
import {
  ageEligibilityWrites,
  AGE_SELF_DECLARATION_SWITCH_PATH,
  ageRegionFromDocument,
  ageSelfDeclarationEnabled,
  geoTokenSecret,
  selfDeclarationSwitchOn,
  loadAgeRegions,
  replaceAgeFields,
  adultAccessLossStarts,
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
import {removeAllFollowsOf} from "./followEdgeFunctions";
import {
  AgeEmailRecipient,
  ageEmailKey,
  ageEmailRecipientFor,
  sendAgeAccountEmail,
  sendDeletionReminders,
} from "./ageAccountEmailFunctions";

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
 * The daily job lifts pauses for restrict-list changes (an entry expired,
 * or an allow entry took effect) this far back. Lifting is idempotent, so
 * the overlap only covers missed runs.
 */
const RESTRICT_LIFT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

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
 * export or delete its data, and is deleted after 30 days. So is one whose
 * range is below the minimum account age its last region check found
 * (`refreshAgeEligibility`). A held account cannot change its range; only
 * fresh, checked evidence undoes a hold (`confirmAgeAfterHold`). Declaring
 * under 16 also withdraws Local Legend.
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
    let storePolicy: UserSchema["age_policy"];
    const result = await db.runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot, switchSnapshot] = await transaction.getAll(
        userRef,
        ageRef,
        admin.firestore().doc(AGE_SELF_DECLARATION_SWITCH_PATH),
      );
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      storePolicy = user.age_policy;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const enabled = selfDeclarationSwitchOn(switchSnapshot.data());
      const nowMs = Date.now();
      // Checked evidence taken after the last choice lets a wrong choice be
      // corrected without the wait, up to the range the evidence shows.
      const evidence = age.age_declaration ?
        checkedAgeEvidence(
          user.age_policy,
          age.age_declaration.declared_at_raw_ms,
          nowMs,
        ) :
        undefined;
      const change = ageDeclarationChange(
        age.age_declaration,
        band,
        nowMs,
        ageHoldReason(age) !== undefined,
        evidence?.ok ? evidence.band : undefined,
      );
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
            ...(change.basis ? {raised_on: change.basis} : {}),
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
      // 18+ access can be lost here without a lower range too, for example
      // a platform age-law signal that arrived since the last check.
      const locked =
        adultAccessLossStarts(decision, age.age_eligibility, user, enabled);
      // Read before any write. A minor range or lost 18+ access has no
      // public profile, so the events leave discovery too.
      const publicCommunityEvents = becameMinor || locked ?
        await transaction.get(publicCommunityEventsQuery(uid)) :
        undefined;

      // A declared under 13 is held at once. So is a range below the
      // minimum account age where the person lives, or an account Apple or
      // Google report as under 13. A held account cannot get here: its range
      // is locked.
      const hold: AgeHoldStart | AgeHoldChange =
        band === "under_13" && change.direction !== "same" ?
          {action: "hold", reason: "declared_under_13"} :
          ageHoldChange({...age, age_declaration: declaration}, user.age_policy);
      const holdWrites = ageHoldWrites(hold, user, age, nowMs);
      const writes =
        ageEligibilityWrites(decision, user.adult_features, enabled);
      const ageUpdate = {
        age_declaration: {
          band: declaration.band,
          source: declaration.source,
          declared_at: Timestamp.fromMillis(
            declaration.declared_at_raw_ms,
          ),
          declared_at_raw_ms: declaration.declared_at_raw_ms,
          version: 1,
          ...(declaration.raised_on ? {raised_on: declaration.raised_on} : {}),
          // Re-derived on every save; the map is replaced whole, so a later
          // mismatch clears it.
          ...(storeAgeBand(user.age_policy) === declaration.band ?
            {matches_store: true} :
            {}),
        },
        ...writes.age,
        ...holdWrites.ageUpdate,
      };
      transaction.set(ageRef, ageUpdate, replaceAgeFields(ageUpdate));
      // The check that allowed the earlier change keeps a note of it, so
      // the internal record shows why the wait did not apply.
      const verificationId = user.age_policy?.assurance?.verification_id;
      if (change.basis === "checked_evidence" && verificationId) {
        transaction.set(
          userRef.collection("age_assurance_records").doc(verificationId),
          {
            declared_range_raised: {
              from: age.age_declaration?.band ?? null,
              to: band,
              at: Timestamp.fromMillis(nowMs),
            },
          },
          {merge: true},
        );
      }
      const userUpdate = {
        ...writes.user,
        // Same default as an unverified platform result: a minor's account
        // starts private and leaves public search.
        ...(becameMinor || locked ?
          profileAccessFieldsForPrivacy("private", false) :
          {}),
        ...holdWrites.userUpdate,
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
        self_declaration_enabled: enabled,
        ...(hold.action === "hold" ?
          {
            deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS,
            hold_reason: hold.reason,
          } :
          {}),
      };
    });
    if (result.ok && !consentAgeAllowed(band, storePolicy) &&
      (result.change === "initial" || result.change === "down")) {
      // Local Legend is consent-based: under 16 cannot take part.
      await withdrawLocalLegend(uid);
    }
    if (result.ok && !followsAllowed(band, storePolicy) &&
      (result.change === "initial" || result.change === "down")) {
      // Following and being followed are for 16 and over; the rules stop
      // new follows, and the ones from before go here.
      await removeAllFollowsOf(uid).catch((error) =>
        logger.error("Could not remove an under-16 account's follows.",
          {uid, error}));
    }
    return result;
  },
);

/**
 * Re-evaluates 18+ access and the minimum account age from fresh location
 * evidence. The native app calls it on open with a signed IP region, the
 * store country, optional coarse GPS and Apple/Google age-law flags; the web
 * calls it with the IP region only. Whether a call is native is decided by
 * its App Check app id, never by the payload, so a browser cannot supply a
 * store country or platform flags.
 *
 * Minimum account age: for every declared range except under 13, the store
 * country (or, for accounts the app never checked, the IP country) is
 * compared with the `age_regions` minimum account ages, also while the
 * release switch is off. A range below it holds the account like a
 * declared under 13: suspended, deleted after 30 days. A later check that
 * finds no minimum lifts the hold. Only the rule that applies is stored
 * (`minimum_age_check`), never another store country.
 *
 * 18+ features, only for a declared 18+ range: the store country stands for
 * where the person lives, so a restricted one locks 18+ features
 * (residents), while a restricted IP or GPS region alone only pauses new
 * 18+ actions (travellers). It is used only in this evaluation and never
 * stored, as Google Play Billing asks (Apple's storefront is treated the
 * same); only the decision is kept, and web and action checks keep a lock
 * until a native refresh sees the store clear.
 *
 * Advance notice: when the store country will require verified ages within
 * {@link AGE_REGION_NOTICE_WINDOW_MS} and the person relies on a
 * self-declared age, the response carries the date in
 * `upcoming_verification.from_raw_ms` (`null` when the store was checked and
 * nothing is coming). Nothing about it is written: the region would reveal
 * the store country.
 *
 * A call without evidence changes nothing. It reports the release switch
 * and whether any region has a minimum account age
 * (`minimum_account_age_rules`); the app makes it first and collects
 * evidence only for a declared 18+ range while the switch is on, or for a
 * range from 13 to 17 while such a rule exists. Without one, no region data
 * of a 13 to 17 account is collected at all. While the switch is off, no
 * 18+ decision is evaluated or written; `onAgeSelfDeclarationSwitchWritten`
 * cleared self-declared flags when it went off. After the switch is on
 * again, the next call with evidence restores the flag from the kept
 * decision.
 */
export const refreshAgeEligibility = onCall(
  {enforceAppCheck: true, cors: true, secrets: [geoTokenSecret]},
  async (request) => {
    const uid = requireUid(request);
    // Only for the answer and the early exit: the 18+ decision below
    // re-reads the switch in its transaction before it writes the flag.
    const enabled = await ageSelfDeclarationEnabled();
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
    const regions = await loadAgeRegions(nowMs);
    if (!parsed.ip && !parsed.store && !parsed.gps && !reportedPlatform) {
      return {
        self_declaration_enabled: enabled,
        minimum_account_age_rules: regions.some((entry) =>
          entry.minimum_account_age !== undefined),
      };
    }
    const createdAtMs = await accountCreatedMs(uid, regions, nowMs);
    const userRef = admin.firestore().doc(`users/${uid}`);
    const ageRef = userAgeRef(uid);
    const store = native ? parsed.store : undefined;

    const result = await admin.firestore().runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const band = age.age_declaration?.band;

      // Minimum account age, for every range but under 13 (already held).
      const check = band && band !== "under_13" ?
        minimumAgeCheck(
          age.minimum_age_check,
          {ip: parsed.ip, ...(store ? {store} : {})},
          regions,
          nowMs,
          createdAtMs,
        ) :
        undefined;
      const hold = ageHoldChange(
        check ? {...age, minimum_age_check: check} : age,
        user.age_policy,
      );
      const holdWrites = ageHoldWrites(hold, user, age, nowMs);
      const ageUpdate = {
        ...(check ? {minimum_age_check: check} : {}),
        ...holdWrites.ageUpdate,
      };

      // Region evidence only matters for 18+ features with a declared 18+
      // range, and only while the switch is on.
      if (!enabled || band !== "18_plus") {
        if (Object.keys(ageUpdate).length > 0) {
          transaction.set(ageRef, ageUpdate, replaceAgeFields(ageUpdate));
        }
        if (holdWrites.userUpdate) {
          transaction.update(userRef, holdWrites.userUpdate);
        }
        return {hold: hold.action, response: {self_declaration_enabled: enabled}};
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

      const userUpdate: Record<string, unknown> = {...holdWrites.userUpdate};
      if (
        reportedPlatform &&
        requirement !== policy.platform_age_requirement
      ) {
        userUpdate["age_policy.platform_age_requirement"] = requirement ??
          FieldValue.delete();
      }
      // The store country is deliberately not written anywhere.
      await stageAgeDecision(transaction, {
        uid,
        user,
        age,
        decision,
        userUpdate,
        ageUpdate,
      });
      if (!store) {
        return {hold: hold.action, response: {self_declaration_enabled: true}};
      }
      const selfDeclared = decision.basis === "self_declared" &&
        (decision.adult_features === "allowed" ||
          decision.adult_features === "paused");
      const from = selfDeclared ?
        upcomingVerificationRequirement(regions, store, nowMs) :
        undefined;
      return {
        hold: hold.action,
        response: {
          self_declaration_enabled: true,
          upcoming_verification: from !== undefined ?
            {from_raw_ms: from} :
            null,
        },
      };
    });
    // Local Legend is consent-based and 16+; a held account takes no part.
    if (result.hold === "hold") await withdrawLocalLegend(uid);
    return result.response;
  },
);

/**
 * When the account was created, read only while a minimum account age
 * applies to new accounts but not yet to existing ones; otherwise the
 * answer does not depend on it. An unknown time counts as new (stricter).
 * @param {string} uid User id.
 * @param {AgeRegionSchema[]} regions The `age_regions` list.
 * @param {number} nowMs Current time.
 * @return {Promise<number>} Creation time, or 0 when it does not matter.
 */
async function accountCreatedMs(
  uid: string,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<number> {
  const matters = regions.some((entry) => {
    const rule = entry.minimum_account_age;
    return rule !== undefined && nowMs >= rule.new_accounts_from_raw_ms &&
      nowMs < (rule.existing_accounts_from_raw_ms ??
        rule.new_accounts_from_raw_ms);
  });
  if (!matters) return 0;
  const record = await admin.auth().getUser(uid).catch(() => undefined);
  const created = Date.parse(record?.metadata.creationTime ?? "");
  return Number.isFinite(created) ? created : nowMs;
}

/**
 * Applies one restricted region to stored self-declared decisions.
 *
 * Accounts whose last IP region is the region are paused: that keeps
 * everything they published and refuses new 18+ actions until a check from
 * an allowed region or verification lifts it. Residents (a law change
 * applies to them) cannot be found here because the store country is never
 * stored; they are paused now and get the residence lock (flag cleared,
 * profile private, public community events unlisted) at their next native
 * app open, which sees the store country.
 *
 * A subdivision entry (`US-CA`) only pauses by IP. The store country says
 * "US", not the state, so it can't tell residents apart; Apple's and
 * Google's age-law signals know the state and lock US residents in the app.
 * Locking every US store account for one state's law was considered and
 * rejected (decided 4 December 2026).
 *
 * This never resumes. A decision that changed since it was read is
 * re-evaluated inside the transaction; changed accounts leave the queries,
 * so the next run continues.
 * @param {AgeRegionSchema} entry Restricted region entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {Promise<{paused: number}>} Accounts changed.
 */
export async function applyAgeRegionRestriction(
  entry: AgeRegionSchema,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<{paused: number}> {
  const paused = await forEachSelfDeclaredInRegion(
    entry.code,
    "allowed",
    (uid) => applyDecisionToAccount(uid, (age) =>
      restrictListDecision(age, regions, nowMs)),
  );
  return {paused};
}

/**
 * Lifts IP pauses in a region that no longer requires verified ages (its
 * entry expired, or an allow entry for it took effect). Residence locks
 * stay until a native refresh sees the store country clear.
 * @param {string} code Region code of the changed entry.
 * @param {AgeRegionSchema[]} regions Whole restrict list.
 * @param {number} nowMs Current time.
 * @return {Promise<{resumed: number}>} Accounts changed.
 */
export async function liftAgeRegionRestriction(
  code: string,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): Promise<{resumed: number}> {
  const resumed = await forEachSelfDeclaredInRegion(
    code,
    "paused",
    (uid) => applyDecisionToAccount(uid, (age) =>
      restrictionLiftedDecision(age, regions, nowMs)),
  );
  return {resumed};
}

/**
 * Runs `apply` for each self-declared account in `state` whose last IP
 * region is `code` (a country, or a subdivision such as `US-CA`), page by
 * page. Changed accounts leave the query, so the next run continues.
 * @param {string} code Region code.
 * @param {string} state Stored `age_eligibility.adult_features`.
 * @param {Function} apply Changes one account; true when it did.
 * @return {Promise<number>} Accounts changed.
 */
async function forEachSelfDeclaredInRegion(
  code: string,
  state: "allowed" | "paused",
  apply: (uid: string) => Promise<boolean>,
): Promise<number> {
  const baseQuery = admin.firestore().collection("user_age")
    .where(
      code.includes("-") ?
        "age_eligibility.region.subdivision" :
        "age_eligibility.region.country",
      "==",
      code,
    )
    .where("age_eligibility.adult_features", "==", state)
    .where("age_eligibility.basis", "==", "self_declared")
    .orderBy(FieldPath.documentId())
    .limit(RESTRICT_PAGE_SIZE);
  let changed = 0;
  let after: admin.firestore.QueryDocumentSnapshot | undefined;
  for (let page = 0; page < RESTRICT_MAX_PAGES; page++) {
    const snapshot = await (after ? baseQuery.startAfter(after) : baseQuery)
      .get();
    if (snapshot.empty) break;
    const results = await Promise.all(
      snapshot.docs.map((document) => apply(document.id)),
    );
    changed += results.filter(Boolean).length;
    if (snapshot.size < RESTRICT_PAGE_SIZE) break;
    after = snapshot.docs[snapshot.docs.length - 1];
    if (page === RESTRICT_MAX_PAGES - 1) {
      logger.warn("Restrict-list pass stopped at the page limit.", {
        code,
        state,
        changed,
      });
    }
  }
  return changed;
}

/**
 * Re-checks one account against the restrict list, in a transaction.
 * @param {string} uid User id.
 * @param {Function} next The new decision for the stored age record, or
 *   undefined when nothing changes.
 * @return {Promise<boolean>} Whether the account changed.
 */
async function applyDecisionToAccount(
  uid: string,
  next: (age: UserAgeSchema) => AgeEligibilityDecision | undefined,
): Promise<boolean> {
  const userRef = admin.firestore().doc(`users/${uid}`);
  try {
    return await admin.firestore().runTransaction(async (transaction) => {
      const [userSnapshot, ageSnapshot] =
        await transaction.getAll(userRef, userAgeRef(uid));
      if (!userSnapshot.exists) return false;
      const user = userSnapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const decision = next(age);
      if (!decision) return false;
      await stageAgeDecision(transaction, {uid, user, age, decision});
      return true;
    });
  } catch (error) {
    logger.info("Skipped an account in the restrict-list pass.", {error});
    return false;
  }
}

/**
 * A new or changed `verification_required` entry pauses people last seen
 * there at once; residents are locked at their next native app open. An
 * entry that becomes effective later is picked up by the daily job.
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
 * Accounts suspended for their age (a declared under 13, an under 13
 * reported by Apple or Google, or a range below the minimum account age
 * where the person lives) whose 30 days have passed.
 * @param {number} nowMs Current time.
 * @return {Promise<string[]>} User ids to delete, at most 200 per run.
 */
export async function dueAgeHoldAccounts(nowMs: number): Promise<string[]> {
  const snapshot = await admin.firestore().collection("user_age")
    .where("deletion_due_raw_ms", "<=", nowMs)
    .limit(200)
    .get();
  return snapshot.docs.map((document) => document.id);
}

/**
 * Marks that the daily job starts deleting a suspended account, unless the
 * suspension ended since the job's query (the person recovered the account)
 * or its 30 days are not over. The mark and every way of ending a
 * suspension run in transactions on `user_age/{uid}`, and a marked
 * suspension can no longer end (`ageHoldChange`, `holdCorrectionEvidence`),
 * so one account is either recovered or deleted, never both. A mark from an
 * earlier run that failed is kept, and the deletion is tried again.
 * @param {string} uid Account.
 * @param {number} nowMs Current time.
 * @return {Promise<boolean>} Whether to delete the account now.
 */
export async function claimAgeHoldDeletion(
  uid: string,
  nowMs: number,
): Promise<boolean> {
  const ref = userAgeRef(uid);
  return admin.firestore().runTransaction(async (transaction) => {
    const age = (await transaction.get(ref)).data() as
      UserAgeSchema | undefined;
    const due = age?.deletion_due_raw_ms;
    if (typeof due !== "number" || due > nowMs) return false;
    if (age?.deletion_started_raw_ms === undefined) {
      transaction.update(ref, {deletion_started_raw_ms: nowMs});
    }
    return true;
  });
}

/**
 * Deletes the accounts whose 30 days of suspension are over, and emails
 * each verified address once afterwards. Each account is claimed first
 * ({@link claimAgeHoldDeletion}); one recovered in the meantime is skipped.
 * @param {number} nowMs Current time.
 * @param {object} deps Auth deletion, recipient lookup and email,
 *   replaceable in tests.
 * @return {Promise<number>} Accounts deleted.
 */
export async function deleteDueAgeHoldAccounts(
  nowMs: number,
  deps: {
    deleteUser?: (uid: string) => Promise<void>;
    recipientFor?: (uid: string) => Promise<AgeEmailRecipient | undefined>;
    sendDeleted?: (recipient: AgeEmailRecipient, uid: string) =>
      Promise<unknown>;
  } = {},
): Promise<number> {
  const deleteUser = deps.deleteUser ??
    ((uid: string) => admin.auth().deleteUser(uid));
  const sendDeleted = deps.sendDeleted ??
    ((recipient: AgeEmailRecipient, uid: string) => sendAgeAccountEmail(
      recipient, {kind: "deleted"}, `age-deleted-${uid}`,
    ));
  let deleted = 0;
  for (const uid of await dueAgeHoldAccounts(nowMs)) {
    try {
      if (!(await claimAgeHoldDeletion(uid, nowMs))) continue;
      // Read before deleting: the address is gone with the account, and
      // nothing keeps it afterwards.
      const recipient = await (deps.recipientFor ?? ageEmailRecipientFor)(uid)
        .catch(() => undefined);
      await deleteUser(uid);
      deleted++;
      if (!recipient) continue;
      await sendDeleted(recipient, uid).catch((error) =>
        logger.error("Could not send a deletion email.", {uid, error}));
    } catch (error) {
      logger.error("Could not delete a suspended account.", {uid, error});
    }
  }
  return deleted;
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
 * was read is skipped and counted in `skipped`; the switch trigger retries
 * until none is left. Each page re-reads the switch and stops when it is on
 * again, so switching back on quickly does not keep closing profiles.
 * @param {object} options `apply: false` only counts; `maxPages` bounds one
 *   run at `maxPages * 300` users with the flag.
 * @return {Promise<object>} Users cleared (or to clear without `apply`),
 *   users skipped because they changed, and whether the run finished.
 */
export async function revokeSelfDeclaredAdultFeatures(
  {apply = true, maxPages = RESTRICT_MAX_PAGES}:
    {apply?: boolean; maxPages?: number} = {},
): Promise<{revoked: number; skipped: number; complete: boolean}> {
  const baseQuery = admin.firestore().collection("users")
    .where("adult_features", "==", true)
    .orderBy(FieldPath.documentId())
    .limit(RESTRICT_PAGE_SIZE);
  let revoked = 0;
  let skipped = 0;
  let after: admin.firestore.QueryDocumentSnapshot | undefined;
  for (let page = 0; page < maxPages; page++) {
    if (apply && await ageSelfDeclarationEnabled()) {
      logger.info("Stopped revoking 18+ access: the switch is on again.");
      return {revoked, skipped, complete: true};
    }
    const snapshot = await (after ? baseQuery.startAfter(after) : baseQuery)
      .get();
    if (snapshot.empty) return {revoked, skipped, complete: true};
    const results = await Promise.all(snapshot.docs.map(async (document) => {
      const user = document.data() as UserSchema;
      if (hasVerifiedAdultAgePolicy(user.age_policy)) return "kept";
      if (!apply) return "revoked";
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
        return "revoked";
      } catch (error) {
        logger.info("Skipped a changed user while revoking 18+ access.", {
          error,
        });
        return "skipped";
      }
    }));
    revoked += results.filter((result) => result === "revoked").length;
    skipped += results.filter((result) => result === "skipped").length;
    if (snapshot.size < RESTRICT_PAGE_SIZE) {
      return {revoked, skipped, complete: true};
    }
    after = snapshot.docs[snapshot.docs.length - 1];
  }
  logger.warn("Self-declared 18+ revocation stopped at the page limit.", {
    revoked,
  });
  return {revoked, skipped, complete: false};
}

/**
 * Switching self-declaration off revokes self-declared 18+ access at once.
 * The Firestore rules already refuse new 18+ exposure from the moment the
 * document changes; this clears the flags, closes those profiles and
 * unlists their community events. It retries until no account is left
 * (changed accounts are skipped by a run, and a run can hit its time limit);
 * `dailyAgeMaintenance` stays as a backstop. Switching on changes nothing
 * here: each person's next refresh restores their flag.
 */
export const onAgeSelfDeclarationSwitchWritten = onDocumentWritten(
  {document: AGE_SELF_DECLARATION_SWITCH_PATH, retry: true,
    timeoutSeconds: 540},
  async (event) => {
    const wasOn = selfDeclarationSwitchOn(event.data?.before?.data());
    const isOn = selfDeclarationSwitchOn(event.data?.after?.data());
    if (!wasOn || isOn) return;
    const result = await revokeSelfDeclaredAdultFeatures({
      maxPages: Number.MAX_SAFE_INTEGER,
    });
    logger.info("Revoked self-declared 18+ access after switching off.",
      result);
    if (result.skipped > 0 || !result.complete) {
      // Thrown so the event is delivered again; accounts already cleared no
      // longer match.
      throw new Error("Self-declared 18+ revocation is incomplete.");
    }
  },
);

/**
 * Daily: deletes accounts whose 30 days of age suspension ended (the
 * account deletion cleanup removes their data), sends the deletion
 * reminders, clears any self-declared 18+ access
 * left while the release switch is off (a backstop for
 * {@link onAgeSelfDeclarationSwitchWritten}), then applies the restrict list
 * by date. `onAgeRegionWritten` only runs when an entry is written, so the
 * start and end dates are applied here: see
 * {@link applyRestrictListSchedule}.
 */
export const dailyAgeMaintenance = onSchedule(
  {schedule: "41 2 * * *", timeZone: "Europe/Zurich", secrets: [ageEmailKey]},
  async () => {
    const nowMs = Date.now();
    await deleteDueAgeHoldAccounts(nowMs);
    const reminded = await sendDeletionReminders(nowMs);
    if (reminded > 0) logger.info("Sent deletion reminders.", {reminded});
    const held = await holdPlatformUnder13Accounts();
    if (held > 0) logger.info("Held accounts a store reports as under 13.", {held});
    if (!(await ageSelfDeclarationEnabled())) {
      const result = await revokeSelfDeclaredAdultFeatures();
      if (result.revoked > 0) {
        logger.info("Cleared self-declared 18+ access.", result);
      }
    }
    await applyRestrictListSchedule(nowMs);
  },
);

/**
 * Applies restrict-list dates, idempotently. Every effective
 * `verification_required` entry is applied again, which pauses accounts
 * last seen in a region whose entry became effective since the last run
 * (and catches missed triggers); accounts already paused do not match.
 * Then entries whose `effective_until_raw_ms` passed, or allow entries
 * whose `effective_from_raw_ms` passed, within
 * {@link RESTRICT_LIFT_LOOKBACK_MS} lift IP pauses where the region no
 * longer requires verified ages. Residence locks are never lifted here; a
 * native refresh does that.
 * @param {number} nowMs Current time.
 * @return {Promise<{paused: number, resumed: number}>} Accounts changed.
 */
export async function applyRestrictListSchedule(
  nowMs: number,
): Promise<{paused: number; resumed: number}> {
  const regions = await loadAgeRegions(nowMs, true);
  const counts = {paused: 0, resumed: 0};
  for (const entry of regions) {
    if (isActiveRestriction(entry, regions, nowMs)) {
      counts.paused +=
        (await applyAgeRegionRestriction(entry, regions, nowMs)).paused;
    }
  }
  const passedRecently = (time: number | undefined): boolean =>
    time !== undefined && time <= nowMs &&
    time > nowMs - RESTRICT_LIFT_LOOKBACK_MS;
  for (const entry of regions) {
    const lifted = passedRecently(entry.effective_until_raw_ms) ||
      (entry.status === "self_declaration_allowed" &&
        passedRecently(entry.effective_from_raw_ms));
    if (lifted) {
      counts.resumed +=
        (await liftAgeRegionRestriction(entry.code, regions, nowMs)).resumed;
    }
  }
  if (counts.paused > 0 || counts.resumed > 0) {
    logger.info("Applied restrict-list dates.", counts);
  }
  return counts;
}

/**
 * Re-evaluates the stored decision without new location evidence after
 * `age_policy` changed (for example after Apple, Google or OneID
 * verification), so `users/{uid}.adult_features` matches the evidence, and
 * starts, switches or lifts a hold the new signal causes or ends.
 * @param {string} uid User id.
 * @return {Promise<string>} What happened to the hold.
 */
export async function reconcileAgeEligibility(
  uid: string,
): Promise<AgeHoldChange["action"]> {
  const userRef = admin.firestore().doc(`users/${uid}`);
  const ageRef = userAgeRef(uid);
  const nowMs = Date.now();
  const regions = await loadAgeRegions(nowMs);
  const change = await admin.firestore().runTransaction(async (transaction) => {
    const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
    if (!snapshot.exists) return "none";
    const user = snapshot.data() as UserSchema;
    const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
    const decision = evaluateAgeEligibility({
      user: {...user, ...age},
      context: "action",
      location: {},
      regions,
      nowMs,
    });
    // Apple or Google now report under 13, or a band below the minimum
    // account age the last region check found; or no longer do.
    const hold = ageHoldChange(age, user.age_policy);
    // For example verified evidence lapsed: the flag is cleared with the
    // same consequences as a residence lock (profile private, public
    // community events unlisted), and a resident whose last native refresh
    // saw a restricted store country, or who has a platform age-law signal,
    // is locked.
    await stageAgeDecision(transaction, {
      uid,
      user,
      age,
      decision,
      ...ageHoldWrites(hold, user, age, nowMs),
    });
    return hold.action;
  });
  if (change === "hold") await withdrawLocalLegend(uid);
  return change;
}

/** Starting a hold for any reason, including a declared under 13. */
type AgeHoldStart = {action: "hold"; reason: AgeHoldReason};

/**
 * Writes for starting, switching or lifting a hold.
 * A hold suspends the account: private profile, no participation, deleted
 * after {@link UNDER_13_DELETION_MS}; export and deletion stay available.
 * The existing moderation suspension stops participation and hides the
 * profile everywhere, and stronger moderation states stay. A switch keeps
 * the dates and changes only the reason. Lifting restores the moderation
 * status the hold replaced, unless moderation changed the account since
 * (another suspension time or a case).
 * @param {object} change From `ageHoldChange`, or a declared under 13.
 * @param {UserSchema} user User document.
 * @param {UserAgeSchema} age Age document.
 * @param {number} nowMs Current time.
 * @return {object} `userUpdate` and `ageUpdate` for `stageAgeDecision`.
 */
function ageHoldWrites(
  change: AgeHoldStart | AgeHoldChange,
  user: UserSchema,
  age: UserAgeSchema,
  nowMs: number,
): {userUpdate?: Record<string, unknown>; ageUpdate?: Record<string, unknown>} {
  const moderation = user.moderation_state?.status ?? "active";
  if (change.action === "hold") {
    const holdable = HOLDABLE_MODERATION.has(moderation);
    return {
      ageUpdate: {
        deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS,
        deletion_reason: change.reason,
        held_at_raw_ms: nowMs,
        held_from_moderation_status: holdable ?
          moderation :
          FieldValue.delete(),
      },
      userUpdate: {
        ...profileAccessFieldsForPrivacy("private", false),
        ...(holdable ?
          {moderation_state: {
            status: "suspended",
            applied_at: Timestamp.fromMillis(nowMs),
          }} :
          {}),
      },
    };
  }
  if (change.action === "switch") {
    return {ageUpdate: {deletion_reason: change.reason}};
  }
  if (change.action === "lift") return liftAgeHoldWrites(user, age);
  return {};
}

/**
 * Writes that end a hold (any reason): the deletion is
 * cancelled and the moderation status the hold replaced comes back, unless
 * moderation changed the account since (another suspension time or a case).
 * @param {UserSchema} user User document.
 * @param {UserAgeSchema} age Age document.
 * @return {object} `userUpdate` and `ageUpdate` for `stageAgeDecision`.
 */
function liftAgeHoldWrites(
  user: UserSchema,
  age: UserAgeSchema,
): {userUpdate?: Record<string, unknown>; ageUpdate: Record<string, unknown>} {
  const moderation = user.moderation_state?.status ?? "active";
  const appliedAt = user.moderation_state?.applied_at;
  const appliedAtMs = appliedAt instanceof Date ?
    appliedAt.getTime() :
    appliedAt?.toMillis();
  const ours =
    moderation === "suspended" &&
    user.moderation_state?.case_id === undefined &&
    appliedAtMs === age.held_at_raw_ms &&
    age.held_from_moderation_status !== undefined;
  return {
    ageUpdate: {
      deletion_due_raw_ms: FieldValue.delete(),
      deletion_reason: FieldValue.delete(),
      held_at_raw_ms: FieldValue.delete(),
      held_from_moderation_status: FieldValue.delete(),
      deletion_reminder_sent_raw_ms: FieldValue.delete(),
    },
    ...(ours ?
      {userUpdate: {
        moderation_state: {status: age.held_from_moderation_status},
      }} :
      {}),
  };
}

/**
 * Undoes a hold during its 30 days with fresh evidence the person asks for:
 * a declared under 13, or a range below the minimum account age where the
 * person lives. The app first reads the Apple or Google age range again on
 * this device (or OneID was just completed), then calls this. The range the
 * evidence shows becomes the declared range when it is old enough; 18+
 * needs checked 18+ evidence. Choosing a new range is not enough, and nobody
 * reviews ages by hand. The earlier answer is kept as a note while the
 * account exists. A refused attempt is a normal result the app explains.
 */
export const confirmAgeAfterHold = onCall(
  {enforceAppCheck: true, cors: true},
  async (request) => {
    const uid = requireUid(request);
    const userRef = admin.firestore().doc(`users/${uid}`);
    const ageRef = userAgeRef(uid);
    const regions = await loadAgeRegions(Date.now());
    return admin.firestore().runTransaction(async (transaction) => {
      const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const nowMs = Date.now();
      const due = age.deletion_due_raw_ms;
      const evidence = holdCorrectionEvidence(
        age,
        user.age_policy,
        nowMs,
        age.held_at_raw_ms ??
          (due === undefined ? nowMs : due - UNDER_13_DELETION_MS),
      );
      if (!evidence.ok) return {ok: false as const, reason: evidence.reason};

      const declaration: UserAgeDeclarationSchema = {
        band: evidence.band,
        source: "pkspot_self_declaration",
        declared_at_raw_ms: nowMs,
        version: 1,
        ...(storeAgeBand(user.age_policy) === evidence.band ?
          {matches_store: true as const} :
          {}),
      };
      const decision = evaluateAgeEligibility({
        user: {...user, ...age, age_declaration: declaration},
        context: "action",
        location: {},
        regions,
        nowMs,
      });
      const lift = liftAgeHoldWrites(user, age);
      const reason = ageHoldReason(age) ?? "declared_under_13";
      await stageAgeDecision(transaction, {
        uid,
        user,
        age,
        decision,
        userUpdate: lift.userUpdate,
        ageUpdate: {
          ...lift.ageUpdate,
          age_declaration: {
            ...declaration,
            declared_at: Timestamp.fromMillis(nowMs),
          },
          hold_correction: {
            reason,
            ...(age.age_declaration ?
              {declared_at_raw_ms: age.age_declaration.declared_at_raw_ms} :
              {}),
            corrected_at_raw_ms: nowMs,
            evidence: user.age_policy?.source ?? "unknown",
          },
        },
      });
      return {ok: true as const, band: evidence.band};
    });
  },
);

/**
 * Holds accounts whose stored store signal already says under 13, for
 * example stored before platform holds existed. `reconcileAgeEligibility`
 * holds new ones when the signal arrives. Held accounts are deleted after
 * 30 days, so the set stays small.
 * @return {Promise<number>} Accounts held in this run.
 */
export async function holdPlatformUnder13Accounts(): Promise<number> {
  const snapshot = await admin.firestore().collection("users")
    .where("age_policy.age_band", "==", "under_13")
    .select()
    .limit(200)
    .get();
  let held = 0;
  for (const document of snapshot.docs) {
    const age = (await userAgeRef(document.id).get()).data();
    if (age?.["deletion_due_raw_ms"] !== undefined) continue;
    if (await reconcileAgeEligibility(document.id) === "hold") held++;
  }
  return held;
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
