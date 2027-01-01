// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signal } from "@angular/core";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotMapComponent } from "./spot-map.component";

interface SpotMapLifecycleHarness {
  _filterBoundsDebounceTimer: ReturnType<typeof setTimeout> | null;
  _isDestroyed: boolean;
  _pendingTimers: Set<ReturnType<typeof setTimeout>>;
  _schedule(callback: () => void, delay?: number): ReturnType<typeof setTimeout>;
  _spotOpenRequestVersion: number;
}

function createLifecycleHarness(): SpotMapComponent & SpotMapLifecycleHarness {
  const component = Object.create(
    SpotMapComponent.prototype,
  ) as SpotMapComponent & SpotMapLifecycleHarness;
  component._filterBoundsDebounceTimer = null;
  component._isDestroyed = false;
  component._pendingTimers = new Set();
  component._spotOpenRequestVersion = 0;
  return component;
}

describe("SpotMapComponent lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels scheduled callbacks when the component is destroyed", () => {
    vi.useFakeTimers();
    const component = createLifecycleHarness();
    const callback = vi.fn();

    component._schedule(callback, 100);
    component.ngOnDestroy();
    vi.runAllTimers();

    expect(callback).not.toHaveBeenCalled();
  });

  it("does not forward child events after the component is destroyed", () => {
    const component = createLifecycleHarness();
    const emit = vi.fn();
    Object.defineProperty(component, "communityMarkerClick", {
      value: { emit },
    });

    component.ngOnDestroy();
    component.onCommunityMarkerClick("zurich");

    expect(emit).not.toHaveBeenCalled();
  });

  it("drops a discarded new draft instead of restoring an earlier saved Spot", () => {
    const component = createLifecycleHarness();
    const earlier = new Spot(
      "earlier-spot" as SpotId,
      { name: { en: { text: "Earlier", provider: "user" } }, location_raw: { lat: 47, lng: 8 }, address: null },
      "en",
    );
    const draft = new LocalSpot(
      { name: { en: { text: "Draft", provider: "user" } }, location_raw: { lat: 46, lng: 7 }, address: null },
      "en",
    );
    Object.assign(component, {
      isEditing: signal(true),
      selectedSpot: signal<Spot | LocalSpot | null>(draft),
      // Left over from saving the earlier Spot.
      uneditedSpot: earlier.clone(),
    });

    component.discardEdit();

    expect(component.selectedSpot()).toBeNull();
    expect(component.uneditedSpot).toBeUndefined();
  });

  it("restores the saved version when an edit of that Spot is discarded", () => {
    const component = createLifecycleHarness();
    const spot = new Spot(
      "spot-1" as SpotId,
      { name: { en: { text: "Before", provider: "user" } }, location_raw: { lat: 47, lng: 8 }, address: null },
      "en",
    );
    const backup = spot.clone();
    Object.assign(component, {
      isEditing: signal(true),
      selectedSpot: signal<Spot | LocalSpot | null>(spot),
      uneditedSpot: backup,
    });

    component.discardEdit();

    expect(component.selectedSpot()).toBe(backup);
  });

  it("records create guard blocks only for unsaved Local Spots", () => {
    const source = readFileSync(
      resolve("src/app/components/spot-map/spot-map.component.ts"),
      "utf8",
    );
    expect(source.match(
      /spot instanceof LocalSpot && !\(spot instanceof Spot\)/g,
    )).toHaveLength(2);
  });

  it("chooses the save snackbar from the processed edit disposition", () => {
    const source = readFileSync(
      resolve("src/app/components/spot-map/spot-map.component.ts"),
      "utf8",
    );

    expect(source).toContain("waitForProcessingDisposition(spotId, editId)");
    expect(source).toContain("spotEditProcessingFailed(disposition)");
    expect(source).toContain("spotEditAwaitsOrganizationReview(disposition)");
    expect(source).toContain("spotEditAwaitsCommunityVote(disposition)");
    expect(source).toContain("Edit submitted for community voting");
    expect(source).not.toContain("const requiresOrganizationReview =");
  });
});

