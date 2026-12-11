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
  AgeEligibilityDecision,
  activeAgeRegionEntry,
  ageDeclarationChange,
  consentAgeConfirmed,
  evaluateAgeEligibility,
  hasVerifiedAdultAgePolicy,
  isDeclaredAgeBand,
  platformUnder13HoldChange,
  under13CorrectionEvidence,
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
import {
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
      const [snapshot, ageSnapshot, switchSnapshot] = await transaction.getAll(
        userRef,
        ageRef,
        admin.firestore().doc(AGE_SELF_DECLARATION_SWITCH_PATH),
      );
      if (!snapshot.exists) throw profileMissing();
      const user = snapshot.data() as UserSchema;
      const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
      const enabled = selfDeclarationSwitchOn(switchSnapshot.data());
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
      // 18+ access can be lost here without a lower range too, for example
      // a platform age-law signal that arrived since the last check.
      const locked =
        adultAccessLossStarts(decision, age.age_eligibility, user, enabled);
      // Read before any write. A minor range or lost 18+ access has no
      // public profile, so the events leave discovery too.
      const publicCommunityEvents = becameMinor || locked ?
        await transaction.get(publicCommunityEventsQuery(uid)) :
        undefined;

      const under13 = band === "under_13" && change.direction !== "same";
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
          // Re-derived on every save; the map is replaced whole, so a later
          // mismatch clears it.
          ...(storeAgeBand(user.age_policy) === declaration.band ?
            {matches_store: true} :
            {}),
        },
        ...writes.age,
        ...(under13 ?
          {
            deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS,
            // A later store signal never lifts a declared hold, even if a
            // platform signal started it. Only fresh, checked evidence the
            // person asks for does (`confirmAgeAfterUnder13`).
            deletion_reason: "declared_under_13",
            held_at_raw_ms: nowMs,
            held_from_moderation_status:
              HOLDABLE_MODERATION.has(
                user.moderation_state?.status ?? "active",
              ) ?
                user.moderation_state?.status ?? "active" :
                FieldValue.delete(),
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
        // the profile everywhere.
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
        self_declaration_enabled: enabled,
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
 * The store country stands for where the person lives: a restricted one
 * locks 18+ features (residents), while a restricted IP or GPS region alone
 * only pauses new 18+ actions (travellers). It is used only in this
 * evaluation and never stored, as Google Play Billing asks (Apple's
 * storefront is treated the same); only the decision is kept, and web and
 * action checks keep a lock until a native refresh sees the store clear.
 *
 * Advance notice: when the store country will require verified ages within
 * {@link AGE_REGION_NOTICE_WINDOW_MS} and the person relies on a
 * self-declared age, the response carries the date in
 * `upcoming_verification.from_raw_ms` (`null` when the store was checked and
 * nothing is coming). Nothing about it is written: the region would reveal
 * the store country.
 *
 * A call without evidence only reports the release switch and changes
 * nothing; the app makes it first and collects evidence only when the switch
 * is on. While the switch is off, nothing is evaluated or written;
 * `onAgeSelfDeclarationSwitchWritten` cleared self-declared flags when it
 * went off. After the switch is on
 * again, the next call with evidence restores the flag from the kept
 * decision.
 */
export const refreshAgeEligibility = onCall(
  {enforceAppCheck: true, cors: true, secrets: [geoTokenSecret]},
  async (request) => {
    const uid = requireUid(request);
    // Only an early exit: the decision below re-reads the switch in its
    // transaction before it writes the flag.
    if (!(await ageSelfDeclarationEnabled())) {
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
      // The store country is deliberately not written anywhere.
      await stageAgeDecision(transaction, {
        uid,
        user,
        age,
        decision,
        userUpdate,
      });
      if (!store) return {self_declaration_enabled: true};
      const selfDeclared = decision.basis === "self_declared" &&
        (decision.adult_features === "allowed" ||
          decision.adult_features === "paused");
      const from = selfDeclared ?
        upcomingVerificationRequirement(regions, store, nowMs) :
        undefined;
      return {
        self_declaration_enabled: true,
        upcoming_verification: from !== undefined ? {from_raw_ms: from} : null,
      };
    });
  },
);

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
 * Accounts held as under 13 (declared, or reported by Apple or Google)
 * whose 30 days have passed.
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
 * Daily: deletes under-13 accounts whose grace period ended (the account
 * deletion cleanup removes their data), clears any self-declared 18+ access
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
    for (const uid of await dueUnder13Accounts(nowMs)) {
      // Read before deleting: the address is gone with the account, and
      // nothing keeps it afterwards.
      const recipient = await ageEmailRecipientFor(uid).catch(() => undefined);
      try {
        await admin.auth().deleteUser(uid);
      } catch (error) {
        logger.error("Could not delete an under-13 account.", {uid, error});
        continue;
      }
      if (!recipient) continue;
      await sendAgeAccountEmail(recipient, {kind: "deleted"}, `age-deleted-${uid}`)
        .catch((error) => logger.error("Could not send a deletion email.", {uid, error}));
    }
    const reminded = await sendDeletionReminders(nowMs);
    if (reminded > 0) logger.info("Sent under-13 deletion reminders.", {reminded});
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
 * verification), so `users/{uid}.adult_features` matches the evidence.
 * @param {string} uid User id.
 * @return {Promise<void>} Resolves when stored.
 */
