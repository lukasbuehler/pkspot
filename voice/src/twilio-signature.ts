/**
 * Twilio webhook request signature verification (HMAC-SHA1) using Web Crypto.
 *
 * Implements Twilio's documented algorithm for application/x-www-form-urlencoded
 * POST webhooks: concatenate the full webhook URL with sorted key+value pairs,
 * sign with HMAC-SHA1 using the Twilio Auth Token, Base64-encode, and compare
 * in constant time.
 */

const encoder = new TextEncoder();

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Computes the expected X-Twilio-Signature header value for a webhook request.
 * Exported so tests can sign synthetic requests using the exact Twilio spec.
 */
export async function computeTwilioSignature(
  authToken: string,
  url: string,
  params: Readonly<Record<string, string>>,
): Promise<string> {
  const sortedKeys = Object.keys(params).sort();
  let payload = url;
  for (const key of sortedKeys) {
    payload += key + (params[key] ?? "");
  }

  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(authToken),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return encodeBase64(new Uint8Array(signature));
}

/**
 * Constant-time comparison for two strings by comparing their HMAC-SHA256 digests
 * under a fresh per-call random key, avoiding both content and length timing leaks.
 */
async function timingSafeEqualStrings(a: string, b: string): Promise<boolean> {
  const randomKeyBytes = crypto.getRandomValues(new Uint8Array(32));
  const key = await crypto.subtle.importKey(
    "raw",
    randomKeyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(a)),
    crypto.subtle.sign("HMAC", key, encoder.encode(b)),
  ]);
  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Builds the URL candidates evaluated by Twilio's official SDK:
 * the URL as-is, plus adding/removing the standard port (:443 for https, :80 for http).
 */
function buildUrlCandidates(url: string): string[] {
  const candidates = [url];
  try {
    const parsed = new URL(url);
    const defaultPort = parsed.protocol === "https:" ? "443" : parsed.protocol === "http:" ? "80" : "";
    if (!defaultPort) return candidates;

    const hostPrefix = `${parsed.protocol}//${parsed.hostname}`;
    const rest = `${parsed.pathname}${parsed.search}`;
    if (url.startsWith(`${hostPrefix}:${defaultPort}`)) {
      candidates.push(`${hostPrefix}${rest}`);
    } else if (url.startsWith(`${hostPrefix}/`) || url === hostPrefix) {
      candidates.push(`${hostPrefix}:${defaultPort}${rest}`);
    }
  } catch {
    // Keep the original URL only if parsing fails.
  }
  return candidates;
}

export async function verifyTwilioSignature(
  authToken: string,
  providedSignature: string | null,
  url: string,
  params: Readonly<Record<string, string>>,
): Promise<boolean> {
  if (!authToken || !providedSignature) {
    return false;
  }
  const trimmedSignature = providedSignature.trim();
  for (const candidateUrl of buildUrlCandidates(url)) {
    const expected = await computeTwilioSignature(authToken, candidateUrl, params);
    if (await timingSafeEqualStrings(expected, trimmedSignature)) {
      return true;
    }
  }
  return false;
}
