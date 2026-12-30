/**
 * Short-lived AES-256-GCM token for passing the original caller's number and
 * country from /twilio/voice to /twilio/dial-screen without putting plaintext
 * phone numbers in URLs or server logs.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const TOKEN_TTL_MS = 5 * 60 * 1000;
const IV_LENGTH = 12;

export interface ScreenCallerPayload {
  from?: string;
  country?: string;
}

interface SealedPayload extends ScreenCallerPayload {
  exp: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(`pkspot-voice-screen-v1:${secret}`),
  );
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function sealScreenCallerToken(
  secret: string,
  caller: ScreenCallerPayload,
  now: Date = new Date(),
): Promise<string> {
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
  const payload: SealedPayload = {
    ...(caller.from ? { from: caller.from } : {}),
    ...(caller.country ? { country: caller.country } : {}),
    exp: now.getTime() + TOKEN_TTL_MS,
  };
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encoder.encode(JSON.stringify(payload)),
  );
  const combined = new Uint8Array(IV_LENGTH + ciphertext.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(ciphertext), IV_LENGTH);
  return toBase64Url(combined);
}

export async function openScreenCallerToken(
  secret: string,
  token: string,
  now: Date = new Date(),
): Promise<ScreenCallerPayload | null> {
  const combined = fromBase64Url(token);
  if (!combined || combined.byteLength <= IV_LENGTH) return null;
  const iv = combined.subarray(0, IV_LENGTH);
  const ciphertext = combined.subarray(IV_LENGTH);
  try {
    const key = await deriveKey(secret);
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
    const parsed = JSON.parse(decoder.decode(plaintext)) as Partial<SealedPayload>;
    if (typeof parsed.exp !== "number" || now.getTime() > parsed.exp) {
      return null;
    }
    return {
      from: typeof parsed.from === "string" ? parsed.from : undefined,
      country: typeof parsed.country === "string" ? parsed.country : undefined,
    };
  } catch {
    return null;
  }
}
