import type { BorderSource } from "../../services/community-outline.service";

export interface MapDataCredit {
  text: string;
  /** Address of the source. Without one the credit opens our Data sources page. */
  href?: string;
}

/** Credits that the licences of the border data ask for. Fixed wording, not translated. */
const BORDER_CREDITS: Partial<Record<BorderSource, string>> = {
  os: "Border: Ordnance Survey",
  census: "Border: U.S. Census Bureau",
  abs: "Border: Australian Bureau of Statistics",
};

/** Names the sources of what is drawn on the map, never one that it is not from. */
export function mapDataCredits(
  borderSources: readonly BorderSource[],
  showsAmenities: boolean,
): MapDataCredit[] {
  const credits: MapDataCredit[] = borderSources
    .filter((source) => source !== "osm")
    .map((source) => ({
      // An installed app can be older than the border data.
      text: BORDER_CREDITS[source] ?? "Border: see data sources",
    }));
  // One line for everything from OpenStreetMap leaves more of a phone's map free.
  const border = borderSources.includes("osm");
  if (border || showsAmenities) {
    const what = !border
      ? "Amenity data"
      : showsAmenities
        ? "Border and amenity data"
        : "Border";
    credits.push({
      text: `${what} © OpenStreetMap contributors`,
      href: "https://www.openstreetmap.org/copyright",
    });
  }
  return credits;
}
