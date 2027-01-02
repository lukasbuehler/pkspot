import { TestBed } from "@angular/core/testing";
import {
  EnvironmentInjector,
  PLATFORM_ID,
  REQUEST_CONTEXT,
  TransferState,
  createEnvironmentInjector,
  makeStateKey,
} from "@angular/core";
import { getApps } from "firebase/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SsrRequestScope } from "../../../ssr-request-scope";
import { PlatformService } from "../platform.service";
import {
  createFirebaseCloudflareAppCheckTokenMinter,
  provideFirebaseCloudflareClient,
} from "./firebase-cloudflare.providers";
import {
  FIREBASE_APP,
  FIREBASE_FIRESTORE,
  FIREBASE_FUNCTIONS,
  FIREBASE_USE_FETCH_STREAMS,
  provideFirebaseClient,
} from "./firebase-client.providers";
import { SSR_APP_CHECK_TOKEN_MINTER } from "./firebase-server.providers";
import { FirestoreAdapterService } from "./firestore-adapter.service";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("createFirebaseCloudflareAppCheckTokenMinter", () => {
  it("isolates simultaneous Firebase clients and releases them after each render", async () => {
    vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", "");
    const parent = TestBed.inject(EnvironmentInjector);
    const createRequest = () => {
      const scope = new SsrRequestScope();
      const injector = createEnvironmentInjector(
        [
          provideFirebaseClient(),
          provideFirebaseCloudflareClient(),
          { provide: REQUEST_CONTEXT, useValue: scope },
          { provide: PLATFORM_ID, useValue: "server" },
        ],
        parent,
      );
      return {
        scope,
        injector,
        app: injector.get(FIREBASE_APP),
        firestore: injector.get(FIREBASE_FIRESTORE),
      };
    };
    const first = createRequest();
    const second = createRequest();
    try {
      expect(first.app).not.toBe(second.app);
      expect(first.firestore).not.toBe(second.firestore);
      expect(first.firestore.app).toBe(first.app);
      expect(second.firestore.app).toBe(second.app);
      expect(second.injector.get(FIREBASE_FUNCTIONS).app).toBe(second.app);
      expect(first.injector.get(FIREBASE_FIRESTORE)).toBe(first.firestore);
      const closing = first.scope.close();
      await Promise.resolve();
      expect(getApps()).toContain(first.app);
      first.injector.destroy();
      await closing;
      expect(getApps()).not.toContain(first.app);
      expect(getApps()).toContain(second.app);
      expect(second.injector.get(FIREBASE_FIRESTORE)).toBe(second.firestore);
    } finally {
      if (!first.injector.destroyed) first.injector.destroy();
      second.injector.destroy();
      await Promise.all([first.scope.close(), second.scope.close()]);
    }
    expect(getApps()).not.toContain(second.app);
  });

  it("shares only completed tokens between requests and refreshes expired ones", async () => {
    const environment = {
      PKSPOT_SSR_APP_CHECK_BROKER_URL: "https://cache.example.test/token",
      PKSPOT_SSR_APP_CHECK_BROKER_SECRET: "secret",
    };
    const fetcher = vi.fn(async () =>
      Response.json({
        token: "token",
        expireTimeMillis: Date.now() + 3_600_000,
      }),
    );
    const first = createFirebaseCloudflareAppCheckTokenMinter(
      environment,
      fetcher,
    );
    const second = createFirebaseCloudflareAppCheckTokenMinter(
      environment,
      fetcher,
    );
    await first.mintToken("cache-test");
    await second.mintToken("cache-test");
    expect(fetcher).toHaveBeenCalledOnce();
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
    try {
      await second.mintToken("cache-test");
    } finally {
      now.mockRestore();
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not reuse an unfinished broker request from another request", async () => {
    const environment = {
      PKSPOT_SSR_APP_CHECK_BROKER_URL: "https://concurrent.example.test/token",
      PKSPOT_SSR_APP_CHECK_BROKER_SECRET: "secret",
    };
    let resolveFirst!: (response: Response) => void;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(
        Response.json({
          token: "second",
          expireTimeMillis: Date.now() + 3_600_000,
        }),
      );
    const first = createFirebaseCloudflareAppCheckTokenMinter(
      environment,
      fetcher,
    ).mintToken("concurrent-test");
    const second = createFirebaseCloudflareAppCheckTokenMinter(
      environment,
      fetcher,
    ).mintToken("concurrent-test");
    try {
      await expect(second).resolves.toMatchObject({ token: "second" });
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      resolveFirst(
        Response.json({
          token: "first",
          expireTimeMillis: Date.now() + 3_600_000,
        }),
      );
      await first;
    }
  });

  it("uses the fetch transport supported by the Worker runtime", () => {
    TestBed.configureTestingModule({
      providers: [provideFirebaseCloudflareClient()],
    });

    expect(TestBed.inject(FIREBASE_USE_FETCH_STREAMS)).toBe(true);
  });

  it("creates a broker-backed minter from Worker bindings", async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        token: "token",
        expireTimeMillis: Date.now() + 3_600_000,
      }),
    );
    const minter = createFirebaseCloudflareAppCheckTokenMinter(
      {
        PKSPOT_SSR_APP_CHECK_BROKER_URL: "https://broker.example.test/token",
        PKSPOT_SSR_APP_CHECK_BROKER_SECRET: "secret",
      },
      fetcher,
    );

    await expect(minter.mintToken("1:123:web:ssr")).resolves.toMatchObject({
      token: "token",
    });
  });

  it("fails closed when a binding is missing", () => {
    expect(() => createFirebaseCloudflareAppCheckTokenMinter({})).toThrow(
      "broker bindings are incomplete",
    );
  });

  it("requires an encrypted broker connection", () => {
    expect(() =>
      createFirebaseCloudflareAppCheckTokenMinter({
        PKSPOT_SSR_APP_CHECK_BROKER_URL: "http://broker.example.test/token",
        PKSPOT_SSR_APP_CHECK_BROKER_SECRET: "secret",
      }),
    ).toThrow("must use HTTPS");
  });
});

