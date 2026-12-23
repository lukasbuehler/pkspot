import { inject, Injectable, LOCALE_ID } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { Capacitor } from "@capacitor/core";
import { LocaleCode } from "../../db/models/Interfaces";
import {
  normalizeUiLocale,
  SUPPORTED_UI_LOCALES,
} from "../config/ui-locales";
import { nativeDateTimePreferences } from "./date-time-format.service";

@Injectable({
  providedIn: "root",
})
export class UiLanguageService {
  private readonly _dialog = inject(MatDialog);
  private readonly _locale = inject(LOCALE_ID) as LocaleCode;

  readonly supportedUiLocales = [...SUPPORTED_UI_LOCALES];

  constructor() {
    this._syncStoredLocaleToNative();
  }

  get currentUiLocale(): LocaleCode {
    if (typeof window === "undefined") {
      return this._normalizeLocale(this._locale);
    }

    const segmentLocale = window.location.pathname.split("/")[1];
    return this._normalizeLocale(segmentLocale || this._locale);
  }

  changeLanguage(): void {
    if (typeof window === "undefined") {
      return;
    }

    const url = new URL(window.location.href);
    const segments = url.pathname.split("/");
    const currentLocale = this.currentUiLocale;

    import("../components/select-language-dialog/select-language-dialog.component").then(
      ({ SelectLanguageDialogComponent }) => {
        const dialogRef = this._dialog.open(SelectLanguageDialogComponent, {
          data: {
            locale: currentLocale,
            supportedUiLocales: this.supportedUiLocales,
            mode: "ui",
          },
          width: "400px",
          maxWidth: "90vw",
        });

        dialogRef.afterClosed().subscribe((localeCode?: LocaleCode) => {
          if (!localeCode || localeCode === currentLocale) {
            return;
          }

          void this._applySelectedLanguage(localeCode, currentLocale, url, segments);
        });
      }
    );
  }

  private async _applySelectedLanguage(
    localeCode: LocaleCode,
    currentLocale: LocaleCode,
    url: URL,
    segments: string[],
  ): Promise<void> {
    try {
      localStorage.setItem("language", localeCode);
    } catch (error) {
      console.error("Could not save language preference", error);
    }
    await this._persistNativePreferredLocale(localeCode);

    segments[1] = localeCode;
    url.pathname = segments.join("/");

    if (
      Capacitor.isNativePlatform() &&
      !url.pathname.endsWith("index.html")
    ) {
      const baseUrl = window.location.href.split(`/${currentLocale}/`)[0];
      window.location.href = `${baseUrl}/${localeCode}/index.html`;
      return;
    }

    window.location.href = url.toString();
  }

  private _syncStoredLocaleToNative(): void {
    if (typeof window === "undefined" || !Capacitor.isNativePlatform()) return;
    try {
      const saved = localStorage.getItem("language");
      if (saved) {
        void this._persistNativePreferredLocale(this._normalizeLocale(saved));
      }
    } catch {
      // Storage unavailable; OS locale fallback still applies.
    }
  }

  private async _persistNativePreferredLocale(locale: LocaleCode): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    await Promise.race([
      nativeDateTimePreferences.setPreferredLocale({ locale }).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 200)),
    ]);
  }

  private _normalizeLocale(locale?: string | null): LocaleCode {
    return normalizeUiLocale(locale);
  }
}
