import { NativeMarkerClickDirective, googleHandlesMarkerClicks } from "../../directives/native-marker-click.directive";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from "@angular/core";
import { MapAdvancedMarker } from "@angular/google-maps";
import { MapHitTargetMarkerDirective } from "../../directives/map-hit-target-marker.directive";
import { MarkerComponent } from "../marker/marker.component";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import { MediaType } from "../../../db/models/Interfaces";
import type { AmenitiesMap } from "../../../db/models/Amenities";
import { AmenityIcons } from "../../../db/schemas/Amenities";
import {
  SpotTypes,
  SpotTypesIcons,
  parseSpotType,
} from "../../../db/schemas/SpotTypeAndAccess";
import { getSpotMarkerPriority } from "../map/markers/spot-marker-priority";

@Component({
  selector: "app-spot-preview-marker",
  imports: [MapHitTargetMarkerDirective, NativeMarkerClickDirective, MapAdvancedMarker, MarkerComponent, SpotPreviewCardComponent],
  template: `
    @if (position()) {
      <div
        #markerShell
        class="spot-preview-marker"
        [class.preview-enabled]="hoverPreviewActive()"
        [class.preview-visible]="effectivePreviewVisible()"
        [class.force-preview-visible]="forcePreviewVisible()"
        [class.has-media]="hasMedia()"
        [class.no-media]="!hasMedia()"
        (mouseenter)="showPreview()"
        (mouseleave)="hidePreview()"
      >
        <div class="spot-preview-marker__visual">
          <div class="spot-preview-marker__content">
            @if (effectivePreviewVisible()) {
              <div
                class="spot-preview-marker__preview"
                (click)="onPreviewClick($event)"
              >
                <app-spot-preview-card
                  class="spot-preview-marker__card"
                  [spotData]="spot()"
                  [mapZoom]="mapZoom()"
                  [hasBorder]="false"
                  [isCompact]="true"
                  [imgSize]="200"
                  [loadingPriority]="effectivePreviewVisible()"
                ></app-spot-preview-card>
                <svg
                  class="spot-preview-marker__tail"
                  width="18"
                  height="12"
                  viewBox="0 0 18 12"
                  xmlns="http://www.w3.org/2000/svg"
                  aria-hidden="true"
                >
                  <path
                    d="M6.88614 10.6061C7.4508 11.2455 7.73313 11.5653 8.04116 11.7336C8.63871 12.06 9.36129 12.06 9.95884 11.7336C10.2669 11.5653 10.5492 11.2455 11.1139 10.6061L16.1201 4.93655C17.1337 3.78859 17.6406 3.21461 17.7605 2.75071C17.9955 1.84214 17.5671 0.8924 16.7305 0.467134C16.3034 0.25 15.5377 0.25 14.0062 0.25H3.99378C2.46234 0.25 1.69663 0.25 1.26948 0.467134C0.432911 0.8924 0.00453424 1.84214 0.239482 2.75071C0.359444 3.21461 0.86627 3.78859 1.87992 4.93655L6.88614 10.6061Z"
                  />
                </svg>
              </div>
            }

            <app-marker
              class="spot-preview-marker__pin"
              [icons]="markerIcons()"
              [number]="markerNumber()"
              [isRating]="true"
              [color]="markerColor()"
              [reported]="!!spot().isReported"
              [size]="0.82"
              [title]="spotName()"
            ></app-marker>
          </div>
        </div>
      </div>

      <map-advanced-marker
        appMapHitTarget
        [title]="spotName()"
        [position]="position()!"
        [content]="markerShell"
        [zIndex]="computedZIndex()"
        [gmpClickable]="googleMarkerClicks"
        [options]="markerOptions()"
        (appNativeMarkerClick)="onMarkerClick()"
      />
    }
  `,
  styles: `
    :host {
      display: contents;
    }

    .spot-preview-marker {
      --spot-marker-collision-height: 52px;
      --spot-marker-collision-width: 124px;
      position: relative;
      display: block;
      width: var(--spot-marker-collision-width);
      height: var(--spot-marker-collision-height);
      cursor: pointer;
      outline: none;
      overflow: visible;
      pointer-events: none;
    }

    .spot-preview-marker__visual {
      position: absolute;
      left: 50%;
      bottom: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
      transform: translateX(-50%);
    }

    .spot-preview-marker__content {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
    }

    .spot-preview-marker__pin {
      cursor: pointer;
      /* The pill inside (.map-marker-hit-target) takes the taps; this
         host keeps unscaled layout space around it. */
      pointer-events: none;
      transition: opacity 0.18s ease;
      transform-origin: bottom center;
    }

    .spot-preview-marker__preview {
      /* The card and its tail, in the same colour as cards in lists. */
      --mat-card-elevated-container-color: var(--app-card-background);
      position: absolute;
      left: 50%;
      bottom: 6px;
      display: flex;
      flex-direction: column;
      align-items: center;
      opacity: 0;
      pointer-events: none;
      transform: translateX(-50%);
      transform-origin: bottom center;
      transition: opacity 0.18s ease;
      will-change: opacity, transform;
    }

    .spot-preview-marker.preview-enabled.has-media {
      --spot-preview-marker-width: clamp(250px, 28vw, 320px);
    }

    .spot-preview-marker.preview-enabled.no-media {
      --spot-preview-marker-width: clamp(210px, 22vw, 270px);
    }

    .spot-preview-marker__card {
      display: block;
      width: var(--spot-preview-marker-width, 280px);
      filter: drop-shadow(0 18px 28px rgba(0, 0, 0, 0.34));
    }

    .spot-preview-marker__tail {
      margin-top: -7px;
      fill: var(
        --mat-card-elevated-container-color,
        var(--mat-sys-surface-container-low)
      );
      filter: drop-shadow(0 12px 14px rgba(0, 0, 0, 0.18));
    }

    .spot-preview-marker.preview-enabled.preview-visible {
      z-index: 1;
    }

    .spot-preview-marker.force-preview-visible {
      pointer-events: none;
    }

    .spot-preview-marker.preview-enabled.preview-visible
      .spot-preview-marker__preview {
      opacity: 1;
      pointer-events: auto;
      transform: translateX(-50%);
    }

    .spot-preview-marker.preview-enabled.preview-visible
      .spot-preview-marker__pin {
      opacity: 0;
    }

    @media (hover: none), (pointer: coarse) {
      .spot-preview-marker__preview {
        display: none;
      }
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotPreviewMarkerComponent {
  spot = input.required<Spot | LocalSpot | SpotPreviewData>();
  mapZoom = input<number | null>(null);
  hoverPreviewEnabled = input<boolean>(true);
  forcePreviewVisible = input<boolean>(false);
  color = input<"primary" | "secondary" | "tertiary" | "gray">("primary");
  zIndexBase = input<number>(0);
  collisionBehavior = input<google.maps.CollisionBehavior>(
    google.maps.CollisionBehavior.REQUIRED,
  );
  markerClick = output<Spot | LocalSpot | SpotPreviewData>();

  previewVisible = signal(false);

  hoverPreviewActive = computed(() => this.hoverPreviewEnabled());
  effectivePreviewVisible = computed(
    () =>
      this.hoverPreviewActive() &&
      (this.previewVisible() || this.forcePreviewVisible()),
  );

  position = computed<google.maps.LatLngLiteral | null>(() => {
    const spot = this.spot();

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.location();
    }

    if (spot.location) {
      return {
        lat: spot.location.latitude,
        lng: spot.location.longitude,
      };
    }

    return null;
  });

  spotName = computed(() => {
    const spot = this.spot();
    return spot instanceof Spot || spot instanceof LocalSpot
      ? spot.name()
      : spot.name;
  });

  markerNumber = computed(() => {
    const spot = this.spot();

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.rating ? Math.round(spot.rating * 10) / 10 : null;
    }

    return spot.rating ? Math.round(spot.rating * 10) / 10 : null;
  });

  markerColor = computed(() => {
    return this.spot().isReported ? "gray" : this.color();
  });

  hasMedia = computed(() => {
    const spot = this.spot();

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      return spot.media().some((media) => media.type === MediaType.Image);
    }

    return !!spot.imageSrc;
  });

  markerIcons = computed<string[] | null>(() => {
    const spot = this.spot();

    if (spot.isReported) return ["warning"];
    if ("isIconic" in spot && spot.isIconic) {
      return ["stars"];
    }

    const icons: string[] = [];

    if (spot instanceof Spot || spot instanceof LocalSpot) {
      const spotType = spot.type();
      if (spotType && spotType !== SpotTypes.Other) {
        icons.push(SpotTypesIcons[spotType]);
      }
      icons.push(...this.getEnvironmentIcons(spot.amenities()));
      if (icons.length === 0 && spot.rating) {
        return null;
      }
      if (icons.length === 0 && spot.amenities().outdoor === true) {
        icons.push(AmenityIcons.outdoor ?? "nature_people");
      }
    } else {
      const spotType = parseSpotType(spot.type ?? null);
      if (spotType && spotType !== SpotTypes.Other) {
        icons.push(SpotTypesIcons[spotType]);
      }
      icons.push(...this.getEnvironmentIcons(spot.amenities));
      if (icons.length === 0 && spot.rating) {
        return null;
      }
      if (icons.length === 0 && spot.amenities?.outdoor === true) {
        icons.push(AmenityIcons.outdoor ?? "nature_people");
      }
    }

    return icons.length > 0 ? icons : ["fiber_manual_record"];
  });

  computedZIndex = computed(() => {
    const spot = this.spot();
    const priority =
      spot instanceof Spot || spot instanceof LocalSpot
        ? getSpotMarkerPriority({
            recent_activity_min_30d: spot.recent_activity_min_30d,
            rating: spot.rating,
            access: spot.access(),
            isIconic: spot.isIconic,
            isReported: spot.isReported,
            hasMedia: spot.userMedia().some((media) => !media.isReported),
          })
        : getSpotMarkerPriority({
            recent_activity_min_30d: spot.recent_activity_min_30d,
            rating: spot.rating,
            access: spot.access,
            isIconic: spot.isIconic,
            isReported: spot.isReported,
            hasMedia: !!spot.imageSrc,
          });
    const hoverBoost = this.effectivePreviewVisible() ? 1_000_000 : 0;
    return this.zIndexBase() + priority + hoverBoost;
  });

  /** See googleHandlesMarkerClicks. */
  readonly googleMarkerClicks = googleHandlesMarkerClicks();

  markerOptions = computed<google.maps.marker.AdvancedMarkerElementOptions>(
    () => ({
      gmpClickable: this.googleMarkerClicks,
      collisionBehavior: this.collisionBehavior(),
      zIndex: this.computedZIndex(),
    }),
  );

  showPreview() {
    if (!this.hoverPreviewActive()) {
      return;
    }

    this.previewVisible.set(true);
  }

  hidePreview() {
    this.previewVisible.set(false);
  }

  onMarkerClick() {
    this.hidePreview();
    this.markerClick.emit(this.spot());
  }

  onPreviewClick(event: MouseEvent) {
    event.stopPropagation();
    this.onMarkerClick();
  }

  private getEnvironmentIcons(amenities: AmenitiesMap | undefined): string[] {
    if (!amenities) return [];

    const icons: string[] = [];
    if (amenities.indoor === true) {
      icons.push(AmenityIcons.indoor ?? "home");
    } else if (amenities.covered === true) {
      icons.push(AmenityIcons.covered ?? "umbrella");
    }
    return icons;
  }
}
