/**
 * Age eligibility for 18+ features (public profile, community events).
 *
 * Shared by the browser and Cloud Functions. Functions are the authority; the
 * browser uses the same rules only to explain a decision. Pure functions with
 * no I/O, so every rule is unit-tested with synthetic evidence.
 *
 * Precedence, first match decides:
 *  1. Any signal says under 18 (declared band, platform range, supervision)
 *     -> minor; no 18+ features. The lower age always wins.
 *  2. No declared band -> not allowed. Every account declares a range, even
 *     with a platform signal (the app offers the signal's range to confirm).
 *  3. Checked or ID-verified platform/provider evidence says 18+ -> allowed
 *     in every region.
 *  4. A platform says an age law applies to this user -> residence lock
 *     (`suspended`) once established, otherwise not allowed.
 *  5. Declared 18+ and the app store country is on the restrict list ->
 *     residence lock (`suspended`).
 *  6. Declared 18+ and only the IP or GPS region is on the restrict list ->
 *     pause (`paused`).
 *  7. Otherwise -> allowed.
 *
 * Self-declaration is allowed everywhere unless an active `age_regions` entry
 * says verification is required. A native refresh needs the IP and app store
 * regions; GPS is optional. Web has no store signal of its own, so it can
 * keep, pause or resume a decision the app established, but never establish
 * one.
 *
 * Residents and travellers are told apart by residence signals. The App
 * Store or Google Play country stands for where someone lives, and so does
 * an Apple or Google age-law signal (they know the account's country or US
 * state without telling us). A law change applies to residents, so a
 * restricted store country or a platform age-law signal locks 18+ features
 * with the same consequences as switching self-declaration off. An IP or GPS
 * region alone is usually travel or a VPN: existing public content stays,
 * and only new 18+ actions wait until the person verifies or is back in an
 * allowed region. Where the two disagree, the store country decides.
 *
 * The store country is never stored: Google Play Billing asks apps not to
 * cache or store it, and Apple's storefront terms are read the same way. It
 * is used only during the native evaluation that receives it, and only the
 * resulting decision is kept. So a lock, once decided at a native app open,
 * is kept by web and action checks (they never see a store country) until a
 * native refresh sees the store country clear or verified evidence arrives,
 * and restrict-list changes can only pause by the last IP region; residents
 * are locked at their next native app open.
 */
import type {
  AgeRegionSchema,
  AgeRegionStatus,
} from "../schemas/AgeRegionSchema";
import type {
  AgeHoldReason,
  AgeLocationSignalState,
  DeclaredAgeBand,
  PkSpotAgeBand,
  UserAgeDeclarationSchema,
  UserAgeEligibilitySchema,
  UserAgePolicySchema,
  UserAgeSchema,
} from "../schemas/UserSchema";
import { hasApprovedOneIdAdultPolicy } from "./external-age-policy";
import { IsoRegion, isoRegionLookupKeys } from "./iso-region-codes";

export const AGE_ELIGIBILITY_POLICY_VERSION = 1;

/** Moving to a higher declared band is possible this long after the last one. */
export const AGE_DECLARATION_UPGRADE_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export const DECLARED_AGE_BANDS: readonly DeclaredAgeBand[] = [
  "under_13",
  "13_to_15",
  "16_to_17",
  "18_plus",
];

export function isDeclaredAgeBand(value: unknown): value is DeclaredAgeBand {
  return DECLARED_AGE_BANDS.includes(value as DeclaredAgeBand);
}

const BAND_RANK: Readonly<Record<DeclaredAgeBand, number>> = {
  under_13: -1,
  "13_to_15": 0,
  "16_to_17": 1,
  "18_plus": 2,
};

/** The youngest age in each band. */
const BAND_LOWER_AGE: Readonly<Record<DeclaredAgeBand, number>> = {
  under_13: 0,
  "13_to_15": 13,
  "16_to_17": 16,
  "18_plus": 18,
};

/** The youngest age a band holds, for notices ("aged 16 and over"). */
export function bandLowerAge(band: DeclaredAgeBand): number {
  return BAND_LOWER_AGE[band];
}

/**
 * The age-related fields the rules read: `age_policy` and `adult_features`
 * from `users/{uid}`, the rest from `user_age/{uid}`.
 */
export interface AgeEligibilityUser {
  age_policy?: UserAgePolicySchema;
  age_declaration?: UserAgeDeclarationSchema;
  age_eligibility?: UserAgeEligibilitySchema;
  adult_features?: boolean;
}

/**
 * Consent-based features (persistent analytics, Local Legend) need a
 * declared 16 or older: 16 is the highest EU digital-consent age, and an
 * account without a range is treated as younger.
 */
export function consentAgeConfirmed(
  band: DeclaredAgeBand | undefined,
): boolean {
  return band === "16_to_17" || band === "18_plus";
}

