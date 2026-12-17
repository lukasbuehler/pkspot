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
  checkedAgeEvidence,
  evaluateAgeEligibility,
  hasAdultFeatureEligibility,
  adultFeaturesFlag,
  consentAgeAllowed,
  consentAgeConfirmed,
  suggestedAgeBand,
  hasVerifiedAdultAgePolicy,
  locationSignalState,
  platformAgeSaysMinor,
  platformAgeRequirementApplies,
  restrictListDecision,
  restrictionLiftedDecision,
  upcomingVerificationRequirement,
  AGE_REGION_NOTICE_WINDOW_MS,
  isAdultActionPause,
  isResidenceLock,
} from "./age-eligibility";
import {
  accountAgeBand,
  ageHoldChange,
  followsAllowed,
  belowMinimumAccountAge,
  holdCorrectionEvidence,
  HOLD_CORRECTION_FRESH_MS,
  minimumAccountAgeRule,
  minimumAgeCheck,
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

  it.each([
    [{ platform_age_requirement: "mandatory_sharing" }],
    [{ required_regulatory_features: ["declaredAgeRangeRequired"] }],
    [{ participation_state: "needs_age_signal" }],
  ] as [UserAgePolicySchema][])(
    "4. a platform requirement is a residence lock once established (%o)",
    (policy) => {
      for (const context of ["native", "web", "action"] as const) {
        const decision = evaluate(
          {
            age_declaration: declared(),
            age_policy: policy,
            age_eligibility: established(),
          },
          { context, location: context === "native" ? { ip: CH, store: CH } : { ip: CH } },
        );
        expect(decision).toMatchObject({
          adult_features: "suspended",
          basis: "self_declared",
          reason: "platform_requirement",
          self_declaration_established: true,
        });
        expect(isResidenceLock(decision)).toBe(true);
        expect(adultFeaturesFlag(decision, true)).toBe(false);
      }
    },
  );

  it("3. verified evidence wins over a platform requirement", () => {
    const decision = evaluate({
      age_declaration: declared(),
      age_policy: { ...verifiedPolicy, platform_age_requirement: "mandatory_sharing" },
      age_eligibility: established(),
    });
    expect(decision.basis).toBe("verified");
  });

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

  it("lifts a platform lock once the platform and the store are clear", () => {
    const lock = established({
      adult_features: "suspended",
      reason: "platform_requirement",
      signals: { ip: "clear", store: "clear", platform_requirement: true },
    });
    expect(evaluate({ ...user, age_eligibility: lock }).adult_features)
      .toBe("allowed");
    // Without a store country the lock stays, even without the platform flag.
    expect(
      evaluate({ ...user, age_eligibility: lock }, { location: { ip: CH } })
        .adult_features,
    ).toBe("suspended");
  });

  it("locks a resident whose verified evidence lapsed", () => {
    // The last native refresh saw a restricted store country while the
    // person was verified; only that state was kept, never the country.
    const verified = evaluate(
      { ...user, age_policy: verifiedPolicy, age_eligibility: established() },
      { location: { ip: CH, store: GB } },
    );
    expect(verified).toMatchObject({ basis: "verified", signals: { store: "restricted" } });
    const lapsed = evaluate(
      { ...user, age_eligibility: { ...verified, self_declaration_established: true } },
      { context: "action", location: {} },
    );
    expect(lapsed.adult_features).toBe("suspended");
    expect(adultFeaturesFlag(lapsed, true)).toBe(false);
  });

  it("keeps a known store restriction through a failed store lookup", () => {
    const verified = evaluate(
      { ...user, age_policy: verifiedPolicy, age_eligibility: established() },
      { location: { ip: CH, store: GB } },
    );
    // The store lookup fails; the IP lookup works.
    const lookupFailed = evaluate(
      { ...user, age_policy: verifiedPolicy, age_eligibility: verified },
      { location: { ip: CH } },
    );
    expect(lookupFailed).toMatchObject({
      basis: "verified",
      signals: { store: "restricted" },
    });
    // Verification lapses: still locked, as no lookup saw the store clear.
    const lapsed = evaluate(
      { ...user, age_eligibility: lookupFailed },
      { context: "action", location: {} },
    );
    expect(lapsed.adult_features).toBe("suspended");
    // A lookup that sees the store clear lifts it.
    const clear = evaluate({ ...user, age_eligibility: lapsed });
    expect(clear).toMatchObject({
      adult_features: "allowed",
      signals: { store: "clear" },
    });
    // Without an earlier restriction, a failed lookup stays missing.
    expect(
      evaluate({ ...user, age_eligibility: established() }, {
        location: { ip: CH },
      }).signals.store,
    ).toBe("missing");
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

  it("carries the store state of the last native refresh, never a country", () => {
    expect(web(established(), CH).signals.store).toBe("clear");
    expect(
      web(established({ signals: { ip: "clear", platform_requirement: false } }), CH)
        .signals.store,
    ).toBeUndefined();
  });

  it("keeps an established decision with a clear IP", () => {
    expect(web(established(), CH).adult_features).toBe("allowed");
  });

  it("only pauses a web-only account: it has no store country", () => {
    const decision = web(established(), GB, "action");
    expect(decision.adult_features).toBe("paused");
    expect(decision.requires_app_refresh).toBeUndefined();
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

  it("keeps a lock decided at a native refresh through web checks", () => {
    const lock = evaluate(
      { ...user, age_eligibility: established() },
      { location: { ip: CH, store: GB } },
    );
    expect(lock.adult_features).toBe("suspended");
    // Even after the entry left the list: only a native refresh lifts it.
    for (const regions of [REGIONS, []]) {
      const decision = evaluate(
        { ...user, age_eligibility: lock },
        { context: "web", location: { ip: CH }, regions },
      );
      expect(decision.adult_features).toBe("suspended");
    }
    expect(
      evaluate({ ...user, age_eligibility: lock }, { regions: [] })
        .adult_features,
    ).toBe("allowed");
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

  it("allows consent features only when no store range says or may mean under 16", () => {
    const apple = (age_band: string) =>
      ({ source: "ios_declared_age_range", age_band }) as UserAgePolicySchema;
    expect(consentAgeAllowed("18_plus", undefined)).toBe(true);
    expect(consentAgeAllowed(undefined, apple("18_plus"))).toBe(false);
    expect(consentAgeAllowed("13_to_15", apple("18_plus"))).toBe(false);
    expect(consentAgeAllowed("18_plus", apple("16_to_17"))).toBe(true);
    expect(consentAgeAllowed("18_plus", apple("13_to_15"))).toBe(false);
    expect(consentAgeAllowed("18_plus", apple("under_13"))).toBe(false);
    expect(consentAgeAllowed("18_plus", apple("under_18"))).toBe(false);
    expect(consentAgeAllowed("18_plus", apple("unknown"))).toBe(true);
    // Only Apple and Google ranges count; another source changes nothing.
    expect(
      consentAgeAllowed("18_plus", { source: "oneid_age_check", age_band: "13_to_15" } as UserAgePolicySchema),
    ).toBe(true);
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
    // A held account cannot change its range, not even after the cooldown.
    expect(ageDeclarationChange(previous, "16_to_17", NOW + 365 * DAY, true)).toEqual({
      allowed: false,
      reason: "locked",
    });
    expect(ageDeclarationChange(undefined, "16_to_17", NOW, true)).toEqual({
      allowed: false,
      reason: "locked",
    });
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

  it("lifts the wait up to the range that checked evidence shows", () => {
    const early = NOW + DAY;
    const lowest = { band: "13_to_15" as const, declared_at_raw_ms: NOW };
    expect(ageDeclarationChange(previous, "18_plus", early, false, "18_plus")).toEqual({
      allowed: true,
      direction: "up",
      basis: "checked_evidence",
    });
    // Not past what the evidence shows.
    expect(ageDeclarationChange(lowest, "16_to_17", early, false, "16_to_17").allowed).toBe(true);
    expect(ageDeclarationChange(lowest, "18_plus", early, false, "16_to_17")).toEqual({
      allowed: false,
      reason: "cooldown",
      retryAtMs: NOW + AGE_DECLARATION_UPGRADE_COOLDOWN_MS,
    });
    // A hold and a declared under 13 stay locked whatever the evidence.
    expect(ageDeclarationChange(previous, "18_plus", early, true, "18_plus").allowed).toBe(false);
    expect(ageDeclarationChange(
      { band: "under_13", declared_at_raw_ms: NOW }, "18_plus", early, false, "18_plus",
    ).allowed).toBe(false);
    // After the wait, the plain rule applies and no basis is recorded.
    expect(ageDeclarationChange(
      previous, "18_plus", NOW + AGE_DECLARATION_UPGRADE_COOLDOWN_MS, false, "18_plus",
    )).toEqual({ allowed: true, direction: "up" });
  });
});

describe("restrictListDecision", () => {
  it("pauses someone last seen in a newly restricted region", () => {
    const decision = restrictListDecision(
      { age_eligibility: established({ region: GB }) },
      REGIONS,
      NOW,
    );
    expect(decision).toMatchObject({
      adult_features: "paused",
      reason: "region_requires_verification",
      evaluated_at_raw_ms: NOW,
    });
    expect(decision?.signals.ip).toBe("restricted");
  });

  it("never locks: residents are found at their next native app open", () => {
    const decision = restrictListDecision(
      { age_eligibility: established({ region: GB, signals: { ip: "clear", store: "restricted", platform_requirement: false } }) },
      REGIONS,
      NOW,
    );
    expect(decision?.adult_features).toBe("paused");
  });

  it("leaves clear regions, verified adults and other states alone", () => {
    expect(
      restrictListDecision({ age_eligibility: established({ region: CH }) }, REGIONS, NOW),
    ).toBeUndefined();
    expect(
      restrictListDecision(
        { age_eligibility: established({ basis: "verified", region: GB }) },
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictListDecision(
        { age_eligibility: established({ adult_features: "suspended", region: GB }) },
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

  it("applies an entry from its start date", () => {
    const brazil = { age_eligibility: established({ region: { country: "BR" } }) };
    expect(restrictListDecision(brazil, REGIONS, NOW)).toBeUndefined();
    expect(
      restrictListDecision(brazil, REGIONS, Date.UTC(2027, 0, 1))?.adult_features,
    ).toBe("paused");
  });
});

describe("restrictionLiftedDecision", () => {
  const ended = [entry("GB", "verification_required", { effective_until_raw_ms: NOW })];

  it("lifts an IP pause once the region no longer requires verification", () => {
    const decision = restrictionLiftedDecision(
      { age_eligibility: established({ adult_features: "paused", region: GB }) },
      ended,
      NOW,
    );
    expect(decision).toMatchObject({
      adult_features: "allowed",
      reason: "self_declared_adult",
      signals: { ip: "clear" },
    });
    expect(
      restrictionLiftedDecision(
        { age_eligibility: established({ adult_features: "paused", region: GB }) },
        ended,
        NOW - 1,
      ),
    ).toBeUndefined();
  });

  it("leaves GPS pauses, locks and still restricted regions alone", () => {
    expect(
      restrictionLiftedDecision(
        { age_eligibility: established({ adult_features: "paused", region: GB, requires_app_refresh: true }) },
        ended,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictionLiftedDecision(
        { age_eligibility: established({ adult_features: "suspended", region: GB }) },
        ended,
        NOW,
      ),
    ).toBeUndefined();
    expect(
      restrictionLiftedDecision(
        { age_eligibility: established({ adult_features: "paused", region: GB }) },
        REGIONS,
        NOW,
      ),
    ).toBeUndefined();
  });
});

describe("upcomingVerificationRequirement", () => {
  const BR = { country: "BR" };
  const brazilFrom = Date.UTC(2027, 0, 1);

  it("returns the start date of an entry within the notice window", () => {
    expect(upcomingVerificationRequirement(REGIONS, BR, NOW)).toBe(brazilFrom);
    expect(
      upcomingVerificationRequirement(REGIONS, BR, brazilFrom - AGE_REGION_NOTICE_WINDOW_MS - 1),
    ).toBeUndefined();
  });

  it("returns nothing for clear, already restricted or overridden regions", () => {
    expect(upcomingVerificationRequirement(REGIONS, CH, NOW)).toBeUndefined();
    expect(upcomingVerificationRequirement(REGIONS, GB, NOW)).toBeUndefined();
    expect(upcomingVerificationRequirement(REGIONS, BR, brazilFrom)).toBeUndefined();
    // A reviewed allow entry for the subdivision keeps it open.
    const regions = [
      entry("US", "verification_required", { effective_from_raw_ms: NOW + DAY }),
      entry("US-OR", "self_declaration_allowed"),
    ];
    expect(
      upcomingVerificationRequirement(regions, { country: "US", subdivision: "US-OR" }, NOW),
    ).toBeUndefined();
    expect(upcomingVerificationRequirement(regions, { country: "US" }, NOW))
      .toBe(NOW + DAY);
  });

  it("finds a restriction that starts when an allow entry ends", () => {
    const regions = [
      entry("US"),
      entry("US-OR", "self_declaration_allowed", { effective_until_raw_ms: NOW + 10 * DAY }),
    ];
    expect(
      upcomingVerificationRequirement(regions, { country: "US", subdivision: "US-OR" }, NOW),
    ).toBe(NOW + 10 * DAY);
  });
});

describe("followsAllowed", () => {
  const store = (age_band: string, source = "ios_declared_age_range") =>
    ({ age_band, source }) as never;

  it("needs a known age of 16 or older, and the lower of declared and store wins", () => {
    expect(followsAllowed("16_to_17", undefined)).toBe(true);
    expect(followsAllowed("18_plus", undefined)).toBe(true);
    expect(followsAllowed("13_to_15", undefined)).toBe(false);
    expect(followsAllowed("under_13", undefined)).toBe(false);
    expect(followsAllowed("18_plus", store("13_to_15"))).toBe(false);
    expect(followsAllowed("13_to_15", store("18_plus"))).toBe(false);
    expect(followsAllowed(undefined, store("under_13", "android_play_age_signals"))).toBe(false);
  });

  it("stays on without a known range, and for a store range that only says under 18", () => {
    // Apps before 1.3 cannot ask for a range.
    expect(followsAllowed(undefined, undefined)).toBe(true);
    expect(followsAllowed("16_to_17", store("under_18"))).toBe(true);
    // OneID is not a store reading of the account's age range.
    expect(followsAllowed(undefined, store("13_to_15", "oneid_age_check"))).toBe(true);
  });
});

describe("ageHoldChange", () => {
  const store = (age_band: string, source = "android_play_age_signals") =>
    ({ age_band, source }) as never;
  const australia = {
    source: "app_store" as const,
    minimum_band: "16_to_17" as const,
    region: "AU",
    checked_at_raw_ms: 1,
  };
  const declared = (band: "13_to_15" | "16_to_17" | "18_plus") => ({
    band,
    source: "pkspot_self_declaration" as const,
    declared_at_raw_ms: 1,
    version: 1 as const,
  });

  it("holds an account a store reports as under 13", () => {
    expect(ageHoldChange({}, store("under_13"))).toEqual({ action: "hold", reason: "platform_under_13" });
    expect(ageHoldChange({}, store("under_13", "ios_declared_age_range")))
      .toEqual({ action: "hold", reason: "platform_under_13" });
  });

  it("ignores other bands and OneID", () => {
    expect(ageHoldChange({}, store("13_to_15"))).toEqual({ action: "none" });
    expect(ageHoldChange({}, store("under_13", "oneid_age_check"))).toEqual({ action: "none" });
    expect(ageHoldChange({}, undefined)).toEqual({ action: "none" });
  });

  it("lifts a store hold once the store no longer says under 13", () => {
    const platformHold = { deletion_due_raw_ms: 1, deletion_reason: "platform_under_13" as const };
    expect(ageHoldChange(platformHold, store("13_to_15"))).toEqual({ action: "lift" });
    expect(ageHoldChange(platformHold, undefined)).toEqual({ action: "lift" });
    expect(ageHoldChange(platformHold, store("under_13"))).toEqual({ action: "none" });
  });

  it("changes nothing once the nightly job started deleting the account", () => {
    const deleting = { deletion_due_raw_ms: 1, deletion_started_raw_ms: 2 };
    expect(ageHoldChange({ ...deleting, deletion_reason: "platform_under_13" }, store("13_to_15")))
      .toEqual({ action: "none" });
    expect(
      ageHoldChange(
        { ...deleting, deletion_reason: "regional_minimum_age", age_declaration: declared("13_to_15") },
        undefined,
      ),
    ).toEqual({ action: "none" });
    expect(
      ageHoldChange(
        {
          ...deleting,
          deletion_reason: "regional_minimum_age",
          age_declaration: declared("13_to_15"),
          minimum_age_check: australia,
        },
        store("under_13"),
      ),
    ).toEqual({ action: "none" });
  });

  it("never lifts a declared hold, including older ones without a reason", () => {
    expect(
      ageHoldChange(
        { deletion_due_raw_ms: 1, deletion_reason: "declared_under_13" },
        store("18_plus"),
      ),
    ).toEqual({ action: "none" });
    expect(ageHoldChange({ deletion_due_raw_ms: 1 }, undefined)).toEqual({ action: "none" });
  });

  it("holds a range below the minimum account age where the person lives", () => {
    expect(ageHoldChange({ age_declaration: declared("13_to_15"), minimum_age_check: australia }, undefined))
      .toEqual({ action: "hold", reason: "regional_minimum_age" });
    expect(ageHoldChange({ age_declaration: declared("16_to_17"), minimum_age_check: australia }, undefined))
      .toEqual({ action: "none" });
    // The lower age wins: a store range of 13–15 counts against a declared 18+.
    expect(ageHoldChange({ age_declaration: declared("18_plus"), minimum_age_check: australia }, store("13_to_15")))
      .toEqual({ action: "hold", reason: "regional_minimum_age" });
    // No minimum where the person lives.
    expect(
      ageHoldChange(
        { age_declaration: declared("13_to_15"), minimum_age_check: { source: "app_store", checked_at_raw_ms: 1 } },
        undefined,
      ),
    ).toEqual({ action: "none" });
  });

  it("lifts a minimum-age hold once a check finds no minimum, and switches between reasons", () => {
    const regionalHold = {
      deletion_due_raw_ms: 1,
      deletion_reason: "regional_minimum_age" as const,
      age_declaration: declared("13_to_15"),
    };
    expect(ageHoldChange({ ...regionalHold, minimum_age_check: australia }, undefined)).toEqual({ action: "none" });
    expect(
      ageHoldChange(
        { ...regionalHold, minimum_age_check: { source: "app_store", checked_at_raw_ms: 2 } },
        undefined,
      ),
    ).toEqual({ action: "lift" });
    expect(ageHoldChange({ ...regionalHold, minimum_age_check: australia }, store("under_13")))
      .toEqual({ action: "switch", reason: "platform_under_13" });
    expect(
      ageHoldChange(
        { ...regionalHold, deletion_reason: "platform_under_13", minimum_age_check: australia },
        store("13_to_15"),
      ),
    ).toEqual({ action: "switch", reason: "regional_minimum_age" });
  });
});

describe("minimum account age", () => {
  const start = Date.UTC(2025, 11, 9, 13);
  const au = entry("AU", "self_declaration_allowed", {
    minimum_account_age: { age: 16, new_accounts_from_raw_ms: start },
  });
  const split = entry("FR", "self_declaration_allowed", {
    minimum_account_age: {
      age: 15,
      new_accounts_from_raw_ms: Date.UTC(2026, 8, 1),
      existing_accounts_from_raw_ms: Date.UTC(2027, 0, 1),
    },
  });

  it("names the lowest band that is old enough as a whole", () => {
    expect(minimumAccountAgeRule([au], { country: "AU" }, NOW, 0))
      .toEqual({ band: "16_to_17", region: "AU" });
    // A minimum of 15 also excludes 15-year-olds, who share the 13–15 band.
    expect(minimumAccountAgeRule([split], { country: "FR" }, Date.UTC(2027, 0, 2), 0))
      .toEqual({ band: "16_to_17", region: "FR" });
    expect(minimumAccountAgeRule([au], { country: "NZ" }, NOW, 0)).toBeUndefined();
    expect(minimumAccountAgeRule([au], { country: "AU" }, start - 1, start - 1)).toBeUndefined();
  });

  it("applies to new accounts first and to every account from the second date", () => {
    const between = Date.UTC(2026, 10, 1);
    expect(minimumAccountAgeRule([split], { country: "FR" }, between, Date.UTC(2026, 9, 1)))
      .toEqual({ band: "16_to_17", region: "FR" });
    expect(minimumAccountAgeRule([split], { country: "FR" }, between, Date.UTC(2026, 0, 1)))
      .toBeUndefined();
  });

  it("ignores the minimum when another entry overrides the region", () => {
    const state = entry("US-CA", "self_declaration_allowed");
    const us = entry("US", "self_declaration_allowed", {
      minimum_account_age: { age: 16, new_accounts_from_raw_ms: 0 },
    });
    expect(minimumAccountAgeRule([us, state], { country: "US", subdivision: "US-CA" }, NOW, 0))
      .toBeUndefined();
    expect(minimumAccountAgeRule([us, state], { country: "US", subdivision: "US-TX" }, NOW, 0))
      .toEqual({ band: "16_to_17", region: "US" });
  });

  it("checks the lower of the declared and the store band", () => {
    const policy = { source: "ios_declared_age_range", age_band: "13_to_15" } as never;
    expect(accountAgeBand("18_plus", policy)).toBe("13_to_15");
    expect(accountAgeBand("13_to_15", { source: "ios_declared_age_range", age_band: "18_plus" } as never))
      .toBe("13_to_15");
    expect(accountAgeBand(undefined, policy)).toBe("13_to_15");
    expect(accountAgeBand("16_to_17", { source: "oneid_age_check", age_band: "18_plus" } as never))
      .toBe("16_to_17");
    expect(
      belowMinimumAccountAge(
        {
          age_declaration: { band: "16_to_17", source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1 },
          minimum_age_check: { source: "ip", minimum_band: "16_to_17", region: "AU", checked_at_raw_ms: 1 },
        },
        policy,
      ),
    ).toBe(true);
  });

  it("lets the store country decide over the IP country, and keeps unchanged results", () => {
    const store = minimumAgeCheck(undefined, { store: { country: "CH" }, ip: { country: "AU" } }, [au], NOW, 0);
    expect(store).toEqual({ source: "app_store", checked_at_raw_ms: NOW });
    // A web visit from Australia does not override the app store country.
    expect(minimumAgeCheck(store, { ip: { country: "AU" } }, [au], NOW + 1, 0)).toBeUndefined();
    // A web-only account is checked by its IP country.
    expect(minimumAgeCheck(undefined, { ip: { country: "AU" } }, [au], NOW, 0)).toEqual({
      source: "ip",
      minimum_band: "16_to_17",
      region: "AU",
      checked_at_raw_ms: NOW,
    });
    // Moving to an Australian store account replaces an IP result.
    const ip = minimumAgeCheck(undefined, { ip: { country: "CH" } }, [au], NOW, 0);
    expect(minimumAgeCheck(ip, { store: { country: "AU" } }, [au], NOW + 1, 0)?.minimum_band).toBe("16_to_17");
    // The same result is not rewritten.
    expect(minimumAgeCheck(store, { store: { country: "CH" } }, [au], NOW + 1, 0)).toBeUndefined();
    expect(minimumAgeCheck(undefined, {}, [au], NOW, 0)).toBeUndefined();
  });
});

describe("holdCorrectionEvidence", () => {
  const now = Date.UTC(2027, 0, 5);
  const holdStart = Date.UTC(2027, 0, 1);
  const held = { deletion_due_raw_ms: Date.UTC(2027, 0, 31), deletion_reason: "declared_under_13" as const };
  const reading = (
    age_band: string,
    evidence_strength: string,
    overrides: Record<string, unknown> = {},
  ) =>
    ({
      source: "ios_declared_age_range",
      age_band,
      adult_eligibility: age_band === "18_plus" && evidence_strength !== "self_declared" ? "verified" : "not_verified",
      assurance: {
        status: "active",
        client_integrity: "apple_app_attest_request_bound",
        evidence_strength,
        approval_basis: "apple_declared_age_range",
        evaluated_at: new Date(now - 60_000),
        ...overrides,
      },
    }) as never;

  it("restores a parent-set or checked range of 13 or older", () => {
    expect(holdCorrectionEvidence(held, reading("13_to_15", "guardian_managed"), now, holdStart))
      .toEqual({ ok: true, band: "13_to_15" });
    expect(holdCorrectionEvidence(held, reading("16_to_17", "independently_checked"), now, holdStart))
      .toEqual({ ok: true, band: "16_to_17" });
    expect(holdCorrectionEvidence(held, reading("18_plus", "independently_checked"), now, holdStart))
      .toEqual({ ok: true, band: "18_plus" });
  });

  it("reads checked evidence from after a given time, with or without an age limit", () => {
    const checked = reading("18_plus", "independently_checked");
    // The reading is one minute old.
    expect(checkedAgeEvidence(checked, now - 120_000, now)).toEqual({ ok: true, band: "18_plus" });
    expect(checkedAgeEvidence(checked, now - 30_000, now)).toEqual({ ok: false, reason: "stale" });
    expect(checkedAgeEvidence(checked, 0, now + 365 * DAY)).toEqual({ ok: true, band: "18_plus" });
    expect(checkedAgeEvidence(checked, 0, now + 365 * DAY, DAY)).toEqual({ ok: false, reason: "stale" });
    expect(checkedAgeEvidence(reading("16_to_17", "guardian_managed"), 0, now))
      .toEqual({ ok: true, band: "16_to_17" });
    expect(checkedAgeEvidence(reading("18_plus", "self_declared"), 0, now))
      .toEqual({ ok: false, reason: "not_confirmed" });
    expect(checkedAgeEvidence(undefined, 0, now)).toEqual({ ok: false, reason: "no_evidence" });
    expect(checkedAgeEvidence(
      reading("18_plus", "independently_checked", { client_integrity: "unverified_client" }), 0, now,
    )).toEqual({ ok: false, reason: "no_evidence" });
  });

  it("never accepts a self-declared store range, which may be a parent's account", () => {
    expect(holdCorrectionEvidence(held, reading("18_plus", "self_declared"), now, holdStart))
      .toEqual({ ok: false, reason: "not_confirmed" });
    expect(holdCorrectionEvidence(held, reading("16_to_17", "self_declared"), now, holdStart))
      .toEqual({ ok: false, reason: "not_confirmed" });
    expect(holdCorrectionEvidence(held, reading("under_13", "guardian_managed"), now, holdStart))
      .toEqual({ ok: false, reason: "not_confirmed" });
  });

  it("needs a fresh reading bound to this request, taken after the hold started", () => {
    expect(
      holdCorrectionEvidence(
        held,
        reading("16_to_17", "guardian_managed", { evaluated_at: new Date(now - HOLD_CORRECTION_FRESH_MS - 1) }),
        now,
        holdStart,
      ),
    ).toEqual({ ok: false, reason: "stale" });
    expect(
      holdCorrectionEvidence(
        held,
        reading("16_to_17", "guardian_managed", { evaluated_at: new Date(holdStart - 1) }),
        holdStart + 60_000,
        holdStart,
      ),
    ).toEqual({ ok: false, reason: "stale" });
    expect(
      holdCorrectionEvidence(
        held,
        reading("16_to_17", "guardian_managed", { client_integrity: "firebase_app_check" }),
        now,
        holdStart,
      ),
    ).toEqual({ ok: false, reason: "no_evidence" });
    expect(holdCorrectionEvidence(held, undefined, now, holdStart))
      .toEqual({ ok: false, reason: "no_evidence" });
  });

  it("undoes a minimum-age hold only with checked evidence that is old enough", () => {
    const regional = {
      deletion_due_raw_ms: Date.UTC(2027, 0, 31),
      deletion_reason: "regional_minimum_age" as const,
      minimum_age_check: {
        source: "app_store" as const,
        minimum_band: "16_to_17" as const,
        region: "AU",
        checked_at_raw_ms: holdStart,
      },
    };
    expect(holdCorrectionEvidence(regional, reading("16_to_17", "guardian_managed"), now, holdStart))
      .toEqual({ ok: true, band: "16_to_17" });
    expect(holdCorrectionEvidence(regional, reading("13_to_15", "guardian_managed"), now, holdStart))
      .toEqual({ ok: false, reason: "not_confirmed" });
    expect(holdCorrectionEvidence(regional, reading("18_plus", "independently_checked"), now, holdStart))
      .toEqual({ ok: true, band: "18_plus" });
  });

  it("only applies to a declared hold that has not run out", () => {
    const good = reading("16_to_17", "guardian_managed");
    expect(holdCorrectionEvidence({}, good, now, holdStart)).toEqual({ ok: false, reason: "not_held" });
    expect(
      holdCorrectionEvidence({ ...held, deletion_reason: "platform_under_13" }, good, now, holdStart),
    ).toEqual({ ok: false, reason: "not_held" });
    expect(holdCorrectionEvidence(held, good, held.deletion_due_raw_ms, holdStart))
      .toEqual({ ok: false, reason: "expired" });
    // The nightly job started deleting the account: too late as well.
    expect(holdCorrectionEvidence({ ...held, deletion_started_raw_ms: now }, good, now, holdStart))
      .toEqual({ ok: false, reason: "expired" });
  });
});
