import {isDeepStrictEqual} from "node:util";
import * as admin from "firebase-admin";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {defineSecret} from "firebase-functions/params";
import {HttpsError} from "firebase-functions/v2/https";
import type {
  AgeRegionMinimumAccountAge,
  AgeRegionSchema,
} from "../../src/db/schemas/AgeRegionSchema";
import type {
  UserAgeEligibilitySchema,
  UserAgeSchema,
  UserSchema,
} from "../../src/db/schemas/UserSchema";
import {
  AGE_ELIGIBILITY_POLICY_VERSION,
  AgeEligibilityDecision,
  AgeEligibilityUser,
  evaluateAgeEligibility,
  hasAdultFeatureEligibility,
  hasVerifiedAdultAgePolicy,
  adultFeaturesFlag,
  isAdultActionPause,
  isResidenceLock,
} from "../../src/db/utils/age-eligibility";
import {verifyGeoRegionToken} from "../../src/db/utils/geo-region-token";
import {normalizeIsoRegion} from "../../src/db/utils/iso-region-codes";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";
import {
  publicCommunityEventsQuery,
  unlistedCommunityEventFields,
} from "./communityEventUnlisting";

/**
 * Release switch for self-declared 18+ access: `{enabled: true}` on this
 * admin-only document. A missing document or any other value means off.
 * Functions and the Firestore rules read the same document, so switching off
 * stops new 18+ exposure everywhere at once, and
 * `onAgeSelfDeclarationSwitchWritten` then revokes self-declared access.
 * While it is off, declared ranges are still recorded, no location evidence
 * is evaluated, and only verified evidence unlocks 18+ features, exactly as
 * before this feature.
 */
export const AGE_SELF_DECLARATION_SWITCH_PATH = "age_settings/self_declaration";

/**
 * Whether a switch document says self-declared 18+ access is on.
 * @param {unknown} data `age_settings/self_declaration` data.
 * @return {boolean} Whether the switch is on.
 */
export const selfDeclarationSwitchOn = (data: unknown): boolean =>
  typeof data === "object" && data !== null &&
  (data as Record<string, unknown>)["enabled"] === true;

/**
 * Reads the release switch. It is never cached: a stale "on" could grant a
 * flag after the switch-off revocation already ran. Code that writes the
 * 18+ flag reads it in its transaction, so switching off waits for that
 * write and the revocation then sees the flag.
 * @param {admin.firestore.Transaction} transaction Optional transaction.
 * @return {Promise<boolean>} Whether the switch is on.
 */
export async function ageSelfDeclarationEnabled(
  transaction?: admin.firestore.Transaction,
): Promise<boolean> {
  const ref = admin.firestore().doc(AGE_SELF_DECLARATION_SWITCH_PATH);
  const snapshot = transaction ? await transaction.get(ref) : await ref.get();
  return selfDeclarationSwitchOn(snapshot.data());
}

/** HMAC secret shared with the front Workers that sign IP regions. */
export const geoTokenSecret = defineSecret("PKSPOT_GEO_TOKEN_SECRET");

const REGION_CACHE_MS = 60 * 1000;
const AGE_REGION_STATUSES = new Set([
  "verification_required",
  "self_declaration_allowed",
]);

let regionCache: {loadedAtMs: number; entries: AgeRegionSchema[]} | undefined;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const optionalNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * Validates one restrict-list document. The document id is the region code;
 * malformed entries are ignored rather than guessed.
 * @param {string} id Document id, such as `GB` or `US-CA`.
 * @param {unknown} data Document data.
 * @return {AgeRegionSchema|undefined} The entry, or undefined.
 */
export function ageRegionFromDocument(
  id: string,
  data: unknown,
): AgeRegionSchema | undefined {
  if (!isRecord(data) || !AGE_REGION_STATUSES.has(String(data["status"]))) {
    return undefined;
  }
  // Exact codes only: a typo such as `US-XYZW` must not widen to all of `US`.
  const match = /^([A-Z]{2})(?:-([A-Z0-9]{1,3}))?$/u.exec(id);
  if (!match) return undefined;
  const region = normalizeIsoRegion(match[1], match[2]);
  if (!region || (match[2] !== undefined && !region.subdivision)) {
    return undefined;
  }
  const from = optionalNumber(data["effective_from_raw_ms"]);
  const until = optionalNumber(data["effective_until_raw_ms"]);
  const minimum = minimumAccountAgeFromDocument(data["minimum_account_age"]);
  return {
    code: region.subdivision ?? region.country,
    status: data["status"] as AgeRegionSchema["status"],
    ...(from !== undefined ? {effective_from_raw_ms: from} : {}),
    ...(until !== undefined ? {effective_until_raw_ms: until} : {}),
    reason: typeof data["reason"] === "string" ? data["reason"] : "",
    sources: Array.isArray(data["sources"]) ?
      data["sources"].filter((source) => typeof source === "string") :
      [],
    reviewed_by:
      typeof data["reviewed_by"] === "string" ? data["reviewed_by"] : "",
    reviewed_at_raw_ms: optionalNumber(data["reviewed_at_raw_ms"]) ?? 0,
    policy_version: optionalNumber(data["policy_version"]) ?? 1,
    ...(minimum ? {minimum_account_age: minimum} : {}),
  };
}