/**
 * Consent-based features (persistent analytics, Local Legend): a declared
 * 16 or older, and no Apple or Google range that says or may mean younger.
 * The lower age always wins, so choosing 18+ cannot override a store range
 * of 13 to 15. A store range of "under 18" may mean 13 to 15, so it also
 * blocks; a store answer without a range ("unknown") changes nothing.
 */
export function consentAgeAllowed(
  declared: DeclaredAgeBand | undefined,
  policy: UserAgePolicySchema | undefined,
): boolean {
  if (!consentAgeConfirmed(declared)) return false;
  if (
    policy?.source !== "android_play_age_signals" &&
    policy?.source !== "ios_declared_age_range"
  ) {
    return true;
  }
  if (policy.age_band === "under_18") return false;
  const store = storeAgeBand(policy);
  return store === undefined || consentAgeConfirmed(store);
}

/** The band an Apple or Google age signal reported, if any. */
export function storeAgeBand(
  policy: UserAgePolicySchema | undefined,
): DeclaredAgeBand | undefined {
  return policy?.source === "android_play_age_signals" ||
    policy?.source === "ios_declared_age_range"
    ? suggestedAgeBand(policy)
    : undefined;
}

/**
 * Maps a store age range to a PK Spot band. Only the band is ever stored.
 * A range that only says "under 18" (for example 13–17) becomes
 * `under_18`, the most restrictive minor band, never 16–17.
 */
export function ageBandForRange(lower?: number, upper?: number): PkSpotAgeBand {
  if (upper !== undefined && upper <= 12) return "under_13";
  if (lower !== undefined && lower >= 18) return "18_plus";
  if (lower !== undefined && upper !== undefined) {
    if (lower >= 16 && upper <= 17) return "16_to_17";
    if (lower >= 13 && upper <= 15) return "13_to_15";
  }
  if (upper !== undefined && upper <= 17) return "under_18";
  if (lower !== undefined || upper !== undefined) return "mixed_or_custom";
  return "unknown";
}

/**
 * The band a platform age range points to, offered to the person to confirm.
 * Undefined when the range spans more than one band.
 */
export function suggestedAgeBand(
  policy: UserAgePolicySchema | undefined,
): DeclaredAgeBand | undefined {
  const band = policy?.age_band;
  // "under_18" fits more than one range, so there is nothing to suggest.
  return band === "under_13" ||
    band === "13_to_15" ||
    band === "16_to_17" ||
    band === "18_plus"
    ? band
    : undefined;
}

// ---------------------------------------------------------------------------
// Restrict list
// ---------------------------------------------------------------------------

function isEntryActive(entry: AgeRegionSchema, nowMs: number): boolean {
  if (
    entry.effective_from_raw_ms !== undefined &&
    nowMs < entry.effective_from_raw_ms
  ) {
    return false;
  }
  if (
    entry.effective_until_raw_ms !== undefined &&
    nowMs >= entry.effective_until_raw_ms
  ) {
    return false;
  }
  return true;
}

/**
 * The most specific active entry for a region: `US-CA` before `US`. Returns
 * undefined when no entry applies, which means self-declaration is allowed.
 */
export function activeAgeRegionEntry(
  entries: readonly AgeRegionSchema[],
  region: IsoRegion,
  nowMs: number,
): AgeRegionSchema | undefined {
  const active = new Map<string, AgeRegionSchema>();
  for (const entry of entries) {
    if (isEntryActive(entry, nowMs)) active.set(entry.code.toUpperCase(), entry);
  }
  for (const key of isoRegionLookupKeys(region)) {
    const entry = active.get(key);
    if (entry) return entry;
  }
  return undefined;
}

/** Self-declaration status for a region; the default is allowed. */
export function ageRegionStatus(
  entries: readonly AgeRegionSchema[],
  region: IsoRegion,
  nowMs: number,
): AgeRegionStatus {
  return (
    activeAgeRegionEntry(entries, region, nowMs)?.status ??
    "self_declaration_allowed"
  );
}

export function locationSignalState(
  region: IsoRegion | undefined,
  entries: readonly AgeRegionSchema[],
  nowMs: number,
): AgeLocationSignalState {
  if (!region) return "missing";
  return ageRegionStatus(entries, region, nowMs) === "verification_required"
    ? "restricted"
    : "clear";
}

/**
 * How far ahead a native refresh tells a self-declared adult that their
 * store country will require verified ages.
 */
export const AGE_REGION_NOTICE_WINDOW_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * When a region that allows a self-declared age now starts to require a
 * verified one within `windowMs`: the earliest `effective_from_raw_ms` (or
 * `effective_until_raw_ms` of an overriding allow entry) at which the
 * effective entry becomes `verification_required`. Undefined when the region
 * already requires verification or nothing changes in the window.
 */
export function upcomingVerificationRequirement(
  entries: readonly AgeRegionSchema[],
  region: IsoRegion,
  nowMs: number,
  windowMs = AGE_REGION_NOTICE_WINDOW_MS,
): number | undefined {
  if (ageRegionStatus(entries, region, nowMs) === "verification_required") {
    return undefined;
  }
  const changes = entries
    .flatMap((entry) => [entry.effective_from_raw_ms, entry.effective_until_raw_ms])
    .filter(
      (time): time is number =>
        time !== undefined && time > nowMs && time <= nowMs + windowMs,
    )
    .sort((a, b) => a - b);
  return changes.find(
    (time) => ageRegionStatus(entries, region, time) === "verification_required",
  );
}

