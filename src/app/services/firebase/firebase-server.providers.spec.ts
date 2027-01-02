// @vitest-environment node
import { deleteApp, getApps } from "firebase/app";
import type { AppCheck, AppCheckOptions } from "firebase/app-check";
import { describe, expect, it, vi } from "vitest";
import {
  createSsrAppCheckTokenProvider,
  initializeFirebaseServerApp,
} from "./firebase-server.providers";

const appCheckState = vi.hoisted(() => ({
  options: undefined as AppCheckOptions | undefined,
}));

vi.mock("firebase/app-check", async (importOriginal) => {
  const original = await importOriginal<typeof import("firebase/app-check")>();
  return {
    ...original,
    initializeAppCheck: vi.fn((_app, options: AppCheckOptions) => {
      appCheckState.options = options;
      return {} as AppCheck;
    }),
  };
});

const baseConfig = {
  projectId: "demo-pkspot-ssr",
  appId: "browser-app",
  apiKey: "public-api-key",
};

describe("initializeFirebaseServerApp", () => {
  it("keeps request-specific clients on the SSR identity without refresh timers", async () => {
    const environment = { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:request-ssr" };
    const tokenMinter = {
      mintToken: vi.fn(async () => ({
        token: "request-token",
        expireTimeMillis: Date.now() + 3_600_000,
      })),
    };
    const first = initializeFirebaseServerApp(
      environment,
      baseConfig,
      tokenMinter,
      {
        name: "SSR_REQUEST_FIRST",
        autoRefresh: false,
      },
    );
    const second = initializeFirebaseServerApp(
      environment,
      baseConfig,
      tokenMinter,
      {
        name: "SSR_REQUEST_SECOND",
        autoRefresh: false,
      },
    );
    try {
      expect(first).not.toBe(second);
      expect(first.options.appId).toBe("1:123:web:request-ssr");
      expect(second.options.appId).toBe(first.options.appId);
      expect(appCheckState.options?.isTokenAutoRefreshEnabled).toBe(false);
      await expect(
        appCheckState.options?.provider.getToken(),
      ).resolves.toMatchObject({ token: "request-token" });
      expect(tokenMinter.mintToken).toHaveBeenCalledWith(
        "1:123:web:request-ssr",
      );
    } finally {
      await Promise.all([deleteApp(first), deleteApp(second)]);
    }
  });

  it("supplies cached host-minted tokens to the SSR Firebase client", async () => {
    const environment = {
      PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr",
    };
    const tokenMinter = {
      mintToken: vi.fn(async () => ({
        token: "signed-token",
        expireTimeMillis: Date.now() + 3_600_000,
      })),
    };

    const app = initializeFirebaseServerApp(
      environment,
      baseConfig,
      tokenMinter,
    );

    expect(app.name).toBe("PKSPOT_SSR");
    expect(app.options.appId).toBe("1:123:web:ssr");
    expect(
      initializeFirebaseServerApp(environment, baseConfig, tokenMinter),
    ).toBe(app);
    expect(getApps().filter(({ name }) => name === "PKSPOT_SSR")).toHaveLength(
      1,
    );

    const provider = appCheckState.options?.provider;
    expect(provider).toBeDefined();
    await expect(provider?.getToken()).resolves.toMatchObject({
      token: "signed-token",
    });
    await expect(provider?.getToken()).resolves.toMatchObject({
      token: "signed-token",
    });
    expect(tokenMinter.mintToken).toHaveBeenCalledOnce();
    expect(tokenMinter.mintToken).toHaveBeenCalledWith("1:123:web:ssr");
  });

  it("preserves unattested SSR while the SSR app ID is absent", () => {
    const app = initializeFirebaseServerApp({}, baseConfig);

    expect(app.name).toBe("[DEFAULT]");
    expect(app.options.appId).toBe("browser-app");
  });

  it("fails fast when the host does not supply a token minter", () => {
    expect(() =>
      initializeFirebaseServerApp(
        { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr" },
        baseConfig,
      ),
    ).toThrow("requires a hosting token minter");
  });
});

describe("createSsrAppCheckTokenProvider", () => {
  it("returns null silently without resolving the minter when SSR app ID is absent", async () => {
    const resolveMinter = vi.fn();
    const logger = { warn: vi.fn() };
    const getToken = createSsrAppCheckTokenProvider({}, resolveMinter, logger);

    await expect(getToken()).resolves.toBeNull();
    expect(resolveMinter).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("returns the minted token string when SSR App Check is configured", async () => {
    const minter = {
      mintToken: vi.fn(async () => ({
        token: "minted-ssr-token",
        expireTimeMillis: 5_000,
      })),
    };
    const logger = { warn: vi.fn() };
    const getToken = createSsrAppCheckTokenProvider(
      { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr" },
      () => minter,
      logger,
      () => 1_000,
    );

    await expect(getToken()).resolves.toBe("minted-ssr-token");
    expect(minter.mintToken).toHaveBeenCalledWith("1:123:web:ssr");
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("fails open and logs only allowlisted metadata when minter resolution or minting fails", async () => {
    const logger = { warn: vi.fn() };
    const unresolvedProvider = createSsrAppCheckTokenProvider(
      { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr" },
      () => {
        throw new Error(
          "Broker failed at https://broker.example.test with Bearer super-secret",
        );
      },
      logger,
    );

    await expect(unresolvedProvider()).resolves.toBeNull();

    const failingProvider = createSsrAppCheckTokenProvider(
      { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr" },
      () => ({
        mintToken: vi.fn(async () => {
          throw Object.assign(
            new Error(
              "broker rejected super-secret-broker-credential and eyJhbGciOiJub25lIn0.payload.sig",
            ),
            { status: 503 },
          );
        }),
      }),
      logger,
    );

    await expect(failingProvider()).resolves.toBeNull();
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      { errorName: "Error" },
    );
    expect(logger.warn).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      { errorName: "Error", httpStatus: 503 },
    );
    const serialized = JSON.stringify(logger.warn.mock.calls);
    expect(serialized).not.toContain("broker.example.test");
    expect(serialized).not.toContain("super-secret");
    expect(serialized).not.toContain("super-secret-broker-credential");
    expect(serialized).not.toContain("eyJhbGciOiJub25lIn0.payload.sig");
  });

  it("omits empty, malformed, non-ASCII, NUL, or expired tokens", async () => {
    const logger = { warn: vi.fn() };
    const cases = [
      { token: "expired-token", expireTimeMillis: 1_000 },
      { token: "line1\r\nline2", expireTimeMillis: 10_000 },
      { token: "null\u0000byte", expireTimeMillis: 10_000 },
      { token: "unicode-\u2603-token", expireTimeMillis: 10_000 },
      { token: "contains space", expireTimeMillis: 10_000 },
    ];
    for (const returned of cases) {
      const provider = createSsrAppCheckTokenProvider(
        { PKSPOT_SSR_FIREBASE_APP_ID: "1:123:web:ssr" },
        () => ({ mintToken: vi.fn(async () => returned) }),
        logger,
        () => 1_000,
      );
      await expect(provider()).resolves.toBeNull();
    }
    expect(logger.warn).toHaveBeenCalledTimes(cases.length);
  });
});
