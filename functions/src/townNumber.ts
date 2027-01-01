/** Our own lookup, see geo/. It answers from open borders and stores nothing. */
const REVERSE_URL = "https://geo.pkspot.app/v1/reverse";

/** The answer of `POST /v1/reverse`, see geo/src/reverse.ts. */
interface ReverseResponse {
  match: { town: { geonamesId: number | null }; how: "inside" | "near" | "area" } | null;
}

/**
 * The GeoNames number of the town at a position. Undefined outside of towns,
 * where the answer is only a county or state.
 */
export const lookUpTownNumber = async (
  position: { lat: number; lng: number },
  serverKey: string,
  reverseUrl = REVERSE_URL
): Promise<number | undefined> => {
  const response = await fetch(reverseUrl, {
    method: "POST",
    headers: {
      "authorization": `Bearer ${serverKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(position),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Town lookup: HTTP ${response.status}`);
  const { match } = (await response.json()) as ReverseResponse;
  if (!match || match.how === "area") return undefined;
  return match.town.geonamesId ?? undefined;
};
