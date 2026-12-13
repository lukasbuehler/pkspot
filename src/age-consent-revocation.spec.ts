// @vitest-environment node
import { FieldValue } from "firebase-admin/firestore";
import { describe, expect, it } from "vitest";
import {
  conclusiveStoreSignal,
  decideRevocation,
  hasConsentRevocation,
  parseRevokedInstallCsv,
  storeIdentifierHash,
  validStoreIdentifier,
} from "../functions/src/ageConsentRevocation";
import {
  buildServerAgePolicy,
  sanitizeNativeAgeSignal,
  storeAgePolicyWrite,
} from "../functions/src/agePolicy";

const REVOKED_AT = Date.UTC(2026, 11, 13, 10, 0, 0);
const stamp = (ms: number) => ({ toMillis: () => ms });

const iosPolicy = (overrides: Record<string, unknown> = {}) => ({
  source: "ios_declared_age_range",
  platform: "ios",
  participation_state: "allowed",
  age_band: "13_to_15",
  signal_updated_at: stamp(REVOKED_AT - 60_000),
  ...overrides,
});

describe("withdrawn parent approval: the decision per account", () => {
  it("applies when the last store signal is older than the revocation", () => {
    expect(decideRevocation(iosPolicy(), "ios", REVOKED_AT)).toBe("apply");
  });

  it("applies when the account has no signal time at all", () => {
    expect(
      decideRevocation(iosPolicy({ signal_updated_at: undefined }), "ios", REVOKED_AT),
    ).toBe("apply");
  });

  it("leaves an account the store reported again after the revocation", () => {
    // Google's list can be days old: a parent may have approved again since.
    expect(
      decideRevocation(
        iosPolicy({ signal_updated_at: stamp(REVOKED_AT + 1) }),
        "ios",
        REVOKED_AT,
      ),
    ).toBe("superseded");
  });

  it("leaves an account that relies on the other store or on none", () => {
    expect(decideRevocation(iosPolicy(), "android", REVOKED_AT)).toBe("other_source");
    expect(
      decideRevocation(iosPolicy({ source: "oneid_age_check" }), "ios", REVOKED_AT),
    ).toBe("other_source");
    expect(decideRevocation(undefined, "ios", REVOKED_AT)).toBe("no_policy");
    expect(decideRevocation("allowed", "ios", REVOKED_AT)).toBe("no_policy");
  });

  it("does not apply the same or an older notice twice", () => {
    const restricted = iosPolicy({
      participation_state: "needs_parental_consent",
      consent_revocation: { platform: "ios", revoked_at: stamp(REVOKED_AT) },
    });
    expect(decideRevocation(restricted, "ios", REVOKED_AT)).toBe("already_applied");
    expect(decideRevocation(restricted, "ios", REVOKED_AT - 5_000)).toBe("already_applied");
  });

  it("applies a newer notice over an older recorded one", () => {
    const restricted = iosPolicy({
      consent_revocation: { platform: "ios", revoked_at: stamp(REVOKED_AT - 86_400_000) },
    });
    expect(decideRevocation(restricted, "ios", REVOKED_AT)).toBe("apply");
  });

  it("uses the same rule for Google", () => {
    const android = iosPolicy({ source: "android_play_age_signals", platform: "android" });
    expect(decideRevocation(android, "android", REVOKED_AT)).toBe("apply");
    expect(decideRevocation(android, "ios", REVOKED_AT)).toBe("other_source");
  });
});

describe("withdrawn parent approval: what a new store signal does", () => {
  const signal = (overrides: Record<string, unknown> = {}) =>
    sanitizeNativeAgeSignal({
      platform: "android",
      source: "android_play_age_signals",
      available: true,
      response: "shared",
      ageSignalsStatus: "shared",
      ageLower: 13,
      ageUpper: 15,
      ageRangeSource: "tier_b",
      ...overrides,
    });
  const policyFor = (value: ReturnType<typeof signal>) =>
    buildServerAgePolicy(value, {
      appId: "app",
      signalVersion: 3,
      clientIntegrity: "play_integrity_request_bound",
      cryptographicallyBound: true,
    });

  it("only a signal with an age range can end a revocation", () => {
    expect(conclusiveStoreSignal(signal())).toBe(true);
    expect(
      conclusiveStoreSignal(
        signal({ response: "declined", ageSignalsStatus: "not_shared", ageLower: undefined, ageUpper: undefined }),
      ),
    ).toBe(false);
    expect(conclusiveStoreSignal(signal({ available: false, response: "unavailable" }))).toBe(false);
    expect(conclusiveStoreSignal(signal({ response: undefined }))).toBe(false);
  });

  it("clears the recorded revocation on a normal store write", () => {
    const write = storeAgePolicyWrite(policyFor(signal()), {}, "now");
    expect(write["consent_revocation"]).toEqual(FieldValue.delete());
    expect(write["participation_state"]).toBe("allowed");
  });

  it("keeps the restriction when the revocation stands", () => {
    const write = storeAgePolicyWrite(policyFor(signal()), {}, "now", {
      keepConsentRevocation: true,
    });
    expect("consent_revocation" in write).toBe(false);
    expect(write["participation_state"]).toBe("needs_parental_consent");
    expect(write["adult_eligibility"]).toBe("not_verified");
  });

  it("never lets a kept revocation leave an adult verified", () => {
    const adult = policyFor(
      signal({ ageLower: 18, ageUpper: undefined, ageRangeSource: "tier_c" }),
    );
    expect(adult.adult_eligibility).toBe("verified");
    const write = storeAgePolicyWrite(adult, {}, "now", { keepConsentRevocation: true });
    expect(write["adult_eligibility"]).toBe("not_verified");
    expect(write["participation_state"]).toBe("needs_parental_consent");
  });

  it("recognizes a recorded revocation", () => {
    expect(hasConsentRevocation({ consent_revocation: { platform: "ios" } })).toBe(true);
    expect(hasConsentRevocation({ participation_state: "needs_parental_consent" })).toBe(false);
    expect(hasConsentRevocation({ consent_revocation: null })).toBe(false);
    expect(hasConsentRevocation(undefined)).toBe(false);
  });
});

