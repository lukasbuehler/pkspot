// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { AgeRegionSchema } from "../schemas/AgeRegionSchema";
import type {
  UserAgeEligibilitySchema,
  UserAgePolicySchema,
} from "../schemas/UserSchema";
import {
  AGE_DECLARATION_UPGRADE_COOLDOWN_MS,
  AgeEligibilityInput,
  AgeEligibilityUser,
  activeAgeRegionEntry,
  ageDeclarationChange,
  evaluateAgeEligibility,
  hasAdultFeatureEligibility,
  adultFeaturesFlag,
  consentAgeConfirmed,
  suggestedAgeBand,
  hasVerifiedAdultAgePolicy,
  locationSignalState,
  platformAgeSaysMinor,
  platformAgeRequirementApplies,
  restrictListDecision,
  isAdultActionPause,
  isResidenceLock,
} from "./age-eligibility";
import {
  ISO_ALPHA2_COUNTRY_CODES,
  isoRegionLookupKeys,
  normalizeIsoCountryCode,
  normalizeIsoRegion,
  normalizeIsoSubdivisionCode,
} from "./iso-region-codes";

const NOW = Date.UTC(2026, 10, 23, 12);
const DAY = 24 * 60 * 60 * 1000;

const entry = (
  code: string,
  status: AgeRegionSchema["status"] = "verification_required",
  extra: Partial<AgeRegionSchema> = {},
): AgeRegionSchema => ({
  code,
  status,
  reason: "test",
  sources: [],
  reviewed_by: "test",
  reviewed_at_raw_ms: 0,
  policy_version: 1,
  ...extra,
});

const REGIONS: AgeRegionSchema[] = [
  entry("GB"),
  entry("US"),
  entry("US-OR", "self_declaration_allowed"),
  entry("BR", "verification_required", {
    effective_from_raw_ms: Date.UTC(2027, 0, 1),
  }),
  entry("DE", "self_declaration_allowed"),
];

const CH = { country: "CH" };
const GB = { country: "GB" };

const declared = (
  band: "under_13" | "13_to_15" | "16_to_17" | "18_plus" = "18_plus",
): AgeEligibilityUser["age_declaration"] => ({
  band,
  source: "pkspot_self_declaration",
  declared_at_raw_ms: NOW - 30 * DAY,
  version: 1,
});

const verifiedPolicy: UserAgePolicySchema = {
  participation_state: "allowed",
  source: "ios_declared_age_range",
  adult_eligibility: "verified",
  age_band: "18_plus",
  assurance: {
    status: "active",
    client_integrity: "apple_app_attest_request_bound",
    approval_basis: "apple:platform_age_signal:paymentchecked:request_bound:v1",
    evidence_strength: "independently_checked",
  },
};

const established = (
  overrides: Partial<UserAgeEligibilitySchema> = {},
): UserAgeEligibilitySchema => ({
  adult_features: "allowed",
  basis: "self_declared",
  reason: "self_declared_adult",
  self_declaration_established: true,
  signals: { ip: "clear", store: "clear", platform_requirement: false },
  policy_version: 1,
  evaluated_at_raw_ms: NOW - DAY,
  ...overrides,
});

const evaluate = (
  user: AgeEligibilityUser,
  overrides: Partial<AgeEligibilityInput> = {},
) =>
  evaluateAgeEligibility({
    user,
    context: "native",
    location: { ip: CH, store: CH },
    regions: REGIONS,
    nowMs: NOW,
    ...overrides,
  });

describe("ISO region codes", () => {
  it("covers every assigned alpha-2 code once", () => {
    expect(ISO_ALPHA2_COUNTRY_CODES).toHaveLength(249);
  });

  it.each([
    ["CHE", "CH"],
    ["che", "CH"],
    ["USA", "US"],
    ["GBR", "GB"],
    ["BRA", "BR"],
    ["DE", "DE"],
    [" ch ", "CH"],
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeIsoCountryCode(input)).toBe(expected);
  });

  it.each(["", "XX", "XXX", "UK", "C", 42, null])(
    "rejects %s",
    (input) => {
      expect(normalizeIsoCountryCode(input)).toBeUndefined();
    },
  );

  it("normalizes Cloudflare and ISO 3166-2 subdivisions", () => {
    expect(normalizeIsoSubdivisionCode("US", "CA")).toBe("US-CA");
    expect(normalizeIsoSubdivisionCode("US", "us-ca")).toBe("US-CA");
    expect(normalizeIsoSubdivisionCode("US", "CH-ZH")).toBeUndefined();
    expect(normalizeIsoSubdivisionCode("US", "not a code")).toBeUndefined();
    expect(normalizeIsoRegion("USA", "TX")).toEqual({
      country: "US",
      subdivision: "US-TX",
    });
    expect(normalizeIsoRegion("CH", "")).toEqual({ country: "CH" });
    expect(normalizeIsoRegion("nope", "TX")).toBeUndefined();
  });

  it("looks up the subdivision before the country", () => {
    expect(
      isoRegionLookupKeys({ country: "US", subdivision: "US-CA" }),
    ).toEqual(["US-CA", "US"]);
    expect(isoRegionLookupKeys(CH)).toEqual(["CH"]);
  });
});

