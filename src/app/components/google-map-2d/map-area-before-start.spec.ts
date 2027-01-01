// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
    _pendingCameraOperation: null,
    _pendingCameraOperationFrameId: null,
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

describe("a camera step that waits while the map is rebuilt", () => {
  let frames: (() => void)[] = [];
  const nextFrame = () => frames.splice(0).forEach((run) => run());
  let isVisible = false;

  beforeEach(() => {
    frames = [];
    isVisible = false;
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => void frames.splice(0));
  });
  afterEach(() => void vi.unstubAllGlobals());

  /** Asks the old map for the area while it has no size yet, then removes that map. */
  function rebuildWhileWaiting() {
    const { component, fitBounds } = createHarness();
    Object.assign(component, {
      _isMapViewportReady: () => isVisible,
      _getMapViewportSize: () => ({ width: 0, height: 0 }),
      _mapProfiler: { record: vi.fn() },
      _runWhenMapViewportReady: GoogleMap2dComponent.prototype["_runWhenMapViewportReady"],
      googleMap: { googleMap: {}, fitBounds: vi.fn() },
    });
    component.fitBounds(area, padding);
    Object.assign(component, { googleMap: undefined });
    return {
      component,
      fitBounds,
      newMap: () => {
        Object.assign(component, { googleMap: { googleMap: {}, fitBounds } });
        component["_showAreaForNewMap"]();
        nextFrame();
        nextFrame();
      },
    };
  }

  it("moves the new map, also when the page had room again before it existed", () => {
    const { fitBounds, newMap } = rebuildWhileWaiting();
    isVisible = true;
    nextFrame();

    newMap();
    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(area, padding);
  });

  it("gives way to a camera position set after it", () => {
    const { component, fitBounds, newMap } = rebuildWhileWaiting();
    component.setCamera({ center: { lat: 46, lng: 7 }, zoom: 17 });
    isVisible = true;

    newMap();
    expect(fitBounds).not.toHaveBeenCalled();
  });
});
