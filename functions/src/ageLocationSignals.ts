import {verifyGeoRegionToken} from "../../src/db/utils/geo-region-token";
import {
  IsoRegion,
  normalizeIsoRegion,
} from "../../src/db/utils/iso-region-codes";
import {regionForCoordinates} from "./ageRegionLookup";

/** Location evidence after server-side validation. */
export interface AgeLocationRegions {
  /** From a token the Cloudflare Worker signed; never from the client. */
  ip?: IsoRegion;
  /** App store country (Apple storefront, Google Play billing). */
  store?: IsoRegion;
  /** Coarse GPS, already reduced to a country and US state. */
  gps?: IsoRegion;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Validates untrusted location evidence from a client.
 *
 * Expected shape: `{ipToken?, storeCountry?, gps?: {lat, lng}}`. Anything
 * malformed becomes a missing signal; it never throws, because a missing
 * signal is handled by the eligibility rules. The store country is
 * normalized for the decision only and must not be persisted (Apple and
 * Google restrict storing it).
 * @param {unknown} value Client payload.
 * @param {string} geoTokenSecret Secret shared with the Worker.
 * @param {number} nowMs Current time.
 * @return {Promise<AgeLocationRegions>} Validated regions.
 */
export async function parseAgeLocationSignals(
  value: unknown,
  geoTokenSecret: string,
  nowMs: number,
): Promise<AgeLocationRegions> {
  if (!isRecord(value)) return {};
  const ip = await verifyGeoRegionToken(
    value["ipToken"],
    geoTokenSecret,
    nowMs,
  );
  const store = normalizeIsoRegion(value["storeCountry"]);
  const gpsInput = value["gps"];
  const gps = isRecord(gpsInput) ?
    regionForCoordinates(gpsInput["lat"], gpsInput["lng"]) :
    undefined;
  return {
    ...(ip ? {ip} : {}),
    ...(store ? {store: {country: store.country}} : {}),
    ...(gps ? {gps} : {}),
  };
}
