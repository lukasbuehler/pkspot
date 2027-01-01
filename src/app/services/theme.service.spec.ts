import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppSettingsService } from "./app-settings.service";
import { ThemeService } from "./theme.service";

describe("ThemeService", () => {
  let systemIsLight = false;
  let onSystemChange: ((event: { matches: boolean }) => void) | undefined;
  const root = document.documentElement;
  let themeColor: HTMLMetaElement;

  beforeEach(() => {
    localStorage.clear();
    systemIsLight = false;
    themeColor = document.createElement("meta");
    themeColor.name = "theme-color";
    document.head.append(themeColor);
    vi.stubGlobal("matchMedia", () => ({
      matches: systemIsLight,
      addEventListener: (_: string, listener: typeof onSystemChange) => (onSystemChange = listener),
      removeEventListener: () => (onSystemChange = undefined),
    }));
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    themeColor.remove();
    root.removeAttribute("data-bs-theme");
    root.removeAttribute("style");
    localStorage.clear();
  });

  it("follows the device by default, also when it changes", () => {
    const service = TestBed.inject(ThemeService);
    TestBed.tick();
    expect(service.theme()).toBe("dark");
    expect(root.getAttribute("data-bs-theme")).toBe("dark");

    onSystemChange?.({ matches: true });
    TestBed.tick();
    expect(service.isDark()).toBe(false);
    expect(root.getAttribute("data-bs-theme")).toBe("light");
    expect(themeColor.content).toBe("#f0edf1");
  });

  it("lets the setting win over the device", () => {
    systemIsLight = true;
    const service = TestBed.inject(ThemeService);
    TestBed.inject(AppSettingsService).theme.set("dark");
    TestBed.tick();
    expect(service.theme()).toBe("dark");
    expect(root.getAttribute("data-bs-theme")).toBe("dark");

    TestBed.inject(AppSettingsService).theme.set("light");
    onSystemChange?.({ matches: false });
    expect(service.theme()).toBe("light");
  });

  it("reads a theme colour for the new theme before the page has rendered it", () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({
          getPropertyValue: () =>
            root.getAttribute("data-bs-theme") === "light" ? "rgb(43, 81, 213)" : "#b8c4ff",
        }) as unknown as CSSStyleDeclaration,
    );
    const service = TestBed.inject(ThemeService);
    expect(service.colorAsHex("--mat-sys-primary", "#000000")).toBe("#b8c4ff");

    TestBed.inject(AppSettingsService).theme.set("light");
    expect(service.colorAsHex("--mat-sys-primary", "#000000")).toBe("#2b51d5");
    // Cached per theme.
    expect(service.colorAsHex("--mat-sys-primary", "#000000")).toBe("#2b51d5");
    expect(window.getComputedStyle).toHaveBeenCalledTimes(2);
  });

  it("falls back when a theme colour is missing", () => {
    const service = TestBed.inject(ThemeService);
    expect(service.colorAsHex("--not-defined", "#123456")).toBe("#123456");
  });
});
