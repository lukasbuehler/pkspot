import { describe, expect, it } from "vitest";
import { GoogleMap2dComponent } from "./google-map-2d.component";

type Map2d = GoogleMap2dComponent & Record<string, unknown>;

describe("Focus pin collisions", () => {
  const pill = (id: string, lng: number) => ({
    id: `spot:${id}`,
    kind: "spot",
    location: { lat: 47.37, lng },
    priority: 999,
    widthPx: 124,
    heightPx: 52,
    anchor: "bottom-center",
  });

  function map(options: {
    selected?: { lat: number; lng: number } | null;
    picked?: { lat: number; lng: number } | null;
    checkIn?: { lat: number; lng: number } | null;
  }) {
    const highlighted: unknown[] = [];
    const regular: unknown[] = [];
    const pointMarkers: unknown[] = [];
    // A pill right next to the focus pin and one far away from it.
    const pills = [pill("near", 8.54001), pill("far", 8.6)];
    return {
      selectedSpot: () =>
        options.selected ? { location: () => options.selected } : null,
      pickedSpot: () =>
        options.picked ? { id: "p", location: options.picked } : null,
      shouldShowCheckInMarker: () => !!options.checkIn,
      getCheckInSpotLocation: () => options.checkIn ?? null,
      pointMarkers: () => pointMarkers,
      _getVisibleHighlightedSpotPreviews: () => highlighted,
      _getVisibleRegularSpotMarkers: () => regular,
      _getMarkerCollisionZoom: () => 16,
      _getEventCollisionCandidates: () => [],
      _getCommunityCollisionCandidates: () => [],
      _getPointCollisionCandidates: () => [],
      _getSpotPreviewCollisionCandidates: () => pills,
      _getSpotModelCollisionCandidates: () => [],
      _recordCollisionProfile: () => undefined,
      _getFocusPinLocations: GoogleMap2dComponent.prototype["_getFocusPinLocations" as keyof GoogleMap2dComponent],
      _markerCollisionLayoutCache: null,
    } as unknown as Map2d;
  }

  const layout = (target: Map2d) =>
    (
      GoogleMap2dComponent.prototype as unknown as {
        _getMarkerCollisionLayout(): { hiddenSpotIds: Set<string> };
      }
    )._getMarkerCollisionLayout.call(target);

  const pin = { lat: 47.37, lng: 8.54 };

  it("hides pills under the selected, picked or check-in pin", () => {
    for (const focus of [{ selected: pin }, { picked: pin }, { checkIn: pin }]) {
      expect([...layout(map(focus)).hiddenSpotIds]).toEqual(["spot:near"]);
    }
  });

  it("keeps every pill when no pin is shown", () => {
    expect([...layout(map({})).hiddenSpotIds]).toEqual([]);
  });

  it("lays out again when the focus pin moves", () => {
    const options: { selected: { lat: number; lng: number } } = { selected: pin };
    const target = map(options);
    const first = layout(target);
    expect(layout(target)).toBe(first);
    options.selected = { lat: 47.37, lng: 8.6 };
    expect([...layout(target).hiddenSpotIds]).toEqual(["spot:far"]);
  });
});
