// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { GoogleMap2dComponent } from "./google-map-2d.component";

const area = {
  getCenter: () => ({ toJSON: () => ({ lat: 47.4, lng: 8.5 }) }),
  getNorthEast: () => ({ lat: () => 47.5, lng: () => 8.6 }),
  getSouthWest: () => ({ lat: () => 47.3, lng: () => 8.4 }),
  toJSON: () => ({ north: 47.5, south: 47.3, east: 8.6, west: 8.4 }),
} as unknown as google.maps.LatLngBounds;
const padding = { top: 1, bottom: 2, left: 3, right: 4 };

function createHarness() {
  const component = Object.create(
    GoogleMap2dComponent.prototype,
  ) as GoogleMap2dComponent;
  Object.assign(component, {
    _areaForNewMap: null,
    _debugMapEvent: vi.fn(),
    _allowProgrammaticCameraJump: vi.fn(),
    _setCommunityVisualZoom: vi.fn(),
    _runWhenMapViewportReady: (_reason: string, run: () => void) => run(),
    _zoom: Object.assign(() => 7, { set: vi.fn() }),
    zoomChange: { emit: vi.fn() },
  });
  const fitBounds = vi.fn();
  return {
    component,
    fitBounds,
    googleMapExists: () => {
      Object.assign(component, { googleMap: { googleMap: {}, fitBounds } });
      component["_showAreaForNewMap"]();
    },
  };
}

describe("GoogleMap2dComponent before Google's map exists", () => {
  it("shows an area asked for early as soon as the map exists, once", () => {
    const { component, fitBounds, googleMapExists } = createHarness();
    component.fitBounds(area, padding);
    expect(fitBounds).not.toHaveBeenCalled();

    googleMapExists();
    googleMapExists();
    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(area, padding);
  });

  it("follows a camera position that was set after the area", () => {
    const { component, fitBounds, googleMapExists } = createHarness();
    component.fitBounds(area);
    component.setCamera({ center: { lat: 46, lng: 7 }, zoom: 17 });

    googleMapExists();
    expect(fitBounds).not.toHaveBeenCalled();
  });
});
