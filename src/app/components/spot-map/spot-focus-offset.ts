/**
 * The camera centre that shows `point` a number of screen pixels above the
 * middle of the map. A bottom sheet resting halfway up covers the lower part
 * of the map, so a focused Spot belongs in the middle of what stays visible.
 *
 * Works in Web Mercator world pixels (a 256px world at zoom 0). `heading` is
 * the map's compass heading in degrees; a tilted camera is not accounted for,
 * which the 2D map never has.
 */
export function cameraCenterShowingPointAbove(
  point: google.maps.LatLngLiteral,
  zoom: number,
  pixelsAbove: number,
  heading = 0,
): google.maps.LatLngLiteral {
  if (!pixelsAbove || !Number.isFinite(pixelsAbove) || !Number.isFinite(zoom)) {
    return point;
  }

  const scale = 256 * 2 ** zoom;
  const sinLatitude = Math.min(
    Math.max(Math.sin((point.lat * Math.PI) / 180), -0.9999),
    0.9999,
  );
  const x = ((point.lng + 180) / 360) * scale;
  const y =
    (0.5 - Math.log((1 + sinLatitude) / (1 - sinLatitude)) / (4 * Math.PI)) *
    scale;

  // The centre lies below the point on screen. With the map rotated, "down"
  // on screen points away from the heading.
  const headingRadians = (heading * Math.PI) / 180;
  const centerX = x - Math.sin(headingRadians) * pixelsAbove;
  const centerY = y + Math.cos(headingRadians) * pixelsAbove;

  const lat =
    ((2 * Math.atan(Math.exp((0.5 - centerY / scale) * 2 * Math.PI)) -
      Math.PI / 2) *
      180) /
    Math.PI;
  const lng = (centerX / scale) * 360 - 180;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return point;
  return { lat, lng: ((((lng + 180) % 360) + 360) % 360) - 180 };
}
