import * as admin from "firebase-admin";
import {FieldValue, Timestamp} from "firebase-admin/firestore";
import {defineBoolean, defineSecret} from "firebase-functions/params";
import {HttpsError} from "firebase-functions/v2/https";
import type {AgeRegionSchema} from "../../src/db/schemas/AgeRegionSchema";
import type {UserAgeSchema} from "../../src/db/schemas/UserSchema";
import {
  AGE_ELIGIBILITY_POLICY_VERSION,
  AgeEligibilityDecision,
  AgeEligibilityUser,
  evaluateAgeEligibility,
  hasAdultFeatureEligibility,
  hasVerifiedAdultAgePolicy,
  adultFeaturesFlag,
  locationSignalState,
} from "../../src/db/utils/age-eligibility";
import {verifyGeoRegionToken} from "../../src/db/utils/geo-region-token";
import {normalizeIsoRegion} from "../../src/db/utils/iso-region-codes";

/**
 * Release switch for self-declared 18+ access. While it is off, declared
 * ranges are still recorded, no location evidence is evaluated, and only
 * verified evidence unlocks 18+ features, exactly as before this feature.
 */
export const ageSelfDeclarationEnabled = defineBoolean(
  "AGE_SELF_DECLARATION_ENABLED",
  {default: false},
);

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
 * While the release switch is off, a self-declared age does not count: the
 * flag alone is not enough, and the account also needs store- or
 * provider-verified 18+ evidence. A flag written while the switch was on
 * stays on `users/{uid}` until `revokeSelfDeclaredAdultFeatures` clears it,
 * so this check refuses those accounts at once. Firestore rules cannot read
 * the switch and still trust the flag until that cleanup runs.
 * @param {unknown} user User document data.
 * @return {boolean} Whether 18+ features are available.
 */
export function adultFeaturesAllowed(user: unknown): boolean {
  const ageUser = isRecord(user) ? (user as AgeEligibilityUser) : undefined;
  if (!hasAdultFeatureEligibility(ageUser)) return false;
  return (
    ageSelfDeclarationEnabled.value() ||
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
 * @return {object} `age` fields for `user_age/{uid}`, and `user` fields for
 *   `users/{uid}` when the flag changes.
 */
export function ageEligibilityWrites(
  decision: AgeEligibilityDecision,
  currentFlag: unknown,
): {age: Record<string, unknown>; user?: Record<string, unknown>} {
  const age = {
    age_eligibility: {
      ...decision,
      evaluated_at: Timestamp.fromMillis(
        decision.evaluated_at_raw_ms,
      ),
    },
  };
  const flag = adultFeaturesFlag(decision, ageSelfDeclarationEnabled.value());
  if (flag === (currentFlag === true)) return {age};
  return {
    age,
    user: {
      adult_features: flag ? true : FieldValue.delete(),
    },
  };
}

/**
 * Enforces the 18+ rule at a protected action (publishing a community event
 * or session). Verified adults pass in every region. A self-declared adult
 * also needs a fresh signed IP region that is not restricted; a restricted
 * one suspends the stored decision before the action is refused. While the
 * release switch is off, {@link adultFeaturesAllowed} already refuses a
 * self-declared adult, so no IP token can open the action.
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
  if (!adultFeaturesAllowed(user)) {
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
  if (locationSignalState(ip, regions, nowMs) === "clear") return;

  const age = (await userAgeRef(uid).get()).data() as UserAgeSchema | undefined;
  const decision = evaluateAgeEligibility({
    user: {...ageUser, ...age},
    context: "action",
    location: {ip},
    regions,
    nowMs,
  });
  const writes = ageEligibilityWrites(decision, ageUser.adult_features);
  const batch = admin.firestore().batch();
  batch.set(userAgeRef(uid), writes.age, replaceAgeFields(writes.age));
  if (writes.user) {
    batch.update(admin.firestore().doc(`users/${uid}`), writes.user);
  }
  await batch.commit();
  throw new HttpsError(
    "permission-denied",
    "This feature is not available in your current region.",
    {reason: "region_requires_verification"},
  );
}

export {AGE_ELIGIBILITY_POLICY_VERSION};
