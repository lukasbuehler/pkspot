// @vitest-environment node
import { X509Certificate } from "node:crypto";
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";
import {
  APPLE_ROOT_CA_G3_SHA256,
  AppleJwsError,
  appleRootCertificate,
  verifyAppleJws,
} from "../functions/src/appleJws";

interface Fixture {
  rootPem: string;
  x5c: string[];
  sign: (
    payload: Record<string, unknown>,
    overrides?: { alg?: string; x5c?: string[]; tamper?: boolean },
  ) => string;
}
const { createAppleJwsFixture } = createRequire(import.meta.url)(
  "../scripts/testing/apple-jws-fixture.cjs",
) as {
  createAppleJwsFixture: (options?: {
    leafMarker?: boolean;
    intermediateMarker?: boolean;
  }) => Fixture;
};

const failedStep = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof AppleJwsError) return error.step;
    throw error;
  }
  return "accepted";
};

describe("Apple JWS verification", () => {
  let fixture: Fixture;
  let root: X509Certificate;
  const now = Date.now();

  beforeAll(() => {
    fixture = createAppleJwsFixture();
    root = new X509Certificate(fixture.rootPem);
  });

  it("pins Apple Root CA G3 by its published fingerprint", () => {
    const pinned = appleRootCertificate();
    expect(pinned.fingerprint256).toBe(APPLE_ROOT_CA_G3_SHA256);
    expect(pinned.subject).toContain("Apple Root CA - G3");
    expect(Date.parse(pinned.validTo)).toBeGreaterThan(now);
  });

  it("returns the payload of a correctly signed chain", () => {
    const jws = fixture.sign({ notificationType: "TEST", signedDate: now });
    expect(
      verifyAppleJws(jws, { root, nowMs: now, signedAtFields: ["signedDate"] }),
    ).toEqual({ notificationType: "TEST", signedDate: now });
  });

  it("refuses a chain that does not end at Apple's root", () => {
    // The default root is Apple's: a chain from any other root must fail.
    expect(failedStep(() => verifyAppleJws(fixture.sign({ a: 1 })))).toBe(
      "root",
    );
  });

  it("refuses a payload that was changed after signing", () => {
    const jws = fixture.sign({ a: 1 }, { tamper: true });
    expect(failedStep(() => verifyAppleJws(jws, { root }))).toBe("signature");
  });

  it("refuses a signature from a key outside the chain", () => {
    const other = createAppleJwsFixture();
    const jws = other.sign({ a: 1 }, { x5c: fixture.x5c });
    expect(failedStep(() => verifyAppleJws(jws, { root }))).toBe("signature");
  });

  it("refuses a leaf placed under another chain's intermediate", () => {
    const other = createAppleJwsFixture();
    const jws = other.sign(
      { a: 1 },
      { x5c: [other.x5c[0], fixture.x5c[1], fixture.x5c[2]] },
    );
    expect(failedStep(() => verifyAppleJws(jws, { root }))).toBe("chain");
  });

  it("refuses certificates without Apple's App Store markers", () => {
    for (const options of [{ leafMarker: false }, { intermediateMarker: false }]) {
      const plain = createAppleJwsFixture(options);
      expect(
        failedStep(() =>
          verifyAppleJws(plain.sign({ a: 1 }), {
            root: new X509Certificate(plain.rootPem),
          }),
        ),
      ).toBe("purpose");
    }
  });

  it("refuses other algorithms, including none", () => {
    for (const alg of ["none", "HS256", "RS256"]) {
      expect(
        failedStep(() => verifyAppleJws(fixture.sign({ a: 1 }, { alg }), { root })),
      ).toBe("header");
    }
  });

  it("refuses a chain of the wrong length", () => {
    const jws = fixture.sign({ a: 1 }, { x5c: fixture.x5c.slice(0, 2) });
    expect(failedStep(() => verifyAppleJws(jws, { root }))).toBe("chain");
  });

  it("checks certificate validity at the signing time", () => {
    const elevenYears = 11 * 365 * 24 * 60 * 60 * 1000;
    const jws = fixture.sign({ receiptCreationDate: now });
    // Verified long after the certificates expired, but signed while valid.
    expect(
      verifyAppleJws(jws, {
        root,
        nowMs: now + elevenYears,
        signedAtFields: ["receiptCreationDate"],
      }),
    ).toEqual({ receiptCreationDate: now });
    // Without a signing time the certificates must be valid now.
    expect(
      failedStep(() => verifyAppleJws(jws, { root, nowMs: now + elevenYears })),
    ).toBe("validity");
  });

  it("refuses a signing time in the future", () => {
    const jws = fixture.sign({ signedDate: now + 60 * 60 * 1000 });
    expect(
      failedStep(() =>
        verifyAppleJws(jws, { root, nowMs: now, signedAtFields: ["signedDate"] }),
      ),
    ).toBe("time");
  });

  it("refuses anything that is not a compact JWS", () => {
    for (const value of [undefined, 7, "", "a.b", "a..c", "x".repeat(200_001)]) {
      expect(failedStep(() => verifyAppleJws(value, { root }))).toBe("format");
    }
  });
});