describe("restrict list", () => {
  it("allows self-declaration where no entry exists", () => {
    expect(locationSignalState(CH, REGIONS, NOW)).toBe("clear");
  });

  it("restricts a listed country and its subdivisions", () => {
    expect(locationSignalState(GB, REGIONS, NOW)).toBe("restricted");
    expect(
      locationSignalState({ country: "US", subdivision: "US-CA" }, REGIONS, NOW),
    ).toBe("restricted");
  });

  it("lets a subdivision entry override its country", () => {
    expect(
      locationSignalState({ country: "US", subdivision: "US-OR" }, REGIONS, NOW),
    ).toBe("clear");
  });

  it("restricts a single subdivision without its country", () => {
    const regions = [entry("US-CA")];
    expect(
      locationSignalState({ country: "US", subdivision: "US-CA" }, regions, NOW),
    ).toBe("restricted");
    expect(
      locationSignalState({ country: "US", subdivision: "US-NY" }, regions, NOW),
    ).toBe("clear");
    expect(locationSignalState({ country: "US" }, regions, NOW)).toBe("clear");
  });

  it("keeps a reviewed open entry open", () => {
    expect(locationSignalState({ country: "DE" }, REGIONS, NOW)).toBe("clear");
  });

  it("ignores entries before they take effect and after they end", () => {
    const brazil = { country: "BR" };
    expect(locationSignalState(brazil, REGIONS, NOW)).toBe("clear");
    expect(
      locationSignalState(brazil, REGIONS, Date.UTC(2027, 0, 1)),
    ).toBe("restricted");
    const ended = [entry("GB", "verification_required", {
      effective_until_raw_ms: NOW,
    })];
    expect(activeAgeRegionEntry(ended, GB, NOW)).toBeUndefined();
    expect(activeAgeRegionEntry(ended, GB, NOW - 1)?.code).toBe("GB");
  });

  it("reports a missing region as missing", () => {
    expect(locationSignalState(undefined, REGIONS, NOW)).toBe("missing");
  });
});

