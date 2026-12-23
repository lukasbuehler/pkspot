import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { describe, expect, it, vi } from "vitest";
import { APP_LINKS } from "../../shared/app-links";
import { AnalyticsService } from "../../services/analytics.service";
import { PlatformService } from "../../services/platform.service";
import { DownloadPageComponent } from "./download-page.component";

function render({ locale = "en", native = false } = {}) {
  const analytics = { trackAppStoreClick: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: LOCALE_ID, useValue: locale },
      { provide: AnalyticsService, useValue: analytics },
      { provide: PlatformService, useValue: { isNative: () => native } },
    ],
  });
  const fixture = TestBed.createComponent(DownloadPageComponent);
  fixture.detectChanges();
  return { element: fixture.nativeElement as HTMLElement, analytics };
}

describe("DownloadPageComponent", () => {
  it("names the parkour app in its heading and links both stores and the web app", () => {
    const { element } = render();

    expect(element.querySelector("h1")?.textContent?.toLowerCase()).toContain("parkour app");
    expect(element.querySelectorAll("h1").length).toBe(1);
    const hero = element.querySelector(".download-hero")!;
    expect(hero.querySelector(`a[href='${APP_LINKS.appleAppStoreUrl}']`)).not.toBeNull();
    expect(hero.querySelector(`a[href='${APP_LINKS.googlePlayStoreUrl}']`)).not.toBeNull();
    expect(hero.querySelector("a[href='/map']")).not.toBeNull();
    expect(element.querySelector(".download-closing a[href='/about']")).not.toBeNull();
  });

  it("tracks store clicks with the button's place on the page", () => {
    const { element, analytics } = render();

    element
      .querySelector<HTMLAnchorElement>(`.download-closing a[href='${APP_LINKS.googlePlayStoreUrl}']`)!
      .dispatchEvent(new MouseEvent("click", { cancelable: true }));

    expect(analytics.trackAppStoreClick).toHaveBeenCalledWith("download_page", "google", "download_footer");
  });

  it("shows store screenshots in the page language, with English as the fallback", () => {
    const sources = (locale: string) => {
      TestBed.resetTestingModule();
      const { element } = render({ locale });
      return [...element.querySelectorAll<HTMLImageElement>(".download-screens img")].map((img) =>
        img.getAttribute("src"),
      );
    };

    expect(sources("de")).toEqual([1, 2, 3, 4].map((n) => `assets/download/de/screen-${n}.webp`));
    expect(sources("pt")[0]).toBe("assets/download/en/screen-1.webp");
    TestBed.resetTestingModule();
    const { element } = render();
    for (const img of element.querySelectorAll<HTMLImageElement>(".download-screens img")) {
      expect(img.alt.trim()).not.toBe("");
    }
  });

  it("shows the official store badges in the page language, with alt text", () => {
    const badges = (locale: string) => {
      TestBed.resetTestingModule();
      const { element } = render({ locale });
      return [...element.querySelectorAll<HTMLImageElement>(".download-hero .store-badge img")];
    };

    const german = badges("de");
    expect(german.map((img) => img.getAttribute("src"))).toEqual([
      "assets/download/badges/de/app-store.svg",
      "assets/download/badges/de/google-play.svg",
    ]);
    expect(badges("pt")[0].getAttribute("src")).toBe("assets/download/badges/en/app-store.svg");
    for (const img of german) {
      expect(img.alt.trim()).not.toBe("");
    }
  });

  it("leads with the store artwork in the page language, with English as the fallback", () => {
    const banner = (locale: string) => {
      TestBed.resetTestingModule();
      return render({ locale }).element.querySelector<HTMLImageElement>(".download-banner")!;
    };

    expect(banner("de").getAttribute("srcset")).toBe(
      "assets/download/de/banner-880.webp 880w, assets/download/de/banner-1760.webp 1760w",
    );
    expect(banner("de").alt.trim()).not.toBe("");
    expect(banner("pt").getAttribute("src")).toBe("assets/download/en/banner-880.webp");
  });

  it("keeps the store buttons out of the native apps", () => {
    const { element } = render({ native: true });

    expect(element.querySelector("h1")).not.toBeNull();
    expect(element.querySelector(`a[href='${APP_LINKS.appleAppStoreUrl}']`)).toBeNull();
    expect(element.querySelector(".download-closing")).toBeNull();
  });
});