// ---------------------------------------------------------------------------
// Minimum account age
// ---------------------------------------------------------------------------

/**
 * The minimum account age a region's entry sets for an account created at
 * `createdAtMs`: the lowest band allowed to hold an account, and the entry
 * that set it. Undefined where only the general 13+ rule applies, also
 * before the rule's dates. Bands are checked whole, so a minimum of 15
 * also excludes 15-year-olds, who share the 13–15 band.
 */
export function minimumAccountAgeRule(
  entries: readonly AgeRegionSchema[],
  region: IsoRegion,
  nowMs: number,
  createdAtMs: number,
): { band: DeclaredAgeBand; region: string } | undefined {
  const entry = activeAgeRegionEntry(entries, region, nowMs);
  const rule = entry?.minimum_account_age;
  if (!entry || !rule) return undefined;
  const newFrom = rule.new_accounts_from_raw_ms;
  const existingFrom = rule.existing_accounts_from_raw_ms ?? newFrom;
  const applies =
    nowMs >= existingFrom || (nowMs >= newFrom && createdAtMs >= newFrom);
  if (!applies) return undefined;
  const band =
    DECLARED_AGE_BANDS.find((candidate) => BAND_LOWER_AGE[candidate] >= rule.age) ??
    "18_plus";
  return BAND_RANK[band] <= BAND_RANK["13_to_15"]
    ? undefined
    : { band, region: entry.code };
}

/**
 * The band the minimum account age is checked against: the lower of the
 * declared band and an Apple or Google band. The lower age always wins.
 */
export function accountAgeBand(
  declared: DeclaredAgeBand | undefined,
  policy: UserAgePolicySchema | undefined,
): DeclaredAgeBand | undefined {
  const store = storeAgeBand(policy);
  if (!declared || !store) return declared ?? store;
  return BAND_RANK[store] < BAND_RANK[declared] ? store : declared;
}

/**
 * Following people and being followed are for people aged 16 and over,
 * everywhere: an account whose known age is under 16 has no follows, no
 * followers and no follow requests, in either direction. The known age is
 * the lower of the declared band and an Apple or Google band (see
 * {@link accountAgeBand}). An account without a known band keeps follows:
 * apps before 1.3 cannot ask for one, and 1.3 asks at the next open. The
 * Firestore rules apply the same test (`knownUnder16`).
 */
export function followsAllowed(
  declared: DeclaredAgeBand | undefined,
  policy: UserAgePolicySchema | undefined,
): boolean {
  const band = accountAgeBand(declared, policy);
  return band !== "under_13" && band !== "13_to_15";
}

export type MinimumAgeCheck = NonNullable<UserAgeSchema["minimum_age_check"]>;

/**
 * The minimum-account-age check for fresh location evidence, or undefined
 * when it changes nothing (no usable evidence, or the same result). The
 * store country stands for where the person lives and decides, also
 * against the IP country, so a traveller is not suspended. The IP country
 * decides only for accounts the app never checked (web-only accounts).
 * @param previous The stored check.
 * @param location Server-verified regions; `store` only from a native app.
 * @param entries The `age_regions` list.
 * @param nowMs Current time.
 * @param createdAtMs When the account was created.
 */
export function minimumAgeCheck(
  previous: MinimumAgeCheck | undefined,
  location: { ip?: IsoRegion; store?: IsoRegion },
  entries: readonly AgeRegionSchema[],
  nowMs: number,
  createdAtMs: number,
): MinimumAgeCheck | undefined {
  const region =
    location.store ??
    (previous?.source !== "app_store" ? location.ip : undefined);
  if (!region) return undefined;
  const source = location.store ? "app_store" : "ip";
  const rule = minimumAccountAgeRule(entries, region, nowMs, createdAtMs);
  if (
    previous?.source === source &&
    previous.minimum_band === rule?.band &&
    previous.region === rule?.region
  ) {
    return undefined;
  }
  return {
    source,
    ...(rule ? { minimum_band: rule.band, region: rule.region } : {}),
    checked_at_raw_ms: nowMs,
  };
}

/** The account is below the minimum account age its last check found. */
export function belowMinimumAccountAge(
  age: Pick<UserAgeSchema, "age_declaration" | "minimum_age_check">,
  policy: UserAgePolicySchema | undefined,
): boolean {
  const minimum = age.minimum_age_check?.minimum_band;
  const band = accountAgeBand(age.age_declaration?.band, policy);
  return (
    minimum !== undefined &&
    band !== undefined &&
    band !== "under_13" &&
    BAND_RANK[band] < BAND_RANK[minimum]
  );
}

// ---------------------------------------------------------------------------
// Platform and provider evidence
// ---------------------------------------------------------------------------

