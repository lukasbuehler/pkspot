import type {
  CommunityScope,
  CommunityTownSchema,
} from "../schemas/CommunityPageSchema";

/**
 * What to ask our geo Worker (`GET /v1/outline`, see geo/) for the border of a
 * community: its country, or its towns. Null when it has neither. The same
 * community always gives the same text, so it also works as a key.
 */
export function communityBorderQuery(community: {
  scope?: CommunityScope;
  countryCode?: string;
  towns?: readonly CommunityTownSchema[];
}): string | null {
  if (community.scope === "country") {
    const code = community.countryCode?.toUpperCase() ?? "";
    return /^[A-Z]{2}$/u.test(code) ? `country=${code}` : null;
  }
  if (!community.towns?.length) return null;
  return community.towns
    .map(({ geonames_id, near }) => `town=${geonames_id},${near[0]},${near[1]}`)
    .sort()
    .join("&");
}

/** About 11 m, far below what a coarse border shows. */
const STEPS_PER_DEGREE = 10_000;

/**
 * One ring as Google's "encoded polyline": differences between the points in
 * printable characters. A tenth of the size of the numbers, and Firestore could
 * not store rings as lists in a list.
 *
 * @param ring latitude, longitude, latitude, longitude, …
 */
export function encodeRing(ring: readonly number[]): string {
  let text = "";
  const last = [0, 0];
  ring.forEach((degrees, i) => {
    const steps = Math.round(degrees * STEPS_PER_DEGREE);
    const change = steps - last[i % 2];
    last[i % 2] = steps;
    let rest = change < 0 ? ~(change << 1) : change << 1;
    while (rest >= 0x20) {
      text += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
      rest >>= 5;
    }
    text += String.fromCharCode(rest + 63);
  });
  return text;
}

export function decodeRing(text: string): { lat: number; lng: number }[] {
  const numbers: number[] = [];
  let value = 0;
  let shift = 0;
  for (const character of text) {
    const bits = character.charCodeAt(0) - 63;
    value |= (bits & 0x1f) << shift;
    shift += 5;
    if (bits >= 0x20) continue;
    const change = value & 1 ? ~(value >> 1) : value >> 1;
    numbers.push((numbers.at(-2) ?? 0) + change);
    value = 0;
    shift = 0;
  }
  const points: { lat: number; lng: number }[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    points.push({
      lat: numbers[i] / STEPS_PER_DEGREE,
      lng: numbers[i + 1] / STEPS_PER_DEGREE,
    });
  }
  return points;
}
