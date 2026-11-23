import { PLATFORM_ID, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserSchema } from "../../db/schemas/UserSchema";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { AnalyticsService } from "./analytics.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";

const allowed = {
  adult_features: "allowed",
  basis: "self_declared",
  reason: "self_declared_adult",
  self_declaration_established: true,
  signals: { ip: "clear", store: "clear", platform_requirement: false },
  policy_version: 1,
  evaluated_at_raw_ms: 1,
} as const;

describe("AgeEligibilityService", () => {
  let call: ReturnType<typeof vi.fn>;
  let collect: ReturnType<typeof vi.fn>;
  let ipToken: ReturnType<typeof vi.fn>;
  let persistent: ReturnType<typeof signal<boolean>>;
  let setPersistentAnalytics: ReturnType<typeof vi.fn>;
  let user: { uid?: string; data?: { data: UserSchema } };
  let authState$: BehaviorSubject<typeof user | null>;

  const signIn = (data: UserSchema) => {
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
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: "browser" },
        { provide: FunctionsAdapterService, useValue: { callAuthenticatedAppChecked: call } },
        { provide: AuthenticationService, useValue: { user, authState$ } },
        { provide: AgeRegionSignalsService, useValue: { collect, ipToken } },
        {
          provide: AnalyticsService,
          useValue: { persistentAnalytics: persistent, setPersistentAnalytics },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it("sends no location evidence while the server switch is off", async () => {
    signIn({ age_declaration: { band: "18_plus", source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1 } });
    call.mockResolvedValue({ self_declaration_enabled: false, eligibility: allowed });
    const service = TestBed.inject(AgeEligibilityService);

    await service.refresh();

    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith("refreshAgeEligibility", {});
    expect(collect).not.toHaveBeenCalled();
    expect(service.hasAdultFeatures()).toBe(false);
    expect(service.gate()).toBe("unavailable");
  });

  it("collects evidence once the switch is on and unlocks a self-declared adult", async () => {
    signIn({ age_declaration: { band: "18_plus", source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1 } });
    call.mockResolvedValue({ self_declaration_enabled: true, eligibility: allowed });
    const service = TestBed.inject(AgeEligibilityService);

    await service.refresh();

    expect(call).toHaveBeenLastCalledWith("refreshAgeEligibility", { context: "native", ipToken: "t" });
    expect(service.hasAdultFeatures()).toBe(true);
    expect(service.gate()).toBe("available");
    await expect(service.actionEvidence()).resolves.toEqual({ ipToken: "fresh" });

    call.mockClear();
    await service.refresh();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("skips an automatic refresh shortly after the last one", async () => {
    signIn({});
    call.mockResolvedValue({ self_declaration_enabled: false, eligibility: allowed });
    const service = TestBed.inject(AgeEligibilityService);
    await service.refreshIfStale();
    await service.refreshIfStale();
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("explains a suspended or minor decision", async () => {
    signIn({ age_declaration: { band: "18_plus", source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1 } });
    call.mockResolvedValue({
      self_declaration_enabled: true,
      eligibility: { ...allowed, adult_features: "suspended", reason: "region_requires_verification" },
    });
    const service = TestBed.inject(AgeEligibilityService);
    await service.refresh();
    expect(service.gate()).toBe("region");
  });

  it("withdraws the device analytics opt-in for a declared 13 to 15", async () => {
    signIn({});
    persistent.set(true);
    call.mockImplementation(async (name: string) =>
      name === "setAgeDeclaration"
        ? {
            ok: true,
            change: "down",
            declaration: { band: "13_to_15", declared_at_raw_ms: 2 },
            self_declaration_enabled: true,
            eligibility: { ...allowed, adult_features: "not_allowed", basis: "none", reason: "minor" },
          }
        : { self_declaration_enabled: true, eligibility: allowed },
    );
    const service = TestBed.inject(AgeEligibilityService);

    const result = await service.declare("13_to_15");

    expect(result.ok).toBe(true);
    expect(call).toHaveBeenCalledWith("setAgeDeclaration", { band: "13_to_15", confirmed: true });
    expect(setPersistentAnalytics).toHaveBeenCalledWith(false);
    // Moving down needs no new evidence.
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("passes a cooldown answer through without changing state", async () => {
    signIn({});
    call.mockResolvedValue({ ok: false, reason: "cooldown", retry_at_ms: 99 });
    const service = TestBed.inject(AgeEligibilityService);
    await expect(service.declare("18_plus")).resolves.toEqual({
      ok: false,
      reason: "cooldown",
      retry_at_ms: 99,
    });
    expect(service.selfDeclarationEnabled()).toBe(false);
  });

  it("sends no extra evidence for verified adults", async () => {
    signIn({
      age_policy: {
        adult_eligibility: "verified",
        age_range: { lower: 18 },
        assurance: {
          status: "active",
          client_integrity: "play_integrity_request_bound",
          approval_basis: "google_play:platform_age_signal:verified:request_bound:v1",
        },
      },
    });
    call.mockResolvedValue({ self_declaration_enabled: true, eligibility: { ...allowed, basis: "verified" } });
    const service = TestBed.inject(AgeEligibilityService);
    await service.refresh();
    await expect(service.actionEvidence()).resolves.toEqual({});
    expect(ipToken).not.toHaveBeenCalled();
  });
});