const REQUEST_BOUND_INTEGRITY = new Set([
  "play_integrity_request_bound",
  "apple_app_attest_request_bound",
]);

/**
 * Active, server-confirmed 18+ evidence: an approved OneID record, or a
 * request-bound Apple/Google signal the server marked verified. The server
 * only marks a platform signal verified for checked or ID-verified evidence.
 */
export function hasVerifiedAdultAgePolicy(
  policy: UserAgePolicySchema | undefined,
): boolean {
  if (hasApprovedOneIdAdultPolicy(policy)) return true;
  const assurance = policy?.assurance;
  return (
    policy?.adult_eligibility === "verified" &&
    policy.age_band === "18_plus" &&
    assurance?.status === "active" &&
    REQUEST_BOUND_INTEGRITY.has(assurance.client_integrity ?? "") &&
    typeof assurance.approval_basis === "string" &&
    assurance.approval_basis.length > 0
  );
}

const MINOR_PLATFORM_BANDS = new Set([
  "under_13",
  "13_to_15",
  "16_to_17",
  "under_18",
]);
const MINOR_PARTICIPATION_STATES = new Set([
  "read_only_age_restricted",
  "needs_parental_consent",
]);

/** A platform band or supervision state places the person under 18. */
export function platformAgeSaysMinor(
  policy: UserAgePolicySchema | undefined,
): boolean {
  if (!policy) return false;
  return (
    MINOR_PLATFORM_BANDS.has(policy.age_band ?? "") ||
    MINOR_PARTICIPATION_STATES.has(policy.participation_state ?? "")
  );
}

const REQUIREMENT_PARTICIPATION_STATES = new Set([
  "needs_age_signal",
  "age_signal_declined_required",
]);

/**
 * Apple or Google reports that an age law applies to this user (Play
 * `MANDATORY_SHARING` or `VERIFICATION_REQUIRED`; Apple regulatory features).
 * They decide this from the account (they know the country or US state), so
 * it is a residence signal: self-declaration is never accepted, and an
 * established self-declared adult gets the residence lock.
 */
export function platformAgeRequirementApplies(
  policy: UserAgePolicySchema | undefined,
): boolean {
  if (!policy) return false;
  return (
    policy.platform_age_requirement !== undefined ||
    (policy.required_regulatory_features?.length ?? 0) > 0 ||
    REQUIREMENT_PARTICIPATION_STATES.has(policy.participation_state ?? "")
  );
}

/** Apple or Google report under 13 for this account. OneID never does. */
export function platformSaysUnder13(
  policy: UserAgePolicySchema | undefined,
): boolean {
  return policy?.age_band === "under_13" && policy.source !== "oneid_age_check";
}

/**
 * How recent the Apple, Google or OneID reading must be to undo a hold: read
 * on this device for this request, never an older copy.
 */
export const HOLD_CORRECTION_FRESH_MS = 15 * 60 * 1000;

/** Platform evidence a parent set or that was checked; never self-declared. */
const CORRECTION_EVIDENCE = new Set([
  "guardian_managed",
  "independently_checked",
  "verified_identity",
]);

export type HoldCorrectionReason =
  | "not_held"
  | "expired"
  | "no_evidence"
  | "stale"
  | "not_confirmed";

export type HoldCorrection =
  | { ok: true; band: Exclude<DeclaredAgeBand, "under_13"> }
  | { ok: false; reason: HoldCorrectionReason };

function timeMs(value: unknown): number | undefined {
  if (value instanceof Date) return value.getTime();
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { toMillis?: unknown }).toMillis === "function"
  ) {
    return (value as { toMillis(): number }).toMillis();
  }
  return undefined;
}

export type CheckedAgeEvidence =
  | { ok: true; band: Exclude<DeclaredAgeBand, "under_13"> }
  | { ok: false; reason: "no_evidence" | "stale" | "not_confirmed" };

/**
 * The age range that checked evidence shows for this account: a store
 * reading bound to its request (Play Integrity or App Attest), or an
 * approved OneID check. The reading must be taken at or after `sinceMs`
 * and, when `freshMs` is given, no longer ago than that. Only a range a
 * parent set or that was checked counts; 18+ needs checked 18+ evidence. A
 * range the person declared in the store counts for nothing: on a parent's
 * phone it would let a child through.
 * @param policy The account's latest platform or OneID reading.
 * @param sinceMs The earliest time the reading may be from.
 * @param nowMs Current time.
 * @param freshMs How old the reading may be, if limited.
 */