/**
 * Validates an entry's minimum account age. A malformed one is ignored, like
 * a malformed entry: it must name an age above 13 and the date it starts.
 * @param {unknown} value `minimum_account_age` from the document.
 * @return {AgeRegionMinimumAccountAge|undefined} The rule, or undefined.
 */
function minimumAccountAgeFromDocument(
  value: unknown,
): AgeRegionMinimumAccountAge | undefined {
  if (!isRecord(value)) return undefined;
  const age = optionalNumber(value["age"]);
  const newFrom = optionalNumber(value["new_accounts_from_raw_ms"]);
  const existingFrom = optionalNumber(value["existing_accounts_from_raw_ms"]);
  if (age === undefined || age <= 13 || age > 18 || newFrom === undefined) {
    return undefined;
  }
  return {
    age,
    new_accounts_from_raw_ms: newFrom,
    ...(existingFrom !== undefined ?
      {existing_accounts_from_raw_ms: existingFrom} :
      {}),
  };
}

/**
 * The restrict list, cached briefly per instance. A missing entry means
 * self-declaration is allowed, so an empty list keeps the default.
 * @param {number} nowMs Current time.
 * @param {boolean} fresh Bypass the cache (restrict-list triggers).
 * @return {Promise<AgeRegionSchema[]>} Valid entries.
 */
export async function loadAgeRegions(
  nowMs: number,
  fresh = false,
): Promise<AgeRegionSchema[]> {
  const cached = regionCache;
  if (!fresh && cached && nowMs - cached.loadedAtMs < REGION_CACHE_MS) {
    return cached.entries;
  }
  const snapshot = await admin.firestore().collection("age_regions").get();
  const entries = snapshot.docs.flatMap((document) => {
    const entry = ageRegionFromDocument(document.id, document.data());
    return entry ? [entry] : [];
  });
  regionCache = {loadedAtMs: nowMs, entries};
  return entries;
}

/**
 * The one 18+ check for Functions: public profile projection, community
 * events and community sessions. Callers keep their own moderation and
 * participation checks.
 *
 * While the release switch is off, a self-declared age does not count. A
 * caller that passes `selfDeclarationEnabled: false` also needs store- or
 * provider-verified 18+ evidence. The flag itself is cleared as soon as the
 * switch goes off (`onAgeSelfDeclarationSwitchWritten`, in the same write
 * that makes the profile private), so synchronous callers that cannot read
 * the switch, such as the profile projection, may rely on the flag.
 * @param {unknown} user User document data.
 * @param {boolean} selfDeclarationEnabled The release switch, when known.
 * @return {boolean} Whether 18+ features are available.
 */
export function adultFeaturesAllowed(
  user: unknown,
  selfDeclarationEnabled?: boolean,
): boolean {
  const ageUser = isRecord(user) ? (user as AgeEligibilityUser) : undefined;
  if (!hasAdultFeatureEligibility(ageUser)) return false;
  return (
    selfDeclarationEnabled !== false ||
    hasVerifiedAdultAgePolicy(ageUser?.age_policy)
  );
}

/**
 * The owner-only age document. `users/{uid}` can be read by others until the
 * profile privacy cutover, so the declared range, the decision and the last
 * region live here; `users/{uid}` only carries `adult_features`.
 * @param {string} uid User id.
 * @return {admin.firestore.DocumentReference} Reference.
 */
export const userAgeRef = (uid: string): admin.firestore.DocumentReference =>
  admin.firestore().doc(`user_age/${uid}`);

/**
 * Set options that replace each top-level field of `data` whole and leave
 * the document's other fields alone. `{merge: true}` merges nested maps leaf
 * by leaf, so a field the new decision leaves out (`requires_app_refresh`,
 * a region subdivision) would survive from the previous one.
 * @param {object} data Top-level fields to write.
 * @return {admin.firestore.SetOptions} Options for `set`.
 */