describe("evaluateAgeEligibility precedence", () => {
  it("1. a declared minor band never unlocks, even when verified", () => {
    for (const band of ["13_to_15", "16_to_17"] as const) {
      const decision = evaluate({
        age_declaration: declared(band),
        age_policy: verifiedPolicy,
      });
      expect(decision).toMatchObject({
        adult_features: "not_allowed",
        reason: "minor",
        self_declaration_established: false,
      });
    }
  });

  it("1. a platform minor range wins over a declared adult band", () => {
    const decision = evaluate({
      age_declaration: declared(),
      age_policy: { age_band: "16_to_17" },
    });
    expect(decision.reason).toBe("minor");
  });

  it("1. supervision awaiting parental approval counts as a minor", () => {
    const decision = evaluate({
      age_declaration: declared(),
      age_policy: { participation_state: "needs_parental_consent" },
    });
    expect(decision.reason).toBe("minor");
  });

  it("2. verified adults still need a declared range", () => {
    expect(evaluate({ age_policy: verifiedPolicy }).reason).toBe("no_declaration");
  });

  it("3. verified adults are allowed in restricted regions", () => {
    const decision = evaluate(
      { age_policy: verifiedPolicy, age_declaration: declared() },
      { location: { ip: GB, store: GB } },
    );
    expect(decision).toMatchObject({
      adult_features: "allowed",
      basis: "verified",
      reason: "verified_adult",
    });
  });

  it.each([
    [{ platform_age_requirement: "mandatory_sharing" }],
    [{ platform_age_requirement: "eligible_for_age_features" }],
    [{ required_regulatory_features: ["declaredAgeRangeRequired"] }],
    [{ participation_state: "needs_age_signal" }],
    [{ participation_state: "age_signal_declined_required" }],
  ] as [UserAgePolicySchema][])(
    "3. a platform requirement blocks self-declaration (%o)",
    (policy) => {
      expect(platformAgeRequirementApplies(policy)).toBe(true);
      const decision = evaluate({
        age_declaration: declared(),
        age_policy: policy,
      });
      expect(decision).toMatchObject({
        adult_features: "not_allowed",
        reason: "platform_requirement",
      });
    },
  );

  it("4. a declared adult in a clear region is allowed and established", () => {
    expect(evaluate({ age_declaration: declared() })).toEqual({
      adult_features: "allowed",
      basis: "self_declared",
      reason: "self_declared_adult",
      self_declaration_established: true,
      region: CH,
      signals: {
        ip: "clear",
        store: "clear",
        platform_requirement: false,
      },
      policy_version: 1,
      evaluated_at_raw_ms: NOW,
    });
  });

  it("2. a platform 18+ range alone is not a declaration", () => {
    const decision = evaluate({
      age_policy: {
        age_band: "18_plus",
        assurance: { evidence_strength: "self_declared" },
      },
    });
    expect(decision.reason).toBe("no_declaration");
  });

  it("5. no declaration is not allowed", () => {
    expect(evaluate({}).reason).toBe("no_declaration");
  });
});

