import { parseEmbedReferences } from "./embed-selection";

/**
 * Click-to-load consent for PK Spot inside frames on other websites.
 *
 * Inside a frame, nothing from Google, Typesense or any other service loads
 * until the visitor chooses to load the content. Only the PK Spot hosting
 * (Cloudflare and Google Cloud) has served the frame by then. The choice is
 * stored per embedding website, in the frame's own storage, and never shared
 * across sites. Frames never run analytics.
 */

/**
 * Bump this whenever the services named in the embed dialog change, so every
 * visitor is asked again.
 */
export const EMBED_CONSENT_VERSION = 1;

/** A stored choice is asked again after about six months. */
export const EMBED_CONSENT_MAX_AGE_MS = 183 * 24 * 60 * 60 * 1000;

const STORAGE_PREFIX = "pkspot:embed-consent:";

type FrameWindow = Pick<Window, "self" | "top" | "location" | "document">;

interface StoredEmbedConsent {
  v: number;
  at: number;
}

export function isFramed(win: Pick<Window, "self" | "top">): boolean {
  try {
    return win.self !== win.top;
  } catch {
    // Reading `top` across origins can throw in old browsers; that is a frame.
    return true;
  }
}

/** An `/embedded/...` page, framed or opened on its own. */
export function isEmbeddedPath(pathname: string): boolean {
  return /\/embedded(\/|$)/.test(pathname);
}

export function isEmbeddedContext(win: FrameWindow): boolean {
  return isFramed(win) || isEmbeddedPath(win.location.pathname);
}

