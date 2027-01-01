import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ platform: vi.fn(() => "web") }));
vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return { ...actual, Capacitor: { ...actual.Capacitor, getPlatform: native.platform } };
});

import { AppSettingsService } from "./app-settings.service";

const SETTINGS_KEY = "pkspot_app_settings";

function flushSignalEffects(): void {
  const testBed = TestBed as unknown as { flushEffects?: () => void };
  testBed.flushEffects?.();
}

function createSettingsService(storedSettings?: Record<string, unknown>) {
  localStorage.clear();
  if (storedSettings) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(storedSettings));
  }

  TestBed.configureTestingModule({
    providers: [{ provide: PLATFORM_ID, useValue: "browser" }],
  });

  return TestBed.inject(AppSettingsService);
}

describe("AppSettingsService", () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    localStorage.clear();
    native.platform.mockReturnValue("web");
  });

  it("adds new Spots with the stepper unless the classic editor is chosen", () => {
    expect(createSettingsService().useClassicSpotEditor()).toBe(false);
    TestBed.resetTestingModule();

    const service = createSettingsService({ useClassicSpotEditor: true });
    expect(service.useClassicSpotEditor()).toBe(true);

    service.useClassicSpotEditor.set(false);
    flushSignalEffects();
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({
      useClassicSpotEditor: false,
    });
  });

  it("follows the device theme unless light or dark is chosen", () => {
    expect(createSettingsService().theme()).toBe("system");
    TestBed.resetTestingModule();
    expect(createSettingsService({ theme: "sepia" }).theme()).toBe("system");
    TestBed.resetTestingModule();

    const service = createSettingsService({ theme: "light" });
    expect(service.theme()).toBe("light");
    service.theme.set("dark");
    flushSignalEffects();
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({ theme: "dark" });
  });

  it("stores nothing until a setting is changed", () => {
    const service = createSettingsService();
    flushSignalEffects();
    expect(localStorage.length).toBe(0);

    service.timeFormat.set("24-hour");
    flushSignalEffects();
    service.timeFormat.set("automatic");
    flushSignalEffects();
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject({ timeFormat: "automatic" });
  });

  it("keeps map glass blur disabled by default", () => {
    const service = createSettingsService();

    expect(service.enableMapGlassBlur()).toBe(false);
  });

  it("restores the saved map glass blur preference", () => {
    const service = createSettingsService({ enableMapGlassBlur: true });

    expect(service.enableMapGlassBlur()).toBe(true);
  });

  it("saves changes to the map glass blur preference", () => {
    const service = createSettingsService();

    service.enableMapGlassBlur.set(true);
    flushSignalEffects();

    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject(
      { enableMapGlassBlur: true },
    );
  });

  it("restores and saves the time format preference", () => {
    const service = createSettingsService({ timeFormat: "24-hour" });

    expect(service.timeFormat()).toBe("24-hour");

    service.timeFormat.set("12-hour");
    flushSignalEffects();

    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).toMatchObject(
      { timeFormat: "12-hour" },
    );
  });

  it("restores the first day of the week and ignores unknown values", () => {
    expect(createSettingsService({ weekStart: "sunday" }).weekStart()).toBe("sunday");
    TestBed.resetTestingModule();
    expect(createSettingsService({ weekStart: "friday" }).weekStart()).toBe("automatic");
  });

  it("ignores invalid stored time format preferences", () => {
    const service = createSettingsService({ timeFormat: "invalid" });

    expect(service.timeFormat()).toBe("automatic");
  });

  it("does not retain a legacy device-local temperature preference", () => {
    createSettingsService({ temperatureUnit: "fahrenheit" });
    flushSignalEffects();

    expect(
      JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}"),
    ).not.toHaveProperty("temperatureUnit");
  });

  it("draws vector maps unless the person turned them off", () => {
    expect(createSettingsService().enableVectorMaps()).toBe(true);
    TestBed.resetTestingModule();

    expect(createSettingsService({ vectorMaps: false }).enableVectorMaps()).toBe(false);
  });

  it("does not take the raster default that every earlier visit saved for a choice", () => {
    const service = createSettingsService({ enableVectorMaps: false });

    expect(service.enableVectorMaps()).toBe(true);
  });

  it("draws tiles by default in the Android app, vector maps by choice", () => {
    native.platform.mockReturnValue("android");
    const service = createSettingsService();
    expect(service.enableVectorMaps()).toBe(false);
    flushSignalEffects();
    expect(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}")).not.toHaveProperty("vectorMaps");
    TestBed.resetTestingModule();

    expect(createSettingsService({ vectorMaps: true }).enableVectorMaps()).toBe(true);
    TestBed.resetTestingModule();
    native.platform.mockReturnValue("ios");
    expect(createSettingsService().enableVectorMaps()).toBe(true);
  });

  it("saves the vector maps setting only as a choice against the default", () => {
    const service = createSettingsService();
    flushSignalEffects();
    const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    expect(stored()).not.toHaveProperty("vectorMaps");
    expect(stored()).not.toHaveProperty("enableVectorMaps");

    service.enableVectorMaps.set(false);
    flushSignalEffects();
    expect(stored()).toMatchObject({ vectorMaps: false });

    service.enableVectorMaps.set(true);
    flushSignalEffects();
    expect(stored()).not.toHaveProperty("vectorMaps");
  });
});
