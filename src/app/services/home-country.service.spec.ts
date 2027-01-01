import { Component, inject, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GeolocationService } from "./geolocation.service";
import { HomeCountryService } from "./home-country.service";
import { type LastCountry, LocationAccessService } from "./location-access.service";
import { TownLookupService } from "./town-lookup.service";
import { TrainingAreaService } from "./training-area.service";

const HOUR_MS = 3_600_000;

@Component({ template: "" })
class HostComponent {
  readonly home = inject(HomeCountryService);
}

describe("HomeCountryService", () => {
  const position = { location: { lat: 47.37694, lng: 8.54171 }, accuracy: 20 };
  const enabled = signal(true);
  const lastCountry = signal<LastCountry | null>(null);
  const chosenCountry = signal<string | null>(null);
  const geolocation = {
    currentLocation: signal<typeof position | null>(null),
    checkPermissions: vi.fn(),
    getCurrentPosition: vi.fn(),
  };
  const getTown = vi.fn();

  const open = async () => {
    TestBed.configureTestingModule({
      providers: [
        { provide: GeolocationService, useValue: geolocation },
        {
          provide: LocationAccessService,
          useValue: {
            enabled, lastCountry,
            rememberCountry: (code: string) => lastCountry.set({ code, atMs: Date.now() }),
          },
        },
        { provide: TownLookupService, useValue: { getTown } },
        { provide: TrainingAreaService, useValue: { countryCode: chosenCountry } },
      ],
    });
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    await fixture.componentInstance.home.refresh();
    return fixture.componentInstance.home;
  };

  beforeEach(() => {
    vi.resetAllMocks();
    enabled.set(true);
    lastCountry.set(null);
    chosenCountry.set(null);
    geolocation.checkPermissions.mockResolvedValue(true);
    geolocation.getCurrentPosition.mockResolvedValue(position);
    getTown.mockResolvedValue({ name: "Zürich", countryCode: "CH" });
  });

  it("looks up the country with a rounded position", async () => {
    const home = await open();
    await vi.waitFor(() => expect(home.countryCode()).toBe("CH"));
    expect(getTown).toHaveBeenCalledExactlyOnceWith({ lat: 47.377, lng: 8.542 });
  });

  it("does not look it up again within half a day", async () => {
    lastCountry.set({ code: "CH", atMs: Date.now() - 11 * HOUR_MS });
    expect((await open()).countryCode()).toBe("CH");
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("notices a journey to another country", async () => {
    lastCountry.set({ code: "DE", atMs: Date.now() - 13 * HOUR_MS });
    const home = await open();
    await vi.waitFor(() => expect(home.countryCode()).toBe("CH"));
  });

  it("looks again on the next visit after access was switched on", async () => {
    enabled.set(false);
    const home = await open();
    expect(home.countryCode()).toBeNull();
    enabled.set(true);
    await Promise.all([home.refresh(), home.refresh()]);
    expect(home.countryCode()).toBe("CH");
    expect(getTown).toHaveBeenCalledOnce();
  });

  it("never asks for the location when it is switched off or not allowed", async () => {
    enabled.set(false);
    chosenCountry.set("FR");
    expect((await open()).countryCode()).toBe("FR");
    expect(geolocation.checkPermissions).not.toHaveBeenCalled();

    TestBed.resetTestingModule();
    enabled.set(true);
    chosenCountry.set(null);
    geolocation.checkPermissions.mockResolvedValue(false);
    const home = await open();
    await vi.waitFor(() => expect(geolocation.checkPermissions).toHaveBeenCalled());
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
    expect(home.countryCode()).toBeNull();
  });
});
