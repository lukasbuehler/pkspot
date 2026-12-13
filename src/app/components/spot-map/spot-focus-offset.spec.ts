import { describe, expect, it } from "vitest";
import { cameraCenterShowingPointAbove } from "./spot-focus-offset";

/** Screen position of `point` relative to the camera centre, in pixels (north up). */
function screenOffset(
  point: google.maps.LatLngLiteral,
  center: google.maps.LatLngLiteral,
  zoom: number,
): { x: number; y: number } {
  const scale = 256 * 2 ** zoom;
  const project = ({ lat, lng }: google.maps.LatLngLiteral) => {
    const sin = Math.sin((lat * Math.PI) / 180);
    return {
      x: ((lng + 180) / 360) * scale,
      y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
    };
  };
  const a = project(point);
  const b = project(center);
  return { x: a.x - b.x, y: a.y - b.y };
}

describe("cameraCenterShowingPointAbove", () => {
  const zurich = { lat: 47.3769, lng: 8.5417 };
  const sydney = { lat: -33.8688, lng: 151.2093 };

  it.each([
    ["Zurich", zurich, 17],
    ["Sydney", sydney, 17],
    ["Zurich, zoomed out", zurich, 12],
  ])("places %s the asked pixels above the centre", (_name, point, zoom) => {
    const center = cameraCenterShowingPointAbove(point, zoom, 120);
    const offset = screenOffset(point, center, zoom);
    expect(offset.x).toBeCloseTo(0, 3);
    // Screen y grows downwards: the point sits 120px above the centre.
    expect(offset.y).toBeCloseTo(-120, 3);
  });

  it("follows a rotated map", () => {
    // East is up: the centre must lie west of the point.
    const center = cameraCenterShowingPointAbove(zurich, 17, 120, 90);
    const offset = screenOffset(zurich, center, 17);
    expect(offset.x).toBeCloseTo(120, 3);
    expect(offset.y).toBeCloseTo(0, 3);
  });

  it("returns the point itself without an offset", () => {
    expect(cameraCenterShowingPointAbove(zurich, 17, 0)).toBe(zurich);
    expect(cameraCenterShowingPointAbove(zurich, 17, Number.NaN)).toBe(zurich);
  });
});