export function checkedAgeEvidence(
  policy: UserAgePolicySchema | undefined,
  sinceMs: number,
  nowMs: number,
  freshMs?: number,
): CheckedAgeEvidence {
  if (!policy) return { ok: false, reason: "no_evidence" };
  const oneId = hasApprovedOneIdAdultPolicy(policy);
  const assurance = policy.assurance;
  const storeBound =
    (policy.source === "ios_declared_age_range" ||
      policy.source === "android_play_age_signals") &&
    assurance?.status === "active" &&
    REQUEST_BOUND_INTEGRITY.has(assurance.client_integrity ?? "");
  if (!oneId && !storeBound) return { ok: false, reason: "no_evidence" };

  const readAtMs =
    timeMs(assurance?.verified_at) ??
    timeMs(assurance?.evaluated_at) ??
    timeMs(policy.signal_updated_at);
  if (
    readAtMs === undefined ||
    readAtMs < sinceMs ||
    (freshMs !== undefined && nowMs - readAtMs > freshMs)
  ) {
    return { ok: false, reason: "stale" };
  }

  if (oneId || policy.age_band === "18_plus") {
    return hasVerifiedAdultAgePolicy(policy)
      ? { ok: true, band: "18_plus" }
      : { ok: false, reason: "not_confirmed" };
  }
  const band = policy.age_band;
  if (
    (band === "13_to_15" || band === "16_to_17") &&
    CORRECTION_EVIDENCE.has(assurance?.evidence_strength ?? "")
  ) {
    return { ok: true, band };
  }
  return { ok: false, reason: "not_confirmed" };
}

/** Why a held account is held; older holds without a reason are declared. */
export function ageHoldReason(
  age: Pick<UserAgeSchema, "deletion_due_raw_ms" | "deletion_reason">,
): AgeHoldReason | undefined {
  if (age.deletion_due_raw_ms === undefined) return undefined;
  return age.deletion_reason ?? "declared_under_13";
}

/**
 * Whether fresh evidence undoes a hold during its 30 days: a declared under
 * 13, or an account below the minimum account age where the person lives.
 * Choosing a new range is never enough and nobody reviews ages by hand. It
 * takes a reading from this device, bound to this request (Play Integrity
 * or App Attest) or a OneID check, taken after the hold started and within
 * {@link HOLD_CORRECTION_FRESH_MS}. A parent-set or checked range restores
 * that range when it is old enough (13–15 or older after an under-13 hold;
 * the minimum band after a minimum-age hold); 18+ needs checked 18+
 * evidence. A self-declared store range counts for nothing: on a parent's
 * phone it would let a child through. Apple or Google under-13 holds are
 * not undone here; they end when the store reports a different age.
 * @param age The hold.
 * @param policy The account's latest platform or OneID reading.
 * @param nowMs Current time.
 * @param holdStartMs When the hold started.
 */
export function holdCorrectionEvidence(
  age: Pick<
    UserAgeSchema,
    | "deletion_due_raw_ms"
    | "deletion_reason"
    | "deletion_started_raw_ms"
    | "minimum_age_check"
  >,
  policy: UserAgePolicySchema | undefined,
  nowMs: number,
  holdStartMs: number,
): HoldCorrection {
  const reason = ageHoldReason(age);
  if (reason === undefined || reason === "platform_under_13") {
    return { ok: false, reason: "not_held" };
  }
  if (
    nowMs >= (age.deletion_due_raw_ms ?? 0) ||
    age.deletion_started_raw_ms !== undefined
  ) {
    return { ok: false, reason: "expired" };
  }
  // The youngest band the evidence must show.
  const minimum: DeclaredAgeBand =
    reason === "regional_minimum_age"
      ? age.minimum_age_check?.minimum_band ?? "16_to_17"
      : "13_to_15";
  const evidence = checkedAgeEvidence(
    policy,
    holdStartMs,
    nowMs,
    HOLD_CORRECTION_FRESH_MS,
  );
  if (!evidence.ok) return evidence;
  return BAND_RANK[evidence.band] >= BAND_RANK[minimum]
    ? evidence
    : { ok: false, reason: "not_confirmed" };
}

export type AgeHoldChange =
  | { action: "none" | "lift" }
  | {
      /** `hold` starts one; `switch` keeps the dates and changes the reason. */
      action: "hold" | "switch";
      reason: Exclude<AgeHoldReason, "declared_under_13">;
    };

/**
 * What the current signals do to an account's hold, other than a declared
 * under 13.
 *
 * Apple or Google reporting under 13 holds the account like a declared
 * under 13 (suspended, deleted after 30 days), because the signal counts as
 * knowing the person's age. So does being below the minimum account age
 * where the person lives (see {@link minimumAgeCheck}). Both are lifted when
 * their cause goes away (the store reports a different age, or the person
 * no longer lives in such a region), since a store signal belongs to the
 * store account on the device, which may not be the person's own. When one
 * cause replaces the other, the hold keeps its dates and switches reason.
 * A declared under 13 (or an older hold without a reason) is never lifted
 * here; see {@link holdCorrectionEvidence}. Nothing changes once the daily
 * job has started deleting the account (`deletion_started_raw_ms`).
 */
