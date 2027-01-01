type Ring = google.maps.LatLngLiteral[];

/** The radius that Google Maps uses. */
const EARTH_RADIUS_M = 6_378_137;
/** Web maps end here. */
const MAX_LATITUDE = 85;

/**
 * Everything except an area, as the rings of one polygon: a ring around the
 * world with the area as holes. `area` has its own holes (a lake, an enclave)
 * running the other way round, so those are covered again.
 */
export function ringsOutsideArea(area: readonly Ring[]): Ring[] {
  const largest = area.reduce<number>((best, ring) => {
    const size = signedArea(ring);
    return Math.abs(size) > Math.abs(best) ? size : best;
  }, 0);
  if (!largest) return [];
  const world = worldRing();
  return [
    signedArea(world) * largest < 0 ? world : world.reverse(),
    ...area.map((ring) => [...ring]),
  ];
}

/**
 * The outline of a circle on the ground, for areas that have no border. Runs
 * where Google draws its own circle of this radius.
 */
export function circleRing(
  center: google.maps.LatLngLiteral,
  radiusM: number,
  points = 72,
): Ring {
  const toRadians = Math.PI / 180;
  const distance = radiusM / EARTH_RADIUS_M;
  const lat = center.lat * toRadians;
  return Array.from({ length: points }, (_, index) => {
    const bearing = (index / points) * 2 * Math.PI;
    const sinLat =
      Math.sin(lat) * Math.cos(distance) +
      Math.cos(lat) * Math.sin(distance) * Math.cos(bearing);
    const lngOffset = Math.atan2(
      Math.sin(bearing) * Math.sin(distance) * Math.cos(lat),
      Math.cos(distance) - Math.sin(lat) * sinLat,
    );
    return {
      lat: Math.asin(sinLat) / toRadians,
      lng: center.lng + lngOffset / toRadians,
    };
  });
}

/** In steps, because Google joins two points over the shorter way. */
function worldRing(): Ring {
  const longitudes = [-180, -90, 0, 90, 180];
  return [
    ...longitudes.map((lng) => ({ lat: -MAX_LATITUDE, lng })),
    ...[...longitudes].reverse().map((lng) => ({ lat: MAX_LATITUDE, lng })),
  ];
}

/** Positive for rings that run against the clock. */
function signedArea(ring: Ring): number {
  return ring.reduce((area, point, index) => {
    const next = ring[(index + 1) % ring.length];
    return area + point.lng * next.lat - next.lng * point.lat;
  }, 0);
}
