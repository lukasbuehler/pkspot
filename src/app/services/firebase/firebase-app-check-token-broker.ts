import type { AppCheckToken } from "firebase/app-check";
import {
  normalizeSsrAppCheckToken,
  type SsrAppCheckTokenMinter,
} from "./ssr-app-check-token";

const BROKER_TIMEOUT_MS = 5_000;

interface TokenBrokerResponse {
  readonly token: string;
  readonly expireTimeMillis: number;
}

/** Cloudflare adapter for the narrowly scoped Google-hosted token broker. */
export class FirebaseAppCheckTokenBrokerMinter
  implements SsrAppCheckTokenMinter
{
  constructor(
    private readonly brokerUrl: string,
    private readonly brokerSecret: string,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async mintToken(appId: string): Promise<AppCheckToken> {
    const signal =
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(BROKER_TIMEOUT_MS)
        : undefined;
    const response = await this.fetcher(this.brokerUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.brokerSecret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ appId }),
      ...(signal ? { signal } : {}),
    });

    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(
        new Error(`SSR App Check token broker returned ${response.status}`),
        { status: response.status },
      );
    }

    const payload: unknown = await response.json();
    const parsed = parseTokenBrokerResponse(payload);
    if (!parsed) {
      throw new Error("SSR App Check token broker returned an invalid response");
    }
    return parsed;
  }
}

function parseTokenBrokerResponse(value: unknown): TokenBrokerResponse | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<TokenBrokerResponse>;
  const token = normalizeSsrAppCheckToken(candidate.token);
  if (
    !token ||
    typeof candidate.expireTimeMillis !== "number" ||
    !Number.isFinite(candidate.expireTimeMillis)
  ) {
    return null;
  }
  return { token, expireTimeMillis: candidate.expireTimeMillis };
}
