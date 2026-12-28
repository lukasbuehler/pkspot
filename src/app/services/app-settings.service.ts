import { Injectable, signal, effect, PLATFORM_ID, Inject } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { Capacitor } from "@capacitor/core";
import { isThemePreference, type ThemePreference } from "../shared/theme";

export type TimeFormatPreference = "automatic" | "12-hour" | "24-hour";
export type WeekStartPreference = "automatic" | "monday" | "sunday";
/**
 * App used by "Open in Maps" and directions. "automatic" hands off to the
 * default navigation app in the iOS app and uses Google Maps elsewhere.
 */
export type MapsAppPreference = "automatic" | "google" | "apple" | "osm";
const MAPS_APP_PREFERENCES: readonly MapsAppPreference[] = ["automatic", "google", "apple", "osm"];

/**
 * Vector maps are the default, on the web and in the apps. They draw into one
 * WebGL canvas instead of image tiles, and only images and text count for the
 * Largest Contentful Paint: with tiles, every map page's LCP waited for the
 * map, with a canvas it is the server-rendered content. Where WebGL is missing
 * Google falls back to tiles on its own.
 *
 * Tiles were the default from June 2026 as a possible fix for a rendering
 * glitch in the apps. They did not fix it.
 *
 * The Android app keeps tiles. In its WebView, Google's vector renderer
 * halved the frame rate of map pans (Pixel 8 Pro, Europe at zoom 6: 30 fps
 * with vector, 62 with tiles; sheet drags were the same), and the LCP does
 * not matter inside the app. iOS draws vector maps smoothly.
 */
function vectorMapsByDefault(): boolean {
  return Capacitor.getPlatform() !== "android";
}

type StoredAppSettings = {
  debugMode?: unknown;
  mapProfileMode?: unknown;
  /**
   * Legacy. Every visit saved it, also for people who never opened the
   * settings, so a stored `false` says nothing about a choice. Only `true`,
   * which was never the default, is still read. See `vectorMaps`.
   */
  enableVectorMaps?: unknown;
  /** The person's own choice; absent while they follow the default. */
  vectorMaps?: unknown;
  enableMapGlassBlur?: unknown;
  theme?: unknown;
  timeFormat?: unknown;
  weekStart?: unknown;
  mapsApp?: unknown;
  useClassicSpotEditor?: unknown;
};

@Injectable({
  providedIn: "root",
})
export class AppSettingsService {
  private readonly STORAGE_KEY = "pkspot_app_settings";

  private readonly vectorMapsDefault = vectorMapsByDefault();

  // Signals for settings
  debugMode = signal<boolean>(false);
  enableVectorMaps = signal<boolean>(this.vectorMapsDefault);
  enableMapGlassBlur = signal<boolean>(false);
  /** Read through ThemeService. index.html reads the stored value too. */
  theme = signal<ThemePreference>("system");
  timeFormat = signal<TimeFormatPreference>("automatic");
  weekStart = signal<WeekStartPreference>("automatic");
  mapsApp = signal<MapsAppPreference>("automatic");
  /**
   * New Spots open the classic all-in-one editor instead of the guided
   * stepper. Kept until the stepper is at parity on every platform.
   */
  useClassicSpotEditor = signal<boolean>(false);

  private readonly defaults = this._serialize();

  constructor(@Inject(PLATFORM_ID) private platformId: Object) {
    this._loadSettings();

    // Auto-save changes
    effect(() => {
      this._saveSettings();
    });
  }

  private _loadSettings() {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    try {
      const stored = localStorage.getItem(this.STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored) as StoredAppSettings;
        if (typeof parsed.debugMode === "boolean") {
          this.debugMode.set(parsed.debugMode);
        }
        if (
          typeof parsed.mapProfileMode === "boolean" &&
          parsed.mapProfileMode
        ) {
          this.debugMode.set(true);
        }
        if (typeof parsed.vectorMaps === "boolean") {
          this.enableVectorMaps.set(parsed.vectorMaps);
        } else if (parsed.enableVectorMaps === true) {
          this.enableVectorMaps.set(true);
        }
        if (typeof parsed.enableMapGlassBlur === "boolean") {
          this.enableMapGlassBlur.set(parsed.enableMapGlassBlur);
        }
        if (isThemePreference(parsed.theme)) {
          this.theme.set(parsed.theme);
        }
        if (
          parsed.timeFormat === "automatic" ||
          parsed.timeFormat === "12-hour" ||
          parsed.timeFormat === "24-hour"
        ) {
          this.timeFormat.set(parsed.timeFormat);
        }
        if (
          parsed.weekStart === "automatic" ||
          parsed.weekStart === "monday" ||
          parsed.weekStart === "sunday"
        ) {
          this.weekStart.set(parsed.weekStart);
        }
        if (MAPS_APP_PREFERENCES.includes(parsed.mapsApp as MapsAppPreference)) {
          this.mapsApp.set(parsed.mapsApp as MapsAppPreference);
        }
        if (typeof parsed.useClassicSpotEditor === "boolean") {
          this.useClassicSpotEditor.set(parsed.useClassicSpotEditor);
        }
      }
    } catch (e) {
      console.warn("Failed to load app settings", e);
    }
  }

  private _saveSettings() {
    if (!isPlatformBrowser(this.platformId)) {
      return;
    }

    try {
      const settings = this._serialize();
      // Nothing was chosen, so nothing is stored. A frame on another website
      // must not store anything before the visitor loads the content.
      if (settings === this.defaults && localStorage.getItem(this.STORAGE_KEY) === null) return;
      localStorage.setItem(this.STORAGE_KEY, settings);
    } catch (e) {
      console.warn("Failed to save app settings", e);
    }
  }

  private _serialize(): string {
    const vectorMaps = this.enableVectorMaps();
    return JSON.stringify({
      debugMode: this.debugMode(),
      // Saved only as a choice against the default, so that a later change
      // of the default still reaches everyone who never chose.
      ...(vectorMaps === this.vectorMapsDefault ? {} : { vectorMaps }),
      enableMapGlassBlur: this.enableMapGlassBlur(),
      theme: this.theme(),
      timeFormat: this.timeFormat(),
      weekStart: this.weekStart(),
      mapsApp: this.mapsApp(),
      useClassicSpotEditor: this.useClassicSpotEditor(),
    });
  }
}
