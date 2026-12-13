import {X509Certificate, verify} from "node:crypto";

/**
 * Apple Root CA - G3, the root of every App Store signed JWS (server
 * notifications, app transactions). Copied from the macOS system roots and
 * from apple.com/certificateauthority; both have the SHA-256 fingerprint
 * 63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:
 * A8:C4:88:C3:65:3E:91:79. Valid until 30 April 2039.
 */
const APPLE_ROOT_CA_G3_PEM = `-----BEGIN CERTIFICATE-----
MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwS
QXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9u
IEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcN
MTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBS
b290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9y
aXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49
AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtf
TjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517
IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySr
MA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gA
MGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4
at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM
6BgD56KyKA==
-----END CERTIFICATE-----`;

export const APPLE_ROOT_CA_G3_SHA256 =
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:" +
  "7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79";

/**
 * The pinned root. A test compares its fingerprint with the published one.
 * @return {X509Certificate} Apple Root CA - G3.
 */
export const appleRootCertificate = (): X509Certificate =>
  new X509Certificate(APPLE_ROOT_CA_G3_PEM);

// The marker extensions Apple puts on its App Store signing certificates, as
// DER object identifiers: 1.2.840.113635.100.6.11.1 on the leaf (App Store
// receipt signing) and 1.2.840.113635.100.6.2.1 on the intermediate (Apple
// Worldwide Developer Relations). A chain from the same root for another
// purpose has neither, so it is refused.
const LEAF_MARKER = Buffer.from("060a2a864886f76364060b01", "hex");
const INTERMEDIATE_MARKER = Buffer.from("060a2a864886f76364060201", "hex");

const MAX_JWS_LENGTH = 200_000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

/**
 * A refused Apple JWS. `step` names the check that failed, for the log: it
 * holds no payload data.
 */
export class AppleJwsError extends Error {
  /**
   * @param {string} step The check that failed.
   * @param {string} message What was wrong.
   */
  constructor(readonly step: string, message: string) {
    super(message);
    this.name = "AppleJwsError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decodeJson = (part: string, step: string): Record<string, unknown> => {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new AppleJwsError(step, "Not base64url JSON.");
  }
  if (!isRecord(value)) throw new AppleJwsError(step, "Not a JSON object.");
  return value;
};

const validAt = (certificate: X509Certificate, atMs: number): boolean =>
  Date.parse(certificate.validFrom) <= atMs + CLOCK_SKEW_MS &&
  Date.parse(certificate.validTo) > atMs;

export interface AppleJwsOptions {
  /** Root to trust. Tests pass their own; production uses Apple Root CA G3. */
  root?: X509Certificate;
  nowMs?: number;
  /**
   * Payload fields that hold the signing time in milliseconds. Certificates
   * are checked at that time, because a stored app transaction can be older
   * than its leaf certificate's lifetime. Without one, they are checked now.
   */
  signedAtFields?: readonly string[];
}

/**
 * Verifies an App Store signed JWS (ES256, `x5c` chain of leaf, intermediate
 * and root) and returns its payload. The checks are the ones Apple documents
 * for App Store Server Notifications V2: the root is Apple Root CA G3, each
 * certificate is signed by the next, the leaf and the intermediate carry
 * Apple's App Store markers, all were valid when the payload was signed, and
 * the leaf key signed the header and payload. Revocation (OCSP) is not
 * checked.
 * @param {string} jws The compact JWS.
 * @param {AppleJwsOptions} options Root, clock and signing-time fields.
 * @return {object} The verified payload.
 */
export const verifyAppleJws = (
  jws: unknown,
  options: AppleJwsOptions = {}
): Record<string, unknown> => {
  if (typeof jws !== "string" || !jws.length || jws.length > MAX_JWS_LENGTH) {
    throw new AppleJwsError("format", "Missing or oversized JWS.");
  }
  const parts = jws.split(".");
  if (parts.length !== 3 || parts.some((part) => !part.length)) {
    throw new AppleJwsError("format", "Not a compact JWS.");
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  const header = decodeJson(encodedHeader, "header");
  if (header["alg"] !== "ES256") {
    throw new AppleJwsError("header", "Unexpected algorithm.");
  }
  const x5c = header["x5c"];
  if (
    !Array.isArray(x5c) ||
    x5c.length !== 3 ||
    x5c.some((item) => typeof item !== "string")
  ) {
    throw new AppleJwsError("chain", "Expected three certificates.");
  }

  let leaf: X509Certificate;
  let intermediate: X509Certificate;
  let presentedRoot: X509Certificate;
  try {
    [leaf, intermediate, presentedRoot] = (x5c as string[]).map(
      (item) => new X509Certificate(Buffer.from(item, "base64"))
    );
  } catch {
    throw new AppleJwsError("chain", "Unreadable certificate.");
  }

  const root = options.root ?? appleRootCertificate();
  if (presentedRoot.fingerprint256 !== root.fingerprint256) {
    throw new AppleJwsError("root", "Chain does not end at the trusted root.");
  }
  if (
    !intermediate.ca ||
    !intermediate.checkIssued(root) ||
    !intermediate.verify(root.publicKey) ||
    !leaf.checkIssued(intermediate) ||
    !leaf.verify(intermediate.publicKey)
  ) {
    throw new AppleJwsError("chain", "Certificates do not sign each other.");
  }
  if (
    !leaf.raw.includes(LEAF_MARKER) ||
    !intermediate.raw.includes(INTERMEDIATE_MARKER)
  ) {
    throw new AppleJwsError("purpose", "Not App Store signing certificates.");
  }

  const signature = Buffer.from(encodedSignature, "base64url");
  let signed = false;
  try {
    signed = signature.length === 64 && verify(
      "sha256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`, "ascii"),
      {key: leaf.publicKey, dsaEncoding: "ieee-p1363"},
      signature
    );
  } catch {
    signed = false;
  }
  if (!signed) throw new AppleJwsError("signature", "Signature mismatch.");

  // Only now is the payload trusted, including its signing time.
  const payload = decodeJson(encodedPayload, "payload");
  const nowMs = options.nowMs ?? Date.now();
  const signedAt = (options.signedAtFields ?? [])
    .map((field) => payload[field])
    .find((value): value is number =>
      typeof value === "number" && Number.isFinite(value) && value > 0);
  if (signedAt !== undefined && signedAt > nowMs + CLOCK_SKEW_MS) {
    throw new AppleJwsError("time", "Signed in the future.");
  }
  const checkedAt = signedAt ?? nowMs;
  if (![leaf, intermediate, root].every((item) => validAt(item, checkedAt))) {
    throw new AppleJwsError("validity", "Certificate not valid at signing.");
  }
  return payload;
};