describe("withdrawn parent approval: store identifiers", () => {
  it("hashes per store, so the raw value is never the key", () => {
    const ios = storeIdentifierHash("ios", "704407361003321093");
    expect(ios).toMatch(/^[0-9a-f]{64}$/);
    expect(ios).not.toContain("704407361003321093");
    expect(storeIdentifierHash("ios", "704407361003321093")).toBe(ios);
    expect(storeIdentifierHash("android", "704407361003321093")).not.toBe(ios);
    // Fixed vector, computed with `shasum -a 256` over
    // "pkspot-store-link-v1:ios:704407361003321093": a change to the hash
    // would orphan every stored link.
    expect(ios).toBe(
      "4da7b74ec900d8c27da9ef5ff1280f40ff3428286c60d75b25ed460863f27e65",
    );
  });

  it("accepts short printable tokens only", () => {
    expect(validStoreIdentifier("704407361003321093")).toBe(true);
    expect(validStoreIdentifier("a1b2C3-d4_e5.f6")).toBe(true);
    for (const value of ["", "abc", "has space", "new\nline", "x".repeat(201), 42, null, undefined]) {
      expect(validStoreIdentifier(value)).toBe(false);
    }
  });
});

describe("withdrawn parent approval: Google's revoked approvals file", () => {
  it("finds the install and time columns by their header", () => {
    const csv = [
      "﻿Revocation date,Install ID,Country",
      "2026-12-01T08:30:00Z,install-aaaa-1111,US",
      "\"2026-12-02T09:00:00Z\",\"install-bbbb-2222\",US",
    ].join("\r\n");
    expect(parseRevokedInstallCsv(csv)).toEqual({
      rows: [
        { installId: "install-aaaa-1111", revokedAtMs: Date.UTC(2026, 11, 1, 8, 30) },
        { installId: "install-bbbb-2222", revokedAtMs: Date.UTC(2026, 11, 2, 9, 0) },
      ],
      skipped: 0,
      columns: { install: "Install ID", time: "Revocation date" },
    });
  });

  it("reads epoch times in seconds or milliseconds", () => {
    const csv = "installId,revokedTime\ninstall-1,1796457600\ninstall-2,1796457600000\n";
    expect(parseRevokedInstallCsv(csv).rows).toEqual([
      { installId: "install-1", revokedAtMs: 1796457600000 },
      { installId: "install-2", revokedAtMs: 1796457600000 },
    ]);
  });

  it("reads a file without a header as one install per line", () => {
    expect(parseRevokedInstallCsv("install-aaaa\ninstall-bbbb\n\n")).toEqual({
      rows: [{ installId: "install-aaaa" }, { installId: "install-bbbb" }],
      skipped: 0,
      columns: { install: null, time: null },
    });
  });

  it("keeps a row whose time cannot be read, without a time", () => {
    const csv = "install_id,date\ninstall-aaaa,soon\n";
    expect(parseRevokedInstallCsv(csv).rows).toEqual([{ installId: "install-aaaa" }]);
  });

  it("counts rows without a usable install ID instead of guessing", () => {
    const csv = "install_id,date\n,2026-12-01\nhas space,2026-12-01\ninstall-ok,2026-12-01\n";
    const result = parseRevokedInstallCsv(csv);
    expect(result.rows.map((row) => row.installId)).toEqual(["install-ok"]);
    expect(result.skipped).toBe(2);
  });

  it("recognizes the header spellings and reports the columns it used", () => {
    for (const name of ["Install ID", "install_id", "installId", "Play Install ID", "Installation IDs"]) {
      const result = parseRevokedInstallCsv(`Country,${name}\nUS,install-aaaa\n`);
      expect(result.columns.install).toBe(name);
      expect(result.rows).toEqual([{ installId: "install-aaaa" }]);
    }
  });

  it("returns nothing for an empty file", () => {
    expect(parseRevokedInstallCsv("")).toEqual({
      rows: [],
      skipped: 0,
      columns: { install: null, time: null },
    });
    expect(parseRevokedInstallCsv("Install ID,Revoked\n")).toEqual({
      rows: [],
      skipped: 0,
      columns: { install: "Install ID", time: "Revoked" },
    });
  });
});
