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
 *  4. A platform says an age law applies to this user -> self-declaration is
 *     not accepted.
 *  5. Declared 18+ and every available location signal is outside the
 *     restrict list -> allowed.
 *
 * Self-declaration is allowed everywhere unless an active `age_regions` entry
 * says verification is required. A native refresh needs the IP and app store
 * regions; GPS is optional but must not point to a restricted region. Web has
 * no store signal, so it can keep, suspend or resume a decision the app
 * established, but never establish one.
 */
import type {
  AgeRegionSchema,
  AgeRegionStatus,
} from "../schemas/AgeRegionSchema";
import type {
  AgeLocationSignalState,
  DeclaredAgeBand,
  PkSpotAgeBand,
  UserAgeDeclarationSchema,
  UserAgeEligibilitySchema,
  UserAgePolicySchema,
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
 * Self-declaration is then never accepted.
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
 * `web`: browser session with IP only; can keep, suspend or resume.
 * `action`: fresh IP at a protected action; behaves like `web`.
 */
export type AgeEligibilityContext = "native" | "web" | "action";

export interface AgeEligibilityInput {
  user: AgeEligibilityUser;
  context: AgeEligibilityContext;
  /** Regions already normalized and, for IP, verified by the server. */
  location: { ip?: IsoRegion; store?: IsoRegion; gps?: IsoRegion };
  regions: readonly AgeRegionSchema[];
  nowMs: number;
}

/** The decision without the Firestore `evaluated_at` timestamp. */
export type AgeEligibilityDecision = Omit<
  UserAgeEligibilitySchema,
  "evaluated_at"
>;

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
  if (context === "native") {
    signals.store = locationSignalState(location.store, regions, nowMs);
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

  // 4. A platform says an age law applies here.
  if (platformRequirement) return notAllowed("platform_requirement", false);

  // 5. Self-declared adult, subject to the location rule.
  const allowed: AgeEligibilityDecision = {
    ...base,
    adult_features: "allowed",
    basis: "self_declared",
    reason: "self_declared_adult",
    self_declaration_established: true,
  };
  // Only a clean native refresh lifts a suspension the web cannot see
  // past (store, GPS or restrict list), so an IP-only check keeps the flag.
  const appOnly =
    previous?.adult_features === "suspended" &&
    previous.requires_app_refresh === true;
  const suspended = (requiresApp: boolean): AgeEligibilityDecision => ({
    ...base,
    adult_features: "suspended",
    basis: "self_declared",
    reason: "region_requires_verification",
    self_declaration_established: true,
    ...(requiresApp ? { requires_app_refresh: true } : {}),
  });

  const states = [signals.ip, signals.store, signals.gps];
  if (states.includes("restricted")) {
    return established
      ? suspended(context === "native" || appOnly)
      : notAllowed("region_requires_verification", false);
  }

  // Missing signals give no new information: they keep an earlier state but
  // can never establish or resume one.
  const keepPrevious = (
    missingReason: AgeEligibilityDecision["reason"],
  ): AgeEligibilityDecision => {
    if (established && previous?.adult_features === "allowed") return allowed;
    if (established && previous?.adult_features === "suspended") {
      return suspended(appOnly);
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
  if (appOnly) return suspended(true);
  return allowed;
}

/**
 * The public `users/{uid}.adult_features` flag for a decision. The server
 * computes the whole outcome from the private range, so the flag never says
 * how someone qualified. A self-declared basis counts only while the
 * release switch is on.
 */
export function adultFeaturesFlag(
  decision: Pick<
    AgeEligibilityDecision,
    "adult_features" | "basis" | "self_declaration_established"
  >,
  selfDeclarationEnabled: boolean,
): boolean {
  if (decision.adult_features !== "allowed") return false;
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
 * Re-checks a stored self-declared decision after the restrict list changed,
 * using the region observed at the last evaluation. Returns the suspended
 * decision, or undefined when nothing changes. Lifting a restrict-list
 * suspension needs a clean native refresh, so this never resumes.
 */
export function restrictListSuspension(
  eligibility: UserAgeEligibilitySchema | undefined,
  regions: readonly AgeRegionSchema[],
  nowMs: number,
): AgeEligibilityDecision | undefined {
  if (
    eligibility?.adult_features !== "allowed" ||
    eligibility.basis !== "self_declared" ||
    !eligibility.region ||
    locationSignalState(eligibility.region, regions, nowMs) !== "restricted"
  ) {
    return undefined;
  }
  const { evaluated_at: _evaluatedAt, ...stored } = eligibility;
  return {
    ...stored,
    adult_features: "suspended",
    reason: "region_requires_verification",
    requires_app_refresh: true,
    signals: { ...stored.signals, ip: "restricted" },
    policy_version: AGE_ELIGIBILITY_POLICY_VERSION,
    evaluated_at_raw_ms: nowMs,
  };
}

// ---------------------------------------------------------------------------
// Declaration changes
// ---------------------------------------------------------------------------

const BAND_RANK: Readonly<Record<DeclaredAgeBand, number>> = {
  under_13: -1,
  "13_to_15": 0,
  "16_to_17": 1,
  "18_plus": 2,
};

export type AgeDeclarationChange =
  | { allowed: true; direction: "initial" | "up" | "down" | "same" }
  | { allowed: false; reason: "cooldown"; retryAtMs: number }
  | { allowed: false; reason: "locked" };

/**
 * Moving down is always allowed and takes effect at once. Moving up is
 * allowed one cooldown after the previous declaration, so a misclick or a
 * quick retry cannot unlock 18+ features. Under 13 cannot be changed by the
 * person; a mistake is corrected through support.
 */
export function ageDeclarationChange(
  previous: Pick<UserAgeDeclarationSchema, "band" | "declared_at_raw_ms"> |
    undefined,
  next: DeclaredAgeBand,
  nowMs: number,
): AgeDeclarationChange {
  if (!previous) return { allowed: true, direction: "initial" };
  if (previous.band === "under_13") return { allowed: false, reason: "locked" };
  const delta = BAND_RANK[next] - BAND_RANK[previous.band];
  if (delta === 0) return { allowed: true, direction: "same" };
  if (delta < 0) return { allowed: true, direction: "down" };
  const retryAtMs =
    previous.declared_at_raw_ms + AGE_DECLARATION_UPGRADE_COOLDOWN_MS;
  return nowMs >= retryAtMs
    ? { allowed: true, direction: "up" }
    : { allowed: false, reason: "cooldown", retryAtMs };
}
