import {
  AfterViewInit,
  Component,
  LOCALE_ID,
  ElementRef,
  inject,
  input,
  computed,
  signal,
  OnDestroy,
  effect,
  ChangeDetectionStrategy,
} from "@angular/core";
import { formatDistanceKm } from "../../shared/distance-format";
import { MapsApiService } from "../../services/maps-api.service";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import { MatCardModule } from "@angular/material/card";
import { MatRippleModule } from "@angular/material/core";
import { MatIconModule } from "@angular/material/icon";
import { NgOptimizedImage } from "@angular/common";
import { SpotRatingComponent } from "../spot-rating/spot-rating.component";
import { LocaleCode, MediaType } from "../../../db/models/Interfaces";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { getImportantAmenities } from "../../../db/models/Amenities";
import { isStreetViewUrl, spotImageSources } from "../../shared/spot-images";
import { countries } from "../../../scripts/Countries";
import { isoCountryCodeToFlagEmoji } from "../../../scripts/Helpers";
import {
  getDisplayCountryName,
  getDisplayLocalityName,
} from "../../../scripts/AddressHelpers";
import {
  SpotTypes,
  SpotAccess,
  SpotTypesIcons,
  SpotTypesNames,
  SpotAccessIcons,
  SpotAccessNames,
  parseSpotType,
  parseSpotAccess,
} from "../../../db/schemas/SpotTypeAndAccess";

import { MatTooltipModule } from "@angular/material/tooltip";
import { SpotActivitySummaryComponent } from "../spot-activity-summary/spot-activity-summary.component";
import { MediaPlaceholderComponent } from "../media-placeholder/media-placeholder.component";
import { localizedCountryName } from "../../../scripts/CommunityPlaceNames";
import { localizedPlaceLabel } from "../../../scripts/LocalizedPlaceLabels";

type SpotPreviewCardData = SpotPreviewData & {
  is_iconic?: unknown;
};

