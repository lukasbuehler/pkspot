// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommunityLandingPageData } from "../../services/firebase/firestore/landing-pages.service";
import type { MapIslandCommunity } from "../map-island/map-island.component";
import { MapPageComponent } from "./map-page.component";

type Box = google.maps.LatLngBoundsLiteral;
interface Page {
  _focusCommunityPreviewOnMap(
    community: MapIslandCommunity,
    options?: { pageFollows?: boolean },
  ): void;
  _focusCommunityArea(
    community: CommunityLandingPageData | MapIslandCommunity,
  ): boolean;
  _lastFocusedCommunityKey: string | null;
}

describe("MapPageComponent showing a community on the map", () => {
  const box: Box = { north: 47.45, south: 47.32, east: 8.63, west: 8.44 };
  const shown: Box[] = [];
  const load = vi.fn();
  const coarse = vi.fn();
  const query = vi.fn();
  const available = vi.fn();

  const preview = (more: Partial<MapIslandCommunity> = {}) =>
    ({
      communityKey: "zurich",
      scope: "locality",
      boundsCenter: [47.38, 8.53],
      boundsRadiusM: 8_000,
      ...more,
    }) as MapIslandCommunity;
  const page = (): Page =>
    Object.assign(Object.create(MapPageComponent.prototype), {
      platformId: "browser",
      mapReady: () => true,
      _lastFocusedCommunityKey: null,
      _communityOutlines: {
        load,
        query,
        coarse,
        available,
        decode: ({ box: bounds }: { box: Box }) => ({ bounds }),
      },
      _spotMap: {
        focusBounds: (bounds: Box) => shown.push(bounds),
        focusBoundsWhenLoaded: async (bounds: Promise<Box>) =>
          void shown.push(await bounds),
      },
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("google", {
      maps: {
        LatLngBounds: class {
          constructor(bounds: Box) {
            return bounds;
          }
        },
      },
    });
    shown.length = 0;
    available.mockReturnValue(true);
    query.mockReturnValue(null);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("goes straight to a border it already knows and stays there when the page arrives", () => {
    const map = page();
    map._focusCommunityPreviewOnMap(preview({ borderBox: box }), { pageFollows: true });
    expect(shown).toEqual([box]);
    expect(map._lastFocusedCommunityKey).toBe("zurich");
    expect(load).not.toHaveBeenCalled();
  });

  it("waits for the page of a town without a known border instead of moving twice", () => {
    const map = page();
    map._lastFocusedCommunityKey = "zurich";
    map._focusCommunityPreviewOnMap(preview(), { pageFollows: true });
    expect(shown).toEqual([]);
    // So that the page moves the map, even if this community was the last one.
    expect(map._lastFocusedCommunityKey).toBeNull();
  });

  it("shows the circle when no page follows, or when borders are not available", () => {
    page()._focusCommunityPreviewOnMap(preview());
    available.mockReturnValue(false);
    page()._focusCommunityPreviewOnMap(preview(), { pageFollows: true });
    expect(shown).toHaveLength(2);
    expect(shown[0].north).toBeCloseTo(47.45, 1);
    expect(shown[0]).toEqual(shown[1]);
  });

  it("takes the border that is stored on the page", () => {
    const landing = {
      ...preview(),
      country: { code: "ch" },
      border: { box, rings: [], sources: ["osm"], query: "" },
    } as unknown as CommunityLandingPageData;
    expect(page()._focusCommunityArea(landing)).toBe(true);
    expect(shown).toEqual([box]);
  });

  it("loads the border of a country and shows all of it, however few Spots it has", async () => {
    query.mockReturnValue("country=CH");
    const country = { north: 47.8, south: 45.8, east: 10.5, west: 6 };
    load.mockResolvedValue({ bounds: country });
    page()._focusCommunityPreviewOnMap(preview({ scope: "country", countryCode: "ch" }), { pageFollows: true });
    expect(shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([country]);
  });

  it("moves to the circle when the border takes too long", async () => {
    query.mockReturnValue("town=1,47.4,8.5");
    load.mockReturnValue(new Promise(() => {}));
    page()._focusCommunityArea(preview());
    await vi.advanceTimersByTimeAsync(900);
    expect(shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(shown).toHaveLength(1);
    expect(load.mock.calls[0][1].aborted).toBe(true);
  });

  it("cannot show a community without an area", () => {
    expect(page()._focusCommunityArea(preview({ boundsRadiusM: undefined }))).toBe(false);
    expect(shown).toEqual([]);
  });
});
