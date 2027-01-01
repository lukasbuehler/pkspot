// @vitest-environment node
import { computed, signal } from "@angular/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GoogleMap2dComponent, usesLightMapId } from "./google-map-2d.component";

/** The private members a rebuild touches; the map itself is a stand-in. */
interface Rebuildable {
  _forceRecreateNativeMap(reason: string, camera: { center: object; zoom: number }): void;
  _subscribeToCameraEvents(): void;
  _subscribeToHeadingChanges(): void;
  _subscribeToTiltChanges(): void;
  _subscribeToMapCapabilitiesChanges(): void;
  _fitNewMap(): void;
  _rebuildIfOutdated(): void;
  _fixedAtCreation: () => string;
  _shownFor: (() => string | null) & { set?(value: string | null): void };
  _optionsFor: string | null;
  mapOptions: object;
  _hasInitializedNativeMap: boolean;
  _updateMapConfig: ReturnType<typeof vi.fn>;
  _readCurrentCameraSnapshot: () => { center: object; zoom: number } | null;
  _lastValidCamera: { center: object; zoom: number } | null;
  _recreateTimeoutId: unknown;
  isEditing: () => boolean;
  _recreatedMapZoom: number | null;
  fitToBounds: () => object | null;
  googleMap: ReturnType<typeof fakeGoogleMap> | undefined;
  zoom: number;
}

function fakeGoogleMap() {
  const remove = vi.fn();
  const unsubscribe = vi.fn();
  return {
    remove,
    unsubscribe,
    fitBounds: vi.fn(),
    googleMap: { addListener: vi.fn(() => ({ remove })) },
    headingChanged: { subscribe: vi.fn(() => ({ unsubscribe })) },
    tiltChanged: { subscribe: vi.fn(() => ({ unsubscribe })) },
  };
}

function mapComponent(): Rebuildable {
  const component = Object.create(GoogleMap2dComponent.prototype) as Rebuildable;
  const values = {
    _ngZone: { runOutsideAngular: (run: () => void) => run() },
    _mapProfiler: { record: vi.fn() },
    _zoom: signal(4),
    _clearMapCanvasContextListeners: vi.fn(),
    _clearWebGlContextRecoveryTimeout: vi.fn(),
    _setCommunityVisualZoom: vi.fn(),
    _updateMapConfig: vi.fn(),
    _allowProgrammaticCameraJump: vi.fn(),
    _runWhenMapViewportReady: (_reason: string, run: () => void) => run(),
    _readCurrentCameraSnapshot: () => null,
    _lastValidCamera: { center: {}, zoom: 5 },
    _hasInitializedNativeMap: true,
    _recreateTimeoutId: null,
    _cameraIdleWatchdogTimeoutId: null,
    _cameraRecoveryVerificationTimeoutId: null,
    _fixedAtCreation: () => "vector light",
    _shownFor: signal<string | null>("vector dark"),
    _optionsFor: "vector dark",
    mapOptions: { mapId: "dark" },
    isEditing: () => false,
    fitToBounds: () => null,
    fitBoundsPadding: () => 40,
    optionsInitialized: signal(true),
    mapsApiService: { isApiLoaded: () => true },
    cdr: { detectChanges: vi.fn(), markForCheck: vi.fn() },
  };
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(component, name, { value, writable: true });
  }
  return component;
}

