/**
 * Which communities an event belongs to.
 *
 * Organizers pick `community_keys` in the editor. Functions add the
 * communities of the event's place to the server-owned
 * `resolved_community_keys`, and the public discovery projection lists both.
 * Search, community pages, the iCal feed and follower notifications all read
 * the projection, so an event reaches its city's community even when nobody
 * picked it.
 *
 * No Angular or Firebase imports: Functions, the app and the Cloudflare
 * Worker share this module.
 */

/** `country:ch` or `locality:ch:zh:zuerich` (the region part is optional). */
const COMMUNITY_KEY_PATTERN =
  /^(?:country:[a-z]{2}|locality:[a-z]{2}(?::[a-z0-9-]{1,80}){1,2})$/u;

export function isCommunityKey(value: unknown): value is string {
  return typeof value === "string" && COMMUNITY_KEY_PATTERN.test(value);
}

export interface EventCommunityArea {
  communityKey: string;
  center: { lat: number; lng: number };
  radiusM: number;
}

export interface EventCommunityInputs {
  /** Organizer-picked keys. */
  communityKeys?: readonly string[];
  /** Uppercase ISO country of the event, when known. */
  countryCode?: string;
  /** Country and locality keys of the event's linked Spots. */
  spotCommunityKeys?: readonly string[];
  /** The event's point, or the center of its area. */
  location?: { lat: number; lng: number };
  /** Published locality communities with a known area. */
  localityAreas?: readonly EventCommunityArea[];
  /** Maps a merged community to the community it was merged into. */
  resolve?: (communityKey: string) => string;
}

/**
 * Derives the event's communities. Linked Spots are the most precise source,
 * because their communities come from their addresses. Community areas are
 * circles around the community's Spots and can overlap their neighbors, so
 * they are used only when no linked Spot names a locality.
 */
export function deriveEventCommunityKeys(inputs: EventCommunityInputs): string[] {
  const resolve = inputs.resolve ?? ((key: string) => key);
  const keys = new Set<string>();
  const add = (key: string | undefined) => {
    if (!isCommunityKey(key)) return;
    const resolved = resolve(key);
    if (isCommunityKey(resolved)) keys.add(resolved);
  };

  for (const key of inputs.communityKeys ?? []) add(key);
  if (inputs.countryCode) add(`country:${inputs.countryCode.toLowerCase()}`);
  const spotKeys = (inputs.spotCommunityKeys ?? []).filter(isCommunityKey);
  for (const key of spotKeys) add(key);

  const location = inputs.location;
  if (location && !spotKeys.some((key) => key.startsWith("locality:"))) {
    for (const area of inputs.localityAreas ?? []) {
      if (distanceMeters(location, area.center) <= area.radiusM) {
        add(area.communityKey);
      }
    }
  }
  return [...keys].sort();
}

/**
 * Readable stand-in for a community name until the community page loads,
 * for example "Zuerich" for `locality:ch:zh:zuerich` and "CH" for `country:ch`.
 */
export function communityKeyFallbackName(communityKey: string): string {
  const parts = communityKey.split(":");
  const last = parts.at(-1) ?? communityKey;
  if (parts[0] === "country") return last.toUpperCase();
  return last
    .split("-")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Community keys of the public discovery projection: picked and derived. */
export function eventDiscoveryCommunityKeys(event: {
  community_keys?: readonly string[];
  resolved_community_keys?: readonly string[];
}): string[] | undefined {
  const keys = [
    ...new Set([
      ...(event.community_keys ?? []),
      ...(event.resolved_community_keys ?? []),
    ]),
  ].filter((key) => typeof key === "string" && key.length > 0);
  return keys.length > 0 ? keys : undefined;
}

/** Uppercase country of the first country or locality key. */
export function countryCodeFromCommunityKeys(
  keys: readonly string[],
): string | undefined {
  const match = keys
    .map((key) => /^(?:country|locality):([a-z]{2})(?::|$)/u.exec(key)?.[1])
    .find(Boolean);
  return match?.toUpperCase();
}

function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRadians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(a.lat)) * Math.cos(toRadians(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