export async function reconcileAgeEligibility(
  uid: string,
): Promise<"hold" | "lift" | "none"> {
  const userRef = admin.firestore().doc(`users/${uid}`);
  const ageRef = userAgeRef(uid);
  const nowMs = Date.now();
  const regions = await loadAgeRegions(nowMs);
  const change = await admin.firestore().runTransaction(async (transaction) => {
    const [snapshot, ageSnapshot] = await transaction.getAll(userRef, ageRef);
    if (!snapshot.exists) return "none" as const;
    const user = snapshot.data() as UserSchema;
    const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
    const decision = evaluateAgeEligibility({
      user: {...user, ...age},
      context: "action",
      location: {},
      regions,
      nowMs,
    });
    const hold = platformUnder13HoldChange(age, user.age_policy);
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
      ...platformUnder13HoldWrites(hold, user, age, nowMs),
    });
    return hold;
  });
  if (change === "hold") await withdrawLocalLegend(uid);
  return change;
}

/**
 * Writes for a platform under-13 hold or its lifting.
 * A hold suspends the account like a declared under 13: private profile,
 * no participation, deleted after {@link UNDER_13_DELETION_MS}; export and
 * deletion stay available. Lifting restores the moderation status the hold
 * replaced, unless moderation changed the account since (another
 * suspension time or a case).
 * @param {string} change From `platformUnder13HoldChange`.
 * @param {UserSchema} user User document.
 * @param {UserAgeSchema} age Age document.
 * @param {number} nowMs Current time.
 * @return {object} `userUpdate` and `ageUpdate` for `stageAgeDecision`.
 */
function platformUnder13HoldWrites(
  change: "hold" | "lift" | "none",
  user: UserSchema,
  age: UserAgeSchema,
  nowMs: number,
): {userUpdate?: Record<string, unknown>; ageUpdate?: Record<string, unknown>} {
  const moderation = user.moderation_state?.status ?? "active";
  if (change === "hold") {
    const holdable = HOLDABLE_MODERATION.has(moderation);
    return {
      ageUpdate: {
        deletion_due_raw_ms: nowMs + UNDER_13_DELETION_MS,
        deletion_reason: "platform_under_13",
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
  if (change === "lift") return liftUnder13HoldWrites(user, age);
  return {};
}

/**
 * Writes that end an under-13 hold (platform or declared): the deletion is
 * cancelled and the moderation status the hold replaced comes back, unless
 * moderation changed the account since (another suspension time or a case).
 * @param {UserSchema} user User document.
 * @param {UserAgeSchema} age Age document.
 * @return {object} `userUpdate` and `ageUpdate` for `stageAgeDecision`.
 */
function liftUnder13HoldWrites(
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
 * Undoes a declared under 13 during its 30 days with fresh evidence the
 * person asks for: the app first reads the Apple or Google age range again
 * on this device (or OneID was just completed), then calls this. The range
 * the evidence shows becomes the declared range; 18+ needs checked 18+
 * evidence. Choosing a new range is not enough, and nobody reviews ages by
 * hand. The earlier under-13 answer is kept as a note while the account
 * exists. A refused attempt is a normal result the app explains.
 */
export const confirmAgeAfterUnder13 = onCall(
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
      const evidence = under13CorrectionEvidence(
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
      const lift = liftUnder13HoldWrites(user, age);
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
          under_13_correction: {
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
