/** What an embedded map shows. Everything but "all" needs a value of its own. */
export const MAP_EMBED_CONTENTS = ["all", "community", "area", "organization"] as const;
export type MapEmbedContent = (typeof MAP_EMBED_CONTENTS)[number];

export interface MapEmbedBounds {
  north: number;
  south: number;
  east: number;
  west: number;
}

const METERS_PER_DEGREE = 111_320;
/** Google Maps ends here; beyond it a restriction is invalid. */
const MAX_LATITUDE = 85;
/** Keeps a single Spot or a tiny area from opening at house level. */
const MIN_HALF_SIZE_M = 400;
/** The smallest space around an area that visitors can look at. */
const MIN_MARGIN_M = 3_000;

/** A chosen area fills the map to its edges, as it did where it was chosen. */
export const noMapPadding = () => ({ top: 0, right: 0, bottom: 0, left: 0 });

/** A Spot's marker stands above its point, so the map leaves more room at the top. */
export const spotMarkerPadding = () => ({ top: 80, right: 48, bottom: 32, left: 48 });

export function coerceMapEmbedContent(value: string | null): MapEmbedContent {
  return MAP_EMBED_CONTENTS.find((content) => content === value) ?? "all";
}

/** Reads `south,west,north,east` in degrees; anything else is no area. */
export function parseMapEmbedArea(value: string | null): MapEmbedBounds | null {
  const parts = (value ?? "").split(",").map((part) => (part.trim() ? Number(part) : NaN));
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  const [south, west, north, east] = parts;
  if (south >= north || west >= east) return null;
  if (south < -90 || north > 90 || west < -180 || east > 180) return null;
  return { north, south, east, west };
}

/** The `area` value. Four decimals are about ten metres. */
export function formatMapEmbedArea({ south, west, north, east }: MapEmbedBounds): string {
  return [south, west, north, east].map((value) => Number(value.toFixed(4))).join(",");
}

/** The square around a circle, as community areas are stored. */
export function boundsAroundCircle(
  center: { lat: number; lng: number },
  radiusM: number,
): MapEmbedBounds {
  const lat = radiusM / METERS_PER_DEGREE;
  const lng = lat / longitudeScale(center.lat);
  return {
    north: center.lat + lat,
    south: center.lat - lat,
    east: center.lng + lng,
    west: center.lng - lng,
  };
}

/** The box that holds every point, or null without points. */
export function boundsAroundPoints(
  points: readonly { lat: number; lng: number }[],
): MapEmbedBounds | null {
  if (!points.length) return null;
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  const south = Math.min(...lats);
  const north = Math.max(...lats);
  const west = Math.min(...lngs);
  const east = Math.max(...lngs);
  const smallest = boundsAroundCircle(
    { lat: (south + north) / 2, lng: (west + east) / 2 },
    MIN_HALF_SIZE_M,
  );
  return {
    north: Math.max(north, smallest.north),
    south: Math.min(south, smallest.south),
    east: Math.max(east, smallest.east),
    west: Math.min(west, smallest.west),
  };
}

/**
 * How far visitors can move the map: the area plus its own size again on every
 * side. Null when that reaches around the date line, where Google Maps cannot
 * restrict a map; the visitor can then move freely.
 */
export function mapEmbedRestriction(area: MapEmbedBounds): MapEmbedBounds | null {
  const middle = (area.north + area.south) / 2;
  const minimum = MIN_MARGIN_M / METERS_PER_DEGREE;
  const lat = Math.max(area.north - area.south, minimum);
  const lng = Math.max(area.east - area.west, minimum / longitudeScale(middle));
  const restriction = {
    north: Math.min(area.north + lat, MAX_LATITUDE),
    south: Math.max(area.south - lat, -MAX_LATITUDE),
    east: area.east + lng,
    west: area.west - lng,
  };
  return restriction.east > 180 || restriction.west < -180 ? null : restriction;
}

/** A degree of longitude gets shorter away from the equator. */
function longitudeScale(lat: number): number {
  return Math.max(Math.cos((lat * Math.PI) / 180), 0.01);
}
