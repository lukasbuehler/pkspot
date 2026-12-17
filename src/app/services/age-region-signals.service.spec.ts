import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgeRegionSignalsService,
  NATIVE_GEO_TOKEN_URL,
  roundAgeRegionCoordinate,
} from "./age-region-signals.service";
import { GeolocationService } from "./geolocation.service";
import { PlatformService } from "./platform.service";

const native = vi.hoisted(() => ({ getRegionSignals: vi.fn() }));

vi.mock("@capacitor/core", () => ({
  Capacitor: { isNativePlatform: vi.fn(() => false) },
  registerPlugin: vi.fn(() => ({ getRegionSignals: native.getRegionSignals })),
}));

describe("AgeRegionSignalsService", () => {
  let isNative: boolean;
  let permissionGranted: boolean;
  let currentLocation: { location: { lat: number; lng: number } } | null;
  const getCurrentPosition = vi.fn();
  const fetchMock = vi.fn();

  const create = (platformId = "browser") => {
    TestBed.configureTestingModule({
      providers: [
        { provide: PLATFORM_ID, useValue: platformId },
        { provide: PlatformService, useValue: { isNative: () => isNative } },
        {
          provide: GeolocationService,
          useValue: {
            checkPermissions: async () => permissionGranted,
            currentLocation: () => currentLocation,
            getCurrentPosition,
          },
        },
      ],
    });
    return TestBed.inject(AgeRegionSignalsService);
  };

  beforeEach(() => {
    isNative = false;
    permissionGranted = false;
    currentLocation = null;
    getCurrentPosition.mockReset();
    native.getRegionSignals.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    TestBed.resetTestingModule();
  });

  it("rounds coordinates to about 1 km", () => {
    expect(roundAgeRegionCoordinate(47.376887)).toBe(47.38);
    expect(roundAgeRegionCoordinate(-122.6765)).toBe(-122.68);
  });

  it("collects only the IP token on web without location permission", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ token: "t" })));
    await expect(create().collect()).resolves.toEqual({
      context: "web",
      ipToken: "t",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/geo-token", expect.objectContaining({
      cache: "no-store",
      credentials: "omit",
    }));
    expect(getCurrentPosition).not.toHaveBeenCalled();
  });

  it("adds rounded GPS only when permission is already granted", async () => {
    permissionGranted = true;
    currentLocation = { location: { lat: 47.376887, lng: 8.541694 } };
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ token: null })));
    await expect(create().collect()).resolves.toEqual({
      context: "web",
      gps: { lat: 47.38, lng: 8.54 },
    });
  });

  it("treats a failed token request as a missing signal", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    await expect(create().collect()).resolves.toEqual({ context: "web" });
  });

  it("collects native store, IP and platform flags", async () => {
    isNative = true;
    native.getRegionSignals.mockResolvedValue({
      platform: "android",
      storeCountry: "CH",
      ipToken: "signed",
      mandatorySharing: false,
    });
    await expect(create().collect()).resolves.toEqual({
      context: "native",
      ipToken: "signed",
      storeCountry: "CH",
      platform: { mandatorySharing: false },
    });
    expect(native.getRegionSignals).toHaveBeenCalledWith({
      geoTokenUrl: NATIVE_GEO_TOKEN_URL,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("takes the store country as residence in the app, else the IP country", async () => {
    const token = (country: string) =>
      `${btoa(JSON.stringify({ v: 1, country, iat: 1, exp: 2 })).replace(/=+$/u, "")}.sig`;
    isNative = true;
    native.getRegionSignals.mockResolvedValue({ platform: "ios", storeCountry: "AU", ipToken: token("CH") });
    await expect(create().residenceRegion()).resolves.toEqual({ country: "AU" });
    TestBed.resetTestingModule();
    native.getRegionSignals.mockResolvedValue({ platform: "ios", ipToken: token("CH") });
    await expect(create().residenceRegion()).resolves.toEqual({ country: "CH" });
    TestBed.resetTestingModule();
    isNative = false;
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ token: token("AU") })));
    await expect(create().residenceRegion()).resolves.toEqual({ country: "AU" });
  });

  it("passes Apple age-law flags through", async () => {
    isNative = true;
    native.getRegionSignals.mockResolvedValue({
      platform: "ios",
      storeCountry: "USA",
      isEligibleForAgeFeatures: true,
      requiredRegulatoryFeatures: ["declaredAgeRangeRequired"],
    });
    const payload = await create().collect();
    expect(payload.platform).toEqual({
      isEligibleForAgeFeatures: true,
      requiredRegulatoryFeatures: ["declaredAgeRangeRequired"],
    });
  });

  it("collects nothing during server rendering", async () => {
    await expect(create("server").collect()).resolves.toEqual({ context: "web" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
