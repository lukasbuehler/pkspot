import { environment } from "../../environments/environment.default";
import { ONEID_APPROVAL_BASIS } from "../../db/utils/external-age-policy";
import { PLATFORM_ID, LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { Capacitor } from "@capacitor/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthenticationService } from "./firebase/authentication.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";
import { AgeAssuranceService } from "./age-assurance.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import type { PlatformAgeSignal } from "./age-policy";

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

const nativeState = vi.hoisted(() => ({
  isNative: true,
  platform: "android" as "android" | "ios" | "web",
  ageSignal: {
    platform: "android" as const,
    source: "android_play_age_signals" as const,
    available: true,
    ageLower: 13,
    ageUpper: 17,
    response: "shared" as const,
  } as PlatformAgeSignal,
  getAgeSignal: vi.fn(),
  getBoundAgeSignal: vi.fn(),
  getAppleAttestKey: vi.fn(),
  getBoundAppleAgeSignal: vi.fn(),
  openPlayStoreListing: vi.fn(),
  requestSignificantChangeApproval: vi.fn(),
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => nativeState.isNative),
    getPlatform: vi.fn(() => nativeState.platform),
  },
  registerPlugin: vi.fn(() => ({
    getAgeSignal: nativeState.getAgeSignal,
    getAppleAttestKey: nativeState.getAppleAttestKey,
    getBoundAppleAgeSignal: nativeState.getBoundAppleAgeSignal,
    getBoundAgeSignal: nativeState.getBoundAgeSignal,
    openPlayStoreListing: nativeState.openPlayStoreListing,
    requestSignificantChangeApproval: nativeState.requestSignificantChangeApproval,
  })),
}));

