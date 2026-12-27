import { describe, expect, it } from "vitest";
import type { MarkerSchema } from "../map/markers/map-marker.model";
import { GoogleMap2dComponent } from "./google-map-2d.component";
import type { MapMarkerCollisionCandidate } from "./map-marker-collision-filter";

interface VisibleMarker {
  marker: MarkerSchema;
  index: number;
}

describe("Amenity marker collisions", () => {
  // At zoom 17, 0.0001 degrees of longitude are about 9 px.
  const amenity = (id: string, lng: number, more: Partial<MarkerSchema> = {}): MarkerSchema => ({
    id,
    location: { lat: 47.37, lng },
    icons: ["water_full"],
    presentation: "amenity",
    priority: -10,
    ...more,
  });
  const pill = (id: string, lng: number): MapMarkerCollisionCandidate => ({
    id,
    kind: "spot",
    location: { lat: 47.37, lng },
    priority: 999,
    widthPx: 124,
    heightPx: 52,
    anchor: "bottom-center",
  });

  function map(
    markers: MarkerSchema[],
    options: { pills?: MapMarkerCollisionCandidate[]; hiddenSpotIds?: string[]; showAll?: boolean } = {},
  ) {
    const layout = {
      hiddenEventIds: new Set<string>(),
      hiddenSpotIds: new Set(options.hiddenSpotIds ?? []),
      hiddenCommunityIds: new Set<string>(),
      hiddenPointIds: new Set<string>(),
    };
    const none: MarkerSchema[] = [];
    const state = { markers, zoom: 17 };
    const target = {
      state,
      markers: () => state.markers,
      priorityMarkers: () => none,
      pointMarkers: () => none,
      showAllHighlightedSpotPins: () => options.showAll ?? false,
      get zoom() {
        return state.zoom;
      },
      trackMarker: GoogleMap2dComponent.prototype.trackMarker,
      _getMarkerCollisionLayout: () => layout,
      _markerCollisionLayoutCache: { candidates: options.pills ?? [] },
      _visibleMarkersCache: null,
    };
    return target;
  }
  const visible = (target: ReturnType<typeof map>) =>
    GoogleMap2dComponent.prototype.getVisibleMarkers.call(
      target as unknown as GoogleMap2dComponent,
    ) as VisibleMarker[];
  const ids = (target: ReturnType<typeof map>) => visible(target).map(({ marker }) => marker.id);

  it("shows one of two overlapping amenities, whatever order they arrive in", () => {
    const [a, b, far] = [amenity("a", 8.54), amenity("b", 8.5401), amenity("far", 8.55)];
    expect(ids(map([a, b, far]))).toEqual(["a", "far"]);
    expect(ids(map([far, b, a]))).toEqual(["far", "a"]);
  });

  it("prefers the amenity with the higher priority", () => {
    const toilet = amenity("a", 8.54, { icons: ["wc"], priority: -30 });
    expect(ids(map([toilet, amenity("b", 8.5401)]))).toEqual(["b"]);
  });

  it("gives a marker with two icons more room", () => {
    // 45 px apart: enough for two single icons, not for a double one.
    expect(ids(map([amenity("a", 8.54), amenity("b", 8.54049)]))).toEqual(["a", "b"]);
    const paid = amenity("b", 8.54049, { icons: ["wc", "paid"], priority: -40 });
    expect(ids(map([amenity("a", 8.54), paid]))).toEqual(["a"]);
  });

  it("keeps the index of the input list, which taps are looked up with", () => {
    const target = map([amenity("b", 8.5401), amenity("a", 8.54), amenity("far", 8.55)]);
    expect(visible(target).map(({ index }) => index)).toEqual([1, 2]);
  });

  it("makes room for Spots on the map, also where these overlap each other", () => {
    const pills = [pill("spot:1", 8.54), pill("spot:2", 8.5405)];
    const nextToSecond = amenity("a", 8.541);
    expect(ids(map([nextToSecond], { pills }))).toEqual([]);
    const secondHidden = { pills, hiddenSpotIds: ["spot:2"] };
    expect(ids(map([nextToSecond], secondHidden))).toEqual(["a"]);
    expect(ids(map([nextToSecond], { ...secondHidden, showAll: true }))).toEqual([]);
  });

  it("always shows markers that ignore collisions", () => {
    const required = amenity("z", 8.5401, { ignoreCollisions: true });
    expect(ids(map([amenity("a", 8.54), required]))).toEqual(["z"]);
  });

  it("lays out again only when the zoom level or the markers change", () => {
    const target = map([amenity("a", 8.54), amenity("b", 8.5403)]);
    const first = visible(target);
    expect(visible(target)).toBe(first);
    expect(ids(target)).toEqual(["a"]);
    target.state.zoom = 17.9;
    expect(visible(target)).toBe(first);
    target.state.zoom = 19;
    expect(ids(target)).toEqual(["a", "b"]);
  });

  it("identifies a marker by its id, not by its place in the list", () => {
    const { trackMarker } = GoogleMap2dComponent.prototype;
    expect(trackMarker(0, amenity("a", 8.54))).toBe(trackMarker(5, amenity("a", 8.54)));
  });
});