describe("evaluateAgeEligibility location rule (native)", () => {
  const user = { age_declaration: declared() };

  it.each([
    ["IP", { ip: GB, store: CH }, "region_requires_verification"],
    ["store", { ip: CH, store: GB }, "residence_requires_verification"],
    ["GPS", { ip: CH, store: CH, gps: GB }, "region_requires_verification"],
    ["US state", {
      ip: { country: "US", subdivision: "US-CA" },
      store: { country: "US" },
    }, "residence_requires_verification"],
  ])("a restricted %s signal blocks a new declaration", (_name, location, reason) => {
    const decision = evaluate(user, { location });
    expect(decision).toMatchObject({
      adult_features: "not_allowed",
      reason,
      self_declaration_established: false,
    });
  });

  it("does not require the signals to agree", () => {
    const decision = evaluate(user, {
      location: { ip: { country: "DE" }, store: CH, gps: { country: "AT" } },
    });
    expect(decision.adult_features).toBe("allowed");
  });

  it("blocks the country-only store signal under a whole-country entry", () => {
    // App stores report only the country, so a `US` entry would block every
    // US user regardless of state. The US is seeded state by state instead.
    const decision = evaluate(user, {
      location: {
        ip: { country: "US", subdivision: "US-OR" },
        store: { country: "US" },
      },
    });
    expect(decision.signals.ip).toBe("clear");
    expect(decision.signals.store).toBe("restricted");
    expect(decision.adult_features).toBe("not_allowed");
  });

  it("allows an unlisted US state when only states are seeded", () => {
    const decision = evaluate(user, {
      regions: [entry("US-CA"), entry("US-TX")],
      location: {
        ip: { country: "US", subdivision: "US-OR" },
        store: { country: "US" },
        gps: { country: "US", subdivision: "US-OR" },
      },
    });
    expect(decision.adult_features).toBe("allowed");
  });

  it("treats GPS as optional", () => {
    const decision = evaluate(user, { location: { ip: CH, store: CH } });
    expect(decision.signals.gps).toBeUndefined();
    expect(decision.adult_features).toBe("allowed");
  });

  it.each([
    ["IP", { store: CH }],
    ["store", { ip: CH }],
  ])("cannot establish without the %s signal", (_name, location) => {
    const decision = evaluate(user, { location });
    expect(decision).toMatchObject({
      adult_features: "not_allowed",
      reason: "location_signal_missing",
      self_declaration_established: false,
    });
  });

  it("keeps an earlier decision when a signal is missing", () => {
    const decision = evaluate(
      { ...user, age_eligibility: established() },
      { location: { ip: CH } },
    );
    expect(decision.adult_features).toBe("allowed");
  });

  it("pauses a traveller: IP restricted, store country allowed", () => {
    const decision = evaluate(
      { ...user, age_eligibility: established() },
      { location: { ip: GB, store: CH } },
    );
    expect(decision).toMatchObject({
      adult_features: "paused",
      basis: "self_declared",
      reason: "region_requires_verification",
      self_declaration_established: true,
    });
    // The IP region is visible on the web too, so a web check can lift it.
    expect(decision.requires_app_refresh).toBeUndefined();
    expect(isAdultActionPause(decision)).toBe(true);
    expect(adultFeaturesFlag(decision, true)).toBe(true);
  });

  it("pauses on GPS until a native refresh", () => {
    const decision = evaluate(
      { ...user, age_eligibility: established() },
      { location: { ip: CH, store: CH, gps: GB } },
    );
    expect(decision).toMatchObject({
      adult_features: "paused",
      requires_app_refresh: true,
    });
  });

  it("locks a resident: store country restricted, whatever the IP says", () => {
    for (const ip of [CH, GB]) {
      const decision = evaluate(
        { ...user, age_eligibility: established() },
        { location: { ip, store: GB } },
      );
      expect(decision).toMatchObject({
        adult_features: "suspended",
        basis: "self_declared",
        reason: "residence_requires_verification",
        self_declaration_established: true,
      });
      expect(isResidenceLock(decision)).toBe(true);
      expect(adultFeaturesFlag(decision, true)).toBe(false);
    }
  });

  it("lifts a lock when the store country is clear again", () => {
    const decision = evaluate({
      ...user,
      age_eligibility: established({
        adult_features: "suspended",
        reason: "residence_requires_verification",
      }),
    });
    expect(decision.adult_features).toBe("allowed");
  });

  it("keeps a lock while the store country is unknown", () => {
    const decision = evaluate(
      {
        ...user,
        age_eligibility: established({
          adult_features: "suspended",
          reason: "residence_requires_verification",
        }),
      },
      { location: { ip: CH } },
    );
    expect(decision.adult_features).toBe("suspended");
  });

  it("resumes a pause on a clear native refresh", () => {
    const decision = evaluate({
      ...user,
      age_eligibility: established({
        adult_features: "paused",
        requires_app_refresh: true,
      }),
    });
    expect(decision.adult_features).toBe("allowed");
    expect(decision.requires_app_refresh).toBeUndefined();
  });

  it("uses the stored store country when the app does not report one", () => {
    const decision = evaluate(
      { ...user, store_country: "GB", age_eligibility: established() },
      { location: { ip: CH } },
    );
    expect(decision.adult_features).toBe("suspended");
    expect(decision.signals.store).toBe("restricted");
  });

  it("lets a fresh store country replace the stored one", () => {
    const decision = evaluate(
      { ...user, store_country: "GB", age_eligibility: established() },
      { location: { ip: CH, store: CH } },
    );
    expect(decision.adult_features).toBe("allowed");
  });

  it("drops establishment once a minor signal appears", () => {
    const decision = evaluate({
      age_declaration: declared("16_to_17"),
      age_eligibility: established(),
    });
    expect(decision.self_declaration_established).toBe(false);
  });
});

