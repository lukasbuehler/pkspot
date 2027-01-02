// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { CommunityMapMarker } from "./community-dot-marker.component";
import {
  COMMUNITY_DOTS_PER_TILE,
  COMMUNITY_DOT_SIZE_PX,
  communitiesWithArea,
  communityCircleDiameterPx,
  isCommunityAreaClickable,
  limitCommunityDotsPerTile,
  needsExactBorder,
  shorterSidePx,
  shouldShowCommunityArea,
  shouldShowCommunityAreaPresence,
  shouldShowCommunityDot,
  shouldShowCommunityPin,
} from "./community-map-rendering";

const locality: CommunityMapMarker = {
  communityKey: "test-community",
  displayName: "Test community",
  scope: "locality",
  center: { lat: 47, lng: 8 },
  radiusM: 1_000,
};

describe("community map rendering", () => {
  it("uses a fixed tiny community marker", () => {
    expect(COMMUNITY_DOT_SIZE_PX).toBe(8);
  });

  it("limits community dots in each map tile while preserving input priority", () => {
    const communities = Array.from(
      { length: COMMUNITY_DOTS_PER_TILE + 2 },
      (_, index) => ({
        ...locality,
        communityKey: `community-${index}`,
      }),
    );

    expect(
      limitCommunityDotsPerTile(communities, 8).map(
        (community) => community.communityKey,
      ),
    ).toEqual(
      communities
        .slice(0, COMMUNITY_DOTS_PER_TILE)
        .map((community) => community.communityKey),
    );
  });

  it("applies the community dot limit independently to separate tiles", () => {
    const communities = [
      { ...locality, communityKey: "west", center: { lat: 47, lng: 8 } },
      { ...locality, communityKey: "east", center: { lat: 47, lng: 10 } },
    ];

    expect(limitCommunityDotsPerTile(communities, 8)).toHaveLength(2);
  });

  it("hands a locality from its dot to its real circle as it grows", () => {
    expect(shouldShowCommunityDot(locality, 8)).toBe(true);
    expect(communityCircleDiameterPx(locality, 8)).toBeLessThanOrEqual(
      COMMUNITY_DOT_SIZE_PX,
    );

    expect(shouldShowCommunityDot(locality, 12)).toBe(false);
    expect(communityCircleDiameterPx(locality, 12)).toBeGreaterThan(
      COMMUNITY_DOT_SIZE_PX,
    );
  });

  it("does not render country or region communities as dots", () => {
    expect(
      shouldShowCommunityDot({ ...locality, scope: "region" }, 18),
    ).toBe(false);
    expect(
      shouldShowCommunityDot({ ...locality, scope: "country" }, 4),
    ).toBe(false);
  });

  it("keeps area presence alongside an opted-in full community pin", () => {
    expect(
      shouldShowCommunityAreaPresence({ ...locality, pinVisible: true }),
    ).toBe(false);
    expect(
      shouldShowCommunityAreaPresence({
        ...locality,
        pinVisible: true,
        showAreaPresence: true,
      }),
    ).toBe(true);
  });
});

describe("full community pin handoff", () => {
  const pin = { ...locality, pinVisible: true, showAreaPresence: true };

  it("hides a full locality pin when zooming into its area, then restores it on zoom out", () => {
    expect(shouldShowCommunityPin(pin, 10)).toBe(true);
    expect(shouldShowCommunityPin(pin, 12)).toBe(false);
    expect(shouldShowCommunityPin(pin, 10)).toBe(true);
  });

  it("preserves pins that have no replacement circle", () => {
    expect(shouldShowCommunityPin({ ...pin, scope: "country" }, 18)).toBe(true);
    expect(shouldShowCommunityPin({ ...pin, scope: "region" }, 18)).toBe(true);
    expect(shouldShowCommunityPin({ ...pin, showAreaPresence: false }, 18)).toBe(true);
    expect(shouldShowCommunityPin({ ...pin, pinVisible: false }, 8)).toBe(false);
  });

  it("accounts for the pin scale at the handoff", () => {
    expect(shouldShowCommunityPin({ ...pin, pinSize: 0.5 }, 11)).toBe(false);
    expect(shouldShowCommunityPin({ ...pin, pinSize: 1 }, 11)).toBe(true);
  });
});

