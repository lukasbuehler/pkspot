// @vitest-environment node
import { signal } from "@angular/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Event as PkEvent } from "../../../db/models/Event";

const mouse = vi.hoisted(() => ({ value: false }));
vi.mock("../../directives/native-marker-click.directive", async (original) => ({
  ...(await original<object>()),
  googleHandlesMarkerClicks: () => mouse.value,
}));

import { MapPageComponent } from "./map-page.component";

const jam = { id: "e1", slug: "city-jam", name: "City Jam", location: { lat: 47, lng: 8 } } as PkEvent;
const camp = { id: "e2", slug: "camp", name: "Camp", location: { lat: 46, lng: 7 } } as PkEvent;

function mapPage(address = "/map?type=events") {
  const page = {
    address,
    steps: 0,
    responsiveService: { isDesktop: signal(false) },
    router: { navigate: vi.fn() },
    selectedEvent: signal<PkEvent | null>(null),
    pendingEventPreview: signal(null),
    panelBackTarget: signal<unknown>(null),
    bottomSheetStop: signal("closed"),
    bottomSheet: { snapTo: vi.fn() },
    spotMap: { panToPicked: vi.fn() },
    isEditing: signal(false),
    _confirmLeaveSpotEdit: vi.fn(async () => true),
    _syncMapPanelStateFromUrl: vi.fn(async (_url: string) => {}),
    _handleURLParamsChange: vi.fn(async () => {}),
    resetPanelContentToTop: vi.fn(),
    _visibleMapEvents: signal([jam, camp]),
    _analytics: { trackEvent: vi.fn() },
    _getCurrentPanelBackTarget: () => null,
    _loadEventFromRouteIfPresent: vi.fn((_path: string, event: PkEvent | null) => {
      page.selectedEvent.set(event);
      return Promise.resolve();
    }),
    _location: {
      path: () => page.address,
      go: (path: string) => {
        page.address = path;
        page.steps++;
      },
      replaceState: (path: string, query = "") => {
        page.address = query ? `${path}?${query}` : path;
      },
    },
    openEventPath: MapPageComponent.prototype.openEventPath,
  };
  return page;
}
type Page = ReturnType<typeof mapPage>;
const tap = (page: Page, id: string) =>
  MapPageComponent.prototype.onEventMarkerClick.call(page as unknown as MapPageComponent, id);
const close = (page: Page) =>
  MapPageComponent.prototype.closeEventPreview.call(page as unknown as MapPageComponent);

describe("event pins on the map", () => {
  beforeEach(() => {
    mouse.value = false;
  });

  it("shows the event in the panel for a tap, and brings its pin into view", () => {
    const page = mapPage();
    tap(page, "city-jam");

    expect(page.router.navigate).not.toHaveBeenCalled();
    expect(page.selectedEvent()).toBe(jam);
    expect(page.address).toBe("/map/events/city-jam");
    expect(page.spotMap.panToPicked).toHaveBeenCalledWith(jam.location);
  });

  it("opens the page for a click where hovering has shown the card", () => {
    const page = mapPage();
    mouse.value = true;
    page.responsiveService.isDesktop.set(true);
    tap(page, "city-jam");

    expect(page.router.navigate).toHaveBeenCalledWith(["/events", "city-jam"]);
    expect(page.selectedEvent()).toBeNull();
  });

  it("uses the panel with a mouse too where there is no hover card", () => {
    const page = mapPage();
    mouse.value = true; // A narrow window.
    tap(page, "city-jam");
    expect(page.selectedEvent()).toBe(jam);
  });

  it("leaves with one step back after looking at several events", () => {
    const page = mapPage();
    tap(page, "city-jam");
    tap(page, "camp");
    expect(page.selectedEvent()).toBe(camp);
    expect(page.address).toBe("/map/events/camp");
    expect(page.steps).toBe(1);
  });

  it("raises a lowered sheet again for a tap on the open event", () => {
    const page = mapPage();
    tap(page, "city-jam");
    tap(page, "city-jam");
    expect(page.bottomSheet.snapTo).toHaveBeenCalledWith("half");
    expect(page._loadEventFromRouteIfPresent).toHaveBeenCalledTimes(1);
  });

  it("takes the event out of the address on closing and keeps the query", () => {
    const page = mapPage();
    tap(page, "city-jam");
    page.address += "?type=events";
    close(page);
    expect(page.selectedEvent()).toBeNull();
    expect(page.address).toBe("/map?type=events");
  });

  it("asks about unsaved Spot edits before it replaces the editor", async () => {
    const page = mapPage("/map/spots/wall");
    page.isEditing.set(true);
    page._confirmLeaveSpotEdit.mockResolvedValueOnce(false);
    await tap(page, "city-jam");
    expect(page.selectedEvent()).toBeNull();
    expect(page.address).toBe("/map/spots/wall");

    await tap(page, "city-jam");
    expect(page._confirmLeaveSpotEdit).toHaveBeenCalledTimes(2);
    expect(page.selectedEvent()).toBe(jam);
  });

  it("leaves a Spot alone that was opened while going back to an event", async () => {
    const page = mapPage("/map/events/city-jam");
    const goBack = (page as unknown as { _syncFullMapStateFromUrl(url: string): Promise<void> });
    goBack._syncFullMapStateFromUrl = (
      MapPageComponent.prototype as unknown as typeof goBack
    )._syncFullMapStateFromUrl;

    await goBack._syncFullMapStateFromUrl("/map/events/city-jam");
    expect(page._handleURLParamsChange).toHaveBeenCalledTimes(1);

    page._syncMapPanelStateFromUrl.mockImplementationOnce(async () => {
      page.address = "/map/spots/wall";
    });
    await goBack._syncFullMapStateFromUrl("/map/events/city-jam");
    expect(page._handleURLParamsChange).toHaveBeenCalledTimes(1);
  });
});