export function ageHoldChange(
  age: Pick<
    UserAgeSchema,
    | "deletion_due_raw_ms"
    | "deletion_reason"
    | "deletion_started_raw_ms"
    | "age_declaration"
    | "minimum_age_check"
  >,
  policy: UserAgePolicySchema | undefined,
): AgeHoldChange {
  const held = ageHoldReason(age);
  if (held === "declared_under_13") return { action: "none" };
  if (held && age.deletion_started_raw_ms !== undefined) {
    return { action: "none" };
  }
  const cause = platformSaysUnder13(policy)
    ? "platform_under_13"
    : belowMinimumAccountAge(age, policy)
      ? "regional_minimum_age"
      : undefined;
  if (!held) return cause ? { action: "hold", reason: cause } : { action: "none" };
  if (!cause) return { action: "lift" };
  return cause === held ? { action: "none" } : { action: "switch", reason: cause };
}

/** Any signal places the person under 18. The lower age always wins. */
export function hasMinorAgeSignal(user: AgeEligibilityUser): boolean {
  const band = user.age_declaration?.band;
  return (
    (band !== undefined && band !== "18_plus") ||
    platformAgeSaysMinor(user.age_policy)
  );
}

// ---------------------------------------------------------------------------
// Decision engine
// ---------------------------------------------------------------------------

/**
 * `native`: app open with IP, store and optional GPS; can establish.
 * `web`: browser session with IP only; can keep, pause or resume.
 * `action`: fresh IP at a protected action; behaves like `web`.
 */
export type AgeEligibilityContext = "native" | "web" | "action";

export interface AgeEligibilityInput {
  user: AgeEligibilityUser;
  context: AgeEligibilityContext;
  /**
   * Regions already normalized and, for IP, verified by the server. `store`
   * is a fresh native report and is never stored; only its state ends up in
   * the decision's `signals`.
   */
  location: { ip?: IsoRegion; store?: IsoRegion; gps?: IsoRegion };
  regions: readonly AgeRegionSchema[];
  nowMs: number;
}

/** The decision without the Firestore `evaluated_at` timestamp. */
export type AgeEligibilityDecision = Omit<
  UserAgeEligibilitySchema,
  "evaluated_at"
>;

/**
 * A residence lock: the store country or a platform age-law signal requires
 * verified ages where the person lives.
 */
export function isResidenceLock(
  eligibility: Pick<UserAgeEligibilitySchema, "adult_features"> | undefined,
): boolean {
  return eligibility?.adult_features === "suspended";
}

/**
 * New 18+ actions are paused (only an IP or GPS region is restricted).
 * Existing public content stays; reducing exposure stays allowed.
 */
export function isAdultActionPause(
  eligibility: Pick<UserAgeEligibilitySchema, "adult_features"> | undefined,
): boolean {
  return eligibility?.adult_features === "paused";
}

