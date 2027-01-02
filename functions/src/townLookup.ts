/** Our own lookup, see geo/. It answers from open borders and stores nothing. */
const REVERSE_URL = "https://geo.pkspot.app/v1/reverse";
const RETRY_AFTER_MS = 500;

/** The answer of `POST /v1/reverse`, see geo/src/reverse.ts. Every name comes from GeoNames. */
export interface TownMatch {
  town: {
    geonamesId: number | null;
    /** In the town's own language and script. */
    name: string | null;
    nameEn: string | null;
    region: { name: string | null; code: string | null };
    countryCode: string;
  };
  /** `area` is the county or state around a position outside of towns. */
  how: "inside" | "near" | "area";
}

const ask = async (
  position: { lat: number; lng: number },
  serverKey: string,
  reverseUrl: string
): Promise<Response> =>
  fetch(reverseUrl, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${serverKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(position),
    signal: AbortSignal.timeout(5000),
  });

/** The town at a position, or null where we have no borders. Asks a second time when the first one fails. */
export const lookUpTown = async (
  position: { lat: number; lng: number },
  serverKey: string,
  reverseUrl = REVERSE_URL
): Promise<TownMatch | null> => {
  let response = await ask(position, serverKey, reverseUrl).catch(() => undefined);
  if (!response || response.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
    response = await ask(position, serverKey, reverseUrl);
  }
  if (!response.ok) throw new Error(`Town lookup: HTTP ${response.status}`);
  return ((await response.json()) as { match: TownMatch | null }).match;
};
