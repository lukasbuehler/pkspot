import {verifyGeoRegionToken} from "../../src/db/utils/geo-region-token";
import {
  IsoRegion,
  normalizeIsoRegion,
} from "../../src/db/utils/iso-region-codes";
import {regionForCoordinates} from "./ageRegionLookup";
import type {UserAgePolicySchema} from "../../src/db/schemas/UserSchema";

type PlatformAgeRequirement = NonNullable<
  UserAgePolicySchema["platform_age_requirement"]
>;

/** Location evidence after server-side validation. */
export interface AgeLocationRegions {
  /** From a token the Cloudflare Worker signed; never from the client. */
  ip?: IsoRegion;
  /** App store country (Apple storefront, Google Play billing). */
  store?: IsoRegion;
  /** Coarse GPS, already reduced to a country and US state. */
  gps?: IsoRegion;
  /**
   * Apple or Google says an age law applies to this user. Relayed by the
   * client and only ever restrictive, so a missing flag unlocks nothing that
   * the other rules would not.
   */
  platformRequirement?: PlatformAgeRequirement;
}

/**
 * Maps the native platform flags to the stored requirement.
 * @param {unknown} value `platform` object from the client payload.
 * @return {PlatformAgeRequirement|undefined} Requirement, if any.
 */
function platformRequirementFor(
  value: unknown,
): PlatformAgeRequirement | undefined {
  if (!isRecord(value)) return undefined;
  if (value["mandatorySharing"] === true) return "mandatory_sharing";
  const features = value["requiredRegulatoryFeatures"];
  if (Array.isArray(features) && features.length > 0) {
    return "regulatory_features";
  }
  if (value["isEligibleForAgeFeatures"] === true) {
    return "eligible_for_age_features";
  }
  return undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Validates untrusted location evidence from a client.
 *
 * Expected shape:
 * `{ipToken?, storeCountry?, gps?: {lat, lng}, platform?}`. Anything
 * malformed becomes a missing signal; it never throws, because a missing
 * signal is handled by the eligibility rules. The store country is
 * normalized to its ISO alpha-2 code; for a declared 18+ range it is kept in
 * the owner-only `user_age/{uid}.store_country`, because it decides whether
 * a restricted region is where someone lives (lock) or where they travel
 * (pause).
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
  const platformRequirement = platformRequirementFor(value["platform"]);
  return {
    ...(ip ? {ip} : {}),
    ...(store ? {store: {country: store.country}} : {}),
    ...(gps ? {gps} : {}),
    ...(platformRequirement ? {platformRequirement} : {}),
  };
}