function originOf(value: string | null | undefined): string | null {
  if (!value || value === "null") return null;
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * The website the visitor is on: the top page's origin when the browser tells
 * us, else the embedding page from the referrer. Null when it cannot be read,
 * for example with `referrerpolicy="no-referrer"`; then nothing is stored.
 */
export function embeddingSiteOrigin(win: FrameWindow): string | null {
  if (!isFramed(win)) return originOf(win.location.href);
  const ancestors = (win.location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  if (ancestors && ancestors.length > 0) {
    return originOf(ancestors.item(ancestors.length - 1));
  }
  return originOf(win.document.referrer);
}

/** The host name shown in the dialog, without `www.`. */
export function embeddingSiteName(origin: string | null): string | null {
  if (!origin) return null;
  try {
    return new URL(origin).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

export function embedConsentStorageKey(origin: string): string {
  return STORAGE_PREFIX + origin;
}

export function readEmbedConsent(
  storage: Pick<Storage, "getItem"> | null,
  origin: string | null,
  now: number,
): boolean {
  if (!storage || !origin) return false;
  try {
    const raw = storage.getItem(embedConsentStorageKey(origin));
    if (!raw) return false;
    const stored = JSON.parse(raw) as Partial<StoredEmbedConsent>;
    return (
      stored.v === EMBED_CONSENT_VERSION &&
      typeof stored.at === "number" &&
      stored.at <= now &&
      now - stored.at < EMBED_CONSENT_MAX_AGE_MS
    );
  } catch {
    return false;
  }
}

export function storeEmbedConsent(
  storage: Pick<Storage, "setItem"> | null,
  origin: string | null,
  now: number,
): void {
  if (!storage || !origin) return;
  const value: StoredEmbedConsent = { v: EMBED_CONSENT_VERSION, at: now };
  try {
    storage.setItem(embedConsentStorageKey(origin), JSON.stringify(value));
  } catch {
    // Blocked storage: the choice lasts for this page view only.
  }
}

export function clearEmbedConsent(
  storage: Pick<Storage, "removeItem"> | null,
  origin: string | null,
): void {
  if (!storage || !origin) return;
  try {
    storage.removeItem(embedConsentStorageKey(origin));
  } catch {
    // Nothing stored that we could reach.
  }
}

/** Storage that may be blocked in third-party frames. */
export function frameStorage(win: Pick<Window, "localStorage">): Storage | null {
  try {
    return win.localStorage;
  } catch {
    return null;
  }
}

/**
 * Whether an embedded page may load its services now. A frame on PK Spot's own
 * site, such as the preview on the embed page, follows the visitor's accepted
 * terms there.
 */
export function hasEmbedConsent(
  win: FrameWindow,
  storage: Storage | null,
  termsAccepted: boolean,
  now: number,
): boolean {
  if (followsSiteConsent(win, termsAccepted)) return true;
  return readEmbedConsent(storage, embeddingSiteOrigin(win), now);
}

/**
 * On PK Spot's own site (an `/embedded/...` page opened directly, or the
 * preview on the embed page), accepted terms decide, not a choice stored for
 * the frame. Withdrawing there would be undone on the next load, so the
 * Privacy dialog points to PK Spot's own consent instead.
 */
export function followsSiteConsent(win: FrameWindow, termsAccepted: boolean): boolean {
  const origin = embeddingSiteOrigin(win);
  return termsAccepted && origin !== null && origin === originOf(win.location.href);
}

/** For browsers that cannot list their databases. */
const KNOWN_DATABASES = [
  "firebase-app-check-database",
  "firebase-heartbeat-database",
  "firebase-installations-database",
  "firebase-messaging-database",
  "firebaseLocalStorageDb",
];

/**
 * Removes what an earlier visit left in a frame whose visitor has not chosen
 * to load the content, or no longer does. Runs before the app starts: on the
 * page where the visitor withdraws, open Firebase connections would block
 * deleting their databases, and the running app could save data again.
 *
 * Browsers keep a frame's storage apart for each website. Where one does not,
 * or where two pages of the same website share it, the storage also holds data
 * the visitor still wants: their own pkspot.app visit or another page's choice.
 * Then everything stays.
 */
export async function clearFrameWithoutConsent(
  win: FrameWindow & Pick<Window, "localStorage" | "sessionStorage" | "indexedDB">,
  now: number,
): Promise<void> {
  try {
    if (!isFramed(win) || embeddingSiteOrigin(win) === originOf(win.location.href)) return;
    const storage = win.localStorage;
    const keys = Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? "");
    const inUse = keys.some(
      (key) =>
        key === "acceptedVersion" ||
        (key.startsWith(STORAGE_PREFIX) && readEmbedConsent(storage, key.slice(STORAGE_PREFIX.length), now)),
    );
    if (inUse) return;
    storage.clear();
    win.sessionStorage.clear();
    const names = win.indexedDB.databases
      ? (await win.indexedDB.databases()).flatMap(({ name }) => name ?? [])
      : KNOWN_DATABASES;
    for (const name of names) win.indexedDB.deleteDatabase(name);
  } catch {
    // Blocked storage holds nothing to remove.
  }
}

export type EmbedContentKind =
  | "map"
  | "event"
  | "event-map"
  | "events"
  | "spots"
  | "community"
  | "selection";

export interface EmbedContentRef {
  kind: EmbedContentKind;
  /** The record to name in the dialog: an event slug or ID, a Spot ID or a community slug. */
  id: string | null;
  /** Number of Spots in a Spot selection. */
  count: number;
  /** Whether the content is mainly a map, which picks the button label. */
  showsMap: boolean;
}

/** What an `/embedded/...` URL shows, read from its path and query only. */
export function embedContentRef(pathname: string, search: string): EmbedContentRef {
  const path = pathname.replace(/\/+$/, "");
  const query = new URLSearchParams(search);
  if (!isEmbeddedPath(path)) {
    // Another site framed a regular page. The map is the common case.
    return /^(\/[a-z]{2}(-[A-Za-z]{2})?)?(\/map)?$/.test(path)
      ? { kind: "map", id: null, count: 0, showsMap: true }
      : { kind: "selection", id: null, count: 0, showsMap: false };
  }
  const eventMap = path.match(/\/embedded\/events?\/([^/]+)\/map$/);
  if (eventMap) return { kind: "event-map", id: decodeSegment(eventMap[1]), count: 1, showsMap: true };
  const event = path.match(/\/embedded\/events?\/([^/]+)$/);
  if (event) {
    // `/embedded/event/:id` redirects to the event map.
    const isMap = /\/embedded\/event\//.test(path);
    return { kind: isMap ? "event-map" : "event", id: decodeSegment(event[1]), count: 1, showsMap: isMap };
  }
  if (/\/embedded\/events$/.test(path)) return { kind: "events", id: null, count: 0, showsMap: false };
  if (/\/embedded\/results$/.test(path)) {
    const refs = parseEmbedReferences(query.get("refs"));
    const showMap = query.get("showMap") !== "false";
    const spots = refs.filter((ref) => ref.kind === "spot");
    if (refs.length === 1 && refs[0].kind === "community") {
      return { kind: "community", id: refs[0].id, count: 0, showsMap: false };
    }
    if (spots.length > 0 && spots.length === refs.length) {
      return { kind: "spots", id: spots.length === 1 ? spots[0].id : null, count: spots.length, showsMap: showMap };
    }
    return { kind: "selection", id: null, count: refs.length, showsMap: false };
  }
  return { kind: "map", id: null, count: 0, showsMap: true };
}

function decodeSegment(segment: string): string | null {
  try {
    const value = decodeURIComponent(segment).trim();
    return value && value.length <= 160 ? value : null;
  } catch {
    return null;
  }
}

/** The privacy policy in the language of `pathname`, for embedded and framed pages. */
export function privacyPolicyPath(pathname: string): string {
  const locale = pathname.match(/^\/([a-z]{2}(?:-[A-Za-z]{2})?)(?=\/|$)/)?.[1];
  return locale ? `/${locale}/privacy-policy` : "/privacy-policy";
}