export const replaceAgeFields = (
  data: Record<string, unknown>,
): admin.firestore.SetOptions => ({mergeFields: Object.keys(data)});

/**
 * Field values that store a decision. Write them with
 * {@link replaceAgeFields}, so the decision map replaces the earlier one
 * whole. The public flag is only written when it changes, which keeps
 * profile projection triggers quiet.
 * @param {AgeEligibilityDecision} decision Decision to store.
 * @param {unknown} currentFlag `users/{uid}.adult_features` now.
 * @param {boolean} selfDeclarationEnabled The release switch, read in the
 *   same transaction.
 * @return {object} `age` fields for `user_age/{uid}`, and `user` fields for
 *   `users/{uid}` when the flag changes.
 */
export function ageEligibilityWrites(
  decision: AgeEligibilityDecision,
  currentFlag: unknown,
  selfDeclarationEnabled: boolean,
): {age: Record<string, unknown>; user?: Record<string, unknown>} {
  const age = {
    age_eligibility: {
      ...decision,
      evaluated_at: Timestamp.fromMillis(
        decision.evaluated_at_raw_ms,
      ),
    },
  };
  const flag = adultFeaturesFlag(decision, selfDeclarationEnabled);
  if (flag === (currentFlag === true)) return {age};
  return {
    age,
    user: {
      adult_features: flag ? true : FieldValue.delete(),
    },
  };
}

/**
 * Compares decisions without their timestamps.
 * @param {UserAgeEligibilitySchema|undefined} stored Stored decision.
 * @param {AgeEligibilityDecision} next New decision.
 * @return {boolean} Whether they say the same thing.
 */
