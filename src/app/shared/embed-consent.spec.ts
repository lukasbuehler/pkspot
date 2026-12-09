import { describe, expect, it } from "vitest";
import {
  EMBED_CONSENT_MAX_AGE_MS,
  EMBED_CONSENT_VERSION,
  clearEmbedConsent,
  embedConsentStorageKey,
  embedContentRef,
  embeddingSiteName,
  embeddingSiteOrigin,
  followsSiteConsent,
  hasEmbedConsent,
  privacyPolicyPath,
  isEmbeddedContext,
  readEmbedConsent,
  storeEmbedConsent,
} from "./embed-consent";

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

function fakeWindow(options: {
  href: string;
  framed: boolean;
  ancestors?: string[];
  referrer?: string;
}) {
  const self = {};
  const ancestors = options.ancestors;
  return {
    self,
    top: options.framed ? {} : self,
    location: {
      href: options.href,
      pathname: new URL(options.href).pathname,
      ancestorOrigins: ancestors
        ? { length: ancestors.length, item: (index: number) => ancestors[index] ?? null }
        : undefined,
    },
    document: { referrer: options.referrer ?? "" },
  } as unknown as Window;
}

describe("embed consent", () => {
  const now = Date.UTC(2026, 11, 7);

  it("treats frames and /embedded pages as embedded", () => {
    expect(isEmbeddedContext(fakeWindow({ href: "https://pkspot.app/de/map", framed: true }))).toBe(true);
    expect(isEmbeddedContext(fakeWindow({ href: "https://pkspot.app/de/embedded/map", framed: false }))).toBe(true);
    expect(isEmbeddedContext(fakeWindow({ href: "https://pkspot.app/de/embed", framed: false }))).toBe(false);
  });

  it("keys the choice by the top site, then the referrer", () => {
    const href = "https://pkspot.app/en/embedded/map";
    expect(embeddingSiteOrigin(fakeWindow({ href, framed: true, ancestors: ["https://inner.example", "https://www.club.example"] })))
      .toBe("https://www.club.example");
    expect(embeddingSiteOrigin(fakeWindow({ href, framed: true, referrer: "https://club.example/page?x=1" })))
      .toBe("https://club.example");
    expect(embeddingSiteOrigin(fakeWindow({ href, framed: true }))).toBeNull();
    expect(embeddingSiteOrigin(fakeWindow({ href, framed: true, ancestors: ["null"] }))).toBeNull();
    expect(embeddingSiteName("https://www.club.example")).toBe("club.example");
  });

  it("remembers a choice per site, for one version and six months", () => {
    const storage = new MemoryStorage();
    storeEmbedConsent(storage, "https://a.example", now);
    expect(readEmbedConsent(storage, "https://a.example", now + 1000)).toBe(true);
    expect(readEmbedConsent(storage, "https://b.example", now)).toBe(false);
    expect(readEmbedConsent(storage, "https://a.example", now + EMBED_CONSENT_MAX_AGE_MS)).toBe(false);

    storage.setItem(embedConsentStorageKey("https://a.example"), JSON.stringify({ v: EMBED_CONSENT_VERSION - 1, at: now }));
    expect(readEmbedConsent(storage, "https://a.example", now)).toBe(false);

    storeEmbedConsent(storage, "https://a.example", now);
    clearEmbedConsent(storage, "https://a.example");
    expect(readEmbedConsent(storage, "https://a.example", now)).toBe(false);
  });

  it("stores nothing when the site is unknown or storage is blocked", () => {
    const storage = new MemoryStorage();
    storeEmbedConsent(storage, null, now);
    expect(readEmbedConsent(storage, null, now)).toBe(false);
    expect(() => storeEmbedConsent({ setItem: () => { throw new Error("blocked"); } }, "https://a.example", now)).not.toThrow();
    expect(readEmbedConsent(null, "https://a.example", now)).toBe(false);
  });

  it("uses accepted terms only in a frame on PK Spot's own site", () => {
    const href = "https://pkspot.app/en/embedded/map";
    const own = fakeWindow({ href, framed: true, ancestors: ["https://pkspot.app"] });
    const other = fakeWindow({ href, framed: true, ancestors: ["https://club.example"] });
    expect(hasEmbedConsent(own, null, true, now)).toBe(true);
    expect(hasEmbedConsent(other, null, true, now)).toBe(false);
    expect(hasEmbedConsent(own, null, false, now)).toBe(false);
    // There, withdrawing a stored choice would not stop anything, so the
    // Privacy dialog does not offer it.
    expect(followsSiteConsent(own, true)).toBe(true);
    expect(followsSiteConsent(other, true)).toBe(false);
    const direct = fakeWindow({ href, framed: false });
    expect(followsSiteConsent(direct, true)).toBe(true);
    expect(followsSiteConsent(direct, false)).toBe(false);
  });

  it("describes regular pages that another site framed", () => {
    expect(embedContentRef("/en/map", "?safe-area=59,0,34,0")).toEqual({ kind: "map", id: null, count: 0, showsMap: true });
    expect(embedContentRef("/de", "")).toMatchObject({ kind: "map" });
    expect(embedContentRef("/de/events/swiss-jam", "")).toEqual({ kind: "selection", id: null, count: 0, showsMap: false });
  });

  it("links the privacy policy in the page's language", () => {
    expect(privacyPolicyPath("/de/embedded/map")).toBe("/de/privacy-policy");
    expect(privacyPolicyPath("/en/map")).toBe("/en/privacy-policy");
    expect(privacyPolicyPath("/embedded/events")).toBe("/privacy-policy");
  });

  it("describes each embed URL", () => {
    expect(embedContentRef("/en/embedded/map", "?showGeolocation=true")).toEqual({ kind: "map", id: null, count: 0, showsMap: true });
    expect(embedContentRef("/embedded/events/wpf-camp/map", "")).toMatchObject({ kind: "event-map", id: "wpf-camp" });
    expect(embedContentRef("/embedded/event/abc", "")).toMatchObject({ kind: "event-map", id: "abc" });
    expect(embedContentRef("/de/embedded/events/abc", "?showHeader=true")).toMatchObject({ kind: "event", id: "abc", showsMap: false });
    expect(embedContentRef("/embedded/events", "?countries=CH")).toMatchObject({ kind: "events" });
    const community = new URLSearchParams({ refs: JSON.stringify([{ kind: "community", id: "basel" }]), showMap: "false" });
    expect(embedContentRef("/embedded/results", `?${community}`)).toMatchObject({ kind: "community", id: "basel" });
    const spots = new URLSearchParams({ refs: JSON.stringify([{ kind: "spot", id: "a" }, { kind: "spot", id: "b" }]) });
    expect(embedContentRef("/embedded/results", `?${spots}`)).toEqual({ kind: "spots", id: null, count: 2, showsMap: true });
    const one = new URLSearchParams({ refs: JSON.stringify([{ kind: "spot", id: "a" }]), showMap: "false" });
    expect(embedContentRef("/embedded/results", `?${one}`)).toEqual({ kind: "spots", id: "a", count: 1, showsMap: false });
  });
});