@Component({
  selector: "app-spot-preview-card",
  templateUrl: "./spot-preview-card.component.html",
  styleUrls: ["./spot-preview-card.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // No `:has()` rules in the styles. Blink re-styles every element of every
  // card when a node is inserted under a `:has()` subject, which cost several
  // ms per frame while the map list scrolled.
  imports: [
    MatCardModule,
    MatRippleModule,
    MatIconModule,
    NgOptimizedImage,
    SpotRatingComponent,
    MediaPlaceholderComponent,
    SpotActivitySummaryComponent,
    MatTooltipModule,
    MatProgressSpinnerModule,
  ],
})
export class SpotPreviewCardComponent
  implements AfterViewInit, OnDestroy
{
  readonly locale = inject<LocaleCode>(LOCALE_ID);
  readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly mapsApiService = inject(MapsApiService);

  // Spot Types and Access
  SpotAccess = SpotAccess;
  spotTypesIcons = SpotTypesIcons;
  spotTypesNames = SpotTypesNames;
  spotAccessIcons = SpotAccessIcons;
  spotAccessNames = SpotAccessNames;

  /**
   * `card` has the photo on top, `row` is one line with a small tile in front.
   * A Spot without a photo is always a row, so no card has an empty image slot.
   */
  readonly layout = input<"card" | "row">("card");
  readonly hasBorder = input(true);
  readonly loadingPriority = input(false);
  readonly mapZoom = input<number | null>(null);
  /** The place that the list around the card is about. The card does not repeat it. */
  readonly place = input<string>("");

  spotData = input<Spot | LocalSpot | SpotPreviewCardData | null>(null);
  readonly activitySpotId = computed(() => this.shouldLoadMedia() ? this._getSpotId(this.spotData()) : undefined);
  isIconicSpot = computed(() => {
    const spot = this.spotData();
    if (!spot) return false;

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.isIconic;
    }

    return spot.isIconic === true || spot.is_iconic === true;
  });
  spotAmenitiesArray = computed<
    {
      name?: string;
      icon?: string;
      priority?: "high" | "medium" | "low";
      isNegative?: boolean;
    }[]
  >(() => {
    const spot = this.spotData();
    if (!spot) {
      return [];
    }
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      // Use important amenities array (high-priority only)
      return spot.importantAmenitiesArray();
    }
    // For SpotPreviewData, use the centralized helper function
    const spotType =
      "type" in spot && typeof spot.type === "string" ? spot.type : undefined;
    return spot.amenities
      ? getImportantAmenities(spot.amenities, spotType, this.spotAccess())
      : [];
  });
  readonly showRating = input(true);
  readonly clickable = input(false);
  /** Straight-line distance from the viewer's area, shown beside the place. */
  readonly distanceKm = input<number | null | undefined>(null);
  readonly distanceLabel = computed(() =>
    formatDistanceKm(this.distanceKm(), this.locale),
  );

  private _intersectionObserver: IntersectionObserver | null = null;
  private _isViewportSettled = signal(false);
  private _viewportTimer: ReturnType<typeof setTimeout> | null = null;
  private _lastSpotCacheKey: string | null = null;
  private readonly _mediaLoadDelayMs = 350;
  private _hasLoadedMedia = signal(false);
  private _streetViewPreviewSrc = signal<string | null>(null);
  private _streetViewPreviewEnabled = computed(() =>
    this.mapsApiService.isStreetViewPreviewEnabled()
  );
  shouldLoadMedia = computed(
    () =>
      this.loadingPriority() ||
      this._isViewportSettled() ||
      this._hasLoadedMedia()
  );
  private _shouldAttemptStreetViewPreview = computed(
    () => this._isViewportSettled() || this._hasLoadedMedia()
  );
  private _allowStreetViewPreview = computed(() => {
    if (!this._streetViewPreviewEnabled()) {
      return false;
    }

    if (!this._shouldAttemptStreetViewPreview()) {
      return false;
    }

    return this.mapsApiService.isStreetViewPreviewAllowedAtZoom(this.mapZoom());
  });

  readonly spotName = computed(() => {
    const spot = this.spotData();
    if (!spot) return "";
    return spot instanceof Spot || spot instanceof LocalSpot
      ? spot.name()
      : spot.name;
  });
  media = computed<string[]>(() => {
    const spot = this.spotData();

    if (!spot) {
      return [];
    }

    const allowStreetViewPreview = this._allowStreetViewPreview();

    let mediaArr = spotImageSources(spot);
    let location: google.maps.LatLngLiteral | null = null;
    let isStreetViewHidden = false;

    if (!(spot instanceof Spot || spot instanceof LocalSpot)) {
      // Spot is a SpotPreviewData object
      if (spot.location) {
        location = {
          lat: spot.location.latitude,
          lng: spot.location.longitude,
        };
      }
      isStreetViewHidden = !!spot.hideStreetview;
    } else {
      location = spot.location();
      isStreetViewHidden = spot.hideStreetview;
    }

    if (!allowStreetViewPreview) {
      mediaArr = mediaArr.filter((src) => !isStreetViewUrl(src));
    }

    if (mediaArr.length === 0) {
      // Return Street View Static API image if available

      if (location && allowStreetViewPreview && !isStreetViewHidden) {
        const svUrl = this._streetViewPreviewSrc();

        if (svUrl) {
          mediaArr.push(svUrl);
        }
      }
    }
    return mediaArr;
  });
  failedMediaSrcs = signal<string[]>([]);
  private _loadedMediaSrcs = signal<string[]>([]);
  primaryMediaSrc = computed<string | null>(() => {
    const failed = new Set(this.failedMediaSrcs());
    const media = this.media();
    for (const src of media) {
      if (!failed.has(src)) {
        return src;
      }
    }
    return null;
  });
  readonly isRow = computed(
    () => this.layout() === "row" || !this.primaryMediaSrc(),
  );
  /** Undefined for Spots that say nothing about their type. */
  readonly knownType = computed(() => {
    const type = this.spotType();
    return type && type !== SpotTypes.Other ? type : undefined;
  });
  isPrimaryMediaLoaded = computed(() => {
    const primaryMediaSrc = this.primaryMediaSrc();
    return primaryMediaSrc
      ? this._loadedMediaSrcs().includes(primaryMediaSrc)
      : false;
  });
  countryCode = computed(() => {
    const spot = this.spotData();
    let code: string | undefined;
    if (!spot) return undefined;
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      code = spot.address()?.country?.code;
    } else {
      // SpotPreviewData
      code = spot.countryCode;

      // Fallback: try to extract a standalone or trailing country code from the locality.
      if (!code && spot.locality) {
        const match = spot.locality.trim().match(/(?:^|,\s*)([A-Za-z]{2})$/);
        if (match && match[1]) {
          code = match[1];
        }
      }
    }
    return code?.trim().toUpperCase();
  });

  countryFlagEmoji = computed(() => {
    const code = this.countryCode();
    return code ? isoCountryCodeToFlagEmoji(code) : undefined;
  });

  countryDisplayName = computed(() => {
    const spot = this.spotData();
    if (!spot) return "";
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return getDisplayCountryName(spot.address()) ?? "";
    }

    const fallback = spot.countryName?.trim() || countries[this.countryCode() ?? ""]?.name || "";
    const code = this.countryCode();
    return code ? localizedCountryName(code, this.locale, fallback) : fallback;
  });

  countryTooltip = this.countryDisplayName;

  displayLocality = computed(() => {
    const spot = this.spotData();
    if (!spot) return "";

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return getDisplayLocalityName(spot.localizedAddress()) ?? "";
    }

    // Server-copied names localize the town without a lookup per card.
    return localizedPlaceLabel(
      this.getPreviewLocalityName(spot.locality, this.countryCode()),
      spot.localityNames,
      this.locale,
    );
  });

  displayLocation = computed(
    () => this.displayLocality() || this.countryDisplayName()
  );
  readonly showLocation = computed(
    () =>
      !!(this.displayLocation() || this.countryFlagEmoji()) &&
      (!this.place() || this.displayLocation() !== this.place()),
  );

  private getPreviewLocalityName(
    locality: string,
    countryCode: string | undefined
  ): string {
    const parts = locality
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);

    if (countryCode && parts.at(-1)?.toUpperCase() === countryCode) {
      parts.pop();
      return parts[parts.length - 1] ?? "";
    }

    return locality.trim();
  }

  reportLabel = computed(() => {
    const spot = this.spotData();
    if (!spot) return null;

    const isReported =
      spot instanceof Spot || spot instanceof LocalSpot
        ? spot.isReported
        : spot.isReported === true;
    if (!isReported) return null;

    return $localize`:@@spot-preview-card.reported:Reported`;
  });

  spotType = computed(() => {
    const spot = this.spotData();
    if (!spot) return undefined;
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.type();
    } else {
      // SpotPreviewData
      return parseSpotType(spot.type);
    }
  });

  spotAccess = computed(() => {
    const spot = this.spotData();
    if (!spot) return undefined;
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.access();
    } else {
      // SpotPreviewData
      return parseSpotAccess(spot.access);
    }
  });

  /** Set when a Spot is private or off limits. */
  readonly restrictedAccess = computed(() => {
    const access = this.spotAccess();
    return access === SpotAccess.Private || access === SpotAccess.OffLimits
      ? access
      : undefined;
  });

  constructor() {
    effect(() => {
      const spot = this.spotData();
      const currentCacheKey = this._getSpotCacheKey(spot);

      if (currentCacheKey !== this._lastSpotCacheKey) {
        this._lastSpotCacheKey = currentCacheKey;
        this.failedMediaSrcs.set([]);
        this._loadedMediaSrcs.set([]);
        this._hasLoadedMedia.set(false);
        this._streetViewPreviewSrc.set(null);
      }
    });

    effect((onCleanup) => {
      const spot = this.spotData();
      const allowStreetViewPreview = this._allowStreetViewPreview();

      if (!spot || !allowStreetViewPreview) {
        this._streetViewPreviewSrc.set(null);
        return;
      }

      const spotId = this._getSpotId(spot);
      const location = this._getSpotLocation(spot);
      const hasImageMedia = this._spotHasImageMedia(spot);
      const isStreetViewHidden = this._isStreetViewHidden(spot);

      if (!location || hasImageMedia || isStreetViewHidden) {
        this._streetViewPreviewSrc.set(null);
        return;
      }

      const cachedAvailability =
        this.mapsApiService.getCachedStreetViewPanoramaAvailability(
          location,
          spotId
        );
      if (cachedAvailability === false) {
        this._streetViewPreviewSrc.set(null);
        return;
      }

      if (cachedAvailability === true) {
        this._streetViewPreviewSrc.set(
          this.mapsApiService.getStaticStreetViewImageForLocation(
            location,
            400,
            400,
            spotId
          )
        );
        return;
      }

      let isCancelled = false;
      void this.mapsApiService.hasStreetViewPanoramaForLocation(location, spotId).then(
        (hasPanorama) => {
          if (isCancelled) {
            return;
          }

          if (!hasPanorama) {
            this._streetViewPreviewSrc.set(null);
            return;
          }

          this._streetViewPreviewSrc.set(
            this.mapsApiService.getStaticStreetViewImageForLocation(
              location,
              400,
              400,
              spotId
            )
          );
        }
      );

      onCleanup(() => {
        isCancelled = true;
      });
    });
  }

  ngAfterViewInit() {
    if (this.loadingPriority()) {
      this._isViewportSettled.set(true);
      return;
    }

    if (
      typeof window === "undefined" ||
      typeof IntersectionObserver === "undefined"
    ) {
      this._isViewportSettled.set(true);
      return;
    }

    this._intersectionObserver = new IntersectionObserver(
      (entries) => {
        const [entry] = entries;
        const isIntersecting = entry?.isIntersecting ?? false;

        if (isIntersecting) {
          if (this._isViewportSettled() || this._hasLoadedMedia()) {
            return;
          }

          if (this._viewportTimer) {
            clearTimeout(this._viewportTimer);
          }

          this._viewportTimer = setTimeout(() => {
            this._isViewportSettled.set(true);
            this._viewportTimer = null;
          }, this._mediaLoadDelayMs);
          return;
        }

        if (this._viewportTimer) {
          clearTimeout(this._viewportTimer);
          this._viewportTimer = null;
        }

        this._isViewportSettled.set(false);
      },
      {
        root: null,
        rootMargin: "200px 0px",
        threshold: 0.01,
      }
    );

    this._intersectionObserver.observe(this.elementRef.nativeElement);
  }

  ngOnDestroy() {
    if (this._viewportTimer) {
      clearTimeout(this._viewportTimer);
      this._viewportTimer = null;
    }
    this._intersectionObserver?.disconnect();
    this._intersectionObserver = null;
  }

  onImageError(src: string) {
    this.failedMediaSrcs.update((current) =>
      current.includes(src) ? current : [...current, src]
    );
    this._loadedMediaSrcs.update((current) =>
      current.filter((loaded) => loaded !== src)
    );
  }

  onImageLoad(src: string) {
    this._hasLoadedMedia.set(true);
    this._loadedMediaSrcs.update((current) =>
      current.includes(src) ? current : [...current, src]
    );
    this.failedMediaSrcs.update((current) =>
      current.filter((failed) => failed !== src)
    );
  }

  private _getSpotId(
    spot: Spot | LocalSpot | SpotPreviewCardData | null
  ): string | undefined {
    if (!spot) return undefined;

    if (spot instanceof Spot) {
      return spot.id;
    }

    if (spot instanceof LocalSpot) {
      return undefined;
    }

    return spot.id || undefined;
  }

  private _getSpotCacheKey(
    spot: Spot | LocalSpot | SpotPreviewCardData | null
  ): string | null {
    if (!spot) return null;

    const spotId = this._getSpotId(spot);
    if (spotId) {
      return `spot:${spotId}`;
    }

    const location =
      spot instanceof Spot || spot instanceof LocalSpot
        ? spot.location()
        : spot.location
        ? { lat: spot.location.latitude, lng: spot.location.longitude }
        : null;

    if (!location) {
      return null;
    }

    return `loc:${location.lat.toFixed(6)},${location.lng.toFixed(6)}`;
  }

  private _getSpotLocation(
    spot: Spot | LocalSpot | SpotPreviewCardData
  ): google.maps.LatLngLiteral | null {
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.location();
    }

    if (!spot.location) {
      return null;
    }

    return {
      lat: spot.location.latitude,
      lng: spot.location.longitude,
    };
  }

  private _spotHasImageMedia(
    spot: Spot | LocalSpot | SpotPreviewCardData
  ): boolean {
    const allowStreetViewPreview = this._allowStreetViewPreview();

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.media().some((m) => {
        if (m.type !== MediaType.Image) {
          return false;
        }

        const previewSrc = m.getPreviewImageSrc();
        if (isStreetViewUrl(previewSrc) && !allowStreetViewPreview) {
          return false;
        }

        return true;
      });
    }

    if (!spot.imageSrc) {
      return false;
    }

    if (isStreetViewUrl(spot.imageSrc) && !allowStreetViewPreview) {
      return false;
    }

    return true;
  }

  private _isStreetViewHidden(
    spot: Spot | LocalSpot | SpotPreviewCardData
  ): boolean {
    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return !!spot.hideStreetview;
    }

    return !!spot.hideStreetview;
  }

  getReferrerPolicyForSrc(src: string): "no-referrer" | null {
    return isStreetViewUrl(src) ? null : "no-referrer";
  }
}