describe("evaluateAgeEligibility on web and at actions", () => {
  const user = { age_declaration: declared() };
  const web = (
    eligibility: UserAgeEligibilitySchema | undefined,
    ip: { country: string } | undefined,
    context: "web" | "action" = "web",
  ) =>
    evaluate(
      { ...user, age_eligibility: eligibility },
      { context, location: ip ? { ip } : {} },
    );

  it("cannot establish a self-declaration", () => {
    expect(web(undefined, CH)).toMatchObject({
      adult_features: "not_allowed",
      reason: "app_required",
    });
  });

  it("does not record a store signal without a stored store country", () => {
    expect(web(established(), CH).signals.store).toBeUndefined();
  });

  it("keeps an established decision with a clear IP", () => {
    expect(web(established(), CH).adult_features).toBe("allowed");
  });

  it("only pauses a web-only account: it has no store country", () => {
    const decision = web(established(), GB, "action");
    expect(decision.adult_features).toBe("paused");
    expect(decision.requires_app_refresh).toBeUndefined();
  });

  it("locks on the web when the stored store country is restricted", () => {
    const decision = evaluate(
      { ...user, store_country: "GB", age_eligibility: established() },
      { context: "web", location: { ip: CH } },
    );
    expect(decision.adult_features).toBe("suspended");
    expect(decision.reason).toBe("residence_requires_verification");
  });

  it("lifts an IP pause but not one only the app can lift", () => {
    const byIp = established({ adult_features: "paused" });
    const appOnly = established({
      adult_features: "paused",
      requires_app_refresh: true,
    });
    expect(web(byIp, CH).adult_features).toBe("allowed");
    expect(web(appOnly, CH)).toMatchObject({
      adult_features: "paused",
      requires_app_refresh: true,
    });
    expect(evaluate({ ...user, age_eligibility: appOnly }).adult_features)
      .toBe("allowed");
  });

  it("keeps the app-only flag through a restricted web check", () => {
    // Otherwise a restricted and then a clear web check would lift a
    // pause GPS caused.
    const appOnly = established({
      adult_features: "paused",
      requires_app_refresh: true,
    });
    const restricted = web(appOnly, GB);
    expect(restricted.requires_app_refresh).toBe(true);
    expect(web(restricted, CH).adult_features).toBe("paused");
  });

  it("never lifts a lock without seeing the store country", () => {
    const lock = established({
      adult_features: "suspended",
      reason: "residence_requires_verification",
    });
    expect(web(lock, CH).adult_features).toBe("suspended");
    expect(web(lock, GB).adult_features).toBe("suspended");
  });

  it("lifts a lock once the stored store country left the list", () => {
    const decision = evaluate(
      {
        ...user,
        store_country: "CH",
        age_eligibility: established({
          adult_features: "suspended",
          reason: "residence_requires_verification",
        }),
      },
      { context: "web", location: { ip: CH } },
    );
    expect(decision.adult_features).toBe("allowed");
  });

  it("keeps the earlier state and region without an IP", () => {
    const decision = web(established({ region: CH }), undefined);
    expect(decision.adult_features).toBe("allowed");
    expect(decision.region).toEqual(CH);
    expect(web(undefined, undefined).reason).toBe("app_required");
  });
});

describe("hasAdultFeatureEligibility", () => {
  it("reads only the server-written public flag", () => {
    expect(hasAdultFeatureEligibility({ adult_features: true })).toBe(true);
    expect(hasAdultFeatureEligibility({ age_policy: verifiedPolicy })).toBe(false);
    expect(hasAdultFeatureEligibility({})).toBe(false);
  });

  it("lets a platform minor signal written later veto the flag", () => {
    expect(hasAdultFeatureEligibility({
      adult_features: true,
      age_policy: { age_band: "13_to_15" },
    })).toBe(false);
  });

  it("sets the flag for verified adults always and self-declared only when enabled", () => {
    const verified = established({ basis: "verified" });
    expect(adultFeaturesFlag(verified, false)).toBe(true);
    expect(adultFeaturesFlag(established(), true)).toBe(true);
    expect(adultFeaturesFlag(established(), false)).toBe(false);
    expect(adultFeaturesFlag(established({ adult_features: "suspended" }), true))
      .toBe(false);
    // A pause keeps existing public content, so it keeps the flag.
    expect(adultFeaturesFlag(established({ adult_features: "paused" }), true))
      .toBe(true);
    expect(adultFeaturesFlag(established({ adult_features: "paused" }), false))
      .toBe(false);
    expect(
      adultFeaturesFlag(established({ self_declaration_established: false }), true),
    ).toBe(false);
  });

  it("offers the stored platform band", () => {
    expect(suggestedAgeBand({ age_band: "under_13" })).toBe("under_13");
    expect(suggestedAgeBand({ age_band: "13_to_15" })).toBe("13_to_15");
    expect(suggestedAgeBand({ age_band: "16_to_17" })).toBe("16_to_17");
    expect(suggestedAgeBand({ age_band: "18_plus" })).toBe("18_plus");
    // "Under 18" fits more than one range: nothing to suggest.
    expect(suggestedAgeBand({ age_band: "under_18" })).toBeUndefined();
    expect(suggestedAgeBand({ age_band: "mixed_or_custom" })).toBeUndefined();
    expect(suggestedAgeBand(undefined)).toBeUndefined();
  });

  it("treats an under-18 platform band as a minor, never as 16 or 17", () => {
    expect(platformAgeSaysMinor({ age_band: "under_18" })).toBe(true);
    expect(consentAgeConfirmed(suggestedAgeBand({ age_band: "under_18" }))).toBe(false);
    const decision = evaluate({
      age_declaration: declared(),
      age_policy: { age_band: "under_18" },
    });
    expect(decision.reason).toBe("minor");
  });

  it("needs a declared 16 or older for consent-based features", () => {
    expect(consentAgeConfirmed("16_to_17")).toBe(true);
    expect(consentAgeConfirmed("18_plus")).toBe(true);
    expect(consentAgeConfirmed("13_to_15")).toBe(false);
    expect(consentAgeConfirmed(undefined)).toBe(false);
  });

  it("never treats a declaration as verified", () => {
    expect(hasVerifiedAdultAgePolicy(undefined)).toBe(false);
    expect(hasVerifiedAdultAgePolicy({
      ...verifiedPolicy,
      assurance: { ...verifiedPolicy.assurance, approval_basis: "" },
    })).toBe(false);
    expect(hasVerifiedAdultAgePolicy({
      ...verifiedPolicy,
      assurance: {
        ...verifiedPolicy.assurance,
        client_integrity: "firebase_app_check",
      },
    })).toBe(false);
  });

});

