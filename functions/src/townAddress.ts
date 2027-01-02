import { iso1A2Code } from "@rapideditor/country-coder";
import type { SpotAddressSchema } from "../../src/db/schemas/SpotSchema";
import { joinTownRegionCountry } from "../../src/scripts/AddressHelpers";
import { countries } from "../../src/scripts/Countries";
import type { TownMatch } from "./townLookup";

/**
 * Countries whose regions people call by their code ("CA", "ZH"). Elsewhere the
 * code stays out, because it ends up in the address of a page and a number such
 * as "84" for the region of Copenhagen says nothing there.
 */
const COUNTRIES_WITH_REGION_CODES = new Set(["AU", "BR", "CA", "CH", "DE", "ES", "IN", "NL", "US"]);

/** Territories such as Réunion are not in our own list. */
const territoryNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

const isLatin = (name: string): boolean => /\p{Script=Latin}/u.test(name);

/**
 * What a Spot stores about where it is: town, region and country, never a
 * street. `match` is the answer of the town lookup.
 *
 * `locality` is the town's own name ("Torino"), and the English one where that
 * is not in Latin letters ("Osaka"). The names in other languages are found by
 * the number, see `entityPlaceLocalization.ts`. Undefined at sea.
 */
export const addressOfTown = (
  match: TownMatch | null,
  position: { lat: number; lng: number }
): SpotAddressSchema | undefined => {
  const countryCode =
    match?.town.countryCode ||
    iso1A2Code([position.lng, position.lat], { level: "territory" }) ||
    "";
  const country = countries[countryCode]?.name ?? (countryCode ? territoryNames.of(countryCode) : undefined);
  if (!country) return undefined;

  const address: SpotAddressSchema = {};
  if (match && match.how !== "area" && match.town.name) {
    const { name, nameEn, geonamesId } = match.town;
    address.locality = isLatin(name) ? name : nameEn ?? name;
    if (geonamesId) address.geonames_id = geonamesId;
  }
  const region = match?.town.region;
  if (region?.name) {
    address.region = {
      ...(region.code && COUNTRIES_WITH_REGION_CODES.has(countryCode) ? { code: region.code } : {}),
      name: region.name,
    };
  }
  address.country = { code: countryCode, name: country };
  // Apps up to 1.3.x show this line, and the search looks through it.
  address.formatted = joinTownRegionCountry(address.locality, address.region?.name, country);
  return address;
};