describe("rebuilding the map for another theme or renderer", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const subscribe = (component: Rebuildable) => {
    component._subscribeToCameraEvents();
    component._subscribeToHeadingChanges();
    component._subscribeToTiltChanges();
    component._subscribeToMapCapabilitiesChanges();
  };

  it("moves every listener to the new map, so panning keeps loading Spots", () => {
    const component = mapComponent();
    const before = fakeGoogleMap();
    component.googleMap = before;
    subscribe(component);
    // idle, zoom_changed and mapcapabilities_changed
    expect(before.googleMap.addListener).toHaveBeenCalledTimes(3);

    component._forceRecreateNativeMap("theme", { center: {}, zoom: 15.9 });
    expect(before.remove).toHaveBeenCalledTimes(3);
    expect(before.unsubscribe).toHaveBeenCalledTimes(2);

    const after = fakeGoogleMap();
    component.googleMap = after;
    subscribe(component);
    expect(after.googleMap.addListener.mock.calls.map(([event]: unknown[]) => event)).toEqual([
      "idle",
      "zoom_changed",
      "mapcapabilities_changed",
    ]);
    expect(after.headingChanged.subscribe).toHaveBeenCalledTimes(1);
    expect(after.tiltChanged.subscribe).toHaveBeenCalledTimes(1);
  });

  it("keeps the exact zoom of a vector map for the new one", () => {
    const component = mapComponent();
    component._forceRecreateNativeMap("theme", { center: {}, zoom: 15.9 });
    expect(component.zoom).toBe(15);
    expect(component._recreatedMapZoom).toBe(15.9);
  });

  it("does not move the camera back to bounds the old map was fitted to", () => {
    const component = mapComponent();
    const bounds = { south: 47, west: 8, north: 48, east: 9 };
    component.fitToBounds = () => bounds;
    const before = (component.googleMap = fakeGoogleMap());
    component._fitNewMap();
    expect(before.fitBounds).toHaveBeenCalledExactlyOnceWith(bounds, 40);

    component._forceRecreateNativeMap("theme", { center: {}, zoom: 15.9 });
    const after = (component.googleMap = fakeGoogleMap());
    component._fitNewMap();
    expect(after.fitBounds).not.toHaveBeenCalled();

    component.fitToBounds = () => ({ ...bounds, east: 10 });
    component._fitNewMap();
    expect(after.fitBounds).toHaveBeenCalledOnce();
  });

  it("starts at the camera of this moment, not at the last one at rest", () => {
    const component = mapComponent();
    component._readCurrentCameraSnapshot = () => ({ center: {}, zoom: 12.5 });
    component._rebuildIfOutdated();
    expect(component._recreatedMapZoom).toBe(12.5);
  });

  it("still goes to an area the old map was on its way to, such as a town's border", () => {
    const literal = { north: 47.5, south: 47.3, east: 8.6, west: 8.4 };
    const area = {
      getCenter: () => ({ toJSON: () => ({ lat: 47.4, lng: 8.5 }) }),
      getNorthEast: () => ({ lat: () => 47.5, lng: () => 8.6 }),
      getSouthWest: () => ({ lat: () => 47.3, lng: () => 8.4 }),
      toJSON: () => literal,
    } as unknown as google.maps.LatLngBounds;
    const rebuildAfterFit = (rest: (component: GoogleMap2dComponent) => void) => {
      const component = mapComponent() as unknown as GoogleMap2dComponent;
      Object.assign(component, {
        _debugMapEvent: vi.fn(),
        _isRecoveringInvalidCamera: true,
        _recordRecoverySuppressedCameraEvent: vi.fn(),
        _isMapViewportReady: () => true,
        _runWhenMapViewportReady: GoogleMap2dComponent.prototype["_runWhenMapViewportReady"],
        _schedulePendingCameraOperation: vi.fn(),
        googleMap: { ...fakeGoogleMap(), panTo: vi.fn() },
      });
      component.fitBounds(area);
      rest(component);
      component["_rebuildIfOutdated"]();
      const newMap = fakeGoogleMap();
      Object.assign(component, { googleMap: newMap });
      component["_showAreaForNewMap"]();
      return newMap.fitBounds;
    };

    expect(rebuildAfterFit(() => undefined)).toHaveBeenCalledExactlyOnceWith(area, undefined);
    expect(rebuildAfterFit((component) => component.cameraIdle())).not.toHaveBeenCalled();
    const pan = (component: GoogleMap2dComponent) => component.setCenter({ lat: 46, lng: 7 });
    expect(rebuildAfterFit(pan)).not.toHaveBeenCalled();
    // A newer area that waits for room on the page moves the new map itself.
    const fitLater = (component: GoogleMap2dComponent) => {
      Object.assign(component, { _isMapViewportReady: () => false });
      component.fitBounds(area);
    };
    expect(rebuildAfterFit(fitLater)).not.toHaveBeenCalled();
  });

  it.each([
    ["a theme change", (component: Rebuildable) => component._rebuildIfOutdated()],
    ["another rebuild", (component: Rebuildable) =>
      component._forceRecreateNativeMap("test", { center: {}, zoom: 5 })],
  ])("ends a camera recovery that still waits, after %s", (_name, rebuild) => {
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const component = mapComponent();
    Object.assign(component, {
      _isRecoveringInvalidCamera: true,
      _invalidCameraRecoveryTimeoutId: null,
      _pendingCameraOperation: { isRecovery: true, run: vi.fn() },
      _pendingCameraOperationFrameId: 1,
    });

    rebuild(component);
    expect(component).toMatchObject({
      _pendingCameraOperation: null,
      _isRecoveringInvalidCamera: false,
    });
    vi.unstubAllGlobals();
  });

  it("rebuilds only a map that shows something else, and never during an edit", () => {
    const upToDate = mapComponent();
    upToDate._shownFor.set!("vector light");
    upToDate._rebuildIfOutdated();
    expect(upToDate._hasInitializedNativeMap).toBe(true);

    const editing = mapComponent();
    editing.isEditing = () => true;
    editing._rebuildIfOutdated();
    expect(editing._hasInitializedNativeMap).toBe(true);
    editing.isEditing = () => false;
    editing._rebuildIfOutdated();
    expect(editing._hasInitializedNativeMap).toBe(false);
  });

  it("creates one map when the theme changes twice in a row", () => {
    const component = mapComponent();
    component._rebuildIfOutdated();
    component._forceRecreateNativeMap("theme", { center: {}, zoom: 9 });
    component._updateMapConfig.mockClear();
    vi.runAllTimers();
    expect(component._updateMapConfig).toHaveBeenCalledOnce();
    expect(component._recreateTimeoutId).toBeNull();
  });
});

