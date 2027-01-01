// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  COMMUNITY_RADIUS_EDGE_MARGIN_M,
  MIN_COMMUNITY_RADIUS_M,
  computeCommunityBounds,
  computeCommunityTowns,
  MAX_COMMUNITY_TOWNS,
  getDistanceMeters,
} from "./CommunityBoundsHelpers";

describe("computeCommunityBounds", () => {
  // Radius algorithm: 80th-percentile distance from centroid + 5 % cushion
  // + 100 m edge margin, floor 250 m. Numbers below are the expected output of that math; if the
  // algorithm changes (e.g. percentile dial moves), update here.

  it("computes the centroid and 80th-percentile radius from raw spot locations", () => {
    const bounds = computeCommunityBounds([
      { location_raw: { lat: 47.36, lng: 8.53 } },
      { location_raw: { lat: 47.38, lng: 8.55 } },
      { location_raw: { lat: 47.37, lng: 8.54 } },
    ]);

    expect(bounds).not.toBeNull();
    expect(bounds?.bounds_center[0]).toBeCloseTo(47.37, 6);
    expect(bounds?.bounds_center[1]).toBeCloseTo(8.54, 6);
    expect(bounds?.bounds_radius_m).toBe(1510);
  });

  it("supports Firestore GeoPoint-like location fields", () => {
    const bounds = computeCommunityBounds([
      { location: { latitude: 47.36, longitude: 8.53 } },
      { location: { _latitude: 47.38, _longitude: 8.55 } },
    ]);

    expect(bounds?.bounds_center[0]).toBeCloseTo(47.37, 6);
    expect(bounds?.bounds_center[1]).toBeCloseTo(8.54, 6);
    expect(bounds?.bounds_radius_m).toBe(1510);
  });

  it("ignores a single far-flung outlier spot via the 80th percentile", () => {
    // 10 tight Zurich-area spots + 1 Paris outlier (~470 km away).
    // Old algorithm (max distance + 25 %) would stretch the radius across
    // western Europe; the percentile keeps it focused on the cluster.
    // With n=11, rank = 10 * 0.8 = 8 → percentile distance is the 9th
    // sorted value, well within the cluster.
    const cluster = Array.from({ length: 10 }, (_, i) => ({
      location_raw: { lat: 47.36 + i * 0.002, lng: 8.53 + i * 0.002 },
    }));
    const bounds = computeCommunityBounds([
      ...cluster,
      { location_raw: { lat: 48.85, lng: 2.35 } }, // Paris outlier
    ]);

    expect(bounds).not.toBeNull();
    // Cluster diameter is ≪ 5 km — anything beyond that means the outlier
    // contaminated the radius.
    expect(bounds!.bounds_radius_m).toBeLessThan(5_000);
  });

  it("can use the full extent for locality-style radii", () => {
    const cluster = Array.from({ length: 10 }, (_, i) => ({
      location_raw: { lat: 47.36 + i * 0.002, lng: 8.53 + i * 0.002 },
    }));
    const bounds = computeCommunityBounds(
      [...cluster, { location_raw: { lat: 47.45, lng: 8.63 } }],
      { radiusPercentile: 1 },
    );

    expect(bounds).not.toBeNull();
    expect(bounds!.bounds_radius_m).toBeGreaterThan(10_000);
  });

  it("includes spot bounds vertices in the radius", () => {
    const bounds = computeCommunityBounds(
      [
        {
          location_raw: { lat: 47.37, lng: 8.54 },
          bounds_raw: [
            { lat: 47.37, lng: 8.54 },
            { lat: 47.37, lng: 8.58 },
            { lat: 47.38, lng: 8.58 },
          ],
        },
      ],
      { radiusPercentile: 1 },
    );

    expect(bounds).not.toBeNull();
    expect(bounds?.bounds_center[0]).toBeCloseTo(47.37, 6);
    expect(bounds?.bounds_center[1]).toBeCloseTo(8.54, 6);
    expect(bounds!.bounds_radius_m).toBeGreaterThan(3_000);
  });

  it("falls back to GeoPoint-like bounds when an anchor is missing", () => {
    const bounds = computeCommunityBounds([
      {
        bounds: [
          { latitude: 47.37, longitude: 8.54 },
          { _latitude: 47.4, _longitude: 8.58 },
        ],
      },
    ]);

    expect(bounds).not.toBeNull();
    expect(bounds?.bounds_center[0]).toBeCloseTo(47.385, 6);
    expect(bounds?.bounds_center[1]).toBeCloseTo(8.56, 6);
    expect(bounds!.bounds_radius_m).toBeGreaterThan(1_000);
  });

  it("fits a small town tightly instead of using a 1 km disc", () => {
    // Five Spots within a few hundred metres, like a small old town.
    const spots = [
      { lat: 47.2268, lng: 8.8166 },
      { lat: 47.2262, lng: 8.8189 },
      { lat: 47.2251, lng: 8.8204 },
      { lat: 47.2239, lng: 8.8178 },
      { lat: 47.2236, lng: 8.8160 },
    ].map((location_raw) => ({ location_raw }));
    const bounds = computeCommunityBounds(spots, { radiusPercentile: 1 });

    expect(bounds).not.toBeNull();
    const center = {
      lat: bounds!.bounds_center[0],
      lng: bounds!.bounds_center[1],
    };
    const furthest = Math.max(
      ...spots.map((spot) => getDistanceMeters(center, spot.location_raw)),
    );
    // Every Spot stays inside the circle with the edge margin to spare.
    expect(bounds!.bounds_radius_m).toBeGreaterThanOrEqual(
      furthest + COMMUNITY_RADIUS_EDGE_MARGIN_M,
    );
    // ...but the circle stays town-sized, well under the old 1 km floor.
    expect(bounds!.bounds_radius_m).toBeLessThan(500);
  });

  it("gives a single Spot the minimum radius", () => {
    const bounds = computeCommunityBounds([
      { location_raw: { lat: 47.2268, lng: 8.8166 } },
    ]);

    expect(bounds?.bounds_radius_m).toBe(MIN_COMMUNITY_RADIUS_M);
  });

  it("returns null when no spot has a usable location", () => {
    expect(computeCommunityBounds([{}, { location: null }])).toBeNull();
  });
});

