// @vitest-environment node
import { describe, expect, it } from "vitest";
import { GoogleMap2dComponent } from "./google-map-2d.component";

describe("event collision priority", () => {
  it("compares events with Spots on the shared priority scale", () => {
    const event = { id: "event:jam", location: { lat: 0, lng: 0 }, priority: 300 };
    const map = {
      pointMarkers: () => [event],
      _isEventCollisionMarker: () => true,
      _isPointMarkerVisibleAtZoom: () => true,
    };
    const [candidate] = (
      GoogleMap2dComponent.prototype as unknown as {
        _getEventCollisionCandidates(this: unknown, zoom: number): { priority: number }[];
      }
    )._getEventCollisionCandidates.call(map, 12);
    // No fixed offset: a far-off event (300) can lose to a strong Spot.
    expect(candidate.priority).toBe(300);
  });
});