describe("a change while Google still creates the map", () => {
  it("leaves the options as they are, so the finished map is known to be out of date", async () => {
    const component = mapComponent();
    Object.assign(component, {
      googleMap: { googleMap: undefined },
      mapTypeId: () => "hybrid",
      gestureHandling: () => "greedy",
      _getVectorRenderingType: () => "VECTOR",
      _getRasterRenderingType: () => "RASTER",
      _loadColorScheme: async () => "LIGHT",
      _shouldPreferRasterRendering: () => false,
      _shouldDisableFractionalZoom: () => false,
    });
    const { _updateMapConfig } = GoogleMap2dComponent.prototype as unknown as {
      _updateMapConfig(): Promise<void>;
    };
    await _updateMapConfig.call(component);
    expect(component.mapOptions).toEqual({ mapId: "dark" });
    expect(component._optionsFor).toBe("vector dark");
  });

  it("notices it on the next map too, when that one was rebuilt for another reason", () => {
    const component = mapComponent();
    component._forceRecreateNativeMap("webgl-context-lost", { center: {}, zoom: 9 });
    expect(component._shownFor()).toBeNull();
  });
});

describe("a map shown before Google's script has loaded", () => {
  it("is created only once the script is there", async () => {
    const isApiLoaded = signal(false);
    const component = mapComponent();
    Object.assign(component, {
      mapsApiService: { isApiLoaded },
      optionsInitialized: signal(false),
      googleMap: undefined,
      theme: { theme: () => "light", colorAsHex: () => "#ffffff" },
      mapStyle: () => "hybrid",
      mapTypeId: () => "hybrid",
      gestureHandling: () => "greedy",
      _appSettings: { enableVectorMaps: () => true },
      _getVectorRenderingType: () => "VECTOR",
      _getRasterRenderingType: () => "RASTER",
      _loadColorScheme: async () => "LIGHT",
      _shouldPreferRasterRendering: () => false,
      _shouldDisableFractionalZoom: () => false,
    });
    const { _updateMapConfig } = GoogleMap2dComponent.prototype as unknown as {
      _updateMapConfig(): Promise<void>;
    };
    const shown = (component as unknown as { optionsInitialized: () => boolean }).optionsInitialized;
    let update: Promise<void> = Promise.resolve();
    // Stands in for the component's effect: it runs again when a signal that
    // it read has changed.
    const runs = computed(() => {
      update = _updateMapConfig.call(component);
      return {};
    });

    const first = runs();
    await update;
    expect(shown()).toBe(false);
    expect(component.mapOptions).toEqual({ mapId: "dark" });

    isApiLoaded.set(true);
    expect(runs()).not.toBe(first);
    await update;
    expect(shown()).toBe(true);
    expect(component.mapOptions).toMatchObject({ mapTypeId: "hybrid", colorScheme: "LIGHT" });
  });
});

describe("usesLightMapId", () => {
  it("keeps satellite on the shared map ID, so it looks the same in both themes", () => {
    expect(usesLightMapId("light", "roadmap")).toBe(true);
    expect(usesLightMapId("light", "hybrid")).toBe(false);
    expect(usesLightMapId("light", "satellite")).toBe(false);
    expect(usesLightMapId("dark", "roadmap")).toBe(false);
  });
});
