import { InjectionToken } from "@angular/core";
import type { AppCheckToken } from "firebase/app-check";

const DEFAULT_REFRESH_SKEW_MS = 5 * 60 * 1000;
const DEFAULT_MINT_TIMEOUT_MS = 5_000;
/**
 * Printable ASCII without whitespace or control characters (RFC 9110 VCHAR).
 * Accepts compact JWT/JWS App Check tokens while rejecting NUL, CR/LF, spaces,
 * and non-ByteString Unicode characters that Fetch refuses in HTTP headers.
 */
const VALID_APP_CHECK_HEADER_TOKEN = /^[\x21-\x7e]+$/u;

/** Hosting adapters implement this boundary with their trusted runtime identity. */
export interface SsrAppCheckTokenMinter {
  mintToken(appId: string): Promise<AppCheckToken>;
}

/**
 * Resolves a short-lived App Check token string for plain SSR HTTP requests
 * (such as Firestore REST reads), or `null` when SSR App Check is not
 * configured or unavailable for the current runtime.
 */
export type SsrAppCheckTokenProvider = () => Promise<string | null>;

/**
 * Optional server-only provider used by plain SSR HTTP Firestore reads.
 * Kept in this Firebase-SDK-free module so browser and native bundles never
 * pull in server token-minter adapters.
 */
export const SSR_APP_CHECK_TOKEN_PROVIDER =
  new InjectionToken<SsrAppCheckTokenProvider>(
    "SSR App Check token provider",
  );

/** Returns a trimmed HTTP-header-safe App Check token, or `null` if invalid. */
export function normalizeSsrAppCheckToken(rawToken: unknown): string | null {
  if (typeof rawToken !== "string") {
    return null;
  }
  const token = rawToken.trim();
  if (!token || !VALID_APP_CHECK_HEADER_TOKEN.test(token)) {
    return null;
  }
  return token;
}

/** Shares one short-lived token across concurrent SSR renders. */
export class CachedSsrAppCheckTokenMinter implements SsrAppCheckTokenMinter {
  private readonly cachedTokens = new Map<string, AppCheckToken>();
  private readonly pendingTokens = new Map<string, Promise<AppCheckToken>>();

  constructor(
    private readonly delegate: SsrAppCheckTokenMinter,
    private readonly now: () => number = () => Date.now(),
    private readonly refreshSkewMs = DEFAULT_REFRESH_SKEW_MS,
    private readonly mintTimeoutMs = DEFAULT_MINT_TIMEOUT_MS,
  ) {}

  mintToken(appId: string): Promise<AppCheckToken> {
    const cachedToken = this.cachedTokens.get(appId) ?? null;
    if (this.isFresh(cachedToken)) {
      return Promise.resolve(cachedToken);
    }

    let pendingToken = this.pendingTokens.get(appId);
    if (!pendingToken) {
      pendingToken = withTimeout(
        this.delegate.mintToken(appId),
        this.mintTimeoutMs,
      )
        .then((token) => {
          const validated = validateToken(token, this.now());
          this.cachedTokens.set(appId, validated);
          return validated;
        })
        .finally(() => {
          this.pendingTokens.delete(appId);
        });
      this.pendingTokens.set(appId, pendingToken);
    }

    return pendingToken;
  }

  private isFresh(token: AppCheckToken | null): token is AppCheckToken {
    return (
      token !== null &&
      token.expireTimeMillis - this.now() > this.refreshSkewMs
    );
  }
}

function validateToken(token: AppCheckToken, now: number): AppCheckToken {
  const normalized = normalizeSsrAppCheckToken(token.token);
  if (
    !normalized ||
    typeof token.expireTimeMillis !== "number" ||
    !Number.isFinite(token.expireTimeMillis) ||
    token.expireTimeMillis <= now
  ) {
    throw new Error("SSR App Check token minter returned an invalid token");
  }
  return {
    token: normalized,
    expireTimeMillis: token.expireTimeMillis,
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        Object.assign(
          new Error(`SSR App Check token mint timed out after ${timeoutMs}ms`),
          { name: "TimeoutError" },
        ),
      );
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
