import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GeolocationService } from "./geolocation.service";
import { LocationAccessService } from "./location-access.service";

describe("LocationAccessService", () => {
  const geolocation = {
    checkPermissions: vi.fn<() => Promise<boolean>>(),
    startWatching: vi.fn<() => Promise<void>>(),
    stopWatching: vi.fn<() => Promise<void>>(),
  };
  let service: LocationAccessService;

  beforeEach(() => {
    localStorage.clear();
    geolocation.checkPermissions.mockReset();
    geolocation.checkPermissions.mockResolvedValue(false);
    geolocation.startWatching.mockReset();
    geolocation.stopWatching.mockReset();
    geolocation.startWatching.mockResolvedValue();
    geolocation.stopWatching.mockResolvedValue();
    TestBed.configureTestingModule({
      providers: [
        LocationAccessService,
        { provide: PLATFORM_ID, useValue: "browser" },
        { provide: GeolocationService, useValue: geolocation },
      ],
    });
    service = TestBed.inject(LocationAccessService);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("defaults to off and does not start a watch", async () => {
    expect(service.mode()).toBe("off");
    await expect(service.startWatchingIfEnabled()).resolves.toBe(false);
    expect(geolocation.startWatching).not.toHaveBeenCalled();
  });

  it("resumes opted-in location silently when OS permission is still granted", async () => {
    await service.enablePersistent();
    geolocation.startWatching.mockClear();
    geolocation.checkPermissions.mockResolvedValue(true);
    await expect(service.startWatchingIfEnabled()).resolves.toBe(true);
    expect(geolocation.startWatching).toHaveBeenCalledOnce();
  });

  it("allows an explicit location action to request permission again", async () => {
    await service.enablePersistent();
    geolocation.startWatching.mockClear();
    await expect(service.startWatchingIfEnabled({ requestPermission: true })).resolves.toBe(true);
    expect(geolocation.startWatching).toHaveBeenCalledOnce();
  });

  it.each(["on", "temporary"])("does not prompt on startup when saved %s access has lost browser permission", async (mode) => {
    localStorage.setItem("pkspot_location_access", JSON.stringify({ mode, temporaryUntilMs: Date.now() + 60_000 }));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [
      { provide: PLATFORM_ID, useValue: "browser" },
      { provide: GeolocationService, useValue: geolocation },
    ] });
    const restored = TestBed.inject(LocationAccessService);
    expect(restored.enabled()).toBe(true);
    await expect(restored.startWatchingIfEnabled()).resolves.toBe(false);
    expect(geolocation.startWatching).not.toHaveBeenCalled();
    await restored.disable();
  });

  it("expires temporary access after five minutes and clears the watch", async () => {
    vi.useFakeTimers();
    await service.enableTemporarily();
    expect(service.enabled()).toBe(true);
    expect(geolocation.startWatching).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1_000);

    expect(service.mode()).toBe("off");
    expect(service.enabled()).toBe(false);
    expect(geolocation.stopWatching).toHaveBeenCalledOnce();
  });

  describe("last country", () => {
    const stored = () => JSON.parse(localStorage.getItem("pkspot_location_access") ?? "{}");

    it("is kept while access is on and forgotten when it ends", async () => {
      service.rememberCountry("CH");
      expect(service.lastCountry()).toBeNull();
      await service.enablePersistent();
      service.rememberCountry("CH");
      expect(service.lastCountry()?.code).toBe("CH");
      expect(stored().country.code).toBe("CH");
      await service.disable();
      expect(service.lastCountry()).toBeNull();
      expect(stored().country).toBeUndefined();
    });

    it("does not undo what another tab decided in the meantime", async () => {
      await service.enablePersistent();
      localStorage.setItem("pkspot_location_access", JSON.stringify({ mode: "off" }));
      service.rememberCountry("CH");
      expect(service.lastCountry()).toBeNull();
      expect(stored()).toEqual({ mode: "off" });
    });

    it("is forgotten when another tab switches location off", async () => {
      await service.enablePersistent();
      service.rememberCountry("CH");
      window.dispatchEvent(new StorageEvent("storage", { key: "something-else" }));
      expect(service.enabled()).toBe(true);
      localStorage.setItem("pkspot_location_access", JSON.stringify({ mode: "off" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "pkspot_location_access" }));
      expect(service.enabled()).toBe(false);
      expect(service.lastCountry()).toBeNull();
      expect(geolocation.stopWatching).toHaveBeenCalledOnce();
    });

    it("is not written down for temporary access", async () => {
      await service.enableTemporarily();
      // Another tab switched it off: a lookup must not bring it back.
      localStorage.setItem("pkspot_location_access", JSON.stringify({ mode: "off" }));
      service.rememberCountry("CH");
      expect(service.lastCountry()?.code).toBe("CH");
      expect(stored()).toEqual({ mode: "off" });
    });

    it.each([
      [{ code: "CH", atMs: 5 }, "CH"],
      [{ code: "Switzerland", atMs: 5 }, undefined],
      [{ code: "CH" }, undefined],
      ["CH", undefined],
    ])("reads %o from an earlier visit as %s", (country, code) => {
      localStorage.setItem("pkspot_location_access", JSON.stringify({ mode: "on", country }));
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          { provide: PLATFORM_ID, useValue: "browser" },
          { provide: GeolocationService, useValue: geolocation },
        ],
      });
      expect(TestBed.inject(LocationAccessService).lastCountry()?.code).toBe(code);
    });
  });
});
