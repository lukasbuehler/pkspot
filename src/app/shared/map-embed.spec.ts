import { describe, expect, it } from "vitest";
import {
  boundsAroundCircle,
  boundsAroundPoints,
  coerceMapEmbedContent,
  formatMapEmbedArea,
  mapAreaInsideFrame,
  mapEmbedRestriction,
  parseMapEmbedArea,
} from "./map-embed";

describe("map embed areas", () => {
  const basel = { south: 47.52, west: 7.55, north: 47.59, east: 7.64 };

  it("reads back the area it writes", () => {
    expect(formatMapEmbedArea({ ...basel, south: 47.520_004 })).toBe("47.52,7.55,47.59,7.64");
    expect(parseMapEmbedArea("47.52,7.55,47.59,7.64")).toEqual(basel);
  });

  it.each([null, "", "1,2,3", "1,2,3,4,5", "a,2,3,4", "1,,3,4", "3,2,1,4", "1,4,3,2", "-91,0,0,1", "0,170,1,181", "NaN,0,1,1"])(
    "refuses the area %s",
    (value) => expect(parseMapEmbedArea(value)).toBeNull(),
  );

  it("takes only the part of the map inside the frame", () => {
    const visible = { south: -60, north: 60, west: -100, east: 100 };
    const inset = { top: 50, right: 20, bottom: 50, left: 40 };
    const inside = mapAreaInsideFrame(visible, { width: 200, height: 200 }, inset)!;
    expect(inside.west).toBeCloseTo(-60);
    expect(inside.east).toBeCloseTo(80);
    // Half the height is less than half the degrees, as the map stretches towards the poles.
    expect(inside.north).toBeCloseTo(35.264, 2);
    expect(inside.south).toBeCloseTo(-35.264, 2);
    expect(mapAreaInsideFrame(visible, { width: 60, height: 200 }, inset)).toBeNull();
  });

  it("lets visitors look one area further on every side", () => {
    const restriction = mapEmbedRestriction(basel)!;
    expect(restriction.north).toBeCloseTo(47.66);
    expect(restriction.south).toBeCloseTo(47.45);
    expect(restriction.east).toBeCloseTo(7.73);
    expect(restriction.west).toBeCloseTo(7.46);
  });

  it("keeps some space around a tiny area and never leaves the map", () => {
    const tiny = mapEmbedRestriction({ south: 47, north: 47.001, west: 8, east: 8.001 })!;
    expect((tiny.north - tiny.south) * 111).toBeGreaterThan(6);
    expect(mapEmbedRestriction({ south: 60, north: 80, west: 5, east: 30 })!.north).toBe(85);
    expect(mapEmbedRestriction({ south: -47, north: -34, west: 166, east: 179 })).toBeNull();
  });

  it("holds every Spot, and gives a single one some surroundings", () => {
    expect(boundsAroundPoints([])).toBeNull();
    expect(boundsAroundPoints([{ lat: 47.52, lng: 7.64 }, { lat: 47.59, lng: 7.55 }])).toEqual(basel);
    const single = boundsAroundPoints([{ lat: 47.5, lng: 7.6 }])!;
    expect(single.north).toBeGreaterThan(47.503);
    expect(single.west).toBeLessThan(7.596);
  });

  it("widens a circle's longitude away from the equator", () => {
    const north = boundsAroundCircle({ lat: 60, lng: 10 }, 10_000);
    expect(north.east - north.west).toBeCloseTo(2 * (north.north - north.south));
  });

  it("falls back to the whole map for an unknown content", () => {
    expect(coerceMapEmbedContent("organization")).toBe("organization");
    expect(coerceMapEmbedContent("toString")).toBe("all");
    expect(coerceMapEmbedContent(null)).toBe("all");
  });
});
