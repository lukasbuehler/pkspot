// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  ageEmailLanguage,
  ageEmailRecipient,
  ageNoticeKind,
  buildAgeAccountEmail,
  type AgeEmailKind,
} from "../functions/src/ageAccountEmail";
import { EMAIL_FOOTER } from "../functions/src/emailFooter";

const due = Date.UTC(2027, 0, 31, 12);
const extra = { store: "Apple" as const, region: "AU", minimumAge: 16 };
const kinds: AgeEmailKind[] = [
  "held_declared",
  "held_platform",
  "held_regional",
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

  it("links only to the in-app account page, and only in suspension notices", () => {
    for (const kind of kinds) {
      const email = buildAgeAccountEmail({ kind, to: "a@example.org", deletionDueMs: due, ...extra })!;
      const links = email.text.match(/https?:\/\/\S+/g) ?? [];
      const held = kind.startsWith("held_") || kind === "deletion_reminder";
      expect(links).toEqual(held ? ["https://pkspot.app/en/settings/account"] : []);
      expect(email.text).not.toMatch(/<img|utm_|unsubscribe/i);
    }
  });

  it.each(["en", "de", "fr", "it", "es", "nl"])("ends every email in %s with the company footer", (locale) => {
    for (const kind of kinds) {
      const email = buildAgeAccountEmail({ kind, to: "a@example.org", locale, deletionDueMs: due, ...extra })!;
      expect(email.text.endsWith(`\n\n${EMAIL_FOOTER}`)).toBe(true);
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

  it("names the country and the minimum age for a minimum-age suspension", () => {
    const email = buildAgeAccountEmail({
      kind: "held_regional",
      to: "a@example.org",
      deletionDueMs: due,
      region: "AU",
      minimumAge: 16,
    })!;
    expect(email.subject).toBe("Your PK Spot account is suspended");
    expect(email.text).toContain(
      "Where you live (Australia), PK Spot accounts are for people aged 16 and over",
    );
    expect(email.text).toContain("If you are 16 or older, you can confirm your age");
    expect(email.text).toContain("you are welcome back once you are 16.");
    expect(email.text).toContain("support@pkspot.app");
    const german = buildAgeAccountEmail({
      kind: "held_regional",
      to: "a@example.org",
      locale: "de",
      deletionDueMs: due,
      region: "AU",
      minimumAge: 16,
    })!;
    expect(german.text).toContain("Dort, wo du lebst (Australien)");
    // Without the rule it cannot say which law applies, so nothing is sent.
    expect(buildAgeAccountEmail({ kind: "held_regional", to: "a@example.org", deletionDueMs: due }))
      .toBeNull();
  });

  it("states the days actually left in the reminder", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const reminder = (daysLeft: number, locale?: string) =>
      buildAgeAccountEmail({
        kind: "deletion_reminder",
        to: "a@example.org",
        locale,
        deletionDueMs: due,
        nowMs: due - daysLeft * DAY,
      })!;
    expect(reminder(7).subject).toBe("Your PK Spot account will be deleted in 7 days");
    expect(reminder(7).text).toContain("will be deleted on January 31, 2027, in 7 days.");
    // A reminder that only got through later: a started day counts.
    expect(reminder(2.5).subject).toBe("Your PK Spot account will be deleted in 3 days");
    expect(reminder(2.5).text).toContain("in 3 days.");
    expect(reminder(1).subject).toBe("Your PK Spot account will be deleted in 1 day");
    expect(reminder(0.2).subject).toBe("Your PK Spot account will be deleted in 1 day");
    expect(reminder(3, "de").subject).toBe("Dein PK Spot-Konto wird in 3 Tagen gelöscht");
    expect(reminder(1, "de").text).toContain("also in 1 Tag.");
    expect(reminder(3, "fr").subject).toBe("Ton compte PK Spot sera supprimé dans 3 jours");
    expect(reminder(3, "it").subject).toBe("Il tuo account PK Spot verrà eliminato tra 3 giorni");
    expect(reminder(3, "es").text).toContain("dentro de 3 días.");
    expect(reminder(1, "nl").subject).toBe("Je PK Spot-account wordt over 1 dag verwijderd");
  });

  it.each(["de", "fr", "it", "es", "nl"])("writes every email in %s, with the date in that language", (locale) => {
    for (const kind of kinds) {
      const english = buildAgeAccountEmail({ kind, to: "a@example.org", deletionDueMs: due, ...extra })!;
      const email = buildAgeAccountEmail({ kind, to: "a@example.org", locale, deletionDueMs: due, ...extra })!;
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
    expect(ageNoticeKind({}, { deletion_due_raw_ms: due, deletion_reason: "regional_minimum_age" }))
      .toBe("held_regional");
    // A hold that switches reason keeps its dates and sends nothing new.
    expect(
      ageNoticeKind(
        { deletion_due_raw_ms: due, deletion_reason: "platform_under_13" },
        { deletion_due_raw_ms: due, deletion_reason: "regional_minimum_age" },
      ),
    ).toBeNull();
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
