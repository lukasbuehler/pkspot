import { TestBed } from "@angular/core/testing";
import { FirebaseApp } from "firebase/app";
import { httpsCallable } from "firebase/functions";
import { getIdToken, initializeAuth } from "firebase/auth";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { environment } from "../../../environments/environment.default";
import { PlatformService } from "../platform.service";
import { FirebaseAppCheckService } from "./app-check.service";
import { FunctionsAdapterService } from "./functions-adapter.service";
import {
  FIREBASE_APP,
  FIREBASE_FUNCTIONS,
} from "./firebase-client.providers";

vi.mock("firebase/functions", () => ({
  Functions: class Functions {},
  httpsCallable: vi.fn(),
}));

vi.mock("firebase/auth", () => ({
  browserLocalPersistence: {},
  browserPopupRedirectResolver: class {},
  browserSessionPersistence: {},
  getAuth: vi.fn(),
  getIdToken: vi.fn(),
  indexedDBLocalPersistence: {},
  initializeAuth: vi.fn(),
}));

vi.mock("@capacitor-firebase/authentication", () => ({
  FirebaseAuthentication: {
    getIdToken: vi.fn(),
  },
}));

describe("FunctionsAdapterService", () => {
  let platformService: { isNative: ReturnType<typeof vi.fn> };
  let fetchMock: Mock;
  const functionsInstance = {};
  const appCheckService = {
    getTokenForRequest: vi.fn().mockResolvedValue("app-check-token"),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    appCheckService.getTokenForRequest.mockResolvedValue("app-check-token");
    environment.production = false;
    platformService = {
      isNative: vi.fn(() => false),
    };
    fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: vi.fn().mockResolvedValue({ result: { ok: true } }),
    });
    vi.stubGlobal("fetch", fetchMock);
    localStorage.removeItem("pkspot:e2e:firebaseEmulators");

    TestBed.configureTestingModule({
      providers: [
        FunctionsAdapterService,
        { provide: FIREBASE_FUNCTIONS, useValue: functionsInstance },
        {
          provide: FIREBASE_APP,
          useValue: {
            options: {
              projectId: "parkour-base-project",
            },
          } satisfies Partial<FirebaseApp>,
        },
        { provide: PlatformService, useValue: platformService },
        { provide: FirebaseAppCheckService, useValue: appCheckService },
      ],
    });
  });

  it("creates no Firebase service until the first web call", async () => {
    const create = vi.fn(() => functionsInstance);
    TestBed.overrideProvider(FIREBASE_FUNCTIONS, { useFactory: create, deps: [] });
    vi.mocked(httpsCallable).mockReturnValue(vi.fn().mockResolvedValue({ data: {} }));
    const service = TestBed.inject(FunctionsAdapterService);
    expect(create).not.toHaveBeenCalled();

    await service.call("doThing", {});
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("delegates web callable requests to Firebase Functions", async () => {
    const callable = vi.fn().mockResolvedValue({ data: { ok: true } });
    vi.mocked(httpsCallable).mockReturnValue(callable);
    const service = TestBed.inject(FunctionsAdapterService);

    const result = await service.call<{ value: number }, { ok: boolean }>(
      "doThing",
      { value: 1 },
    );

    expect(httpsCallable).toHaveBeenCalledWith(functionsInstance, "doThing");
    expect(callable).toHaveBeenCalledWith({ value: 1 });
    expect(result).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("waits longer on the web when a call asks for a timeout", async () => {
    vi.mocked(httpsCallable).mockReturnValue(
      vi.fn().mockResolvedValue({ data: { ok: true } }),
    );
    const service = TestBed.inject(FunctionsAdapterService);

    await service.call("rebuildThing", {}, { timeoutMs: 550_000 });

    expect(httpsCallable).toHaveBeenCalledWith(
      functionsInstance,
      "rebuildThing",
      { timeout: 550_000 },
    );
  });

  it("sends native callable requests with the native Firebase auth token", async () => {
    platformService.isNative.mockReturnValue(true);
    vi.mocked(FirebaseAuthentication.getIdToken).mockResolvedValue({
      token: "native-id-token",
    });
    const service = TestBed.inject(FunctionsAdapterService);

    const result = await service.call<{ value: number }, { ok: boolean }>(
      "doThing",
      { value: 1 },
    );

    expect(FirebaseAuthentication.getIdToken).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/doThing",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer native-id-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ data: { value: 1 } }),
      },
    );
    expect(result).toEqual({ ok: true });
    expect(httpsCallable).not.toHaveBeenCalled();
  });

  it("sends public native callable requests with optional App Check", async () => {
    platformService.isNative.mockReturnValue(true);
    vi.mocked(FirebaseAuthentication.getIdToken).mockResolvedValue({});
    const service = TestBed.inject(FunctionsAdapterService);

    await service.callPublic<{ importId: string }, { source_name: string }>(
      "getPublicImportProvenance",
      { importId: "picos-parkour-mutano" },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/getPublicImportProvenance",
      {
        method: "POST",
        headers: {
          "X-Firebase-AppCheck": "app-check-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          data: { importId: "picos-parkour-mutano" },
        }),
      },
    );
  });

  it("calls unauthenticated restoration endpoints without reading a native ID token", async () => {
    platformService.isNative.mockReturnValue(true);
    const service = TestBed.inject(FunctionsAdapterService);

    await service.callUnauthenticated<Record<string, never>, { ok: boolean }>(
      "beginRestoreCredentialAuthentication",
      {},
    );

    expect(FirebaseAuthentication.getIdToken).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/beginRestoreCredentialAuthentication",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: {} }),
      },
    );
  });

  it("uses the same-origin proxy for production public provenance requests", async () => {
    environment.production = true;
    const service = TestBed.inject(FunctionsAdapterService);

    const result = await service.callPublic<
      { importId: string },
      { ok: boolean }
    >("getPublicImportProvenance", { importId: "picos-parkour-mutano" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/functions/getPublicImportProvenance",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          data: { importId: "picos-parkour-mutano" },
        }),
      },
    );
    expect(httpsCallable).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true });
  });

  it("sends App Check protected callable requests with an attestation token", async () => {
    const service = TestBed.inject(FunctionsAdapterService);

    const result = await service.callAppChecked<
      { location: { lat: number; lng: number } },
      { ok: boolean }
    >("getWeather", { location: { lat: 47.37, lng: 8.54 } });

    expect(appCheckService.getTokenForRequest).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/getWeather",
      {
        method: "POST",
        headers: {
          "X-Firebase-AppCheck": "app-check-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          data: { location: { lat: 47.37, lng: 8.54 } },
        }),
      },
    );
    expect(result).toEqual({ ok: true });
    expect(httpsCallable).not.toHaveBeenCalled();
  });

  it("sends authenticated native App Check requests with both tokens", async () => {
    platformService.isNative.mockReturnValue(true);
    vi.mocked(FirebaseAuthentication.getIdToken).mockResolvedValue({
      token: "native-id-token",
    });
    const service = TestBed.inject(FunctionsAdapterService);

    await service.callAuthenticatedAppChecked<
      { signal: { platform: string } },
      { ok: boolean }
    >("updateAgePolicyV2", { signal: { platform: "android" } });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/updateAgePolicyV2",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer native-id-token",
          "X-Firebase-AppCheck": "app-check-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          data: { signal: { platform: "android" } },
        }),
      },
    );
  });

  it("sends authenticated web App Check requests with both tokens", async () => {
    const user = {};
    vi.mocked(initializeAuth).mockReturnValue({ currentUser: user } as never);
    vi.mocked(getIdToken).mockResolvedValue("web-id-token");
    const service = TestBed.inject(FunctionsAdapterService);

    await service.callAuthenticatedAppChecked<
      { signal: { platform: string } },
      { ok: boolean }
    >("updateAgePolicyV2", { signal: { platform: "ios" } });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://europe-west1-parkour-base-project.cloudfunctions.net/updateAgePolicyV2",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer web-id-token",
          "X-Firebase-AppCheck": "app-check-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          data: { signal: { platform: "ios" } },
        }),
      },
    );
  });

  it("surfaces native callable error messages", async () => {
    platformService.isNative.mockReturnValue(true);
    vi.mocked(FirebaseAuthentication.getIdToken).mockResolvedValue({
      token: "native-id-token",
    });
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: vi.fn().mockResolvedValue({
        error: {
          status: "UNAUTHENTICATED",
          message: "Authentication is required",
        },
      }),
    });
    const service = TestBed.inject(FunctionsAdapterService);

    await expect(service.call("doThing", {})).rejects.toThrow(
      "doThing failed: UNAUTHENTICATED - Authentication is required",
    );
  });
});
