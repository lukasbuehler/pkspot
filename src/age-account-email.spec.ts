// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  ageEmailLanguage,
  ageEmailRecipient,
  ageNoticeKind,
  buildAgeAccountEmail,
  type AgeEmailKind,
} from "../functions/src/ageAccountEmail";

const due = Date.UTC(2027, 0, 31, 12);
const kinds: AgeEmailKind[] = [
  "held_declared",
  "held_platform",
  "deletion_reminder",
  "deleted",
  "lifted",
  "adult_features_off",
];

describe("age account emails", () => {
  it("speaks neutrally about the account and gives parents a data-rights contact", () => {
    const email = buildAgeAccountEmail({
      kind: "held_declared",
      to: "kid@example.org",
      name: "Sky",
      deletionDueMs: due,
    })!;
    expect(email.to).toEqual(["kid@example.org"]);
    expect(email.from).toBe("PK Spot <support@pkspot.app>");
    expect(email.subject).toBe("Your PK Spot account is suspended");
    expect(email.text).toContain('This is about the PK Spot account "Sky".');
    expect(email.text).toContain("The person using it said they are under 13.");
    expect(email.text).toContain("January 31, 2027");
    expect(email.text).toContain("https://pkspot.app/en/settings/account");
    expect(email.text).toContain(
      "If you are a parent or guardian, you can contact us at support@pkspot.app",
    );
  });

  it("links only to the in-app account page, and only in under-13 notices", () => {
    for (const kind of kinds) {
      const email = buildAgeAccountEmail({ kind, to: "a@example.org", deletionDueMs: due, store: "Apple" })!;
      const links = email.text.match(/https?:\/\/\S+/g) ?? [];
      const under13 = kind === "held_declared" || kind === "held_platform" || kind === "deletion_reminder";
      expect(links).toEqual(under13 ? ["https://pkspot.app/en/settings/account"] : []);
      expect(email.text).not.toMatch(/<img|utm_|unsubscribe/i);
    }
  });

  it("names the store that reported under 13", () => {
    const email = buildAgeAccountEmail({
      kind: "held_platform",
      to: "a@example.org",
      deletionDueMs: due,
      store: "Google Play",
    })!;
    expect(email.text).toContain("Google Play reports that this account belongs to someone under 13.");
    expect(email.text).toContain("If Google Play reports a different age before then, the suspension ends.");
  });

  it.each(["de", "fr", "it", "es", "nl"])("writes every email in %s, with the date in that language", (locale) => {
    for (const kind of kinds) {
      const english = buildAgeAccountEmail({ kind, to: "a@example.org", deletionDueMs: due, store: "Apple" })!;
      const email = buildAgeAccountEmail({ kind, to: "a@example.org", locale, deletionDueMs: due, store: "Apple" })!;
      expect(email.subject).not.toBe(english.subject);
      expect(email.text).not.toBe(english.text);
      if (kind === "held_declared") {
        expect(email.text).toContain(`https://pkspot.app/${locale}/settings/account`);
        expect(email.text).toContain("2027");
      }
    }
  });

  it("uses English for unknown languages and the stored base language otherwise", () => {
    expect(ageEmailLanguage(undefined)).toBe("en");
    expect(ageEmailLanguage("pt-BR")).toBe("en");
    expect(ageEmailLanguage("de-CH")).toBe("de");
  });

  it("keeps a display name on one line", () => {
    const email = buildAgeAccountEmail({ kind: "lifted", to: "a@example.org", name: "A\r\nBcc: x@y.z" })!;
    expect(email.text.split("\n\n")[0]).toBe('This is about the PK Spot account "A Bcc: x@y.z".');
  });

  it("sends nothing for a dated notice without its date", () => {
    expect(buildAgeAccountEmail({ kind: "held_declared", to: "a@example.org" })).toBeNull();
  });

  it("goes only to a verified, single address", () => {
    expect(ageEmailRecipient({ email: "a@example.org", emailVerified: true })).toBe("a@example.org");
    expect(ageEmailRecipient({ email: "a@example.org", emailVerified: false })).toBeUndefined();
    expect(ageEmailRecipient({ email: "a@example.org" })).toBeUndefined();
    expect(ageEmailRecipient({ email: "a@example.org, b@example.org", emailVerified: true })).toBeUndefined();
    expect(ageEmailRecipient(undefined)).toBeUndefined();
  });

  it("picks the email from how the age record changed", () => {
    expect(ageNoticeKind({}, { deletion_due_raw_ms: due })).toBe("held_declared");
    expect(ageNoticeKind({}, { deletion_due_raw_ms: due, deletion_reason: "platform_under_13" })).toBe("held_platform");
    expect(ageNoticeKind({ deletion_due_raw_ms: due }, {})).toBe("lifted");
    expect(ageNoticeKind({ deletion_due_raw_ms: due }, undefined)).toBeNull();
    expect(ageNoticeKind({ deletion_due_raw_ms: due }, { deletion_due_raw_ms: due })).toBeNull();
    expect(
      ageNoticeKind(
        { age_eligibility: { adult_features: "allowed" } },
        { age_eligibility: { adult_features: "suspended" } },
      ),
    ).toBe("adult_features_off");
    // A travel pause is temporary and sends nothing.
    expect(
      ageNoticeKind(
        { age_eligibility: { adult_features: "allowed" } },
        { age_eligibility: { adult_features: "paused" } },
      ),
    ).toBeNull();
  });
});