describe("computeCommunityTowns", () => {
  const spot = (
    locality: string | undefined,
    geonames_id?: number,
    lat = 47.4,
    lng = 8.5,
  ) => ({ location_raw: { lat, lng }, address: { locality, geonames_id } });

  it("lists every town of a merged community once, the largest first", () => {
    expect(
      computeCommunityTowns([
        spot("Frederiksberg", 20, 55.68, 12.53),
        spot("Copenhagen", 10, 55.67, 12.57),
        spot("Copenhagen", 10, 55.71, 12.61),
        spot("Valby", 10, 55.69, 12.59),
      ]),
    ).toEqual([
      { geonames_id: 10, near: [55.7, 12.6] },
      { geonames_id: 20, near: [55.7, 12.5] },
    ]);
  });

  it("leaves out a neighbouring town that only a few Spots lie in", () => {
    const towns = computeCommunityTowns([
      spot("Zug", 1),
      spot("Zug", 1),
      spot("Zug", 2),
    ]);
    expect(towns.map((town) => town.geonames_id)).toEqual([1]);
  });

  it("does not depend on the order of the Spots", () => {
    const spots = [spot("Zug", 2), spot("Zug", 1)];
    expect(computeCommunityTowns(spots)).toEqual(
      computeCommunityTowns([...spots].reverse()),
    );
  });

  it("waits until every locality of the community has a number", () => {
    expect(
      computeCommunityTowns([spot("Zurich", 10), spot("Opfikon")]),
    ).toEqual([]);
    expect(
      computeCommunityTowns([
        spot("Zurich", 10),
        spot("Opfikon", 20),
        spot("Zurich"),
      ]),
    ).toHaveLength(2);
  });

  it("skips Spots without a locality, town number or position", () => {
    expect(
      computeCommunityTowns([
        spot(undefined, 20),
        { address: null },
        {},
        { address: { locality: "Zug", geonames_id: 10 } },
      ]),
    ).toEqual([]);
  });

  it("keeps same-named localities in different regions separate", () => {
    const towns = computeCommunityTowns([
      {
        location_raw: { lat: 47.37, lng: 8.78 },
        address: {
          locality: "Pfäffikon",
          region: { code: "ZH", name: "Zurich" },
          country: { code: "CH", name: "Switzerland" },
          geonames_id: 2659219,
        },
      },
      {
        location_raw: { lat: 47.2, lng: 8.78 },
        address: {
          locality: "Pfäffikon",
          region: { code: "SZ", name: "Schwyz" },
          country: { code: "CH", name: "Switzerland" },
          geonames_id: 2659218,
        },
      },
    ]);
    expect(towns.map((town) => town.geonames_id)).toEqual([2659218, 2659219]);
  });

  it("keeps to the number of towns the geo Worker accepts", () => {
    const towns = computeCommunityTowns(
      Array.from({ length: MAX_COMMUNITY_TOWNS + 5 }, (_, i) =>
        spot(`Town ${i}`, i + 1),
      ),
    );
    expect(towns).toHaveLength(MAX_COMMUNITY_TOWNS);
  });
});