describe("Cloudflare SSR plain Firestore REST App Check integration", () => {
  const spotResponse = () =>
    Response.json({
      name: "projects/parkour-base-project/databases/(default)/documents/spots/abc",
      fields: {
        name: { stringValue: "Zurich Wall" },
      },
    });

  const withServerAdapter = async (
    run: (context: {
      adapter: FirestoreAdapterService;
      firestoreFactory: ReturnType<typeof vi.fn>;
    }) => Promise<void>,
  ) => {
    const scope = new SsrRequestScope();
    const firestoreFactory = vi.fn(() => ({}));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideFirebaseClient(),
        provideFirebaseCloudflareClient(),
        { provide: REQUEST_CONTEXT, useValue: scope },
        { provide: PLATFORM_ID, useValue: "server" },
        { provide: FIREBASE_FIRESTORE, useFactory: firestoreFactory },
        {
          provide: PlatformService,
          useValue: {
            isNative: () => false,
            getPlatform: () => "web",
          },
        },
      ],
    });
    try {
      const adapter = TestBed.inject(FirestoreAdapterService);
      await run({ adapter, firestoreFactory });
    } finally {
      TestBed.resetTestingModule();
      await scope.close();
    }
  };

  it("attaches the broker-minted X-Firebase-AppCheck header without creating a Firestore SDK client or leaking secrets", async () => {
    const brokerUrl = "https://firestore-rest-ok.example.test/token";
    const brokerSecret = "cf-broker-secret-value";
    const appCheckToken = "eyJhbGciOiJSUzI1NiJ9.cf-ssr-token.sig";
    vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", "1:294969617102:web:cf-ssr");
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", brokerUrl);
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_SECRET", brokerSecret);

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === brokerUrl) {
        return Response.json({
          token: appCheckToken,
          expireTimeMillis: Date.now() + 3_600_000,
        });
      }
      return spotResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    await withServerAdapter(async ({ adapter, firestoreFactory }) => {
      const result = await adapter.getDocument<Record<string, unknown>>(
        "spots/abc",
      );
      const transferState = new TransferState();
      transferState.set(
        makeStateKey<Record<string, unknown> | null>("spot:abc"),
        result,
      );

      expect(result).toEqual({ id: "abc", name: "Zurich Wall" });
      expect(firestoreFactory).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0][0]).toBe(brokerUrl);
      expect(String(fetchMock.mock.calls[1][0])).toMatch(
        /\/databases\/\(default\)\/documents\/spots\/abc$/,
      );
      expect(fetchMock.mock.calls[1][1]).toEqual({
        headers: { "X-Firebase-AppCheck": appCheckToken },
      });
      expect(JSON.stringify(result)).not.toContain(appCheckToken);
      expect(JSON.stringify(result)).not.toContain(brokerSecret);
      expect(transferState.toJson()).not.toContain(appCheckToken);
      expect(transferState.toJson()).not.toContain(brokerSecret);
    });
  });

  it("shares one in-flight broker call between concurrent REST and SDK token reads within a render", async () => {
    const brokerUrl = "https://firestore-rest-sdk-shared.example.test/token";
    const appId = "1:294969617102:web:cf-shared";
    vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", appId);
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", brokerUrl);
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_SECRET", "cf-secret");

    let resolveBroker!: (response: Response) => void;
    let brokerCalls = 0;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === brokerUrl) {
        brokerCalls += 1;
        return new Promise<Response>((resolve) => {
          resolveBroker = resolve;
        });
      }
      return spotResponse();
    });
    vi.stubGlobal("fetch", fetchMock);

    await withServerAdapter(async ({ adapter }) => {
      const sdkMinter = TestBed.inject(SSR_APP_CHECK_TOKEN_MINTER);
      const restRead = adapter.getDocument("spots/abc");
      const sdkMint = sdkMinter.mintToken(appId);
      await Promise.resolve();
      expect(brokerCalls).toBe(1);

      resolveBroker(
        Response.json({
          token: "shared-in-flight-token",
          expireTimeMillis: Date.now() + 3_600_000,
        }),
      );
      const [doc, sdkToken] = await Promise.all([restRead, sdkMint]);
      expect(doc).toEqual({ id: "abc", name: "Zurich Wall" });
      expect(sdkToken.token).toBe("shared-in-flight-token");
      expect(brokerCalls).toBe(1);
    });
  });

  it("omits the header cleanly when SSR App Check bindings are not configured", async () => {
    vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", "");
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", "");
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_SECRET", "");

    const fetchMock = vi.fn<typeof fetch>(async () => spotResponse());
    vi.stubGlobal("fetch", fetchMock);

    await withServerAdapter(async ({ adapter, firestoreFactory }) => {
      const result = await adapter.getDocument<Record<string, unknown>>(
        "spots/abc",
      );

      expect(result).toEqual({ id: "abc", name: "Zurich Wall" });
      expect(firestoreFactory).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][1]).toBeUndefined();
    });
  });

  it("preserves fail-closed app initialization when SSR app ID is set without broker bindings", async () => {
    vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", "1:294969617102:web:cf-partial");
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", "");
    vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_SECRET", "");

    await expect(
      withServerAdapter(async ({ adapter }) => {
        await adapter.getDocument("spots/abc");
      }),
    ).rejects.toThrow("broker bindings are incomplete");
  });

  it("fails open cleanly when the broker errors or returns a malformed token without caching it", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const failingBrokerUrl = "https://firestore-rest-fail.example.test/token";
      vi.stubEnv("PKSPOT_SSR_FIREBASE_APP_ID", "1:294969617102:web:cf-fail");
      vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", failingBrokerUrl);
      vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_SECRET", "cf-secret-do-not-log");

      const fetchMock = vi.fn<typeof fetch>(async (input) => {
        if (String(input) === failingBrokerUrl) {
          return new Response("internal error", { status: 503 });
        }
        return spotResponse();
      });
      vi.stubGlobal("fetch", fetchMock);

      await withServerAdapter(async ({ adapter }) => {
        await expect(adapter.getDocument("spots/abc")).resolves.toEqual({
          id: "abc",
          name: "Zurich Wall",
        });
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][1]).toBeUndefined();
      expect(JSON.stringify(warnSpy.mock.calls)).not.toContain(
        "cf-secret-do-not-log",
      );

      const badTokenBrokerUrl =
        "https://firestore-rest-bad-token.example.test/token";
      vi.stubEnv("PKSPOT_SSR_APP_CHECK_BROKER_URL", badTokenBrokerUrl);
      fetchMock.mockClear();
      fetchMock
        .mockImplementationOnce(async () =>
          Response.json({
            token: "invalid-\u2603-token",
            expireTimeMillis: Date.now() + 3_600_000,
          }),
        )
        .mockImplementationOnce(async () => spotResponse())
        .mockImplementationOnce(async () =>
          Response.json({
            token: "recovered-valid-token",
            expireTimeMillis: Date.now() + 3_600_000,
          }),
        )
        .mockImplementationOnce(async () => spotResponse());

      await withServerAdapter(async ({ adapter }) => {
        await expect(adapter.getDocument("spots/abc")).resolves.toEqual({
          id: "abc",
          name: "Zurich Wall",
        });
      });
      expect(fetchMock.mock.calls[1][1]).toBeUndefined();

      // A malformed token must never be cached across renders.
      await withServerAdapter(async ({ adapter }) => {
        await expect(adapter.getDocument("spots/abc")).resolves.toEqual({
          id: "abc",
          name: "Zurich Wall",
        });
      });
      expect(fetchMock.mock.calls[3][1]).toEqual({
        headers: { "X-Firebase-AppCheck": "recovered-valid-token" },
      });
    } finally {
      warnSpy.mockRestore();
    }
  });
});
