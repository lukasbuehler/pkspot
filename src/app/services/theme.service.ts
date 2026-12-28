import { DOCUMENT, isPlatformBrowser } from "@angular/common";
import {
  DestroyRef,
  Injectable,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  signal,
} from "@angular/core";
import { cssColorToHex } from "../features/native-tab-bar";
import { isFramed } from "../shared/embed-consent";
import {
  framedThemePreference,
  resolveTheme,
  THEME_CHROME_COLORS,
  type Theme,
  type ThemePreference,
} from "../shared/theme";
import { AppSettingsService } from "./app-settings.service";

/**
 * Which theme the page shows. The script in index.html sets it before first
 * paint; this service keeps it up to date when the setting or the device
 * changes. AppComponent creates it at startup.
 *
 * Styles need none of this: they read tokens that `html[data-bs-theme]`
 * switches. Use `theme()` only for what CSS cannot reach, such as Google Maps
 * and native bars.
 */
@Injectable({ providedIn: "root" })
export class ThemeService {
  private readonly _document = inject(DOCUMENT);
  private readonly _settings = inject(AppSettingsService);
  private readonly _window = isPlatformBrowser(inject(PLATFORM_ID))
    ? this._document.defaultView
    : null;

  private readonly _framedPreference: ThemePreference | null =
    this._window && isFramed(this._window)
      ? framedThemePreference(this._window.location.search)
      : null;

  /** The server cannot know the device, so it renders dark, the base theme. */
  private readonly _systemIsLight = signal(false);

  /** What was asked for: by the page around a frame, or else by the setting. */
  readonly preference = computed<ThemePreference>(
    () => this._framedPreference ?? this._settings.theme(),
  );
  readonly theme = computed<Theme>(() =>
    resolveTheme(this.preference(), this._systemIsLight()),
  );
  readonly isDark = computed(() => this.theme() === "dark");

  private readonly _colors = new Map<string, string>();

  constructor() {
    if (!this._window) return;

    // Some embedded browsers and test environments have no matchMedia.
    const systemLight = this._window.matchMedia?.("(prefers-color-scheme: light)");
    if (systemLight) {
      this._systemIsLight.set(systemLight.matches);
      const update = (event: MediaQueryListEvent) => this._systemIsLight.set(event.matches);
      systemLight.addEventListener?.("change", update);
      inject(DestroyRef).onDestroy(() => systemLight.removeEventListener?.("change", update));
    }

    effect(() => this._apply(this.theme()));
  }

  /**
   * A theme colour as `#rrggbb`, for APIs that take no CSS variables, such as
   * Google Maps shapes. Reading it in a computed or template follows the
   * theme. Cached, because getComputedStyle forces a style update and some
   * callers run on every frame of a zoom animation.
   */
  colorAsHex(cssVarName: string, fallback: string): string {
    const theme = this.theme();
    if (!this._window) return fallback;
    const key = `${theme}|${cssVarName}|${fallback}`;
    const cached = this._colors.get(key);
    if (cached !== undefined) return cached;
    // The effect may not have run yet for a theme that changed just now.
    this._apply(theme);
    // `body` carries the app's own variables and inherits Material's.
    const value = this._window
      .getComputedStyle(this._document.body)
      .getPropertyValue(cssVarName)
      .trim();
    const color = /^#[0-9a-f]{6}$/iu.test(value) ? value : (cssColorToHex(value) ?? fallback);
    this._colors.set(key, color);
    return color;
  }

  private _apply(theme: Theme): void {
    if (this._document.documentElement.getAttribute("data-bs-theme") === theme) return;
    this._document.documentElement.setAttribute("data-bs-theme", theme);
    this._document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", THEME_CHROME_COLORS[theme]);
  }
}
