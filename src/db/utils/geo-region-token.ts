/**
 * Signed IP-region token for age eligibility.
 *
 * Cloud Functions see no country for a request. The Cloudflare front Worker
 * does (`request.cf.country` / `regionCode`), so it signs the region it
 * observed with a secret shared with Functions. The client relays the token;
 * Functions verify it and treat the region as server-observed. The token
 * holds no IP address and expires after a few minutes.
 *
 * Uses WebCrypto only, so the same code runs in the Worker and in Node.
 */
import {
  IsoRegion,
  normalizeIsoCountryCode,
  normalizeIsoSubdivisionCode,
} from "./iso-region-codes";

export const GEO_REGION_TOKEN_TTL_MS = 10 * 60 * 1000;
/** Tolerated clock difference between the Worker and Functions. */
const CLOCK_SKEW_MS = 60 * 1000;
const MAX_TOKEN_LENGTH = 512;

interface GeoRegionTokenPayload {
  v: 1;
  country: string;
  subdivision?: string;
  iat: number;
  exp: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/gu, "-")
    .replace(/\//gu, "_")
    .replace(/=+$/u, "");
}

function base64UrlDecode(value: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) return undefined;
  const padded = value.replace(/-/gu, "+").replace(/_/gu, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}

function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Signs a region observed by the Worker. */
export async function signGeoRegionToken(
  region: IsoRegion,
  secret: string,
  nowMs: number,
): Promise<string> {
  const payload: GeoRegionTokenPayload = {
    v: 1,
    country: region.country,
    ...(region.subdivision ? { subdivision: region.subdivision } : {}),
    iat: nowMs,
    exp: nowMs + GEO_REGION_TOKEN_TTL_MS,
  };
  const body = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(body),
  );
  return `${body}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/**
 * The region a token names, without checking its signature or age. Only for
 * the app to explain or warn before it asks the server, which verifies the
 * token with {@link verifyGeoRegionToken} before it decides anything.
 */
export function readGeoRegionToken(token: unknown): IsoRegion | undefined {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) {
    return undefined;
  }
  const bytes = base64UrlDecode(token.split(".")[0] ?? "");
  if (!bytes) return undefined;
  try {
    const payload = JSON.parse(decoder.decode(bytes)) as
      Partial<GeoRegionTokenPayload>;
    const country = normalizeIsoCountryCode(payload.country);
    return country ? { country } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Returns the signed region, or undefined for a missing, malformed, forged or
 * expired token. Never throws for untrusted input.
 */
export async function verifyGeoRegionToken(
  token: unknown,
  secret: string,
  nowMs: number,
): Promise<IsoRegion | undefined> {
  if (!secret || typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) {
    return undefined;
  }
  const [body, signature, extra] = token.split(".");
  if (!body || !signature || extra !== undefined) return undefined;
  const signatureBytes = base64UrlDecode(signature);
  const bodyBytes = base64UrlDecode(body);
  if (!signatureBytes || !bodyBytes) return undefined;

  const valid = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    signatureBytes,
    encoder.encode(body),
  );
  if (!valid) return undefined;

  let payload: Partial<GeoRegionTokenPayload>;
  try {
    payload = JSON.parse(decoder.decode(bodyBytes)) as
      Partial<GeoRegionTokenPayload>;
  } catch {
    return undefined;
  }
  if (
    payload.v !== 1 ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    payload.iat > nowMs + CLOCK_SKEW_MS ||
    payload.exp <= nowMs ||
    payload.exp - payload.iat > GEO_REGION_TOKEN_TTL_MS
  ) {
    return undefined;
  }
  const country = normalizeIsoCountryCode(payload.country);
  if (!country || country !== payload.country) return undefined;
  if (payload.subdivision === undefined) return { country };
  const subdivision = normalizeIsoSubdivisionCode(country, payload.subdivision);
  return subdivision === payload.subdivision
    ? { country, subdivision }
    : undefined;
}
