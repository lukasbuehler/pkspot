import {
  EnvironmentProviders,
  InjectionToken,
  Injector,
  Provider,
  inject,
  makeEnvironmentProviders,
} from "@angular/core";
import { getApps, initializeApp } from "firebase/app";
import type { FirebaseApp, FirebaseOptions } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { getFirebaseConfig } from "./firebase-emulator.config";
import { FIREBASE_APP } from "./firebase-client.providers";
import {
  CachedSsrAppCheckTokenMinter,
  SSR_APP_CHECK_TOKEN_PROVIDER,
  normalizeSsrAppCheckToken,
} from "./ssr-app-check-token";
import type {
  SsrAppCheckTokenMinter,
  SsrAppCheckTokenProvider,
} from "./ssr-app-check-token";

const SSR_FIREBASE_APP_NAME = "PKSPOT_SSR";
const appCheckInitializedApps = new WeakSet<FirebaseApp>();

interface ServerEnvironment {
  readonly PKSPOT_SSR_FIREBASE_APP_ID?: string;
}

export const SSR_APP_CHECK_TOKEN_MINTER =
  new InjectionToken<SsrAppCheckTokenMinter>("SSR App Check token minter");

export function provideFirebaseServerClient(
  tokenMinterProvider: Provider,
): EnvironmentProviders {
  return makeEnvironmentProviders([
    tokenMinterProvider,
    {
      provide: SSR_APP_CHECK_TOKEN_PROVIDER,
      useFactory: createSsrAppCheckTokenProviderFromEnvironment,
    },
    {
      provide: FIREBASE_APP,
      useFactory: initializeFirebaseServerAppFromEnvironment,
    },
  ]);
}

export function initializeFirebaseServerApp(
  environment: ServerEnvironment = readServerEnvironment(),
  baseConfig: FirebaseOptions = getFirebaseConfig(),
  tokenMinter: SsrAppCheckTokenMinter | null = null,
  options: { name?: string; autoRefresh?: boolean } = {},
): FirebaseApp {
  const appId = environment.PKSPOT_SSR_FIREBASE_APP_ID?.trim();
  if (!appId) {
    return existingOrNewApp(options.name ?? "[DEFAULT]", baseConfig);
  }
  if (!tokenMinter) {
    throw new Error("SSR App Check requires a hosting token minter");
  }

  const app = existingOrNewApp(options.name ?? SSR_FIREBASE_APP_NAME, {
    ...baseConfig,
    appId,
  });
  if (!appCheckInitializedApps.has(app)) {
    console.info("[SSR AppCheck] Initializing verified Firebase client.", {
      appId,
      projectId: baseConfig.projectId,
    });
    const cachedTokenMinter =
      tokenMinter instanceof CachedSsrAppCheckTokenMinter
        ? tokenMinter
        : new CachedSsrAppCheckTokenMinter(tokenMinter);
    initializeAppCheck(app, {
      provider: new CustomProvider({
        getToken: () => cachedTokenMinter.mintToken(appId),
      }),
      isTokenAutoRefreshEnabled: options.autoRefresh ?? true,
    });
    appCheckInitializedApps.add(app);
  }

  return app;
}

/**
 * Resolves an App Check token string for plain SSR Firestore REST reads.
 * Fails open cleanly (returning `null`) when SSR App Check bindings are absent
 * or token minting fails, so local dev and pre-cutover environments keep
 * rendering identically and never log tokens or secrets.
 */
export function createSsrAppCheckTokenProvider(
  environment: ServerEnvironment | (() => ServerEnvironment) = readServerEnvironment,
  resolveMinter: () => SsrAppCheckTokenMinter | null = () => null,
  logger: Pick<Console, "warn"> = console,
  now: () => number = Date.now,
): SsrAppCheckTokenProvider {
  return async () => {
    const env = typeof environment === "function" ? environment() : environment;
    const appId = env.PKSPOT_SSR_FIREBASE_APP_ID?.trim();
    if (!appId) {
      return null;
    }

    let minter: SsrAppCheckTokenMinter | null;
    try {
      minter = resolveMinter();
    } catch (error) {
      logger.warn(
        "[SSR AppCheck] Token minter unavailable; sending SSR Firestore REST read without App Check token.",
        summarizeError(error),
      );
      return null;
    }

    if (!minter) {
      return null;
    }

    try {
      const result = await minter.mintToken(appId);
      const token = normalizeSsrAppCheckToken(result?.token);
      if (!token) {
        logger.warn(
          "[SSR AppCheck] Token minter returned an empty or malformed token; omitting App Check header.",
        );
        return null;
      }
      if (
        typeof result.expireTimeMillis !== "number" ||
        !Number.isFinite(result.expireTimeMillis) ||
        result.expireTimeMillis <= now()
      ) {
        logger.warn(
          "[SSR AppCheck] Token minter returned an expired token; omitting App Check header.",
        );
        return null;
      }
      return token;
    } catch (error) {
      logger.warn(
        "[SSR AppCheck] Failed to mint token; sending SSR Firestore REST read without App Check token.",
        summarizeError(error),
      );
      return null;
    }
  };
}

export function createSsrAppCheckTokenProviderFromEnvironment(): SsrAppCheckTokenProvider {
  const injector = inject(Injector);
  return createSsrAppCheckTokenProvider(readServerEnvironment, () =>
    injector.get(SSR_APP_CHECK_TOKEN_MINTER, null),
  );
}

function initializeFirebaseServerAppFromEnvironment(): FirebaseApp {
  const environment = readServerEnvironment();
  const appId = environment.PKSPOT_SSR_FIREBASE_APP_ID?.trim();
  return initializeFirebaseServerApp(
    environment,
    getFirebaseConfig(),
    appId ? inject(SSR_APP_CHECK_TOKEN_MINTER) : null,
  );
}

function existingOrNewApp(name: string, options: FirebaseOptions): FirebaseApp {
  const existing = getApps().find((app) => app.name === name);
  if (existing) return existing;
  return name === "[DEFAULT]"
    ? initializeApp(options)
    : initializeApp(options, name);
}

function readServerEnvironment(): ServerEnvironment {
  if (typeof process === "undefined") return {};
  return process.env;
}

/**
 * Logs only safe, allowlisted error metadata so arbitrary exception messages
 * can never expose broker credentials, tokens, or URLs in SSR logs.
 */
function summarizeError(
  error: unknown,
): Record<string, string | number> {
  if (!(error instanceof Error)) {
    return { errorType: typeof error };
  }
  const code = (error as { code?: unknown }).code;
  const status = (error as { status?: unknown }).status;
  return {
    errorName: error.name,
    ...(typeof code === "string" ? { errorCode: code } : {}),
    ...(typeof status === "number" && Number.isFinite(status)
      ? { httpStatus: status }
      : {}),
  };
}