describe("SpotMapComponent picking a Spot on the map", () => {
  function createPickHarness() {
    const map = {
      setCenter: vi.fn(),
      setCamera: vi.fn(),
      exactZoom: () => 14.6,
      heading: () => 0,
    };
    const emit = vi.fn();
    const component = createLifecycleHarness();
    Object.assign(component, {
      map,
      mapZoom: signal(14),
      focusZoom: () => 17,
      focusOffsetY: () => 0,
      delegateSpotOpening: () => true,
      _debugMapEvent: vi.fn(),
      _mapPickedSpotKey: signal<string | null>(null),
      _mapPickPan: null,
      _pickedSpot: signal(null),
    });
    Object.defineProperty(component, "pickedSpot", { get: () => component["_pickedSpot" as never] });
    Object.defineProperty(component, "spotOpenRequested", { value: { emit } });
    return { component, map, emit };
  }

  function spotAt(id: string, lat: number, lng: number): Spot {
    return new Spot(
      id as SpotId,
      { name: { en: { text: id, provider: "user" } }, location_raw: { lat, lng }, address: null },
      "en",
    );
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("glides to the marker at once and keeps the zoom", () => {
    const { component, map, emit } = createPickHarness();
    const spot = spotAt("picked", 47.3, 8.5);

    component.openSpotByWhateverMeansNecessary(spot);

    // Before anything is loaded: the marker's own position is enough.
    expect(map.setCenter).toHaveBeenCalledExactlyOnceWith({ lat: 47.3, lng: 8.5 });
    expect(map.setCamera).not.toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith(spot);
  });

  it("marks the picked Spot as selected at once and gives that up after a while", () => {
    vi.useFakeTimers();
    const { component } = createPickHarness();
    const picked = () => (component as unknown as { _pickedSpot: () => unknown })._pickedSpot();

    component.openSpotByWhateverMeansNecessary({
      id: "picked",
      name: "Picked",
      isIconic: true,
      location_raw: { lat: 47.3, lng: 8.5 },
    } as never);
    expect(picked()).toEqual({ id: "picked", location: { lat: 47.3, lng: 8.5 }, isIconic: true });

    // The panel was closed before the Spot loaded.
    component.forgetPickedSpot();
    expect(picked()).toBeNull();

    // A pick whose Spot never arrives does not stay marked for good.
    component.openSpotByWhateverMeansNecessary(spotAt("other", 46, 7));
    expect(picked()).toMatchObject({ id: "other" });
    vi.advanceTimersByTime(30_000);
    expect(picked()).toBeNull();
    vi.useRealTimers();
  });

  it("does not restart the glide or zoom in when the picked Spot has loaded", () => {
    const { component, map } = createPickHarness();
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    component.openSpotByWhateverMeansNecessary({
      id: "picked",
      name: "Picked",
      location: { latitude: 47.3, longitude: 8.5 },
    } as never);

    now.mockReturnValue(1300);
    component.focusSpot(spotAt("picked", 47.3, 8.5));

    expect(map.setCenter).toHaveBeenCalledTimes(1);
    expect(map.setCamera).not.toHaveBeenCalled();

    // Asked again later, for example from the Spot panel: pan, still no zoom.
    now.mockReturnValue(9000);
    component.focusSpot(spotAt("picked", 47.3, 8.5));
    expect(map.setCenter).toHaveBeenCalledTimes(2);
    expect(map.setCamera).not.toHaveBeenCalled();
  });

  it("always pans when a person asks: a new pick, or Focus right after one", () => {
    const { component, map } = createPickHarness();
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    component.openSpotByWhateverMeansNecessary(spotAt("picked", 47.3, 8.5));

    // Closed, the map moved, and the same Spot picked again within a second.
    now.mockReturnValue(1400);
    component.openSpotByWhateverMeansNecessary(spotAt("picked", 47.3, 8.5));
    expect(map.setCenter).toHaveBeenCalledTimes(2);

    // The Focus button, pressed right after the pick.
    now.mockReturnValue(1800);
    component.focusSpot(spotAt("picked", 47.3, 8.5), true);
    expect(map.setCenter).toHaveBeenCalledTimes(3);
    expect(map.setCamera).not.toHaveBeenCalled();
  });

  it("still zooms in to a Spot that was opened another way", () => {
    const { component, map } = createPickHarness();
    component.openSpotByWhateverMeansNecessary(spotAt("picked", 47.3, 8.5));
    map.setCenter.mockClear();

    component.focusSpot(spotAt("from-search", 46, 7));

    expect(map.setCenter).not.toHaveBeenCalled();
    expect(map.setCamera).toHaveBeenCalledWith(
      { center: { lat: 46, lng: 7 }, zoom: 17 },
      "focus-point",
    );
  });
});

describe("SpotMapComponent fitting an area", () => {
  const bounds = {
    getCenter: () => ({ toJSON: () => ({ lat: 47.4, lng: 8.5 }) }),
    getNorthEast: () => ({ lat: () => 47.5, lng: () => 8.6 }),
    getSouthWest: () => ({ lat: () => 47.3, lng: () => 8.4 }),
    toJSON: () => ({ north: 47.5, south: 47.3, east: 8.6, west: 8.4 }),
  } as unknown as google.maps.LatLngBounds;

  it("keeps the area clear of what the parent says covers the map", () => {
    const fitBounds = vi.fn();
    const component = createLifecycleHarness();
    const padding = { top: 128, bottom: 235, left: 16, right: 16 };
    Object.assign(component, {
      isInitiated: true,
      map: { fitBounds },
      fitPadding: () => () => padding,
      _debugMapEvent: vi.fn(),
    });

    component.focusBounds(bounds);

    expect(fitBounds).toHaveBeenCalledExactlyOnceWith(bounds, padding);
  });

  it("shows an area asked for early after the first camera position, not before", async () => {
    const moves: string[] = [];
    const component = createLifecycleHarness();
    Object.assign(component, {
      isInitiated: false,
      _boundsToFocusOnStart: null,
      map: {
        fitBounds: () => moves.push("area"),
        setCamera: () => moves.push("start"),
      },
      mapStyle: () => "roadmap",
      mapZoom: signal(4),
      mapsAPIService: { loadLastLocationAndZoom: async () => null },
      startRegionService: {
        resolveInitialPreset: () => ({ center: { lat: 47, lng: 8 }, zoom: 7 }),
      },
      selectedSpot: () => null,
      centerStart: () => null,
      boundRestriction: () => null,
      startBounds: () => null,
      startZoom: () => 4,
      focusZoom: () => 17,
      fitPadding: () => null,
      markers: () => [],
      visibleMarkers: signal([]),
      _mapProfiler: { record: vi.fn() },
      _debugMapEvent: vi.fn(),
    });

    component.focusBounds(bounds);
    expect(moves).toEqual([]);

    await component["_initializeMap"]();
    expect(moves).toEqual(["start", "area"]);
  });

  it("shows an area that is still loading, but not after a newer request", async () => {
    const fitBounds = vi.fn();
    const component = createLifecycleHarness();
    Object.assign(component, {
      isInitiated: true,
      _focusRequest: 0,
      map: { fitBounds, setCamera: vi.fn(), useGeolocation: vi.fn(), focusOnGeolocation: vi.fn() },
      mapZoom: signal(7),
      focusZoom: () => 17,
      fitPadding: () => null,
      _debugMapEvent: vi.fn(),
    });

    await component.focusBoundsWhenLoaded(Promise.resolve(bounds));
    expect(fitBounds).toHaveBeenCalledOnce();

    const late = component.focusBoundsWhenLoaded(Promise.resolve(bounds));
    component.focusPoint({ lat: 46, lng: 7 });
    await late;
    expect(fitBounds).toHaveBeenCalledOnce();

    const geoRace = component.focusBoundsWhenLoaded(Promise.resolve(bounds));
    component.focusOnGeolocation();
    await geoRace;
    expect(fitBounds).toHaveBeenCalledOnce();

    const closed = component.focusBoundsWhenLoaded(Promise.resolve(bounds));
    component._isDestroyed = true;
    await closed;
    expect(fitBounds).toHaveBeenCalledOnce();
  });
});
