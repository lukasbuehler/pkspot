// @vitest-environment node
import { describe, expect, it } from "vitest";
import { circleRing, ringsOutsideArea } from "./outside-area";

type Point = google.maps.LatLngLiteral;

const box = (south: number, west: number, size: number): Point[] => [
  { lat: south, lng: west },
  { lat: south, lng: west + size },
  { lat: south + size, lng: west + size },
  { lat: south + size, lng: west },
];

/** How often the rings run around a point. Google fills where this is not 0. */
function winding(rings: Point[][], { lat, lng }: Point): number {
  let turns = 0;
  for (const ring of rings) {
    ring.forEach((a, index) => {
      const b = ring[(index + 1) % ring.length];
      const side = (b.lng - a.lng) * (lat - a.lat) - (lng - a.lng) * (b.lat - a.lat);
      if (a.lat <= lat && b.lat > lat && side > 0) turns++;
      if (a.lat > lat && b.lat <= lat && side < 0) turns--;
    });
  }
  return turns;
}

describe("the map outside an area", () => {
  const mainland = box(40, 0, 10);
  const lake = box(44, 4, 2).reverse();
  const island = box(30, 20, 2);

  it.each([
    ["against the clock", (ring: Point[]) => ring],
    ["with the clock", (ring: Point[]) => [...ring].reverse()],
  ])("leaves out the area and its islands, drawn %s, but not its holes", (_, turn) => {
    const rings = ringsOutsideArea([island, mainland, lake].map(turn));

    expect(winding(rings, { lat: 41, lng: 1 })).toBe(0);
    expect(winding(rings, { lat: 31, lng: 21 })).toBe(0);
    for (const outside of [
      { lat: 45, lng: 5 },
      { lat: 35, lng: 10 },
      { lat: -70, lng: -179 },
      { lat: 84, lng: 179 },
    ]) {
      expect(winding(rings, outside)).not.toBe(0);
    }
  });

  it("goes around the world in steps that Google does not shorten", () => {
    const [world] = ringsOutsideArea([mainland]);
    world.slice(1).forEach((point, index) => {
      expect(Math.abs(point.lng - world[index].lng)).toBeLessThan(180);
    });
  });

  it("covers nothing when there is no area to leave out", () => {
    expect(ringsOutsideArea([])).toEqual([]);
    expect(ringsOutsideArea([[{ lat: 1, lng: 1 }]])).toEqual([]);
  });

  it("draws every point of a circle at the same distance, also far north", () => {
    const toRadians = Math.PI / 180;
    const center = { lat: 60, lng: 10 };
    const ring = circleRing(center, 1_000_000, 8);
    expect(ring).toHaveLength(8);
    for (const point of ring) {
      const distance = Math.acos(
        Math.sin(center.lat * toRadians) * Math.sin(point.lat * toRadians) +
          Math.cos(center.lat * toRadians) *
            Math.cos(point.lat * toRadians) *
            Math.cos((point.lng - center.lng) * toRadians),
      );
      expect(distance * 6_378_137).toBeCloseTo(1_000_000, 0);
    }
  });
});