export function evaluateAgeEligibility(
  input: AgeEligibilityInput,
): AgeEligibilityDecision {
  const { user, context, location, regions, nowMs } = input;
  const policy = user.age_policy;
  const previous = user.age_eligibility;
  const platformRequirement = platformAgeRequirementApplies(policy);

  const signals: AgeEligibilityDecision["signals"] = {
    ip: locationSignalState(location.ip, regions, nowMs),
    platform_requirement: platformRequirement,
  };
  // A fresh store country only comes with a native refresh. Other checks
  // carry the state the last native refresh saw (never the country), so a
  // resident whose verified evidence lapses is locked, not let through.
  const freshStore = context === "native" || location.store !== undefined;
  if (freshStore) {
    const state = locationSignalState(location.store, regions, nowMs);
    // A failed store lookup says nothing about residence: a restriction an
    // earlier refresh saw stays until a lookup sees the store clear, also
    // while verified evidence makes it irrelevant (it matters once that
    // evidence lapses).
    signals.store =
      state === "missing" && previous?.signals?.store === "restricted"
        ? "restricted"
        : state;
  } else if (previous?.signals?.store !== undefined) {
    signals.store = previous.signals.store;
  }
  if (location.gps) {
    signals.gps = locationSignalState(location.gps, regions, nowMs);
  }

  const established = previous?.self_declaration_established === true;
  // Kept when this check has no IP, so restrict-list changes still find the
  // account.
  const region = location.ip ?? previous?.region;
  const base = {
    signals,
    policy_version: AGE_ELIGIBILITY_POLICY_VERSION,
    evaluated_at_raw_ms: nowMs,
    ...(region ? { region: { ...region } } : {}),
  };
  const notAllowed = (
    reason: AgeEligibilityDecision["reason"],
    keepEstablished: boolean,
  ): AgeEligibilityDecision => ({
    ...base,
    adult_features: "not_allowed",
    basis: "none",
    reason,
    self_declaration_established: keepEstablished && established,
  });

  // 1. Any minor signal.
  if (hasMinorAgeSignal(user)) return notAllowed("minor", false);

  // 2. A declared range is required, also with platform evidence.
  if (user.age_declaration?.band !== "18_plus") {
    return notAllowed("no_declaration", false);
  }

  // 3. Checked or ID-verified evidence works in every region.
  if (hasVerifiedAdultAgePolicy(policy)) {
    return {
      ...base,
      adult_features: "allowed",
      basis: "verified",
      reason: "verified_adult",
      self_declaration_established: established,
    };
  }

  // 4.–7. Self-declared adult, subject to the residence and location rules.
  const allowed: AgeEligibilityDecision = {
    ...base,
    adult_features: "allowed",
    basis: "self_declared",
    reason: "self_declared_adult",
    self_declaration_established: true,
  };
  const locked = (
    reason: "residence_requires_verification" | "platform_requirement",
  ): AgeEligibilityDecision => ({
    ...base,
    adult_features: "suspended",
    basis: "self_declared",
    reason,
    self_declaration_established: true,
  });

  // 4. A platform says an age law applies to this person's account: where
  // they live, so the residence lock applies.
  if (platformRequirement) {
    return established
      ? locked("platform_requirement")
      : notAllowed("platform_requirement", false);
  }
  // A pause GPS caused can only be lifted by a native refresh: the web sees
  // the IP region only, so an IP-only check keeps the flag.
  const pauseNeedsApp =
    isAdultActionPause(previous) && previous?.requires_app_refresh === true;
  const paused = (requiresApp: boolean): AgeEligibilityDecision => ({
    ...base,
    adult_features: "paused",
    basis: "self_declared",
    reason: "region_requires_verification",
    self_declaration_established: true,
    ...(requiresApp ? { requires_app_refresh: true } : {}),
  });

  // 5. Residence: the store country decides, also against a clear IP.
  if (signals.store === "restricted") {
    return established
      ? locked("residence_requires_verification")
      : notAllowed("residence_requires_verification", false);
  }
  // A lock is only lifted by a native refresh that sees the store country
  // clear (it left the list, or the person's store changed) and no platform
  // age-law signal, or by verified evidence above. Web and action checks
  // never see a store country, so they keep it.
  const lockKept =
    established &&
    isResidenceLock(previous) &&
    !(freshStore && signals.store === "clear");

  // 6. Travel: only the IP or GPS region is restricted.
  if (!lockKept &&
    (signals.ip === "restricted" || signals.gps === "restricted")) {
    return established
      ? paused(
          signals.gps === "restricted" ||
            (context !== "native" && pauseNeedsApp),
        )
      : notAllowed("region_requires_verification", false);
  }
  // Without a platform signal now, a kept lock rests on the residence the
  // last native refresh saw.
  if (lockKept) return locked("residence_requires_verification");

  // Missing signals give no new information: they keep an earlier state but
  // can never establish or resume one.
  const keepPrevious = (
    missingReason: AgeEligibilityDecision["reason"],
  ): AgeEligibilityDecision => {
    if (established && previous?.adult_features === "allowed") return allowed;
    if (established && isAdultActionPause(previous)) {
      return paused(pauseNeedsApp);
    }
    return notAllowed(missingReason, true);
  };

  if (context === "native") {
    if (signals.ip === "missing" || signals.store === "missing") {
      return keepPrevious("location_signal_missing");
    }
    return allowed;
  }

  // Web and protected actions: IP only.
  if (signals.ip === "missing") return keepPrevious("app_required");
  if (!established) return notAllowed("app_required", false);
  if (pauseNeedsApp) return paused(true);
  return allowed;
}

/**
 * The public `users/{uid}.adult_features` flag for a decision. The server
 * computes the whole outcome from the private range, so the flag never says
 * how someone qualified. A self-declared basis counts only while the
 * release switch is on. A pause keeps the flag: existing public content
 * stays, and new 18+ actions check the private decision instead.
 */
export function adultFeaturesFlag(
  decision: Pick<
    AgeEligibilityDecision,
    "adult_features" | "basis" | "self_declaration_established"
  >,
  selfDeclarationEnabled: boolean,
): boolean {
  if (
    decision.adult_features !== "allowed" &&
    decision.adult_features !== "paused"
  ) {
    return false;
  }
  if (decision.basis === "verified") return true;
  return (
    decision.basis === "self_declared" &&
    decision.self_declaration_established &&
    selfDeclarationEnabled
  );
}

/**
 * The shared 18+ predicate for every consumer (projections, rules mirror,
 * event authoring, community sessions, client UI). It reads only
 * `users/{uid}`; a platform minor signal written after the decision still
 * vetoes it. Callers keep their own moderation and participation checks.
 * New 18+ actions also check {@link isAdultActionPause} on the private
 * decision.
 */
export function hasAdultFeatureEligibility(
  user: Pick<AgeEligibilityUser, "age_policy" | "adult_features"> | undefined,
): boolean {
  return (
    !!user &&
    !platformAgeSaysMinor(user.age_policy) &&
    user.adult_features === true
  );
}

/**
 * The stored self-declared decision `restrictListDecision` and
 * `restrictionLiftedDecision` start from, or undefined when the restrict
 * list cannot change it (verified, locked, not established).
 */