describe("communities with a border", () => {
  /** About 17 km high and 15 km wide, around only a few Spots. */
  const town: CommunityMapMarker = {
    ...locality,
    borderBox: { north: 47.1, south: 46.95, east: 8.1, west: 7.9 },
  };
  const country: CommunityMapMarker = {
    ...locality,
    communityKey: "country",
    scope: "country",
    pinVisible: true,
    borderBox: { north: 47.8, south: 45.8, east: 10.5, west: 6 },
  };
  const zooms = (shown: (zoom: number) => boolean) =>
    Array.from({ length: 19 }, (_, zoom) => zoom).filter(shown);

  it("goes from a dot to the area by the size of the border, not of the circle", () => {
    const dots = zooms((zoom) => shouldShowCommunityDot(town, zoom));
    const areas = zooms((zoom) => shouldShowCommunityArea(town, zoom));
    expect(shouldShowCommunityDot(locality, 8)).toBe(true);
    expect(areas[0]).toBe(8);
    expect(dots.at(-1)).toBe(7);
  });

  it("ends the area once it is much larger than any screen, without a dot in its place", () => {
    const last = zooms((zoom) => shouldShowCommunityArea(town, zoom)).at(-1)!;
    expect(last).toBe(13);
    expect(shouldShowCommunityDot(town, last + 1)).toBe(false);
  });

  it("leaves the taps to the map where the area fills most of it", () => {
    expect(isCommunityAreaClickable(town, 10)).toBe(true);
    expect(isCommunityAreaClickable(town, 13)).toBe(false);
  });

  it("takes taps on a country as long as it fits the map", () => {
    // About 820 pixels wide at zoom 8.
    expect(isCommunityAreaClickable(country, 8, 850)).toBe(true);
    expect(isCommunityAreaClickable(country, 8, 390)).toBe(false);
    expect(isCommunityAreaClickable(country, 6, 200)).toBe(true);
    // On a map zoomed in between, it is almost twice as wide.
    expect(isCommunityAreaClickable(country, 8.9, 850)).toBe(false);
    // Far north the map draws it longer: 963 pixels, whatever its centre is.
    const north = { ...country, borderBox: { north: 83, south: 60, west: -20, east: 10 } };
    expect(isCommunityAreaClickable(north, 4, 950)).toBe(false);
    expect(isCommunityAreaClickable(north, 4, 970)).toBe(true);
    // A town never covers the map with a tap target.
    expect(isCommunityAreaClickable(town, 13, 2_000)).toBe(false);
  });

  it("draws the exact border of a country only once it is large", () => {
    const long = { north: -17.5, south: -55.9, west: -75.7, east: -66.4 };
    expect(needsExactBorder(long, 4.6)).toBe(false);
    expect(needsExactBorder(long, 6)).toBe(true);
    // Across the date line, 20 degrees wide.
    const split = { north: -12, south: -21, west: 170, east: -170 };
    expect(needsExactBorder(split, 5)).toBe(false);
    expect(needsExactBorder(split, 7)).toBe(true);
  });

  it("measures the shorter side of the map from its bounds", () => {
    // 851 by 900 pixels at zoom 4.
    const europe = { north: 69.314, south: 18.051, west: -25.397, east: 49.397 };
    expect(shorterSidePx({ bbox: europe, zoom: 4 })).toBe(850);
    // Across the date line.
    expect(shorterSidePx({ bbox: { north: 40, south: -40, west: 170, east: -170 }, zoom: 4 })).toBe(230);
  });

  it("shows a country as an area only together with its pin", () => {
    expect(shouldShowCommunityArea(country, 5)).toBe(true);
    expect(shouldShowCommunityArea(country, 12)).toBe(false);
    expect(shouldShowCommunityArea({ ...country, pinVisible: false }, 5)).toBe(false);
    expect(shouldShowCommunityArea({ ...country, borderBox: undefined }, 5)).toBe(false);
  });

  it("keeps the pin of a town on top of its border", () => {
    const pin = { ...town, pinVisible: true, showAreaPresence: true };
    expect(zooms((zoom) => shouldShowCommunityPin(pin, zoom))).toHaveLength(19);
  });

  it("draws the border of a town once when a part of it is a community too", () => {
    const part = { ...town, communityKey: "part", radiusM: 300 };
    const neighbour = {
      ...town,
      communityKey: "neighbour",
      borderBox: { ...town.borderBox!, east: 8.2 },
    };
    expect(
      communitiesWithArea([town, part, neighbour, country], 9).map(
        ({ communityKey }) => communityKey,
      ),
    ).toEqual(["test-community", "neighbour", "country"]);
  });

  it("measures a country on both sides of the date line by its real width", () => {
    const fiji = {
      ...country,
      center: { lat: -17, lng: 179 },
      borderBox: { north: -12.4, south: -20.7, east: -178.2, west: 176.9 },
    };
    expect(shouldShowCommunityArea(fiji, 6)).toBe(true);
    expect(shouldShowCommunityArea(fiji, 12)).toBe(false);
  });
});
