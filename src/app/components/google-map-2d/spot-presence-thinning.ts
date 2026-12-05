/**
 * Presence dots are 8 px wide. Zoomed out, up to 1,000 of them land on a few
 * hundred pixels and mostly cover each other, and every dot is a separate
 * Google marker that costs time on each pan (5 s of long tasks per three
 * pans over Europe on a 4x throttled phone). Keeping one dot per square of
 * this size looks the same and cuts the markers by up to 85%.
 */
export const SPOT_PRESENCE_CELL_PX = 16;

const TILE_SIZE_PX = 256;
const MAX_MERCATOR_LAT = 85.05112878;

/**
 * Keeps the first dot in each square of `cellPx` screen pixels at `zoom`, in
 * the order given, so callers put the dots they prefer first.
 *
 * The squares are fixed to the world, not to the screen, so panning never
 * changes which dots are kept. Only a change of whole zoom level does.
 */
export function thinSpotPresenceDots<T extends { location: google.maps.LatLngLiteral }>(
  dots: readonly T[],
  zoom: number,
  cellPx = SPOT_PRESENCE_CELL_PX,
): T[] {
  if (!Number.isFinite(zoom) || dots.length < 2) return [...dots];
  const worldCells = (TILE_SIZE_PX * 2 ** Math.round(zoom)) / cellPx;
  const taken = new Set<string>();
  const kept: T[] = [];
  for (const dot of dots) {
    const { lat, lng } = dot.location;
    const x = (((lng + 180) / 360) % 1 + 1) % 1;
    const sin = Math.sin((Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat)) * Math.PI) / 180);
    const y = 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI);
    const key = `${Math.floor(x * worldCells)}:${Math.floor(y * worldCells)}`;
    if (taken.has(key)) continue;
    taken.add(key);
    kept.push(dot);
  }
  return kept;
}
