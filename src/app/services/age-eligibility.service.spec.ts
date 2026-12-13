import { PLATFORM_ID, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BehaviorSubject, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserAgeSchema, UserSchema } from "../../db/schemas/UserSchema";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { AnalyticsService } from "./analytics.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { FirestoreAdapterService } from "./firebase/firestore-adapter.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";
import { PlatformService } from "./platform.service";

const declaredAdult: UserAgeSchema = {
  age_declaration: {
    band: "18_plus",
    source: "pkspot_self_declaration",
    declared_at_raw_ms: 1,
    version: 1,
  },
};

describe("AgeEligibilityService", () => {
  let call: ReturnType<typeof vi.fn>;
  let collect: ReturnType<typeof vi.fn>;
  let ipToken: ReturnType<typeof vi.fn>;
  let persistent: ReturnType<typeof signal<boolean>>;
  let setPersistentAnalytics: ReturnType<typeof vi.fn>;
  let user: { uid?: string; data?: { data: UserSchema } };
  let authState$: BehaviorSubject<typeof user | null>;
  let ageRecord$: BehaviorSubject<UserAgeSchema | null>;
  let documentSnapshots: ReturnType<typeof vi.fn>;

  const signIn = (data: UserSchema, record: UserAgeSchema | null = null) => {
    ageRecord$.next(record);
    user.uid = "u1";
    user.data = { data };
    authState$.next(user);
  };

  beforeEach(() => {
    call = vi.fn();
    collect = vi.fn(async () => ({ context: "native", ipToken: "t" }));
    ipToken = vi.fn(async () => "fresh");
    persistent = signal(false);
    setPersistentAnalytics = vi.fn((value: boolean) => persistent.set(value));
    user = {};
    authState$ = new BehaviorSubject<typeof user | null>(null);
    ageRecord$ = new BehaviorSubject<UserAgeSchema | null>(null);
    documentSnapshots = vi.fn(() => ageRecord$);
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: "browser" },
        { provide: FunctionsAdapterService, useValue: { callAuthenticatedAppChecked: call } },
        { provide: FirestoreAdapterService, useValue: { documentSnapshots } },
        { provide: AuthenticationService, useValue: { user, authState$ } },
        { provide: AgeRegionSignalsService, useValue: { collect, ipToken } },
        { provide: PlatformService, useValue: { isNative: () => false } },
        {
          provide: AnalyticsService,
          useValue: { persistentAnalytics: persistent, setPersistentAnalytics },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it("sends no location evidence while the server switch is off", async () => {
    signIn({ adult_features: true }, declaredAdult);
    call.mockResolvedValue({ self_declaration_enabled: false });
    const service = TestBed.inject(AgeEligibilityService);

    await service.refresh();

    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("refreshAgeEligibility", {});
    expect(collect).not.toHaveBeenCalled();
  });

  it("asks about the switch before collecting on every refresh", async () => {
    signIn({ adult_features: true }, declaredAdult);
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();

    await service.refresh();
    expect(call).toHaveBeenLastCalledWith("refreshAgeEligibility", { context: "native", ipToken: "t" });
    expect(service.hasAdultFeatures()).toBe(true);
    expect(service.gate()).toBe("available");
    await expect(service.actionEvidence()).resolves.toEqual({ ipToken: "fresh" });

    // Switched off again: the next refresh stops at the probe.
    call.mockReset();
    collect.mockClear();
    call.mockResolvedValue({ self_declaration_enabled: false });
    await service.refresh();
    expect(call).toHaveBeenCalledTimes(1);
    expect(collect).not.toHaveBeenCalled();
  });

  it("collects region evidence for a range from 13 to 17 while a region has a minimum account age, also while the switch is off", async () => {
    // The minimum account age where the person lives does not depend on
    // the 18+ release switch.
    signIn({}, {
      age_declaration: { ...declaredAdult.age_declaration!, band: "13_to_15" },
    });
    call.mockResolvedValue({
      self_declaration_enabled: false,
      minimum_account_age_rules: true,
    });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(call).toHaveBeenCalledTimes(2);
    expect(collect).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenLastCalledWith("refreshAgeEligibility", { context: "native", ipToken: "t" });
  });

  it.each(["13_to_15", "16_to_17"] as const)(
    "collects no region evidence for %s while no region has a minimum account age",
    async (band) => {
      signIn({}, {
        age_declaration: { ...declaredAdult.age_declaration!, band },
        // An earlier check that found no rule.
        minimum_age_check: { source: "app_store", checked_at_raw_ms: 1 },
      });
      call.mockResolvedValue({
        self_declaration_enabled: true,
        minimum_account_age_rules: false,
      });
      const service = TestBed.inject(AgeEligibilityService);
      TestBed.tick();
      await service.refresh();
      expect(call).toHaveBeenCalledTimes(1);
      expect(collect).not.toHaveBeenCalled();
    },
  );

  it("still checks an account held under a rule that no longer exists, so the hold can end", async () => {
    signIn({}, {
      age_declaration: { ...declaredAdult.age_declaration!, band: "13_to_15" },
      minimum_age_check: { source: "app_store", minimum_band: "16_to_17", region: "AU", checked_at_raw_ms: 1 },
    });
    call.mockResolvedValue({ self_declaration_enabled: false });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(collect).toHaveBeenCalledTimes(1);
  });

  it("does not look up where a person is while no region has a minimum account age", async () => {
    const residenceRegion = vi.fn(async () => ({ country: "AU" }));
    const getCollection = vi.fn(async () => [
      { code: "GB", status: "verification_required" },
    ]);
    TestBed.overrideProvider(AgeRegionSignalsService, {
      useValue: { collect, ipToken, residenceRegion },
    });
    TestBed.overrideProvider(FirestoreAdapterService, {
      useValue: { documentSnapshots, getCollection },
    });
    const service = TestBed.inject(AgeEligibilityService);

    await expect(service.minimumAccountAgeHere()).resolves.toBeUndefined();
    expect(residenceRegion).not.toHaveBeenCalled();

    getCollection.mockResolvedValue([
      {
        code: "AU",
        status: "verification_required",
        minimum_account_age: { age: 16, new_accounts_from_raw_ms: 1 },
      } as never,
    ]);
    await expect(service.minimumAccountAgeHere()).resolves.toEqual({
      band: "16_to_17",
      region: "AU",
      age: 16,
    });
    expect(residenceRegion).toHaveBeenCalledTimes(1);
  });

  it("collects no region evidence without a range or for under 13", async () => {
    signIn({}, {
      age_declaration: { ...declaredAdult.age_declaration!, band: "under_13" },
    });
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(call).toHaveBeenCalledTimes(1);
    expect(collect).not.toHaveBeenCalled();
  });

  it("says whether the chosen range or the store's range turned following off", () => {
    const band = (value: "13_to_15" | "16_to_17") => ({
      age_declaration: { ...declaredAdult.age_declaration!, band: value },
    });
    signIn({}, band("16_to_17"));
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    expect(service.followsAllowed()).toBe(true);
    expect(service.followsOff()).toBeUndefined();

    ageRecord$.next(band("13_to_15"));
    TestBed.tick();
    expect(service.followsOff()).toBe("declared");
  });

  it("names the store as the reason when it reports under 16 for an older chosen range", () => {
    signIn(
      {
        age_policy: {
          age_band: "13_to_15",
          source: "ios_declared_age_range",
        } as UserSchema["age_policy"],
      },
      declaredAdult,
    );
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    expect(service.followsOff()).toBe("store");
  });

  it("names the minimum account age the server stored, without asking again", async () => {
    signIn({}, {
      age_declaration: { ...declaredAdult.age_declaration!, band: "16_to_17" },
      minimum_age_check: { source: "app_store", minimum_band: "16_to_17", region: "AU", checked_at_raw_ms: 1 },
    });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh().catch(() => undefined);
    await expect(service.minimumAccountAgeHere()).resolves.toEqual({
      band: "16_to_17",
      region: "AU",
      age: 16,
    });
  });

  it("reads the range and decision from the owner-only record", async () => {
    signIn({}, {
      ...declaredAdult,
      age_eligibility: {
        adult_features: "not_allowed",
        basis: "none",
        reason: "region_requires_verification",
        self_declaration_established: false,
        signals: { ip: "restricted", platform_requirement: false },
        policy_version: 1,
        evaluated_at_raw_ms: 1,
      },
    });
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(documentSnapshots).toHaveBeenCalledWith("user_age/u1");
    expect(service.declaration()?.band).toBe("18_plus");
    expect(service.gate()).toBe("region");
  });

  const decided = (
    adult_features: "paused" | "suspended",
    reason: "region_requires_verification" | "residence_requires_verification",
  ): UserAgeSchema => ({
    ...declaredAdult,
    age_eligibility: {
      adult_features,
      basis: "self_declared",
      reason,
      self_declaration_established: true,
      signals: { ip: "restricted", platform_requirement: false },
      policy_version: 1,
      evaluated_at_raw_ms: 1,
    },
  });

  it("explains a residence lock by the store country", async () => {
    signIn({}, decided("suspended", "residence_requires_verification"));
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(service.hasAdultFeatures()).toBe(false);
    expect(service.adultActionsPaused()).toBe(false);
    expect(service.gate()).toBe("residence");
  });

  it("explains a platform age-law lock like a store-country lock", async () => {
    const record = decided("suspended", "residence_requires_verification");
    record.age_eligibility!.reason = "platform_requirement";
    signIn({}, record);
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(service.gate()).toBe("residence");
  });

  it("keeps the advance notice date on this device only", async () => {
    const from = Date.now() + 30 * 24 * 60 * 60 * 1000;
    localStorage.removeItem("pkspot.ageUpcomingVerification.u1");
    signIn({ adult_features: true }, declaredAdult);
    call.mockResolvedValue({
      self_declaration_enabled: true,
      upcoming_verification: { from_raw_ms: from },
    });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(service.upcomingVerificationMs()).toBe(from);
    expect(localStorage.getItem("pkspot.ageUpcomingVerification.u1")).toBe(
      String(from),
    );

    // A refresh that did not check the store country keeps it.
    call.mockResolvedValue({ self_declaration_enabled: true });
    await service.refresh();
    expect(service.upcomingVerificationMs()).toBe(from);

    // A checked store with nothing coming clears it.
    call.mockResolvedValue({
      self_declaration_enabled: true,
      upcoming_verification: null,
    });
    await service.refresh();
    expect(service.upcomingVerificationMs()).toBeUndefined();
    expect(localStorage.getItem("pkspot.ageUpcomingVerification.u1")).toBeNull();
  });

  it("shows no advance notice without 18+ features", async () => {
    signIn({}, declaredAdult);
    call.mockResolvedValue({
      self_declaration_enabled: true,
      upcoming_verification: { from_raw_ms: Date.now() + 1000 * 60 * 60 },
    });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    expect(service.upcomingVerificationMs()).toBeUndefined();
    localStorage.removeItem("pkspot.ageUpcomingVerification.u1");
  });

  it("keeps 18+ features but pauses new 18+ actions while travelling", async () => {
    signIn({ adult_features: true }, decided("paused", "region_requires_verification"));
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    expect(service.hasAdultFeatures()).toBe(true);
    expect(service.adultActionsPaused()).toBe(true);
    expect(service.gate()).toBe("paused");
  });

  it("waits for the first age snapshot before skipping the evidence", async () => {
    const snapshot = new Subject<UserAgeSchema | null>();
    documentSnapshots.mockReturnValue(snapshot);
    signIn({});
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();

    const refreshed = service.refresh();
    await vi.waitFor(() => expect(call).toHaveBeenCalledTimes(1));
    expect(collect).not.toHaveBeenCalled();
    snapshot.next(declaredAdult);
    await refreshed;
    expect(collect).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenLastCalledWith("refreshAgeEligibility", { context: "native", ipToken: "t" });
  });

  it("collects evidence for a range saved during the sign-in refresh", async () => {
    signIn({}, null);
    call.mockImplementation(async (name: string) =>
      name === "setAgeDeclaration"
        ? {
            ok: true,
            change: "initial",
            declaration: { band: "18_plus", declared_at_raw_ms: 2 },
            self_declaration_enabled: true,
          }
        : { self_declaration_enabled: true },
    );
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();

    // The sign-in refresh reads no range; the saved one is not in the
    // record snapshot yet.
    const signInRefresh = service.refresh();
    await service.declare("18_plus");
    await signInRefresh;
    await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(1));
    expect(call).toHaveBeenLastCalledWith("refreshAgeEligibility", { context: "native", ipToken: "t" });
  });

  it("refreshes once per sign-in, not on every profile update", () => {
    call.mockResolvedValue({ self_declaration_enabled: false });
    const service = TestBed.inject(AgeEligibilityService);
    signIn({});
    service.refreshOnSignIn();
    authState$.next(user);
    service.refreshOnSignIn();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("withdraws the device analytics opt-in when the range is missing", () => {
    persistent.set(true);
    TestBed.inject(AgeEligibilityService);
    signIn({}, null);
    TestBed.tick();
    expect(setPersistentAnalytics).toHaveBeenCalledWith(false);
  });

  it("keeps the opt-in for a declared 16 or older", () => {
    persistent.set(true);
    TestBed.inject(AgeEligibilityService);
    signIn({}, declaredAdult);
    TestBed.tick();
    expect(setPersistentAnalytics).not.toHaveBeenCalled();
  });

  it("withdraws the device analytics opt-in whenever the stored range is 13 to 15", () => {
    persistent.set(true);
    const service = TestBed.inject(AgeEligibilityService);
    signIn({}, {
      age_declaration: {
        band: "13_to_15",
        source: "pkspot_self_declaration",
        declared_at_raw_ms: 1,
        version: 1,
      },
    });
    TestBed.tick();
    expect(service.consentFeaturesAllowed()).toBe(false);
    expect(setPersistentAnalytics).toHaveBeenCalledWith(false);
  });

  it("assumes the lower range when Apple reports one below the chosen range", () => {
    persistent.set(true);
    const service = TestBed.inject(AgeEligibilityService);
    signIn(
      { age_policy: { source: "ios_declared_age_range", age_band: "13_to_15", participation_state: "allowed" } },
      {
        age_declaration: {
          band: "18_plus",
          source: "pkspot_self_declaration",
          declared_at_raw_ms: 1,
          version: 1,
        },
      },
    );
    TestBed.tick();
    expect(service.storeBand()).toBe("13_to_15");
    expect(service.effectiveBand()).toBe("13_to_15");
    expect(service.storeSource()).toBe("apple");
    // Local Legend and the analytics opt-in follow the lower range.
    expect(service.consentFeaturesAllowed()).toBe(false);
    expect(setPersistentAnalytics).toHaveBeenCalledWith(false);
  });

  it("names the store that reported a withdrawn parent approval, only while it stands", () => {
    const service = TestBed.inject(AgeEligibilityService);
    const policy = (
      participation_state: "needs_parental_consent" | "allowed",
      platform?: "ios" | "android",
      legend = false,
    ) => ({
      age_policy: {
        source: platform === "android" ? "android_play_age_signals" : "ios_declared_age_range",
        age_band: "16_to_17",
        participation_state,
        ...(platform ? { consent_revocation: { platform, ...(legend ? { local_legend_left: true } : {}) } } : {}),
      } as UserSchema["age_policy"],
    });
    // An update that still waits for its first approval is not a withdrawal.
    signIn(policy("needs_parental_consent"), declaredAdult);
    TestBed.tick();
    expect(service.waitsForParent()).toBe(true);
    expect(service.parentWithdrew()).toBeUndefined();

    signIn(policy("needs_parental_consent", "ios"), declaredAdult);
    TestBed.tick();
    expect(service.parentWithdrew()).toBe("apple");
    expect(service.parentWithdrewLocalLegend()).toBe(false);

    signIn(policy("needs_parental_consent", "ios", true), declaredAdult);
    TestBed.tick();
    expect(service.parentWithdrewLocalLegend()).toBe(true);

    signIn(policy("needs_parental_consent", "android"), declaredAdult);
    TestBed.tick();
    expect(service.parentWithdrew()).toBe("google");

    // A leftover marker next to an allowed state shows nothing.
    signIn(policy("allowed", "ios", true), declaredAdult);
    TestBed.tick();
    expect(service.parentWithdrew()).toBeUndefined();
    expect(service.parentWithdrewLocalLegend()).toBe(false);
  });

  it("keeps the chosen range when the store range is higher", () => {
    const service = TestBed.inject(AgeEligibilityService);
    signIn(
      { age_policy: { source: "android_play_age_signals", age_band: "18_plus", participation_state: "allowed" } },
      {
        age_declaration: {
          band: "16_to_17",
          source: "pkspot_self_declaration",
          declared_at_raw_ms: 1,
          version: 1,
        },
      },
    );
    TestBed.tick();
    expect(service.effectiveBand()).toBe("16_to_17");
    expect(service.storeSource()).toBe("google");
    expect(service.consentFeaturesAllowed()).toBe(true);
  });

  it("moving down to 18+ needs no new evidence; a cooldown passes through", async () => {
    signIn({});
    call.mockResolvedValueOnce({
      ok: true,
      change: "down",
      declaration: { band: "18_plus", declared_at_raw_ms: 2 },
      self_declaration_enabled: true,
    });
    const service = TestBed.inject(AgeEligibilityService);
    const result = await service.declare("18_plus");
    expect(result.ok).toBe(true);
    expect(call).toHaveBeenCalledWith("setAgeDeclaration", { band: "18_plus", confirmed: true });
    expect(call).toHaveBeenCalledTimes(1);

    call.mockResolvedValueOnce({ ok: false, reason: "cooldown", retry_at_ms: 99 });
    await expect(service.declare("18_plus")).resolves.toEqual({
      ok: false,
      reason: "cooldown",
      retry_at_ms: 99,
    });
  });

  it("sends no extra evidence for verified adults", async () => {
    signIn({
      age_policy: {
        adult_eligibility: "verified",
        age_band: "18_plus",
        assurance: {
          status: "active",
          client_integrity: "play_integrity_request_bound",
          approval_basis: "google_play:platform_age_signal:verified:request_bound:v1",
        },
      },
    });
    call.mockResolvedValue({ self_declaration_enabled: true });
    const service = TestBed.inject(AgeEligibilityService);
    TestBed.tick();
    await service.refresh();
    await expect(service.actionEvidence()).resolves.toEqual({});
    expect(ipToken).not.toHaveBeenCalled();
  });
});
