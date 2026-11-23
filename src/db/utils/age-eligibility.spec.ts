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
  adultActionAllowed,
  ageDeclarationChange,
  evaluateAgeEligibility,
  hasAdultFeatureEligibility,
  hasVerifiedAdultAgePolicy,
  locationSignalState,
  platformAgeRequirementApplies,
  restrictListSuspension,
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
  band: "13_to_15" | "16_to_17" | "18_plus" = "18_plus",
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
  age_range: { lower: 18 },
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
      age_policy: { age_range: { lower: 16, upper: 17 } },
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

  it("2. verified adults are allowed in restricted regions", () => {
    const decision = evaluate(
      { age_policy: verifiedPolicy },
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

  it("4. a platform self-declared 18+ range counts as a declaration", () => {
    const decision = evaluate({
      age_policy: {
        age_range: { lower: 18 },
        assurance: { evidence_strength: "self_declared" },
      },
    });
    expect(decision.basis).toBe("self_declared");
    expect(decision.adult_features).toBe("allowed");
  });

  it("5. no declaration is not allowed", () => {
    expect(evaluate({}).reason).toBe("no_declaration");
  });
});

describe("evaluateAgeEligibility location rule (native)", () => {
  const user = { age_declaration: declared() };

  it.each([
    ["IP", { ip: GB, store: CH }],
    ["store", { ip: CH, store: GB }],
    ["GPS", { ip: CH, store: CH, gps: GB }],
    ["US state", {
      ip: { country: "US", subdivision: "US-CA" },
      store: { country: "US" },
    }],
  ])("a restricted %s signal blocks a new declaration", (_name, location) => {
    const decision = evaluate(user, { location });
    expect(decision).toMatchObject({
      adult_features: "not_allowed",
      reason: "region_requires_verification",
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

  it("suspends an established decision in a restricted region", () => {
    const decision = evaluate(
      { ...user, age_eligibility: established() },
      { location: { ip: GB, store: CH } },
    );
    expect(decision).toMatchObject({
      adult_features: "suspended",
      basis: "self_declared",
      reason: "region_requires_verification",
      suspended_by: "native",
      self_declaration_established: true,
    });
  });

  it("resumes a suspension on a clear native refresh", () => {
    const decision = evaluate({
      ...user,
      age_eligibility: established({
        adult_features: "suspended",
        suspended_by: "native",
      }),
    });
    expect(decision.adult_features).toBe("allowed");
    expect(decision.suspended_by).toBeUndefined();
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

  it("does not record a store signal", () => {
    expect(web(established(), CH).signals.store).toBeUndefined();
  });

  it("keeps an established decision with a clear IP", () => {
    expect(web(established(), CH).adult_features).toBe("allowed");
  });

  it("suspends with a restricted IP", () => {
    expect(web(established(), GB)).toMatchObject({
      adult_features: "suspended",
      suspended_by: "web",
    });
    expect(web(established(), GB, "action").suspended_by).toBe("action");
  });

  it("resumes its own suspension but not the app's", () => {
    const byWeb = established({ adult_features: "suspended", suspended_by: "web" });
    const byNative = established({
      adult_features: "suspended",
      suspended_by: "native",
    });
    expect(web(byWeb, CH).adult_features).toBe("allowed");
    expect(web(byNative, CH)).toMatchObject({
      adult_features: "suspended",
      suspended_by: "native",
    });
  });

  it("leaves a restrict-list suspension to the app", () => {
    const byList = established({
      adult_features: "suspended",
      suspended_by: "restrict_list",
    });
    expect(web(byList, CH)).toMatchObject({
      adult_features: "suspended",
      suspended_by: "restrict_list",
    });
    expect(
      evaluate({ ...user, age_eligibility: byList }).adult_features,
    ).toBe("allowed");
  });

  it("keeps the earlier state without an IP", () => {
    expect(web(established(), undefined).adult_features).toBe("allowed");
    expect(web(undefined, undefined).reason).toBe("app_required");
  });
});

describe("hasAdultFeatureEligibility", () => {
  const enabled = { selfDeclarationEnabled: true };
  const disabled = { selfDeclarationEnabled: false };
  const selfDeclaredAdult: AgeEligibilityUser = {
    age_declaration: declared(),
    age_eligibility: established(),
  };

  it("accepts verified adults with or without the switch", () => {
    expect(hasAdultFeatureEligibility({ age_policy: verifiedPolicy }, disabled))
      .toBe(true);
  });

  it("accepts an established self-declaration only when enabled", () => {
    expect(hasAdultFeatureEligibility(selfDeclaredAdult, enabled)).toBe(true);
    expect(hasAdultFeatureEligibility(selfDeclaredAdult, disabled)).toBe(false);
  });

  it("rejects suspended, unestablished and minor records", () => {
    expect(hasAdultFeatureEligibility({
      ...selfDeclaredAdult,
      age_eligibility: established({ adult_features: "suspended" }),
    }, enabled)).toBe(false);
    expect(hasAdultFeatureEligibility({
      ...selfDeclaredAdult,
      age_eligibility: established({ self_declaration_established: false }),
    }, enabled)).toBe(false);
    expect(hasAdultFeatureEligibility({
      ...selfDeclaredAdult,
      age_declaration: declared("16_to_17"),
    }, enabled)).toBe(false);
  });

  it("re-checks platform signals written after the decision", () => {
    expect(hasAdultFeatureEligibility({
      ...selfDeclaredAdult,
      age_policy: { platform_age_requirement: "mandatory_sharing" },
    }, enabled)).toBe(false);
    expect(hasAdultFeatureEligibility({
      ...selfDeclaredAdult,
      age_policy: { age_range: { lower: 13, upper: 15 } },
    }, enabled)).toBe(false);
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

  it("requires a clear action IP only for self-declared adults", () => {
    expect(adultActionAllowed(selfDeclaredAdult, "clear", enabled)).toBe(true);
    expect(adultActionAllowed(selfDeclaredAdult, "restricted", enabled))
      .toBe(false);
    expect(adultActionAllowed(selfDeclaredAdult, "missing", enabled))
      .toBe(false);
    expect(
      adultActionAllowed({ age_policy: verifiedPolicy }, "restricted", enabled),
    ).toBe(true);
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

describe("restrictListSuspension", () => {
  it("suspends a self-declared decision whose stored region became restricted", () => {
    const decision = restrictListSuspension(
      established({ region: { country: "GB" } }),
      REGIONS,
      NOW,
    );
    expect(decision).toMatchObject({
      adult_features: "suspended",
      basis: "self_declared",
      reason: "region_requires_verification",
      suspended_by: "restrict_list",
      self_declaration_established: true,
      evaluated_at_raw_ms: NOW,
    });
    expect(decision?.signals.ip).toBe("restricted");
  });

  it("leaves clear regions, verified adults and other states alone", () => {
    expect(
      restrictListSuspension(established({ region: CH }), REGIONS, NOW),
    ).toBeUndefined();
    expect(
      restrictListSuspension(
        established({ basis: "verified", region: GB }),
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictListSuspension(
        established({ adult_features: "suspended", region: GB }),
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(restrictListSuspension(established(), REGIONS, NOW)).toBeUndefined();
  });
});
