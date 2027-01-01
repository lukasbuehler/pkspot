import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MapsApiService } from "./maps-api.service";
import { type CommunitySearchPreview, SearchService } from "./search.service";
import { TownLookupService } from "./town-lookup.service";
import { TrainingAreaService } from "./training-area.service";

const KEY = "pkspot_training_area";
const bern = {
  communityKey: "locality:ch:be:bern",
  displayName: "Bern",
  boundsCenter: [46.95, 7.44],
  boundsRadiusM: 4_000,
  countryCode: "ch",
} as CommunitySearchPreview;
const at = (lat: number, lng: number) => ({ toJSON: () => ({ lat, lng }) });

describe("TrainingAreaService", () => {
  const search = { getCommunityPreviewsByKeys: vi.fn() };
  const maps = { ensureGoogleMapsApi: vi.fn(), getGooglePlaceById: vi.fn() };
  const townLookup = { getTown: vi.fn() };

  /** A new page load with what the last one left in the storage. */
  const open = (platform = "browser") => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: platform },
        { provide: SearchService, useValue: search },
        { provide: MapsApiService, useValue: maps },
        { provide: TownLookupService, useValue: townLookup },
      ],
    });
    return TestBed.inject(TrainingAreaService);
  };

  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    search.getCommunityPreviewsByKeys.mockResolvedValue([]);
    maps.ensureGoogleMapsApi.mockResolvedValue(true);
    maps.getGooglePlaceById.mockResolvedValue({
      displayName: "Oerlikon",
      location: at(47.41124, 8.54421),
      viewport: { getNorthEast: () => at(47.42, 8.56) },
    });
    townLookup.getTown.mockResolvedValue({ name: "Zürich", countryCode: "CH" });
  });

  it("keeps a community over a reload and refreshes its name", async () => {
    open().chooseCommunity(bern);
    const service = open();
    expect(service.area()).toMatchObject({ displayName: "Bern", boundsCenter: [46.95, 7.44] });
    expect(service.countryCode()).toBe("CH");
    expect(service.needsLookUp()).toBe(false);

    search.getCommunityPreviewsByKeys.mockResolvedValue([{ ...bern, displayName: "Berne" }]);
    await service.resume();
    expect(service.area()?.displayName).toBe("Berne");
    expect(open().area()?.displayName).toBe("Berne");
  });

  it("keeps a community that cannot be refreshed", async () => {
    open().chooseCommunity(bern);
    search.getCommunityPreviewsByKeys.mockRejectedValue(new Error("offline"));
    const service = open();
    await service.resume();
    expect(service.area()?.displayName).toBe("Bern");
  });

  it("stores only the ID and the country of a Google place, and looks it up again", async () => {
    const first = open();
    await expect(first.chooseGooglePlace("place-1", "Oerlikon")).resolves.toBe(true);
    await vi.waitFor(() => expect(first.countryCode()).toBe("CH"));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ googlePlaceId: "place-1", countryCode: "CH" });
    // The name is known from the search, so it is not paid for again.
    expect(maps.getGooglePlaceById).toHaveBeenLastCalledWith("place-1", "location");
    expect(townLookup.getTown).toHaveBeenCalledWith({ lat: 47.411, lng: 8.544 });

    const service = open();
    expect(service.area()).toBeNull();
    expect(service.needsLookUp()).toBe(true);
    expect(service.countryCode()).toBe("CH");
    await service.resume();
    expect(maps.getGooglePlaceById).toHaveBeenLastCalledWith("place-1", "named");
    expect(service.area()).toEqual({
      googlePlaceId: "place-1", displayName: "Oerlikon", boundsCenter: [47.41124, 8.54421],
    });
  });

  it("uses the size of a region, but not of a quarter or an address", async () => {
    maps.getGooglePlaceById.mockResolvedValue({
      location: at(46.8, 8.2), viewport: { getNorthEast: () => at(47.8, 10.5) },
    });
    const service = open();
    await service.chooseGooglePlace("region", "Switzerland");
    expect(service.area()?.boundsRadiusM).toBeGreaterThan(100_000);
  });

  it("keeps the area when a place cannot be loaded", async () => {
    const service = open();
    service.chooseCommunity(bern);
    maps.ensureGoogleMapsApi.mockResolvedValue(false);
    await expect(service.chooseGooglePlace("place-1", "Oerlikon")).resolves.toBe(false);
    maps.ensureGoogleMapsApi.mockResolvedValue(true);
    maps.getGooglePlaceById.mockRejectedValue(new Error("quota"));
    await expect(service.chooseGooglePlace("place-1", "Oerlikon")).resolves.toBe(false);
    expect(service.area()?.displayName).toBe("Bern");
  });

  it("lets the latest choice win over a slow lookup", async () => {
    let answer!: (place: unknown) => void;
    maps.getGooglePlaceById.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const service = open();
    const slow = service.chooseGooglePlace("place-1", "Oerlikon");
    await vi.waitFor(() => expect(maps.getGooglePlaceById).toHaveBeenCalled());
    service.chooseCommunity(bern);
    answer({ location: at(47.4, 8.5) });
    await slow;
    expect(service.area()?.displayName).toBe("Bern");
    expect(JSON.parse(localStorage.getItem(KEY)!).communityKey).toBe(bern.communityKey);
  });

  it("keeps a new choice when the old community is refreshed meanwhile", async () => {
    open().chooseCommunity(bern);
    const service = open();
    let answer!: (place: unknown) => void;
    maps.getGooglePlaceById.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const choosing = service.chooseGooglePlace("place-1", "Oerlikon");
    search.getCommunityPreviewsByKeys.mockResolvedValue([{ ...bern, displayName: "Berne" }]);
    await service.resume();
    expect(service.area()?.displayName).toBe("Berne");
    answer({ location: at(47.4, 8.5) });
    await choosing;
    expect(service.area()?.displayName).toBe("Oerlikon");
  });

  it("finds the country on the next visit when the first one ended too early", async () => {
    localStorage.setItem(KEY, JSON.stringify({ googlePlaceId: "place-1" }));
    const service = open();
    expect(service.countryCode()).toBeNull();
    await service.resume();
    await vi.waitFor(() => expect(service.countryCode()).toBe("CH"));
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ googlePlaceId: "place-1", countryCode: "CH" });
  });

  it("does not bring back an area that another tab has cleared", async () => {
    open().chooseCommunity(bern);
    const service = open();
    search.getCommunityPreviewsByKeys.mockResolvedValue([{ ...bern, displayName: "Berne" }]);
    localStorage.removeItem(KEY);
    await service.resume();
    expect(localStorage.getItem(KEY)).toBeNull();

    let answer!: (town: unknown) => void;
    townLookup.getTown.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await service.chooseGooglePlace("place-1", "Oerlikon");
    localStorage.removeItem(KEY);
    answer({ name: "Zürich", countryCode: "CH" });
    await new Promise((resolve) => setTimeout(resolve));
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("forgets a cleared area", () => {
    const service = open();
    service.chooseCommunity(bern);
    service.clear();
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(open().area()).toBeNull();
  });

  it.each(["nonsense", "[]", '{"communityKey":"x"}', '{"communityKey":"x","displayName":"X","boundsCenter":["a",1]}'])(
    "ignores unreadable storage: %s",
    (value) => {
      localStorage.setItem(KEY, value);
      const service = open();
      expect(service.area()).toBeNull();
      expect(service.needsLookUp()).toBe(false);
    },
  );

  it("does not read the storage on the server", () => {
    open().chooseCommunity(bern);
    expect(open("server").area()).toBeNull();
  });
});