describe("AgeAssuranceService", () => {
  let functionsAdapter: {
    callAuthenticatedAppChecked: ReturnType<typeof vi.fn>;
  };
  let authUser: { uid: string | null; data?: { data: { age_policy: { source: string } } } };
  const regionSignals = { googleAgeSharingRequired: vi.fn(async () => true) };

  const originalProviders = { ...environment.features.ageVerification };
  afterEach(() => Object.assign(environment.features.ageVerification, originalProviders));

  beforeEach(() => {
    Object.assign(environment.features.ageVerification, { google_play: true, apple: true, oneid: true });
    vi.clearAllMocks();
    nativeState.isNative = true;
    nativeState.platform = "android";
    nativeState.ageSignal = {
      platform: "android",
      source: "android_play_age_signals",
      available: true,
      ageLower: 13,
      ageUpper: 17,
      response: "shared",
    };
    nativeState.getAgeSignal.mockResolvedValue(nativeState.ageSignal);
    nativeState.getBoundAgeSignal.mockResolvedValue({
      signal: nativeState.ageSignal,
      integrityToken: "integrity-token",
    });
    nativeState.getAppleAttestKey.mockResolvedValue({ keyId: "apple-key" });
    nativeState.getBoundAppleAgeSignal.mockImplementation(async () => ({
      signal: await nativeState.getAgeSignal(), keyId: "apple-key", payload: "bound-payload", proof: "proof",
    }));
    nativeState.openPlayStoreListing.mockResolvedValue(undefined);
    functionsAdapter = {
      callAuthenticatedAppChecked: vi
        .fn()
        .mockImplementation((name: string) =>
          (name === "beginAgeAssuranceV3" || name === "beginAppleAgeAssurance")
            ? Promise.resolve({
                challenge_id: "challenge-1",
                challenge_nonce: "nonce-1",
                platform: "android",
              })
            : Promise.resolve({
                ok: true,
                participation_state: "allowed",
                adult_eligibility: "not_verified",
                confidence: "corroborated",
              }),
        ),
    };
    authUser = { uid: "user-1" };
    regionSignals.googleAgeSharingRequired.mockResolvedValue(true);

    TestBed.configureTestingModule({
      providers: [
        AgeAssuranceService,
        {
          provide: AuthenticationService,
          useValue: {
            user: authUser,
          },
        },
        { provide: FunctionsAdapterService, useValue: functionsAdapter },
        { provide: PLATFORM_ID, useValue: "browser" },
        { provide: AgeRegionSignalsService, useValue: regionSignals },
      ],
    });
  });

  it("blocks disabled OneID even when invoked directly", async () => {
    environment.features.ageVerification.oneid = false;
    const service = TestBed.inject(AgeAssuranceService);
    expect(await service.externalVerificationAvailability()).toEqual({ providers: [] });
    expect(await service.externalVerificationStatus()).toBe("idle");
    await expect(service.beginOneIdAgeVerification()).rejects.toThrow("disabled");
    await service.openOneIdBrowser("https://example.com");
    expect(functionsAdapter.callAuthenticatedAppChecked).not.toHaveBeenCalled();
  });

  it.each(["android", "ios"] as const)("blocks disabled %s native verification", async (platform) => {
    nativeState.platform = platform;
    environment.features.ageVerification[platform === "android" ? "google_play" : "apple"] = false;
    const service = TestBed.inject(AgeAssuranceService);
    await service.syncNativeAgePolicyForCurrentUser();
    await service.recheckNativeAgePolicyForCurrentUser();
    expect(functionsAdapter.callAuthenticatedAppChecked).not.toHaveBeenCalled();
    expect(nativeState.getAppleAttestKey).not.toHaveBeenCalled();
    expect(nativeState.getBoundAgeSignal).not.toHaveBeenCalled();
    expect(nativeState.getAgeSignal).not.toHaveBeenCalled();
  });

  it("accepts only the reviewed OneID policy in the client", () => {
    const policy = {
      source: "oneid_age_check", adult_eligibility: "verified", age_range: {lower: 18},
      assurance: {status: "active", client_integrity: "server_to_server_oidc",
        approval_basis: ONEID_APPROVAL_BASIS,
        method: {provider: "oneid", category: "external_verification", provider_method: "age_check"}},
    };
    Object.assign(authUser, {data: {data: {age_policy: policy}}});
    const service = TestBed.inject(AgeAssuranceService);
    expect(service.hasVerifiedAdultEligibility()).toBe(true);
    policy.assurance.approval_basis = "oneid:financial_attribute:age_check:server_to_server_oidc:v1";
    expect(service.hasVerifiedAdultEligibility()).toBe(false);
    policy.assurance.approval_basis = ONEID_APPROVAL_BASIS;
    policy.assurance.method.provider_method = "unapproved";
    expect(service.hasVerifiedAdultEligibility()).toBe(false);
  });

  it("sends the current UI locale with the verification attempt", async () => {
    TestBed.overrideProvider(LOCALE_ID, {useValue: "de"});
    functionsAdapter.callAuthenticatedAppChecked.mockResolvedValue({});
    await TestBed.inject(AgeAssuranceService).beginOneIdAgeVerification();
    expect(functionsAdapter.callAuthenticatedAppChecked).toHaveBeenCalledWith(
      "beginExternalAgeVerification", {provider: "oneid", locale: "de"});
  });

  it("times out a lost external response without retrying the start", async () => {
    vi.useFakeTimers();
    try {
      functionsAdapter.callAuthenticatedAppChecked.mockReturnValue(new Promise(() => {}));
      const pending = TestBed.inject(AgeAssuranceService).beginOneIdAgeVerification();
      const rejected = expect(pending).rejects.toMatchObject({code: "deadline-exceeded"});
      await vi.advanceTimersByTimeAsync(20_000);
      await rejected;
      expect(functionsAdapter.callAuthenticatedAppChecked).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("syncs native age policy through the Functions adapter", async () => {
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    expect(Capacitor.isNativePlatform).toHaveBeenCalled();
    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledWith({
      uid: "user-1",
      challengeId: "challenge-1",
      challengeNonce: "nonce-1",
    });
    expect(functionsAdapter.callAuthenticatedAppChecked).toHaveBeenNthCalledWith(
      2,
      "updateAgePolicyV3",
      expect.objectContaining({
        challenge_id: "challenge-1",
        challenge_nonce: "nonce-1",
        integrity_token: "integrity-token",
        signal: expect.objectContaining({
          platform: "android",
          source: "android_play_age_signals",
          available: true,
          ageLower: 13,
          ageUpper: 17,
          response: "shared",
        }),
      }),
    );
    expect(service.checkState().status).toBe("not_verified");
  });

  it("keeps automatic sync one-shot but allows a manual recheck", async () => {
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();
    await service.syncNativeAgePolicyForCurrentUser();
    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledTimes(1);

    await service.recheckNativeAgePolicyForCurrentUser();
    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledTimes(2);
  });

  it("never asks Google on its own when its sheet could appear", async () => {
    regionSignals.googleAgeSharingRequired.mockResolvedValue(false);
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();
    expect(nativeState.getBoundAgeSignal).not.toHaveBeenCalled();

    // A tap (the age question, Check again) still asks.
    await service.recheckNativeAgePolicyForCurrentUser();
    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledTimes(1);
  });

  it("rechecks on its own once the account shared a Play age range", async () => {
    regionSignals.googleAgeSharingRequired.mockResolvedValue(false);
    authUser.data = { data: { age_policy: { source: "android_play_age_signals" } } };
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();
    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledTimes(1);
  });

  it("syncs again when the same user signs back in", async () => {
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();
    authUser.uid = null;
    await service.syncNativeAgePolicyForCurrentUser();
    authUser.uid = "user-1";
    await service.syncNativeAgePolicyForCurrentUser();

    expect(nativeState.getBoundAgeSignal).toHaveBeenCalledTimes(2);
    expect(service.checkState()).toMatchObject({ uid: "user-1" });
  });

  it("asks Apple about the significant change on iPhone only", async () => {
    nativeState.requestSignificantChangeApproval.mockResolvedValue({ status: "not_required" });
    const service = TestBed.inject(AgeAssuranceService);
    await expect(service.requestSignificantChangeApproval()).resolves.toBeUndefined();
    expect(nativeState.requestSignificantChangeApproval).not.toHaveBeenCalled();

    nativeState.platform = "ios";
    await expect(service.requestSignificantChangeApproval()).resolves.toBe("not_required");
    expect(nativeState.requestSignificantChangeApproval).toHaveBeenCalledWith({
      updateId: expect.any(String),
      description: expect.stringContaining("age range"),
    });
  });

  it("re-sends the iPhone signal when a parent's answer is new to the server", async () => {
    nativeState.platform = "ios";
    const service = TestBed.inject(AgeAssuranceService);
    const recheck = vi
      .spyOn(service, "recheckNativeAgePolicyForCurrentUser")
      .mockResolvedValue({ status: "idle" });

    nativeState.requestSignificantChangeApproval.mockResolvedValue({ status: "pending" });
    await service.requestSignificantChangeApproval();
    expect(recheck).not.toHaveBeenCalled();

    nativeState.requestSignificantChangeApproval.mockResolvedValue({ status: "approved" });
    await service.requestSignificantChangeApproval();
    expect(recheck).toHaveBeenCalledOnce();
  });

  it("sends Play's install ID next to the signal, for a parent's withdrawn approval", async () => {
    nativeState.getBoundAgeSignal.mockResolvedValue({
      signal: { ...nativeState.ageSignal, installId: "play-install-1" },
      integrityToken: "integrity-token",
    });
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    const [, request] = functionsAdapter.callAuthenticatedAppChecked.mock.calls.find(
      ([name]: [string]) => name === "updateAgePolicyV3",
    );
    expect(request.install_id).toBe("play-install-1");
    // The signal is hashed on both sides without it: it must stay outside.
    expect("installId" in request.signal).toBe(false);
  });

  it("sends no install ID when Play gave none", async () => {
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    const [, request] = functionsAdapter.callAuthenticatedAppChecked.mock.calls.find(
      ([name]: [string]) => name === "updateAgePolicyV3",
    );
    expect("install_id" in request).toBe(false);
  });

  it("sends Apple's app transaction when the plugin provides one", async () => {
    nativeState.platform = "ios";
    nativeState.ageSignal = {
      platform: "ios",
      source: "ios_declared_age_range",
      available: true,
      ageLower: 13,
      ageUpper: 15,
      response: "shared",
    };
    nativeState.getAgeSignal.mockResolvedValue(nativeState.ageSignal);
    nativeState.getBoundAppleAgeSignal.mockResolvedValue({
      signal: nativeState.ageSignal, keyId: "apple-key", payload: "bound-payload",
      proof: "proof", appTransaction: "signed.app.transaction",
    });
    const service = TestBed.inject(AgeAssuranceService);

    await service.recheckNativeAgePolicyForCurrentUser();

    expect(functionsAdapter.callAuthenticatedAppChecked).toHaveBeenCalledWith(
      "finishAppleAgeAssurance",
      { key_id: "apple-key", payload: "bound-payload", proof: "proof",
        app_transaction: "signed.app.transaction" },
    );
  });

  it("does not request the iOS age range during automatic startup sync", async () => {
    nativeState.platform = "ios";
    nativeState.ageSignal = {
      platform: "ios",
      source: "ios_declared_age_range",
      available: true,
      ageLower: 18,
      response: "shared",
    };
    nativeState.getAgeSignal.mockResolvedValue(nativeState.ageSignal);
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    expect(nativeState.getAgeSignal).not.toHaveBeenCalled();
    expect(functionsAdapter.callAuthenticatedAppChecked).not.toHaveBeenCalled();
    expect(service.checkState().status).toBe("idle");

    await service.recheckNativeAgePolicyForCurrentUser();

    expect(nativeState.getAgeSignal).toHaveBeenCalledOnce();
    expect(functionsAdapter.callAuthenticatedAppChecked).toHaveBeenCalledWith(
      "finishAppleAgeAssurance",
      { key_id: "apple-key", payload: "bound-payload", proof: "proof" },
    );
  });

  it("clears iOS check state across sign-out and account switches", async () => {
    nativeState.platform = "ios";
    nativeState.ageSignal = {
      platform: "ios",
      source: "ios_declared_age_range",
      available: true,
      ageLower: 18,
      response: "shared",
    };
    nativeState.getAgeSignal.mockResolvedValue(nativeState.ageSignal);
    const service = TestBed.inject(AgeAssuranceService);

    await service.recheckNativeAgePolicyForCurrentUser();
    expect(service.checkState().uid).toBe("user-1");

    authUser.uid = null;
    await service.syncNativeAgePolicyForCurrentUser();
    expect(service.checkState()).toEqual({ status: "idle" });

    authUser.uid = "user-2";
    await service.syncNativeAgePolicyForCurrentUser();
    expect(service.checkState()).toEqual({
      status: "idle",
      uid: "user-2",
      platform: "ios",
    });
    expect(nativeState.getAgeSignal).toHaveBeenCalledOnce();
  });

  it("does not reuse or apply an iOS sync after its user signs out", async () => {
    nativeState.platform = "ios";
    const userOneSignal = {
      platform: "ios",
      source: "ios_declared_age_range",
      available: true,
      ageLower: 18,
      response: "shared",
    } satisfies PlatformAgeSignal;
    const userTwoSignal = {
      ...userOneSignal,
      ageLower: 13,
      ageUpper: 17,
    } satisfies PlatformAgeSignal;
    const pendingUserOneSignal = deferred<PlatformAgeSignal>();
    nativeState.getAgeSignal
      .mockReturnValueOnce(pendingUserOneSignal.promise)
      .mockResolvedValueOnce(userTwoSignal);
    const service = TestBed.inject(AgeAssuranceService);

    const userOneSync = service.recheckNativeAgePolicyForCurrentUser();
    await vi.waitFor(() => expect(nativeState.getAgeSignal).toHaveBeenCalledOnce());

    authUser.uid = null;
    await service.syncNativeAgePolicyForCurrentUser();
    authUser.uid = "user-2";
    await service.recheckNativeAgePolicyForCurrentUser();

    pendingUserOneSignal.resolve(userOneSignal);
    await userOneSync;

    expect(nativeState.getAgeSignal).toHaveBeenCalledTimes(2);
    expect(service.checkState()).toMatchObject({
      uid: "user-2",
      status: "not_verified",
    });
  });

  it("keeps automatic iOS state scoped across A to B to A switches", async () => {
    nativeState.platform = "ios";
    nativeState.ageSignal = {
      platform: "ios",
      source: "ios_declared_age_range",
      available: true,
      ageLower: 18,
      response: "shared",
    };
    nativeState.getAgeSignal.mockResolvedValue(nativeState.ageSignal);
    const service = TestBed.inject(AgeAssuranceService);

    await service.recheckNativeAgePolicyForCurrentUser();
    authUser.uid = "user-2";
    await service.syncNativeAgePolicyForCurrentUser();
    expect(service.checkState()).toEqual({
      status: "idle",
      uid: "user-2",
      platform: "ios",
    });

    authUser.uid = "user-1";
    await service.syncNativeAgePolicyForCurrentUser();

    expect(service.checkState()).toEqual({
      status: "idle",
      uid: "user-1",
      platform: "ios",
    });
    expect(nativeState.getAgeSignal).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "self_declared",
      {
        ageSignalsStatus: "shared",
        response: "shared",
        ageRangeSource: "tier_a",
        ageLower: 18,
      },
    ],
    [
      "not_shared",
      { ageSignalsStatus: "not_shared", response: "declined" },
    ],
    [
      "verification_required",
      {
        ageSignalsStatus: "verification_required",
        response: "unavailable",
      },
    ],
  ] as const)("reports the %s Google Play outcome", async (status, changes) => {
    nativeState.ageSignal = {
      platform: "android",
      source: "android_play_age_signals",
      available: true,
      ...changes,
    } as PlatformAgeSignal;
    nativeState.getBoundAgeSignal.mockResolvedValue({
      signal: nativeState.ageSignal,
      integrityToken: "integrity-token",
    });
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    expect(service.checkState().status).toBe(status);
  });

  it("uses the server-confirmed result for immediate adult eligibility", async () => {
    functionsAdapter.callAuthenticatedAppChecked.mockImplementation(
      (name: string) =>
        (name === "beginAgeAssuranceV3" || name === "beginAppleAgeAssurance")
          ? Promise.resolve({
              challenge_id: "challenge-1",
              challenge_nonce: "nonce-1",
              platform: "android",
            })
          : Promise.resolve({
              ok: true,
              participation_state: "allowed",
              adult_eligibility: "verified",
              evaluated_at: "2026-08-01T10:00:00.000Z",
            }),
    );
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    expect(service.checkState()).toMatchObject({
      status: "verified",
      checkedAt: "2026-08-01T10:00:00.000Z",
    });
    expect(service.hasVerifiedAdultEligibility()).toBe(true);
  });

  it("exposes native failures as a retryable error", async () => {
    nativeState.getBoundAgeSignal.mockRejectedValue(new Error("unavailable"));
    const service = TestBed.inject(AgeAssuranceService);

    await service.syncNativeAgePolicyForCurrentUser();

    expect(service.checkState().status).toBe("error");
  });

  it("opens the native Google Play listing on Android", async () => {
    const service = TestBed.inject(AgeAssuranceService);

    await service.openPlayStoreListing();

    expect(nativeState.openPlayStoreListing).toHaveBeenCalledOnce();
  });

  it("only treats a server-verified adult eligibility result as verified", () => {
    const service = TestBed.inject(AgeAssuranceService);
    const auth = TestBed.inject(AuthenticationService) as unknown as {
      user: {
        data?: {
          data?: {
            age_policy?: {
              adult_eligibility?: "verified" | "not_verified";
              assurance?: {
                status?: string;
                client_integrity?: string;
              };
            };
          };
        };
      };
    };

    auth.user.data = {
      data: { age_policy: { adult_eligibility: "not_verified" } },
    };
    expect(service.hasVerifiedAdultEligibility()).toBe(false);

    auth.user.data = {
      data: {
        age_policy: {
          adult_eligibility: "verified",
          assurance: {
            status: "active",
            client_integrity: "play_integrity_request_bound",
            approval_basis: "google_play:platform_age_signal:tier_c:request_bound:v1",
          },
          age_band: "18_plus",
        },
      },
    };
    expect(service.hasVerifiedAdultEligibility()).toBe(true);

    auth.user.data.data!.age_policy!.assurance!.status = "invalidated";
    expect(service.hasVerifiedAdultEligibility()).toBe(false);
  });
});