export function sameDecision(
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
 * Whether storing `decision` must apply the consequences of losing 18+
 * access (profile private and out of search, public community events
 * unlisted): either a residence lock starts, or is stored while the profile
 * is still public (for example a lock stored before these consequences
 * existed), or the public flag is cleared now, for example because verified
 * evidence lapsed or a platform minor signal arrived. The same consequences
 * as switching self-declaration off or declaring a lower range.
 * A pause never does: travellers keep what they already published.
 * @param {AgeEligibilityDecision} decision New decision.
 * @param {UserAgeEligibilitySchema|undefined} previous Stored decision.
 * @param {UserSchema} user `users/{uid}` now.
 * @param {boolean} selfDeclarationEnabled The release switch, read in the
 *   same transaction.
 * @return {boolean} Whether to close the profile and unlist events.
 */
export function adultAccessLossStarts(
  decision: AgeEligibilityDecision,
  previous: UserAgeEligibilitySchema | undefined,
  user: UserSchema,
  selfDeclarationEnabled: boolean,
): boolean {
  if (isResidenceLock(decision) &&
    (!isResidenceLock(previous) || user.public_profile_enabled === true ||
      user.public_search === true)) {
    return true;
  }
  return user.adult_features === true &&
    !adultFeaturesFlag(decision, selfDeclarationEnabled);
}

/**
 * Stages a decision in a transaction: the private decision, the public flag
 * and, when 18+ access is lost or a residence lock starts, the same
 * consequences as switching
 * self-declaration off or lowering the declared age: the profile goes
 * private and leaves search, and public community events are unlisted
 * (links keep working and the organizer can still cancel). Profiles stay
 * private when access returns; people re-enable them themselves.
 *
 * It reads the person's public community events when access is lost, so call
 * it after the transaction's other reads and before any write.
 * @param {admin.firestore.Transaction} transaction Transaction.
 * @param {object} options Decision and the documents it was computed from.
 * @return {Promise<object>} Whether the loss consequences were applied.
 */
export async function stageAgeDecision(
  transaction: admin.firestore.Transaction,
  options: {
    uid: string;
    user: UserSchema;
    age: UserAgeSchema;
    decision: AgeEligibilityDecision;
    userUpdate?: Record<string, unknown>;
    ageUpdate?: Record<string, unknown>;
  },
): Promise<{locked: boolean}> {
  const {uid, user, age, decision} = options;
  const enabled = await ageSelfDeclarationEnabled(transaction);
  const locked =
    adultAccessLossStarts(decision, age.age_eligibility, user, enabled);
  const events = locked ?
    await transaction.get(publicCommunityEventsQuery(uid)) :
    undefined;

  // Decisions do not expire, so an unchanged one is not rewritten. The flag
  // is compared on its own: switching self-declaration off clears it and
  // keeps the decision, so after switching back on an unchanged decision
  // must still restore it.
  const writes = ageEligibilityWrites(decision, user.adult_features, enabled);
  const ageUpdate = {
    ...(sameDecision(age.age_eligibility, decision) ? {} : writes.age),
    ...options.ageUpdate,
  };
  if (Object.keys(ageUpdate).length > 0) {
    transaction.set(userAgeRef(uid), ageUpdate, replaceAgeFields(ageUpdate));
  }
  const userUpdate = {
    ...options.userUpdate,
    ...writes.user,
    ...(locked ? profileAccessFieldsForPrivacy("private", false) : {}),
  };
  if (Object.keys(userUpdate).length > 0) {
    transaction.update(admin.firestore().doc(`users/${uid}`), userUpdate);
  }
  for (const document of events?.docs ?? []) {
    transaction.update(document.ref, unlistedCommunityEventFields(uid));
  }
  return {locked};
}

/**
 * Whether new 18+ actions are paused for this account. Verified adults are
 * never paused: verification works in every region.
 * @param {unknown} user `users/{uid}` data.
 * @param {UserAgeSchema|undefined} age `user_age/{uid}` data.
 * @return {boolean} Whether to refuse new 18+ actions.
 */
export function adultActionsPaused(
  user: unknown,
  age: UserAgeSchema | undefined,
): boolean {
  const ageUser = isRecord(user) ? (user as AgeEligibilityUser) : undefined;
  return !hasVerifiedAdultAgePolicy(ageUser?.age_policy) &&
    isAdultActionPause(age?.age_eligibility);
}

/** The error for a new 18+ action while it is paused. */
export const adultActionPausedError = (): HttpsError => new HttpsError(
  "permission-denied",
  "This feature is not available in your current region.",
  {reason: "region_requires_verification"},
);

/**
 * Enforces the 18+ rule at a new 18+ action (publishing a community event
 * or session). Verified adults pass in every region. A self-declared adult
 * also needs a fresh signed IP region. The stored decision is re-evaluated
 * with it: a restricted IP or GPS region pauses new actions (existing
 * content stays), a residence lock decided at a native app open stays, and
 * a clear region lifts an IP-only pause. While the release switch is off
 * (read fresh here), {@link adultFeaturesAllowed} refuses a self-declared
 * adult, so no IP token can open the action.
 *
 * Reducing exposure (going private, cancelling an event, hiding attendance)
 * never calls this.
 * @param {string} uid Acting user.
 * @param {unknown} user User document data.
 * @param {unknown} ipToken Signed IP-region token from the client.
 * @return {Promise<void>} Resolves when the action may proceed.
 */
export async function requireAdultFeatureAction(
  uid: string,
  user: unknown,
  ipToken: unknown,
): Promise<void> {
  if (!adultFeaturesAllowed(user, await ageSelfDeclarationEnabled())) {
    throw new HttpsError(
      "permission-denied",
      "18+ features are not available for this account.",
      {reason: "age_eligibility"},
    );
  }
  const ageUser = user as AgeEligibilityUser;
  if (hasVerifiedAdultAgePolicy(ageUser.age_policy)) return;

  const nowMs = Date.now();
  const ip = await verifyGeoRegionToken(ipToken, geoTokenSecret.value(), nowMs);
  if (!ip) {
    throw new HttpsError(
      "failed-precondition",
      "A current region check is required.",
      {reason: "age_region_check_required"},
    );
  }
  // Current list, not the per-instance cache: actions are rare.
  const regions = await loadAgeRegions(nowMs, true);
  const userRef = admin.firestore().doc(`users/${uid}`);
  const db = admin.firestore();
  const outcome = await db.runTransaction(async (transaction) => {
    const [userSnapshot, ageSnapshot] =
      await transaction.getAll(userRef, userAgeRef(uid));
    const current = (userSnapshot.data() ?? {}) as UserSchema;
    const age = (ageSnapshot.data() ?? {}) as UserAgeSchema;
    const decision = evaluateAgeEligibility({
      user: {...current, ...age},
      context: "action",
      location: {ip},
      regions,
      nowMs,
    });
    await stageAgeDecision(transaction, {uid, user: current, age, decision});
    return decision;
  });
  if (outcome.adult_features === "allowed") return;
  if (isResidenceLock(outcome)) {
    throw new HttpsError(
      "permission-denied",
      "18+ features need a verified age where you live.",
      {reason: "residence_requires_verification"},
    );
  }
  if (isAdultActionPause(outcome)) throw adultActionPausedError();
  throw new HttpsError(
    "permission-denied",
    "18+ features are not available for this account.",
    {reason: "age_eligibility"},
  );
}

export {AGE_ELIGIBILITY_POLICY_VERSION};