describe("ageDeclarationChange", () => {
  const previous = { band: "16_to_17" as const, declared_at_raw_ms: NOW };

  it("allows the first declaration and moving down at once", () => {
    expect(ageDeclarationChange(undefined, "18_plus", NOW)).toEqual({
      allowed: true,
      direction: "initial",
    });
    expect(ageDeclarationChange(previous, "13_to_15", NOW)).toEqual({
      allowed: true,
      direction: "down",
    });
    expect(ageDeclarationChange(previous, "16_to_17", NOW).allowed).toBe(true);
  });

  it("locks an under-13 declaration against any self-service change", () => {
    const locked = { band: "under_13" as const, declared_at_raw_ms: NOW };
    expect(ageDeclarationChange(locked, "18_plus", NOW + 365 * DAY)).toEqual({
      allowed: false,
      reason: "locked",
    });
    expect(ageDeclarationChange(previous, "under_13", NOW).allowed).toBe(true);
  });

  it("allows moving up only after the cooldown", () => {
    const retryAtMs = NOW + AGE_DECLARATION_UPGRADE_COOLDOWN_MS;
    expect(ageDeclarationChange(previous, "18_plus", retryAtMs - 1)).toEqual({
      allowed: false,
      reason: "cooldown",
      retryAtMs,
    });
    expect(ageDeclarationChange(previous, "18_plus", retryAtMs)).toEqual({
      allowed: true,
      direction: "up",
    });
  });
});

describe("restrictListDecision", () => {
  it("locks a resident whose stored store country became restricted", () => {
    for (const state of ["allowed", "paused"] as const) {
      const decision = restrictListDecision(
        {
          store_country: "GB",
          age_eligibility: established({
            adult_features: state,
            region: CH,
            requires_app_refresh: true,
          }),
        },
        REGIONS,
        NOW,
      );
      expect(decision).toMatchObject({
        adult_features: "suspended",
        basis: "self_declared",
        reason: "residence_requires_verification",
        self_declaration_established: true,
        evaluated_at_raw_ms: NOW,
      });
      expect(decision?.signals.store).toBe("restricted");
      expect(decision?.requires_app_refresh).toBeUndefined();
    }
  });

  it("only pauses someone last seen there with an allowed or unknown store country", () => {
    for (const store_country of ["CH", undefined]) {
      const decision = restrictListDecision(
        { store_country, age_eligibility: established({ region: GB }) },
        REGIONS,
        NOW,
      );
      expect(decision).toMatchObject({
        adult_features: "paused",
        reason: "region_requires_verification",
      });
      expect(decision?.signals.ip).toBe("restricted");
    }
  });

  it("leaves clear regions, verified adults and other states alone", () => {
    expect(
      restrictListDecision({ age_eligibility: established({ region: CH }) }, REGIONS, NOW),
    ).toBeUndefined();
    expect(
      restrictListDecision(
        { store_country: "GB", age_eligibility: established({ basis: "verified", region: GB }) },
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictListDecision(
        {
          store_country: "GB",
          age_eligibility: established({ adult_features: "suspended", region: GB }),
        },
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictListDecision(
        { age_eligibility: established({ adult_features: "paused", region: GB }) },
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(restrictListDecision({ age_eligibility: established() }, REGIONS, NOW))
      .toBeUndefined();
  });
});