function storedSelfDeclaredDecision(
  age: Pick<UserAgeSchema, "age_eligibility"> | undefined,
): UserAgeEligibilitySchema | undefined {
  const eligibility = age?.age_eligibility;
  if (
    !eligibility ||
    eligibility.basis !== "self_declared" ||
    !eligibility.self_declaration_established ||
    (eligibility.adult_features !== "allowed" &&
      !isAdultActionPause(eligibility))
  ) {
    return undefined;
  }
  return eligibility;
}

/**
 * Re-checks a stored self-declared decision after the restrict list
 * changed, without new evidence. A restricted last IP region pauses new 18+
 * actions. The store country is never stored, so this cannot tell residents
 * from travellers: residents are paused here too and get the residence lock
 * at their next native app open. Returns the new decision, or undefined when
 * nothing changes. This never resumes; see {@link restrictionLiftedDecision}.
 */
export function restrictListDecision(
  age: Pick<UserAgeSchema, "age_eligibility"> | undefined,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): AgeEligibilityDecision | undefined {
  const eligibility = storedSelfDeclaredDecision(age);
  if (eligibility?.adult_features !== "allowed" || !eligibility.region) {
    return undefined;
  }
  if (locationSignalState(eligibility.region, regions, nowMs) !== "restricted") {
    return undefined;
  }
  const { evaluated_at: _evaluatedAt, ...stored } = eligibility;
  return {
    ...stored,
    adult_features: "paused",
    reason: "region_requires_verification",
    signals: { ...stored.signals, ip: "restricted" },
    policy_version: AGE_ELIGIBILITY_POLICY_VERSION,
    evaluated_at_raw_ms: nowMs,
  };
}

/**
 * Lifts a pause whose cause left the restrict list (an entry expired, or an
 * allow entry for a subdivision took effect), without new evidence. Only an
 * IP pause is lifted: a GPS pause (`requires_app_refresh`) waits for a
 * native refresh, and a residence lock is never lifted here because only a
 * native refresh sees the store country. Undefined when nothing changes.
 */
export function restrictionLiftedDecision(
  age: Pick<UserAgeSchema, "age_eligibility"> | undefined,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): AgeEligibilityDecision | undefined {
  const eligibility = storedSelfDeclaredDecision(age);
  if (
    !eligibility ||
    !isAdultActionPause(eligibility) ||
    eligibility.requires_app_refresh === true ||
    !eligibility.region ||
    locationSignalState(eligibility.region, regions, nowMs) !== "clear"
  ) {
    return undefined;
  }
  const { evaluated_at: _evaluatedAt, ...stored } = eligibility;
  return {
    ...stored,
    adult_features: "allowed",
    reason: "self_declared_adult",
    signals: { ...stored.signals, ip: "clear" },
    policy_version: AGE_ELIGIBILITY_POLICY_VERSION,
    evaluated_at_raw_ms: nowMs,
  };
}

// ---------------------------------------------------------------------------
// Declaration changes
// ---------------------------------------------------------------------------

export type AgeDeclarationChange =
  | {
      allowed: true;
      direction: "initial" | "up" | "down" | "same";
      /** Moved up before the wait ended, on checked evidence. */
      basis?: "checked_evidence";
    }
  | { allowed: false; reason: "cooldown"; retryAtMs: number }
  | { allowed: false; reason: "locked" };

/**
 * Moving down is always allowed and takes effect at once. Moving up is
 * allowed one cooldown after the previous declaration, so a misclick or a
 * quick retry cannot unlock 18+ features. The wait does not apply up to
 * `checkedBand`: the range that checked evidence, taken after the previous
 * declaration, shows ({@link checkedAgeEvidence}). A wrong choice can then
 * be corrected at once, and the lower of the chosen and the store range
 * still applies at every moment, because the person changes their own
 * choice. Under 13, and any range while the account is held (suspended and
 * due for deletion), cannot be changed by the person: only fresh, checked
 * evidence undoes a hold ({@link holdCorrectionEvidence}), and nobody
 * reviews ages by hand.
 */
export function ageDeclarationChange(
  previous: Pick<UserAgeDeclarationSchema, "band" | "declared_at_raw_ms"> |
    undefined,
  next: DeclaredAgeBand,
  nowMs: number,
  held = false,
  checkedBand?: DeclaredAgeBand,
): AgeDeclarationChange {
  if (held) return { allowed: false, reason: "locked" };
  if (!previous) return { allowed: true, direction: "initial" };
  if (previous.band === "under_13") return { allowed: false, reason: "locked" };
  const delta = BAND_RANK[next] - BAND_RANK[previous.band];
  if (delta === 0) return { allowed: true, direction: "same" };
  if (delta < 0) return { allowed: true, direction: "down" };
  const retryAtMs =
    previous.declared_at_raw_ms + AGE_DECLARATION_UPGRADE_COOLDOWN_MS;
  if (nowMs >= retryAtMs) return { allowed: true, direction: "up" };
  if (checkedBand && BAND_RANK[next] <= BAND_RANK[checkedBand]) {
    return { allowed: true, direction: "up", basis: "checked_evidence" };
  }
  return { allowed: false, reason: "cooldown", retryAtMs };
}
