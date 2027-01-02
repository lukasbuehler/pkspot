// @vitest-environment node
import { signal } from "@angular/core";
import { describe, expect, it } from "vitest";
import type { CommunitySearchPreview } from "../../services/search.service";
import { MapPageComponent } from "./map-page.component";

type Box = { north: number; south: number; east: number; west: number };

const community = (communityKey: string, borderBox?: Box, scope = "country") =>
  ({ communityKey, scope, borderBox }) as CommunitySearchPreview;

describe("countries on the communities map", () => {
  const page = Object.assign(Object.create(MapPageComponent.prototype), {
    _promotableCommunities: signal([
      // All its Spots are around Santiago.
      community("chile", { north: -17.5, south: -55.8, east: -67, west: -75.6 }),
      community("russia", { north: 81.9, south: 41.2, east: -169, west: 19.6 }),
      community("france", { north: 51.1, south: 41.3, east: 9.6, west: -5.1 }),
      community("no-border"),
      community("town", { north: 90, south: -90, east: 179, west: -179 }, "locality"),
    ]),
  }) as { _countriesReachingInto(bbox: Box): CommunitySearchPreview[] };
  const inView = (bbox: Box) =>
    page._countriesReachingInto(bbox).map(({ communityKey }) => communityKey);

  it("finds a country by its border, without any of its Spots in view", () => {
    expect(inView({ north: -45, south: -55, east: -64, west: -82 })).toEqual(["chile"]);
  });

  it("finds a country across the date line from both sides", () => {
    expect(inView({ north: 68, south: 60, east: -170, west: -178 })).toEqual(["russia"]);
    expect(inView({ north: 68, south: 60, east: 178, west: 170 })).toEqual(["russia"]);
    expect(inView({ north: 50, south: 45, east: 30, west: 0 })).toEqual(["russia", "france"]);
  });
});
