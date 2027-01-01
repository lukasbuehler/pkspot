import { Component, input, LOCALE_ID, output } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { ActivatedRoute, convertToParamMap } from "@angular/router";
import { of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Spot } from "../../../../db/models/Spot";
import type { SpotId, SpotSchema } from "../../../../db/schemas/SpotSchema";
import { LandingPagesService } from "../../../services/firebase/firestore/landing-pages.service";
import { OrganizationsService } from "../../../services/firebase/firestore/organizations.service";
import { SpotSelectionDataService } from "../../../services/spot-selection-data.service";
import { SpotMapComponent } from "../../spot-map/spot-map.component";
import { EmbeddedMapPageComponent } from "./embedded-map-page.component";

@Component({ selector: "app-spot-map", template: "" })
class MapStubComponent {
  readonly startBounds = input<unknown>(null);
  readonly fitPadding = input<unknown>(null);
  readonly boundRestriction = input<{ north: number } | null>(null);
  readonly focusedSpotPreviews = input<{ id: string }[] | null>(null);
  readonly communityArea = input<unknown>(null);
  readonly delegateSpotOpening = input(false);
  readonly gestureHandling = input("");
  readonly showSatelliteToggle = input(false);
  readonly showGeolocation = input(true);
  readonly showSpotPreview = input(false);
  readonly focusOffsetY = input(0);
  readonly spotOpenRequested = output<{ id: string }>();
  readonly spotDotClick = output<{ id: string }>();
  readonly mapClickEvent = output<unknown>();
  readonly forgetPickedSpot = vi.fn();
}

const spot = (id: string, lat: number, lng: number) =>
  new Spot(id as SpotId, { name: { en: id }, location_raw: { lat, lng }, address: null } as unknown as SpotSchema, "en");
const communities = { getCommunityPage: vi.fn() };
const organizations = { getOrganizationBySlugOrId: vi.fn(), getSpotsVerifiedBy: vi.fn() };

async function render(query: Record<string, string>) {
  const params = convertToParamMap(query);
  TestBed.configureTestingModule({
    imports: [EmbeddedMapPageComponent],
    providers: [
      { provide: LOCALE_ID, useValue: "en" },
      { provide: ActivatedRoute, useValue: { queryParamMap: of(params), snapshot: { queryParamMap: params } } },
      { provide: LandingPagesService, useValue: communities },
      { provide: OrganizationsService, useValue: organizations },
      { provide: SpotSelectionDataService, useValue: { resolve: vi.fn() } },
    ],
  }).overrideComponent(EmbeddedMapPageComponent, {
    remove: { imports: [SpotMapComponent] },
    add: { imports: [MapStubComponent] },
  });
  const fixture = TestBed.createComponent(EmbeddedMapPageComponent);
  await fixture.whenStable();
  const map = fixture.debugElement.query(By.directive(MapStubComponent))?.componentInstance as MapStubComponent | undefined;
  return { map, text: fixture.nativeElement.textContent as string };
}

describe("EmbeddedMapPageComponent", () => {
  beforeEach(() => vi.resetAllMocks());

  it("stays the free, whole map without a selection", async () => {
    const { map } = await render({ showGeolocation: "true" });
    expect(map?.boundRestriction()).toBeNull();
    expect(map?.focusedSpotPreviews()).toBeNull();
    expect(map?.showGeolocation()).toBe(true);
  });

  it("shows only the Spots an organization verifies, all of them in view", async () => {
    organizations.getOrganizationBySlugOrId.mockResolvedValue({ id: "org-1", name: "Org" });
    organizations.getSpotsVerifiedBy.mockResolvedValue([spot("a", 47.5, 7.5), spot("b", 47.6, 7.7)]);
    const { map } = await render({ organization: "org" });
    expect(organizations.getSpotsVerifiedBy).toHaveBeenCalledWith("org-1", "en");
    expect(map?.focusedSpotPreviews()?.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(map?.startBounds()).toEqual({ south: 47.5, north: 47.6, west: 7.5, east: 7.7 });
    expect(map?.boundRestriction()?.north).toBeCloseTo(47.7);
  });

  it("opens on a community's area with every Spot", async () => {
    communities.getCommunityPage.mockResolvedValue({ scope: "locality", boundsCenter: [47.5, 7.6], boundsRadiusM: 5000 });
    const { map } = await render({ community: "basel" });
    expect(map?.focusedSpotPreviews()).toBeNull();
    expect(map?.communityArea()).toEqual({ center: { lat: 47.5, lng: 7.6 }, radiusM: 5000 });
    expect(map?.boundRestriction()).not.toBeNull();
  });

  it("opens on a chosen area", async () => {
    const { map } = await render({ area: "47,7,48,8" });
    expect(map?.startBounds()).toEqual({ south: 47, west: 7, north: 48, east: 8 });
  });

  it.each([{ area: "nonsense" }, { community: "gone" }, { organization: "gone" }])("says so when %o shows nothing", async (query) => {
    const { map, text } = await render(query);
    expect(map).toBeUndefined();
    expect(text).toContain("No public content is available");
  });

  it("offers a retry when loading fails", async () => {
    communities.getCommunityPage.mockRejectedValue(new Error("offline"));
    const { map, text } = await render({ community: "basel" });
    expect(map).toBeUndefined();
    expect(text).toContain("Retry");
  });

  it("opens a Spot clicked with a mouse on PK Spot in a new tab", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { map } = await render({});
    map?.spotOpenRequested.emit({ id: "spot 1" });
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/map\/spots\/spot%201$/u), "_blank", "noopener,noreferrer");
  });
});
