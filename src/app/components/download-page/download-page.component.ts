import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  inject,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";
import { APP_LINKS } from "../../shared/app-links";
import {
  AnalyticsService,
  type AppStoreTarget,
} from "../../services/analytics.service";
import { PlatformService } from "../../services/platform.service";

/** Languages with their own screenshots and badges in `assets/download/`. */
const SCREENSHOT_LOCALES = new Set(["en", "de", "fr", "it", "es", "nl"]);

export interface DownloadScreenshot {
  src: string;
  alt: string;
}

export interface StoreBadge {
  src: string;
  alt: string;
}

export interface DownloadFeature {
  id: string;
  icon: string;
  title: string;
  body: string;
}

export interface DownloadQuestion {
  id: string;
  question: string;
  answer: string;
}

/**
 * `/download`: the page that introduces the PK Spot apps. The map stays the
 * home page and presents PK Spot as a platform; this page is where "parkour
 * app" searches should land, so its title, heading and text name the apps
 * plainly. The app links to it only from the web, so the native apps never
 * show it in their navigation.
 */
@Component({
  selector: "app-download-page",
  imports: [MatButtonModule, MatIconModule, NgTemplateOutlet, RouterLink],
  templateUrl: "./download-page.component.html",
  styleUrl: "./download-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DownloadPageComponent {
  private readonly _analytics = inject(AnalyticsService);
  private readonly _locale = inject(LOCALE_ID);
  protected readonly isNative = inject(PlatformService).isNative();
  protected readonly appLinks = APP_LINKS;

  /** Asset folder for the page language, or English when it has none. */
  private readonly _assetLanguage = (() => {
    const language = this._locale.slice(0, 2);
    return SCREENSHOT_LOCALES.has(language) ? language : "en";
  })();

  /**
   * The official store badges in the page language, unmodified, as Apple
   * and Google require. Both are shown at the same height.
   */
  protected readonly badges: { appStore: StoreBadge; googlePlay: StoreBadge } =
    {
      appStore: {
        src: `assets/download/badges/${this._assetLanguage}/app-store.svg`,
        alt: $localize`:@@download.cta.app_store:Download on the App Store`,
      },
      googlePlay: {
        src: `assets/download/badges/${this._assetLanguage}/google-play.svg`,
        alt: $localize`:@@download.cta.google_play:Get it on Google Play`,
      },
    };

  /** The App Store search artwork in the page language. */
  protected readonly banner = {
    src: `assets/download/${this._assetLanguage}/banner-880.webp`,
    srcset: [880, 1760]
      .map(
        (width) =>
          `assets/download/${this._assetLanguage}/banner-${width}.webp ${width}w`
      )
      .join(", "),
    alt: $localize`:@@download.banner.alt:PK Spot on a phone, showing a Spot with photos, a rating and details, in front of a photo of the same Spot`,
  };

  /** Store screenshots in the page language, captured with the store sets. */
  protected readonly screenshots: readonly DownloadScreenshot[] = (() => {
    const folder = this._assetLanguage;
    const alts = [
      $localize`:@@download.screenshot.map:The PK Spot map with parkour Spots in Zurich`,
      $localize`:@@download.screenshot.spot:A Spot with photos, a rating and details`,
      $localize`:@@download.screenshot.community:A local community page with Spots and local knowledge`,
      $localize`:@@download.screenshot.training:The training log with your weekly rhythm and sessions`,
    ];
    return alts.map((alt, index) => ({
      src: `assets/download/${folder}/screen-${index + 1}.webp`,
      alt,
    }));
  })();

  protected readonly features: readonly DownloadFeature[] = [
    {
      id: "spots",
      icon: "map",
      title: $localize`:@@download.feature.spots.title:Find parkour Spots near you`,
      body: $localize`:@@download.feature.spots.body:Browse a map of Spots with photos, ratings and tags. Filter for covered or lit Spots, dry training or parkour gyms.`,
    },
    {
      id: "events",
      icon: "calendar_month",
      title: $localize`:@@download.feature.events.title:Discover events and jams`,
      body: $localize`:@@download.feature.events.body:See upcoming jams, workshops and competitions near you, and mark the ones you want to join.`,
    },
    {
      id: "communities",
      icon: "groups",
      title: $localize`:@@download.feature.communities.title:Get to know the local scene`,
      body: $localize`:@@download.feature.communities.body:Community pages collect a city's Spots, events and local knowledge, such as where the weekly jam meets.`,
    },
    {
      id: "training",
      icon: "steps",
      title: $localize`:@@download.feature.training.title:Check in and log your training`,
      body: $localize`:@@download.feature.training.body:Check in at a Spot and keep a private training log. Only you see where and when you trained.`,
    },
    {
      id: "contribute",
      icon: "add_location",
      title: $localize`:@@download.feature.contribute.title:Add and improve Spots`,
      body: $localize`:@@download.feature.contribute.body:Anyone can add a Spot, upload photos and fix details.`,
    },
  ];

  protected readonly questions: readonly DownloadQuestion[] = [
    {
      id: "free",
      question: $localize`:@@download.faq.free.question:Is PK Spot free?`,
      answer: $localize`:@@download.faq.free.answer:Yes. The PK Spot app and the website are free to download and use.`,
    },
    {
      id: "devices",
      question: $localize`:@@download.faq.devices.question:Which devices does PK Spot work on?`,
      answer: $localize`:@@download.faq.devices.answer:iPhone and iPad with iOS 16 or later, Android phones and tablets with Android 7.0 or later, and any modern browser at pkspot.app.`,
    },
    {
      id: "account",
      question: $localize`:@@download.faq.account.question:Do I need an account?`,
      answer: $localize`:@@download.faq.account.answer:No. You can explore the map, Spots and events without one. To check in, add Spots or log your training, create a free account.`,
    },
    {
      id: "privacy",
      question: $localize`:@@download.faq.privacy.question:Who can see my check-ins?`,
      answer: $localize`:@@download.faq.privacy.answer:Only you see where and when you trained. Spots show only a rough range of how many people trained there recently.`,
    },
  ];

  trackAppStoreClick(store: AppStoreTarget, ctaId: string): void {
    this._analytics.trackAppStoreClick("download_page", store, ctaId);
  }
}
