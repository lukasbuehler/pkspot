import {
  CommunityOutlineService,
  type CommunityOutline,
} from "../../services/community-outline.service";
import { inject as injectFeatureTelemetry } from "@angular/core";
import { ThemeService } from "../../services/theme.service";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  AfterViewInit,
  Component,
  computed,
  effect,
  inject,
  Inject,
  input,
  InputSignal,
  LOCALE_ID,
  model,
  ModelSignal,
  OnChanges,
  PLATFORM_ID,
  Signal,
  ViewChild,
  ChangeDetectorRef,
  OnDestroy,
  OutputEmitterRef,
  signal,
  Injector,
  ChangeDetectionStrategy,
  untracked,
  output
} from "@angular/core";
import {
  LocalSpot,
  Spot,
  convertLocalSpotToSpot,
} from "../../../db/models/Spot";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import type { SeriesDocument } from "../../services/firebase/firestore/series.service";
import { ActivatedRoute, Router } from "@angular/router";
import { GeoPoint } from "firebase/firestore";
import { firstValueFrom, Observable, retry, Subscription } from "rxjs";
import { MapHelpers } from "../../../scripts/MapHelpers";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import {
  GoogleMap2dComponent,
  TilesObject,
  PickedSpotMarker,
  usesLightMapId,
} from "../google-map-2d/google-map-2d.component";
import { CommunityMapMarker } from "../map/community-dot-marker/community-dot-marker.component";
import {
  communitiesWithArea,
  isCommunityAreaClickable,
  limitCommunityDotsPerTile,
  needsExactBorder,
  shorterSidePx,
  shouldShowCommunityArea,
  shouldShowCommunityAreaPresence,
  shouldShowCommunityDot,
  shouldShowCommunityPin,
} from "../map/community-dot-marker/community-map-rendering";
import { VisibleViewport } from "../maps/map-base";
import {
  MapBoundsOverlay,
  MapCircleOverlay,
  MapPolygonOverlay,
  MapPointMarker,
} from "../maps/map-overlays";
import { circleRing, ringsOutsideArea } from "../maps/outside-area";
import {
  MapTileKey,
  getClusterTileKey,
  getDataFromClusterTileKey,
} from "../../../db/schemas/SpotClusterTile";
import { MapsApiService } from "../../services/maps-api.service";
import { ConsentService } from "../../services/consent.service";
import { MapPerformanceProfilerService } from "../../services/map-performance-profiler.service";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import { isPlatformServer } from "@angular/common";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { SlugsService } from "../../services/firebase/firestore/slugs.service";
import { LocaleCode } from "../../../db/models/Interfaces";
import { MarkerSchema } from "../map/markers/map-marker.model";
import { OsmDataService } from "../../services/osm-data.service";
import { SpotMapDataManager, SpotFilterMode } from "./SpotMapDataManager";
import { PolygonSchema } from "../../../db/schemas/PolygonSchema";
import {
  LocalSpotChallenge,
  SpotChallenge,
  SpotChallengePreview,
} from "../../../db/models/SpotChallenge";
import { AnyMedia } from "../../../db/models/Media";

import { GeolocationService } from "../../services/geolocation.service";
import { CheckInService } from "../../services/check-in.service";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { environment } from "../../../environments/environment.default";
import { StartRegionService } from "../../services/start-region.service";
import {
  resolveInitialMapViewport,
  StoredMapViewport,
} from "./spot-map-initial-viewport";
import { cameraCenterShowingPointAbove } from "./spot-focus-offset";
import {
  isFiniteBoundsLiteral,
  isFiniteLatLngBounds,
  isFiniteLatLngLiteral,
  reportInvalidMapCoordinate,
  toFiniteLatLngLiteral,
} from "../../shared/map-coordinate-utils";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import { AnalyticsService } from "../../services/analytics.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import {
  spotEditAwaitsCommunityVote,
  spotEditAwaitsOrganizationReview,
  spotEditAwaitsReviewOutcome,
  spotEditProcessingFailed,
  SpotEditsService,
} from "../../services/firebase/firestore/spot-edits.service";

export interface CommunityAreaOverlay {
  center: { lat: number; lng: number };
  radiusM: number;
  /** The border of the community. Drawn in place of the circle. */
  outline?: CommunityOutline | null;
  /** The border to draw while the community is small on the map. */
  overviewOutline?: CommunityOutline | null;
  /** The border may still come, so the map draws no circle yet. */
  outlineLoading?: boolean;
  /** Greys out the map around the community, which shows that it is selected. */
  dimOutside?: boolean;
}

interface MarkerClickPayload {
  marker: MarkerSchema | MapPointMarker;
  index?: number;
}

@Component({
  selector: "app-spot-map",
  templateUrl: "./spot-map.component.html",
  styleUrls: ["./spot-map.component.scss"],
  imports: [GoogleMap2dComponent, MatSnackBarModule],
  animations: [],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotMapComponent implements AfterViewInit, OnDestroy {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  readonly isSavingSpot = signal(false);
  @ViewChild("map") map: GoogleMap2dComponent | undefined;

  osmDataService = inject(OsmDataService);

  geolocationService = inject(GeolocationService);
  geolocationLoading = this.geolocationService.loading;

  mapsApiService = inject(MapsApiService);
  private readonly _consentService = inject(ConsentService);
  startRegionService = inject(StartRegionService);

  private _router = inject(Router);
  private _mapProfiler = inject(MapPerformanceProfilerService);
  private readonly _theme = inject(ThemeService);
  private readonly _communityOutlines = inject(CommunityOutlineService);

  private _isDestroyed = false;
  private readonly _pendingTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly duplicateSpotCreateRadiusMeters = 5;
  private _spotOpenRequestVersion = 0;
  private _lastFocusedSpotKey: string | null = null;
  /**
   * The Spot the person last picked on the map itself. Focusing it only pans:
   * they chose it at their zoom and zoom in themselves if they want. A Spot
   * opened any other way (link, search, list) still zooms in to be found.
   */
  private readonly _mapPickedSpotKey = signal<string | null>(null);
  /**
   * Whether the selected Spot is the one picked on the map. Its marker then
   * takes over from the picked marker and does not pop in a second time.
   */
  readonly selectedSpotPickedOnMap = computed(() => {
    const spot = this.selectedSpot();
    return !!spot && this._mapPickedSpotKey() === this._getSpotFocusKey(spot);
  });
  /**
   * The picked Spot while it loads, for the map to draw as selected at once.
   * It goes shortly after a Spot is selected, when the pick is given up, or
   * after 30 s at the latest.
   */
  private readonly _pickedSpot = signal<PickedSpotMarker | null>(null);
  readonly pickedSpot = this._pickedSpot.asReadonly();
  /** Where the last pan for a map pick went, and when; see `_panToSpotLocation`. */
  private _mapPickPan: { lat: number; lng: number; at: number } | null = null;
  private _lastStoredMapViewport: StoredMapViewport | null = null;
  private readonly _blockedCreateInvocations = new Map<string, number>();

  selectedSpot = model<Spot | LocalSpot | null>(null); // input and output signal
  selectedSpotChallenges = model<SpotChallengePreview[]>([]);
  selectedChallenge = model<SpotChallenge | LocalSpotChallenge | null>(null);

  isEditing = model<boolean>(false);
  mapStyle = model<"roadmap" | "satellite" | "hybrid" | "terrain" | null>(null);
  markers = input<MarkerSchema[]>([]);
  priorityMarkers = input<MarkerSchema[]>([]);
  polygons = input<PolygonSchema[]>([]);
  selectedMarker = input<google.maps.LatLngLiteral | null>(null);
  focusZoom = input<number>(17);
  /**
   * Screen pixels a focused Spot is placed above the middle of the map, for
   * layouts where a panel covers the lower part of the map.
   */
  readonly focusOffsetY = input(0);
  /**
   * What covers the edges of the map when an area is fitted into it, in px.
   * Asked at that moment, as it depends on where a bottom sheet rests then.
   */
  readonly fitPadding = input<(() => google.maps.Padding | undefined) | null>(null);

  /** The camera centre that shows a Spot's location at its focus position. */
  private _spotFocusCenter(
    location: google.maps.LatLngLiteral,
    zoom: number,
  ): google.maps.LatLngLiteral {
    return cameraCenterShowingPointAbove(
      location,
      zoom,
      this.focusOffsetY(),
      this.map?.heading() ?? 0,
    );
  }
  readonly gestureHandling = input<
    NonNullable<google.maps.MapOptions["gestureHandling"]>
  >("greedy");
  isClickable = input<boolean>(true);
  readonly allowLocationSelection = input(false);
  showAmenities = input<boolean>(false);
  centerStart = input<google.maps.LatLngLiteral | null>(null);
  showSpotPreview = input<boolean>(false);
  isDebug = input<boolean>(false);
  showSpots = input(true);
  showVisibleSpotPins = input(false);
  delegateSpotOpening = input(false);

  readonly showGeolocation = input<boolean>(true);
  readonly showSatelliteToggle = input<boolean>(false);
  readonly minZoom = input<number | null>(null); // If null, no enforced min zoom; cluster logic will handle low zooms
  readonly boundRestriction = input<{
    north: number;
    south: number;
    west: number;
    east: number;
} | null>(null);
  /** Opens the map on this area; a later change moves the map there. */
  readonly startBounds = input<google.maps.LatLngBoundsLiteral | null>(null);
  readonly spots = input<(Spot | LocalSpot)[]>([]);

  /**
   * Geographic extent of the currently-active community, drawn as a low-
   * opacity circle on the map. Pass-through to google-map-2d. Driven by
   * the community page's `bounds_center` + `bounds_radius_m`.
   */
  readonly communityArea = input<
    CommunityAreaOverlay | null,
    CommunityAreaOverlay | null | undefined
  >(null, { transform: (value) => value ?? null });

  /**
   * Clickable community chip markers shown across the map (every
   * published community with bounds info). Replaces the prior map-island
   * community variant — communities live on the map itself now.
   */
  readonly availableCommunities = input<
    CommunityMapMarker[],
    CommunityMapMarker[] | null | undefined
  >([], { transform: (value) => (value ? [...value] : []) });
  readonly focusedSpotPreviews = input<
    SpotPreviewData[] | null,
    SpotPreviewData[] | null | undefined
  >(null, {
    transform: (value) => (value == null ? null : [...value]),
  });

  /** Emits the community key when the user clicks one of the chips. */
  readonly communityMarkerClick = output<string>();

  readonly eventPointMarkers = input<
    MapPointMarker[],
    MapPointMarker[] | null | undefined
  >([], { transform: (value) => (value ? [...value] : []) });
  readonly eventSeriesById = input<Record<string, SeriesDocument>>({});
  readonly boundsOverlays = input<
    MapBoundsOverlay[],
    MapBoundsOverlay[] | null | undefined
  >([], { transform: (value) => (value ? [...value] : []) });
  readonly polygonOverlays = input<
    MapPolygonOverlay[],
    MapPolygonOverlay[] | null | undefined
  >([], { transform: (value) => (value ? [...value] : []) });
  readonly eventMarkerClick = output<string>();

  readonly hasGeolocationChange = output<boolean>();
  readonly visibleSpotsChange = output<Spot[]>();
  readonly hightlightedSpotsChange = output<SpotPreviewData[]>();
  readonly spotPreviewsLoaded = output<void>();
  readonly spotOpenRequested = output<LocalSpot | Spot | SpotPreviewData | SpotId>();
  /** Just before `spotOpenRequested`, when the Spot was a dot, which shows no card on hover. */
  readonly spotDotClick = output<LocalSpot | Spot | SpotPreviewData>();
  readonly markerClickEvent = output<number | MarkerClickPayload>();

  readonly poiClick = output<{
    location: google.maps.LatLngLiteral;
    placeId: string;
}>();

  readonly mapClickEvent = output<google.maps.LatLngLiteral>();
  /**
   * Emits when map bounds change while a filter is active.
   * Parent component should re-run the filter search for the new bounds.
   */
  readonly filterBoundsChange = output<google.maps.LatLngBounds>();
  /**
   * Emits whenever the visible viewport changes, regardless of filter state.
   * Used by map-page to drive the map-island content (events near here,
   * matching community, etc.).
   */
  readonly viewportBoundsChange = output<google.maps.LatLngBounds>();
  readonly visibleViewportChange = output<VisibleViewport>();

  uneditedSpot?: Spot | LocalSpot;

  startZoom: number = 4;
  mapZoom = signal<number>(this.startZoom);
  bounds?: google.maps.LatLngBounds;

  // Check-In Service integration
  private _checkInService = inject(CheckInService);
  private _ageAssuranceService = inject(AgeAssuranceService);
  readonly checkInEnabled = environment.features.checkIns;

  // Expose check-in spot to template
  checkInSpot = this._checkInService.currentProximitySpot;

  // markers for water and toilets
  loadedInputMarkers: Signal<Map<MapTileKey, MarkerSchema[]>> = computed(() => {
    const map = new Map<MapTileKey, MarkerSchema[]>();

    if (this.markers().length > 0) {
      this.markers().forEach((marker) => {
        const tile = MapHelpers.getTileCoordinatesForLocationAndZoom(
          marker.location,
          16,
        );
        const key = getClusterTileKey(16, tile.x, tile.y);
        if (map.has(key)) {
          map.get(key)?.push(marker);
        } else {
          map.set(key, [marker]);
        }
      });
    }

    return map;
  });

  private _spotMapDataManager = new SpotMapDataManager(
    this.locale,
    inject(Injector),
  );

  /**
   * Filter mode for showing special filter pins on the map.
   * Parent components can set this to filter the highlighted spots.
   */
  spotFilterMode = model<SpotFilterMode>(SpotFilterMode.None);

  /**
   * @deprecated Use spotFilterMode signal and setFilteredSpots() instead
   */
  public get spotMapData() {
    return this._spotMapDataManager;
  }

  hightlightedSpots: SpotPreviewData[] = [];
  visibleSpots = this._spotMapDataManager.visibleSpots;
  visibleHighlightedSpots = this._spotMapDataManager.visibleHighlightedSpots;
  visibleAmenityMarkers = this._spotMapDataManager.visibleAmenityMarkers;
  hideRegularSpotPins = computed(
    () =>
      !this.showSpots() ||
      this.spotFilterMode() !== SpotFilterMode.None ||
      this.focusedSpotPreviews() !== null,
  );
  /** Presence dots belong to the normal map, not to filter or community views. */
  readonly renderedSpotPresence = computed(() =>
    this.showSpots() &&
    this.focusedSpotPreviews() === null &&
    this.spotFilterMode() === SpotFilterMode.None
      ? this._spotMapDataManager.visibleSpotPresence()
      : [],
  );
  readonly renderedVisibleSpots = computed(() =>
    this.showSpots() && this.focusedSpotPreviews() === null
      ? this.visibleSpots()
      : [],
  );
  readonly renderedHighlightedSpots = computed(() => {
    if (!this.showSpots()) return [];

    const focusedPreviews = this.focusedSpotPreviews();
    if (focusedPreviews !== null) {
      return focusedPreviews;
    }

    return this.visibleHighlightedSpots();
  });

  visibleMarkers = signal<MarkerSchema[]>([]);
  readonly pointMarkers = computed<MapPointMarker[]>(() => [
    ...this.communityPointMarkers(),
    ...this.eventPointMarkers(),
  ]);

  readonly circleOverlays = computed<MapCircleOverlay[]>(() => [
    ...this.activeAreaCircleOverlays(),
    ...this.communityCircleOverlays(),
  ]);

  readonly activeAreaCircleOverlays = computed<MapCircleOverlay[]>(() => {
    const communityArea = this.communityArea();
    if (
      !communityArea ||
      communityArea.outline ||
      communityArea.outlineLoading
    ) {
      return [];
    }

    return [
      {
        id: "active-area-circle",
        center: communityArea.center,
        radiusM: communityArea.radiusM,
        options: this._activeAreaStyle(),
      },
    ];
  });

  private readonly _openOutline = computed(() => {
    const { outline, overviewOutline } = this.communityArea() ?? {};
    return overviewOutline &&
      !needsExactBorder(overviewOutline.bounds, this._mapView().zoom)
      ? overviewOutline
      : outline;
  });

  readonly areaPolygonOverlays = computed<MapPolygonOverlay[]>(() => {
    const paths = this._openOutline()?.paths;
    return [
      ...this.polygonOverlays(),
      ...this.communityBorderOverlays(),
      ...this._outsideAreaOverlays(),
      ...(paths
        ? [{ id: "active-area-outline", paths, options: this._activeAreaStyle() }]
        : []),
    ];
  });

  private readonly _outsideAreaOverlays = computed<MapPolygonOverlay[]>(() => {
    const area = this.communityArea();
    if (!area?.dimOutside || (!area.outline && area.outlineLoading)) return [];
    const paths = ringsOutsideArea(
      this._openOutline()?.paths ?? [circleRing(area.center, area.radiusM)],
    );
    if (!paths.length) return [];
    return [
      {
        id: "outside-active-area",
        paths,
        options: {
          fillColor: this._theme.colorAsHex("--mat-sys-scrim", "#000000"),
          fillOpacity: this._isLightMap() ? 0.25 : 0.45,
          strokeWeight: 0,
          // A click beside the community closes it, and one on another area
          // opens that one.
          clickable: false,
          zIndex: 2,
        },
      },
    ];
  });

  /** Sources to credit on the map while borders are drawn. */
  readonly borderSources = computed(() => [
    ...new Set(
      [
        this.communityArea()?.outline,
        ...this._communityAreas().map(({ outline }) => outline),
      ].flatMap((outline) => outline?.sources ?? []),
    ),
  ]);

  /** The road map in light mode. The dark map and satellite need light lines. */
  private readonly _isLightMap = computed(() =>
    usesLightMapId(this._theme.theme(), this.mapStyle()),
  );

  private readonly _activeAreaStyle = computed<google.maps.PolygonOptions>(
    () => ({
      strokeColor: this._areaLineColor(),
      fillOpacity: 0,
      strokeOpacity: 0.8,
      strokeWeight: 2,
      clickable: false,
      draggable: false,
      zIndex: 3,
    }),
  );

  private readonly _areaLineColor = computed(() =>
    this._isLightMap()
      ? this._theme.colorAsHex("--mat-sys-on-primary-fixed-variant", "#001a67")
      : this._theme.colorAsHex("--mat-sys-primary-fixed-dim", "#b6c4ff"),
  );

  /**
   * The looks of borders on the overview. They only change with the colours, so
   * that moving the map does not draw every border again. A fill says "tap me":
   * an area too large for taps is a line only.
   */
  private readonly _communityBorderStyles = computed(() => {
    const color = this._areaLineColor();
    const style = (
      strokeOpacity: number,
      zIndex: number,
      fillOpacity = 0,
    ): google.maps.PolygonOptions => ({
      fillColor: color,
      strokeColor: color,
      fillOpacity,
      strokeOpacity,
      strokeWeight: 1,
      clickable: fillOpacity > 0,
      draggable: false,
      zIndex,
    });
    return {
      country: style(0.6, 0, 0.16),
      countryClose: style(0.6, 0),
      town: style(0.8, 1, 0.2),
      townClose: style(0.5, 1),
    };
  });

  /** The communities drawn as an area. The outline is undefined while it loads. */
  private readonly _communityAreas = computed(() =>
    communitiesWithArea(this.availableCommunities(), this.mapZoom()).map(
      (community) => ({
        community,
        outline: community.borderBox
          ? this._communityOutlines.coarse(community.communityKey)
          : null,
      }),
    ),
  );

  /** `mapZoom` is rounded down, which is up to half the size of an area. */
  private readonly _mapView = signal(
    { zoom: 0, shorterSidePx: 0 },
    {
      equal: (a, b) =>
        a.zoom === b.zoom && a.shorterSidePx === b.shorterSidePx,
    },
  );

  readonly communityBorderOverlays = computed<MapPolygonOverlay[]>(() => {
    const styles = this._communityBorderStyles();
    const view = this._mapView();
    return this._communityAreas().flatMap(({ community, outline }) => {
      if (!outline) return [];
      const clickable = isCommunityAreaClickable(
        community,
        view.zoom,
        view.shorterSidePx,
      );
      return [
        {
          id: `community:${community.communityKey}`,
          paths: outline.paths,
          options:
            community.scope === "country"
              ? styles[clickable ? "country" : "countryClose"]
              : styles[clickable ? "town" : "townClose"],
        },
      ];
    });
  });

  readonly communityDotMarkers = computed<CommunityMapMarker[]>(() => {
    // A town stays a dot until its area is there.
    const areas = new Set(
      this._communityAreas()
        .filter(({ outline }) => outline !== undefined)
        .map(({ community }) => community.communityKey),
    );
    const zoom = this.mapZoom();
    return limitCommunityDotsPerTile(
      this.availableCommunities().filter(
        (community) =>
          shouldShowCommunityAreaPresence(community) &&
          (shouldShowCommunityDot(community, zoom) ||
            (community.scope === "locality" &&
              shouldShowCommunityArea(community, zoom) &&
              !areas.has(community.communityKey))),
      ),
      zoom,
    );
  });

  readonly communityPointMarkers = computed<MapPointMarker[]>(() =>
    this.availableCommunities()
      .filter((community) => shouldShowCommunityPin(community, this.mapZoom()))
      .map((community) => ({
        id: `community:${community.communityKey}`,
        name: community.displayName,
        location: community.center,
        color: "primary",
        type: "community",
        number: community.pinLabel,
        numberVariant: community.pinLabel ? "flag" : "default",
        icons: community.pinLabel
          ? undefined
          : [community.pinIcon ?? "location_city"],
        forceFullMarker: true,
        priority: community.scope === "country" ? "required" : 340,
        size:
          community.pinSize ??
          (community.scope === "country" ? 0.94 : 0.86),
      })),
  );

  /** Towns without a border. */
  readonly communityCircleOverlays = computed<MapCircleOverlay[]>(() =>
    this._communityAreas()
      .filter(({ outline }) => outline === null)
      .map(({ community }) => ({
        id: `community:${community.communityKey}`,
        center: community.center,
        radiusM: community.radiusM,
        options: {
          clickable: true,
          zIndex: 1,
        },
      })),
  );

  headingIsNotNorth: Signal<boolean> = computed(() => {
    if (!this.map) return false;
    return this.map.headingIsNotNorth();
  });

  // previous tile coordinates used to check if the visible tiles have changed
  private _previousTileZoom: 4 | 8 | 12 | 16 | undefined;
  private _previousSouthWestTile: google.maps.Point | undefined;
  private _previousNorthEastTile: google.maps.Point | undefined;
  private _visibleTiles: Set<MapTileKey> = new Set<MapTileKey>();
  private _visibleTilesObj: TilesObject | undefined;

  // Debounce timer for filter bounds change to prevent rapid search requests
  private _filterBoundsDebounceTimer: ReturnType<typeof setTimeout> | null =
    null;

  constructor(
    @Inject(LOCALE_ID) public locale: LocaleCode,
    private _spotsService: SpotsService,
    private _slugsService: SlugsService,
    private authService: AuthenticationService,
    private mapsAPIService: MapsApiService,
    private snackBar: MatSnackBar,
    private cd: ChangeDetectorRef,
    private analyticsService: AnalyticsService,
    private notificationOptIn: NotificationOptInService,
    private spotEditsService: SpotEditsService,
  ) {
    effect(() => {
      // One zoom level ahead, so most borders are there when the map needs them.
      const zoom = this.mapZoom() + 1;
      const keys = this.availableCommunities()
        .filter(
          (community) =>
            community.borderBox &&
            (shouldShowCommunityArea(community, zoom) ||
              shouldShowCommunityArea(community, zoom - 1)),
        )
        .map((community) => community.communityKey);
      void this._communityOutlines.loadCoarse(keys);
    });

    // Track the previous spot to detect actual changes
    let previousSpotKey: string | null = null;

    effect(() => {
      const spot = this.selectedSpot();
      if (spot) {
        const currentSpotKey = untracked(() => this._getSpotFocusKey(spot));

        untracked(() => {
          if (spot instanceof Spot) {
            this._spotMapDataManager.addLoadedSpot(spot);
          }

          if (this._lastFocusedSpotKey !== currentSpotKey) {
            this.focusSpot(spot);
            this._lastFocusedSpotKey = currentSpotKey;
          }

          // The selected marker is drawn now, without its entrance where it
          // takes over from the picked one. Keep that one under it for a
          // moment, so the place does not blink while the marker is created.
          const picked = this._pickedSpot();
          if (picked) this._dropPickedSpot(picked, 200);

          // AGGRESSIVE POLYGON RESET: If spot changed and we're editing, restart the editing mode
          if (
            previousSpotKey &&
            previousSpotKey !== currentSpotKey &&
            this.map
          ) {
            if (this.isEditing()) {
              // Stop editing completely to destroy the polygon
              this.isEditing.set(false);
              this.cd.detectChanges();

              // Wait a moment, then restart editing
              this._schedule(() => {
                this.isEditing.set(true);
                this.cd.detectChanges();
              }, 150);
            }
          }

          previousSpotKey = currentSpotKey;
        });
      } else {
        previousSpotKey = null;
        this._lastFocusedSpotKey = null;
      }
    });

    effect(() => {
      const showAmenities = this.showAmenities();
      const inputMarkers = this.markers();
      const amenityMarkers = this.visibleAmenityMarkers();

      if (showAmenities) {
        if (!amenityMarkers || amenityMarkers.length === 0) {
          this.visibleMarkers.set(inputMarkers);
          this._recordVisibleMarkerProfile(
            inputMarkers.length,
            0,
            showAmenities,
          );
          return;
        }
        this.visibleMarkers.set(amenityMarkers.concat(inputMarkers));
        this._recordVisibleMarkerProfile(
          inputMarkers.length,
          amenityMarkers.length,
          showAmenities,
        );
      } else {
        this.visibleMarkers.set(inputMarkers);
        this._recordVisibleMarkerProfile(inputMarkers.length, 0, showAmenities);
      }
    });

    effect(() => {
      const spots = this.visibleSpots();
      this._emitWhileAlive(
        this.visibleSpotsChange,
        this.hideRegularSpotPins() ? [] : spots,
      );
    });

    effect(() => {
      const visibleHighlightedSpots = this.visibleHighlightedSpots();
      this._emitWhileAlive(
        this.hightlightedSpotsChange,
        visibleHighlightedSpots,
      );
    });

    effect(() => {
      if (this._spotMapDataManager.spotPreviewsLoaded()) {
        this._emitWhileAlive(this.spotPreviewsLoaded, undefined);
      }
    });

    // Update check-in service with selected spot
    effect(() => {
      if (!this.checkInEnabled) return;
      this._checkInService.selectedSpot.set(this.selectedSpot() as Spot | null);
    });

    // Note: Auto-focus for check-in spots was removed.
    // User explicitly clicks on the spot info in the bottom sheet to select and focus on it.
    // This prevents interruption when the user is viewing another location.

    // Sync the spotFilterMode signal with the data manager
    effect(() => {
      const filterMode = this.spotFilterMode();
      this._spotMapDataManager.spotFilterMode.set(filterMode);
      // When filter is cleared, also clear manual highlights
      if (filterMode === SpotFilterMode.None) {
        this._spotMapDataManager.clearManualHighlightedSpots();
        // Schedule refresh in next tick to ensure signal has fully propagated
        this._schedule(() => this._spotMapDataManager.refresh());
      }
    });

    effect(() => {
      this.startBounds();
      untracked(() => this._showStartBounds());
    });

    // The template shows the map once Google Maps is loaded. Pages like the
    // embeds rely on this component to start the download.
    effect(() => {
      if (!this._consentService.hasConsent()) return;
      untracked(() => this.mapsApiService.loadGoogleMapsApi());
    });

    // Initialize map when API is loaded
    effect(() => {
      const isLoaded = this.mapsAPIService.isApiLoaded();
      console.log("SpotMap: API loaded signal changed:", isLoaded);
      if (isLoaded) {
        // Wait for change detection to update ViewChild
        this._schedule(() => {
          console.log("SpotMap: triggering _initializeMap from effect");
          this._initializeMap();
        }, 100);
      }
    });
  }

  isInitiated: boolean = false;
  /** An area asked for before the map's first camera position is set. */
  private _boundsToFocusOnStart: google.maps.LatLngBounds | null = null;
  /** Counts what the camera was asked to show, to notice newer requests. */
  private _focusRequest = 0;

  ngAfterViewInit(): void {
    console.log("SpotMap: ngAfterViewInit");
    if (this.mapsAPIService.isApiLoaded()) {
      console.log("SpotMap: API already loaded, initializing...");
      this._initializeMap();
    } else {
      console.log("SpotMap: API not loaded yet, waiting for signal...");
    }
  }

  private async _initializeMap() {
    if (this._isDestroyed) return;

    if (this.isInitiated) {
      console.log("SpotMap: Already initiated, skipping.");
      return;
    }

    if (!this.map) {
      console.warn("SpotMap: Map ViewChild NOT found in _initializeMap!");
      // If API is loaded but map is still not found, it might be due to race condition or structural directive
      return;
    }

    console.log("SpotMap: Map ViewChild found!", this.map);

    // load the map style from memory
    if (this.mapStyle() === null) {
      this.mapsAPIService
        .loadMapStyle("roadmap")
        .then((style: "satellite" | "roadmap" | "hybrid" | "terrain") => {
          if (this._isDestroyed) return;
          if (style) {
            this.mapStyle.set(style);
          }
        });
    }

    // Initialize map center and zoom based on priority:
    // 1. Selected spot (if available)
    // 2. Center start (if provided)
    // 3. Bound restriction center
    // 4. Last saved location
    // 5. Default fallback coordinates

    const selectedSpot = this.selectedSpot();
    const centerStart = this.centerStart();

    console.log(
      "SpotMap: initializing center. SelectedSpot:",
      selectedSpot,
      "CenterStart:",
      centerStart,
    );

    let lastLocationAndZoom: StoredMapViewport | null = null;

    const boundRestriction = this.boundRestriction();
    if (!selectedSpot && !centerStart && !boundRestriction) {
      try {
        lastLocationAndZoom =
          await this.mapsAPIService.loadLastLocationAndZoom();
      } catch (error) {
        console.warn(
          "Failed to load last location from storage, using regional fallback:",
          error,
        );
      }
    }

    if (this._isDestroyed) return;

    const boundsCenter = isFiniteBoundsLiteral(boundRestriction)
      ? toFiniteLatLngLiteral(
          new google.maps.LatLngBounds(boundRestriction).getCenter(),
        )
      : null;
    const viewport = resolveInitialMapViewport({
      selectedSpotLocation: selectedSpot?.location() ?? null,
      centerStart,
      boundsCenter,
      lastLocationAndZoom,
      fallbackPreset: this.startRegionService.resolveInitialPreset(
        this.startZoom,
      ),
      focusZoom: this.focusZoom(),
    });

    if (viewport.source === "selected-spot") {
      viewport.center = this._spotFocusCenter(viewport.center, viewport.zoom);
    }

    this.mapZoom.set(viewport.zoom);
    this._debugMapEvent("initializeViewport", {
      source: viewport.source,
      center: viewport.center,
      zoom: viewport.zoom,
    });
    this._mapProfiler.record("spot-map:initialize-viewport", {
      center: viewport.center,
      source: viewport.source,
      zoom: viewport.zoom,
    });
    this.map.setCamera(
      { center: viewport.center, zoom: viewport.zoom },
      `initialize-viewport:${viewport.source}`,
    );
    this._lastStoredMapViewport = {
      location: viewport.center,
      zoom: viewport.zoom,
    };

    // TODO this is not sufficient if the input changes
    this.visibleMarkers.set(this.markers()); // ?????

    this.isInitiated = true;
    this._showStartBounds();
    if (this._boundsToFocusOnStart && viewport.source !== "selected-spot") {
      this.focusBounds(this._boundsToFocusOnStart);
    }
    this._boundsToFocusOnStart = null;
  }

  private _showStartBounds(): void {
    const bounds = this.startBounds();
    if (this.isInitiated && isFiniteBoundsLiteral(bounds)) {
      this.focusBounds(new google.maps.LatLngBounds(bounds));
    }
  }

  ngOnDestroy(): void {
    this._isDestroyed = true;
    this._spotOpenRequestVersion += 1;
    for (const timer of this._pendingTimers) {
      clearTimeout(timer);
    }
    this._pendingTimers.clear();
    this._filterBoundsDebounceTimer = null;
  }

  private _schedule(
    callback: () => void,
    delay = 0,
  ): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      this._pendingTimers.delete(timer);
      if (!this._isDestroyed) callback();
    }, delay);
    this._pendingTimers.add(timer);
    return timer;
  }

  private _emitWhileAlive<T>(outputRef: OutputEmitterRef<T>, value: T): void {
    if (!this._isDestroyed) outputRef.emit(value);
  }

  // Map events ///////////////////////////////////////////////////////////////

  zoomChanged(zoom: number) {
    this._debugMapEvent("zoomChanged", {
      zoom,
      previousZoom: this.mapZoom(),
    });
    this.mapZoom.set(zoom);
  }

  mapClick(event: google.maps.LatLngLiteral) {
    if (this._isDestroyed) return;

    // console.debug("Map clicked!", event);

    // Emit the click event for parent components to handle (e.g. deselection)
    this._emitWhileAlive(this.mapClickEvent, event);

    /**
     * When the map is clicked with a spot open, the spot is
     * closed and the bottom panel cloes as well.
     */
    if (this.selectedSpot()) {
      console.log("Closing spot from map click");
      this.closeSpot();
    }
  }

  // Normalize passthrough for map marker click events
  onMarkerClickFromMap(evt: number | MarkerClickPayload) {
    // Simply forward; the Output already supports both shapes
    this._emitWhileAlive(this.markerClickEvent, evt);
  }

  onCommunityMarkerClick(communityKey: string): void {
    this._emitWhileAlive(this.communityMarkerClick, communityKey);
  }

  onHasGeolocationChange(hasGeolocation: boolean): void {
    this._emitWhileAlive(this.hasGeolocationChange, hasGeolocation);
  }

  onPoiClick(event: {
    location: google.maps.LatLngLiteral;
    placeId: string;
  }): void {
    this._emitWhileAlive(this.poiClick, event);
  }

  onPointMarkerClick(marker: MapPointMarker): void {
    if (marker.type === "community") {
      this._emitWhileAlive(
        this.communityMarkerClick,
        marker.id.replace(/^community:/u, ""),
      );
      return;
    }

    if (marker.type === "event") {
      this._emitWhileAlive(
        this.eventMarkerClick,
        marker.id.replace(/^event:/u, ""),
      );
      return;
    }

    this._emitWhileAlive(this.markerClickEvent, { marker });
  }

  onAreaOverlayClick({ id }: MapCircleOverlay | MapPolygonOverlay): void {
    if (id.startsWith("community:")) {
      this._emitWhileAlive(
        this.communityMarkerClick,
        id.replace(/^community:/u, ""),
      );
    }
  }

  focusOnGeolocation() {
    if (!this.map) return;

    this._focusRequest++;
    this._boundsToFocusOnStart = null;
    this.map.useGeolocation();
    this.map.focusOnGeolocation();
  }

  resetMapOrientation() {
    if (!this.map) return;

    this.map.resetMapOrientation();
  }

  /**
   * This function is called when the tiles that are visible on the MapComponent
   * are changed. When this is the case, we need to update the visible spots
   * and markers if the zoom is greater or equal to 16 or else update the spot
   * clusters instead.
   * @param visibleTilesObj
   */
  visibleTilesChanged(visibleTilesObj: TilesObject): void {
    this._visibleTilesObj = visibleTilesObj;
    if (!visibleTilesObj) return;

    this._mapProfiler.recordThrottled(
      "spot-map:visible-tiles",
      {
        center: visibleTilesObj.center ?? null,
        tileCount: visibleTilesObj.tiles.length,
        zoom: visibleTilesObj.zoom,
      },
      750,
    );
    this._spotMapDataManager.setVisibleTiles(visibleTilesObj);
  }

  visibleViewportChanged(viewport: VisibleViewport): void {
    if (this._isDestroyed || !viewport) return;
    this._mapProfiler.recordThrottled(
      "spot-map:visible-viewport",
      {
        bbox: viewport.bbox,
        zoom: viewport.zoom,
      },
      750,
    );
    this._mapView.set({
      zoom: Math.round(viewport.zoom * 10) / 10,
      shorterSidePx: shorterSidePx(viewport),
    });
    this._spotMapDataManager.setVisibleViewport(viewport);
    this._emitWhileAlive(this.visibleViewportChange, viewport);
  }

  /**
   * Set the filtered spots to display on the map.
   * Use this method along with the spotFilterMode signal to show filter results.
   */
  setFilteredSpots(spots: SpotPreviewData[]): void {
    this._spotMapDataManager.setManualHighlightedSpots(spots);
  }

  mapBoundsChanged(bounds: google.maps.LatLngBounds, zoom: number) {
    if (this._isDestroyed) return;

    const boundsDebug = bounds?.toJSON();
    if (!isFiniteLatLngBounds(bounds)) {
      reportInvalidMapCoordinate(
        "Ignoring mapBoundsChanged with invalid bounds",
        boundsDebug,
      );
      return;
    }

    // update the local bounds variable
    this.bounds = bounds;
    const center = bounds.getCenter().toJSON();
    if (!isFiniteLatLngLiteral(center)) {
      reportInvalidMapCoordinate(
        "Ignoring mapBoundsChanged with invalid center",
        center,
      );
      return;
    }

    this._debugMapEvent("mapBoundsChanged", {
      center,
      zoom,
      storedCenter: this._lastStoredMapViewport?.location ?? null,
      storedZoom: this._lastStoredMapViewport?.zoom ?? null,
      selectedCommunity: Boolean(this.communityArea()),
    });
    this._mapProfiler.recordThrottled(
      "spot-map:bounds-changed",
      {
        bounds: bounds.toJSON(),
        center,
        selectedCommunity: Boolean(this.communityArea()),
        zoom,
      },
      750,
    );

    // Always emit viewport change so map-page can drive the map-island.
    this._emitWhileAlive(this.viewportBoundsChange, bounds);

    if (!this.boundRestriction()) {
      // store the new last location in the browser memory to restore it on next visit
      const newCenter: google.maps.LatLngLiteral = center;
      if (this.isInitiated && newCenter !== this.centerStart()) {
        const lastStored = this._lastStoredMapViewport;
        if (
          !lastStored ||
          !this._isSameLatLng(lastStored.location, newCenter) ||
          zoom !== lastStored.zoom
        ) {
          this._lastStoredMapViewport = {
            location: newCenter,
            zoom: zoom,
          };
          this.mapsAPIService.storeLastLocationAndZoom(
            this._lastStoredMapViewport,
          );
          this._debugMapEvent("storeLastViewport", {
            location: this._lastStoredMapViewport.location,
            zoom: this._lastStoredMapViewport.zoom,
          });
        }
      }
    }

    this.mapZoom.set(zoom);

    // If a filter is active, notify parent to re-run the filter search (debounced)
    if (this.spotFilterMode() !== SpotFilterMode.None) {
      // Clear any pending debounce timer
      if (this._filterBoundsDebounceTimer) {
        clearTimeout(this._filterBoundsDebounceTimer);
        this._pendingTimers.delete(this._filterBoundsDebounceTimer);
      }
      // Debounce the filter bounds change to prevent rapid search requests
      this._filterBoundsDebounceTimer = this._schedule(() => {
        this._emitWhileAlive(this.filterBoundsChange, bounds);
        this._filterBoundsDebounceTimer = null;
      }, 300);
    }
  }

  private _isSameLatLng(
    left: google.maps.LatLngLiteral | undefined,
    right: google.maps.LatLngLiteral,
  ): boolean {
    if (!left) return false;

    const epsilon = 0.000001;
    return (
      Math.abs(left.lat - right.lat) < epsilon &&
      Math.abs(left.lng - right.lng) < epsilon
    );
  }

  private _recordVisibleMarkerProfile(
    inputMarkers: number,
    amenityMarkers: number,
    showAmenities: boolean,
  ): void {
    this._mapProfiler.recordThrottled(
      "spot-map:visible-marker-inputs",
      {
        amenityMarkers,
        inputMarkers,
        showAmenities,
        totalVisibleMarkers: inputMarkers + amenityMarkers,
      },
      750,
    );
  }

  private _getSpotFocusKey(spot: Spot | LocalSpot | SpotPreviewData): string {
    if ("id" in spot) {
      return spot.id as string;
    }

    return "local";
  }

  // Spot loading /////////////////////////////////////////////////////////////

  // Public Map helper functions

  openSpotByWhateverMeansNecessary(
    spot: LocalSpot | Spot | SpotPreviewData | SpotId,
  ) {
    if (this._isDestroyed) return;

    const pickedKey =
      typeof spot === "string" ? spot : this._getSpotFocusKey(spot);
    this._mapPickedSpotKey.set(pickedKey);
    // The marker already says where the Spot is: move there now, while its
    // details load.
    const pickedLocation = this._pickedSpotLocation(spot);
    if (pickedLocation) {
      this._panToSpotLocation(pickedLocation, true);
      const picked: PickedSpotMarker = {
        id: pickedKey,
        location: pickedLocation,
        isIconic: typeof spot !== "string" && "isIconic" in spot && !!spot.isIconic,
      };
      this._pickedSpot.set(picked);
      this._dropPickedSpot(picked, 30_000);
    }

    if (this.delegateSpotOpening()) {
      this._emitWhileAlive(this.spotOpenRequested, spot);
      return;
    }

    if (this.selectedSpot() === spot) {
      this.closeSpot();
      if (this.selectedSpot() === spot) {
        // still selected, abort
        return;
      }
    }

    if (spot instanceof Spot) {
      this.selectedSpot.set(spot);
    }
    let spotIdOrSlug: SpotId | string;

    if (typeof spot === "string") {
      spotIdOrSlug = spot;
    } else if ("id" in spot) {
      // For SpotPreviewData, prefer slug if available
      if ("slug" in spot && spot.slug) {
        spotIdOrSlug = spot.slug;
      } else {
        spotIdOrSlug = spot.id as SpotId;
      }
    } else {
      console.error("Invalid spot data provided:", spot);
      return;
    }

    this.openSpotById(spotIdOrSlug);
  }

  openSpotById(spotIdOrSlug: SpotId | string) {
    if (!spotIdOrSlug) {
      console.error("No spot ID or slug provided to open spot");
      return;
    }
    const requestVersion = ++this._spotOpenRequestVersion;

    // Check if it's a slug by looking for typical slug patterns
    // Slugs are typically lowercase with hyphens, IDs are alphanumeric
    const isLikelySlug = /^[a-z0-9-]+$/.test(spotIdOrSlug);

    if (isLikelySlug) {
      // Try to resolve slug to ID first
      this._slugsService
        .getSpotIdFromSpotSlug(spotIdOrSlug)
        .then((spotId) => {
          return firstValueFrom(
            this._spotsService.getSpotById$(spotId, this.locale),
          );
        })
        .then((spot) => {
          if (requestVersion !== this._spotOpenRequestVersion) {
            return;
          }
          if (spot) {
            this.selectedSpot.set(spot);
            if (this.isInitiated) {
              this._schedule(() => {
                this.focusSpot(spot);
              }, 100);
            }
          } else {
            console.error("Spot with slug", spotIdOrSlug, "not found");
          }
        })
        .catch((error) => {
          console.error("Error resolving slug or fetching spot:", error);
          if (requestVersion !== this._spotOpenRequestVersion) {
            return;
          }
          // Fallback: try as ID anyway
          this._fetchSpotById(spotIdOrSlug as SpotId, requestVersion);
        });
    } else {
      // It's an ID, fetch directly
      this._fetchSpotById(spotIdOrSlug as SpotId, requestVersion);
    }
  }

  private _fetchSpotById(spotId: SpotId, requestVersion: number) {
    firstValueFrom(this._spotsService.getSpotById$(spotId, this.locale)).then(
      (spot) => {
        if (requestVersion !== this._spotOpenRequestVersion) {
          return;
        }
        if (spot) {
          this.selectedSpot.set(spot);
          if (this.isInitiated) {
            this._schedule(() => {
              this.focusSpot(spot);
            }, 100);
          }
        } else {
          console.error("Spot with ID", spotId, "not found");
        }
      },
    );
  }

  /**
   * Ends a pick when its Spot is closed: the picked marker goes, and opening
   * the same Spot another way later zooms in again.
   */
  forgetPickedSpot(): void {
    this._pickedSpot.set(null);
    this._mapPickedSpotKey.set(null);
  }

  /** Removes this pick after a delay, unless another one has replaced it. */
  private _dropPickedSpot(picked: PickedSpotMarker, delayMs: number): void {
    this._schedule(() => {
      if (this._pickedSpot() === picked) this._pickedSpot.set(null);
    }, delayMs);
  }

  /** Where a Spot picked on the map is, read from whatever the marker carried. */
  private _pickedSpotLocation(
    spot: LocalSpot | Spot | SpotPreviewData | SpotId,
  ): google.maps.LatLngLiteral | null {
    if (typeof spot === "string") return null;
    const location: unknown =
      typeof spot.location === "function"
        ? spot.location()
        : (spot.location ?? ("location_raw" in spot ? spot.location_raw : null));
    if (!location || typeof location !== "object") return null;
    const { lat, lng, latitude, longitude } = location as Record<string, unknown>;
    const point = { lat: Number(lat ?? latitude), lng: Number(lng ?? longitude) };
    return isFiniteLatLngLiteral(point) ? point : null;
  }

  /**
   * Glides the camera to a Spot picked on the map and keeps the zoom. The
   * pick pans at once and the loaded Spot asks again a moment later; the
   * second request is dropped while the first glide is still under way, so
   * it does not restart. `asked` is for a pan a person asked for, by picking
   * the Spot or pressing Focus: it always runs.
   */
  private _panToSpotLocation(location: google.maps.LatLngLiteral, asked = false): void {
    if (!this.map || !isFiniteLatLngLiteral(location)) return;
    const last = this._mapPickPan;
    const now = performance.now();
    if (
      !asked &&
      last &&
      now - last.at < 1000 &&
      Math.abs(last.lat - location.lat) < 1e-7 &&
      Math.abs(last.lng - location.lng) < 1e-7
    ) {
      return;
    }
    this._mapPickPan = { ...location, at: now };
    this._focusRequest++;
    this._debugMapEvent("panToSpot", { location });
    this.map.setCenter(this._spotFocusCenter(location, this.map.exactZoom()));
  }

  /**
   * Glides to something else picked on the map, such as an event, like to a
   * picked Spot: into the part of the map that no panel covers, at this zoom.
   */
  panToPicked(location: google.maps.LatLngLiteral): void {
    this._panToSpotLocation(location, true);
  }

  /**
   * Moves the camera to a Spot. `asked` marks a request a person made
   * themselves (the Focus button) and not the follow-up of a selection.
   */
  focusSpot(spot: Spot | LocalSpot, asked = false) {
    const pickedOnMap = this._mapPickedSpotKey() === this._getSpotFocusKey(spot);
    if (!pickedOnMap) this._mapPickedSpotKey.set(null);
    const zoom = Math.max(this.mapZoom(), this.focusZoom());
    const location = spot.location();
    if (!isFiniteLatLngLiteral(location)) {
      reportInvalidMapCoordinate("Ignoring focusSpot with invalid location", {
        spot: this._getSpotFocusKey(spot),
        location,
      });
      return;
    }

    this._debugMapEvent("focusSpot", {
      spot: this._getSpotFocusKey(spot),
      location,
      zoom,
    });
    if (pickedOnMap) {
      this._panToSpotLocation(location, asked);
      return;
    }
    this.focusPoint(this._spotFocusCenter(location, zoom), zoom);
  }

  focusPoint(
    point: google.maps.LatLngLiteral,
    zoom: number = this.focusZoom(),
  ) {
    if (!isFiniteLatLngLiteral(point)) {
      reportInvalidMapCoordinate(
        "Ignoring focusPoint with invalid coordinates",
        point,
      );
      return;
    }

    const targetZoom = Math.max(this.mapZoom(), zoom);
    this._focusRequest++;
    this._boundsToFocusOnStart = null;

    this._debugMapEvent("focusPoint", {
      point,
      requestedZoom: zoom,
      targetZoom,
      currentZoom: this.mapZoom(),
    });

    if (this.map) {
      this.map.setCamera({ center: point, zoom: targetZoom }, "focus-point");
    }
  }

  focusBounds(bounds: google.maps.LatLngBounds) {
    const boundsDebug = bounds?.toJSON();
    if (!isFiniteLatLngBounds(bounds)) {
      reportInvalidMapCoordinate(
        "Ignoring focusBounds with invalid bounds",
        boundsDebug,
      );
      return;
    }

    this._focusRequest++;
    if (!this.isInitiated) {
      // The first camera position would replace it.
      this._boundsToFocusOnStart = bounds;
      return;
    }

    this._debugMapEvent("focusBounds", {
      center: bounds.getCenter().toJSON(),
      bounds: bounds.toJSON(),
    });
    this.map?.fitBounds(bounds, this.fitPadding()?.());
  }

  /** Shows an area that is still loading, unless the camera is asked for something else until then. */
  async focusBoundsWhenLoaded(
    loading: Promise<google.maps.LatLngBounds>,
  ): Promise<void> {
    const request = ++this._focusRequest;
    const bounds = await loading;
    if (request === this._focusRequest && !this._isDestroyed) {
      this.focusBounds(bounds);
    }
  }

  toggleMapStyle() {
    let newMapStyle: "roadmap" | "satellite" | "hybrid" | "terrain" = "roadmap";
    const mapStylesToCycleThrough = ["roadmap", "hybrid"];

    const currentMapStyle = this.mapStyle();

    // cycle through the map styles
    const currentIndex = mapStylesToCycleThrough.indexOf(
      currentMapStyle as string,
    );
    const nextIndex = (currentIndex + 1) % mapStylesToCycleThrough.length;
    newMapStyle = mapStylesToCycleThrough[nextIndex] as
      | "roadmap"
      | "hybrid"
      | "satellite"
      | "terrain";

    this.mapStyle.set(newMapStyle);

    // store the new map style in the browser memory
    this.mapsAPIService.storeMapStyle(newMapStyle);
  }

  createSpot(initialLocation?: google.maps.LatLngLiteral, initialName?: string) {
    if (!this.authService.isSignedIn) {
      // TODO show sign in dialog
      alert("Please sign in to create a spot"); // TODO
      return;
    }

    if (!this._ageAssuranceService.canParticipatePublicly()) {
      this.snackBar.open(
        this._ageAssuranceService.getRestrictionMessage(),
        $localize`Dismiss`,
        { duration: 6000 },
      );
      return;
    }

    if (!this.map || !this.map.googleMap) return;

    let center_coordinates: google.maps.LatLngLiteral | undefined =
      initialLocation ?? this.map.googleMap.getCenter()?.toJSON();

    if (!isFiniteLatLngLiteral(center_coordinates)) {
      reportInvalidMapCoordinate(
        "Could not get center coordinates of the map",
        center_coordinates,
      );
      return;
    }

    const nearbySpot = this._spotMapDataManager.findLoadedSpotWithinMeters(
      center_coordinates,
      this.duplicateSpotCreateRadiusMeters,
    );

    if (nearbySpot) {
      this.selectedSpot.set(nearbySpot.spot);
      this.snackBar.open(
        $localize`There is already a spot at this location.`,
        $localize`Dismiss`,
        { duration: 5000 },
      );
      return;
    }

    // A new Spot has nothing to restore on discard.
    delete this.uneditedSpot;
    this.selectedSpot.set(
      new LocalSpot(
        {
          name: { [this.locale]: initialName?.trim().slice(0, 200) || $localize`Unnamed Spot` },
          location: new GeoPoint(
            center_coordinates.lat,
            center_coordinates.lng,
          ),
          address: null,
        },
        this.locale as LocaleCode,
      ),
    );

    // sets the map and the spot to edit mode
    this.isEditing.set(true);
  }

  startEdit() {
    if (this.isEditing()) {
      // Temporarily turn off editing to destroy the polygon
      this.isEditing.set(false);

      // Wait a moment, then turn editing back on
      this._schedule(() => {
        this.isEditing.set(true);
        this.uneditedSpot = this.selectedSpot()?.clone();
      }, 100);
    } else {
      this.isEditing.set(true);
      this.uneditedSpot = this.selectedSpot()?.clone();
    }
  }

  /** Whether the open editor holds changes that leaving would throw away. */
  hasUnsavedEdit(): boolean {
    const spot = this.selectedSpot();
    if (!this.isEditing() || !spot) return false;
    if (!this.uneditedSpot) return true;
    return JSON.stringify(spot.data()) !== JSON.stringify(this.uneditedSpot.data());
  }

  /**
   * Saves the Spot through the shared save path. Resolves with the saved Spot
   * (for a new Spot, its optimistic copy with the new ID), or null when the
   * save was blocked or failed; failures are reported to the person here.
   */
  async saveSpot(spot: LocalSpot | Spot): Promise<Spot | null> {
    let saved: Spot | null = null;
    if (this.isSavingSpot()) {
      if (spot instanceof LocalSpot && !(spot instanceof Spot)) {
        this._blockedCreateInvocations.set(
          spot.creationSubmissionId,
          (this._blockedCreateInvocations.get(spot.creationSubmissionId) ?? 0) + 1,
        );
      }
      return null;
    }
    if (!this._ageAssuranceService.canParticipatePublicly()) {
      this.snackBar.open(
        this._ageAssuranceService.getRestrictionMessage(),
        $localize`Dismiss`,
        { duration: 6000 },
      );
      return null;
    }

    this.isSavingSpot.set(true);
    try {
      // Get the current polygon paths from the map component using the proper method
      if (this.map && this.isEditing()) {
      // Try the main async method first
      let updatedPaths = await this.map.getSelectedSpotPolygonPaths();

      if (updatedPaths && updatedPaths.length > 0) {
        // Always update the spot's paths with the latest from the map
        spot.paths.set(updatedPaths);
      }
      }

    if (spot instanceof LocalSpot && !this._hasEnoughDataForNewSpot(spot)) {
      this.snackBar.open(
        $localize`Add a name or some spot details before saving this new spot.`,
        $localize`Dismiss`,
        { duration: 6000 },
      );
      return null;
    }

    await this._spotMapDataManager
      .saveSpot(spot, this.uneditedSpot)
      .then(async ({ spotId, editId }) => {
        if (spot instanceof LocalSpot && !(spot instanceof Spot)) {
          const guardCount = this._blockedCreateInvocations.get(
            spot.creationSubmissionId,
          ) ?? 0;
          this._blockedCreateInvocations.delete(spot.creationSubmissionId);
          for (let index = 0; index < guardCount; index += 1) {
            void this.spotEditsService
              .recordCreateGuardBlock(spot.creationSubmissionId)
              .catch(() => undefined);
          }
        }
        const disposition = editId
          ? await this.spotEditsService.waitForProcessingDisposition(spotId, editId)
          : null;
        if (disposition && spotEditProcessingFailed(disposition)) {
          throw new Error("Spot edit processing failed");
        }
        // Successfully updated - completely stop editing to destroy polygon
        this.isEditing.set(false);
        const awaitsOrganizationReview = disposition
          ? spotEditAwaitsOrganizationReview(disposition)
          : false;
        const awaitsCommunityVote = disposition
          ? spotEditAwaitsCommunityVote(disposition)
          : false;
        const saveMessage = awaitsOrganizationReview
          ? $localize`Edit submitted for organization review`
          : awaitsCommunityVote
            ? $localize`Edit submitted for community voting`
            : $localize`Spot saved successfully`;
        this.snackBar.open(saveMessage, $localize`Dismiss`, { duration: 5000 });
        if (
          disposition &&
          spotEditAwaitsReviewOutcome(disposition) &&
          !this._isDestroyed
        ) {
          void this.notificationOptIn.maybePrompt("spot_edit_updates");
        }

        if ("id" in spot && spot.id) {
          // If it's an existing spot, update the local cache immediately to avoid stale data from potential race conditions
          this._spotMapDataManager.addOrUpdateNewSpotToLoadedSpotsAndUpdate(
            spot as Spot,
          );
          this.selectedSpot.set(spot as Spot);
          this.uneditedSpot = (spot as Spot).clone();
          saved = spot as Spot;
        } else {
          // For new spots, don't wait for server - update optimistically!
          // Convert the LocalSpot to a proper Spot with the new ID
          const optimisticSpot = convertLocalSpotToSpot(
            spot as LocalSpot,
            spotId,
          );

          // Add it to the cache immediately so it stays visible
          this._spotMapDataManager.addOrUpdateNewSpotToLoadedSpotsAndUpdate(
            optimisticSpot,
          );

          // Set as selected and current
          this.selectedSpot.set(optimisticSpot);
          this.uneditedSpot = optimisticSpot.clone();
          saved = optimisticSpot;

          // Still try to fetch the real data in background to eventually sync timestamps/metadata
          // But don't block the UI or show loading state
          this._spotMapDataManager
            .loadAndAddSpotById(spotId)
            .then((serverSpot) => {
              if (serverSpot) {
                console.log("Synced spot with server data");
                // Optional: update again if needed, but optimistic data is usually fresher for user-edited fields
              }
            });
        }
      })
      .catch((error) => {
        console.error("Error saving spot:", error);
        this.analyticsService.reportError(error, {
          context: "spot_save_failed",
          feature: "spots",
          action: spot instanceof LocalSpot ? "add_spot" : "update_spot",
          userFacing: true,
          properties: {
            spot_id: "id" in spot ? spot.id : null,
            is_new_spot: spot instanceof LocalSpot,
            has_bounds: spot.hasBounds(),
            media_count: spot.userMedia().length,
            spot_type: spot.type(),
            spot_access: spot.access(),
          },
        });
        this.snackBar.open($localize`Error saving spot`, $localize`Dismiss`);
      });
    } finally {
      this.isSavingSpot.set(false);
    }
    return saved;
  }

  private _hasEnoughDataForNewSpot(spot: LocalSpot): boolean {
    return (
      this._hasCustomName(spot) ||
      this._hasDescription(spot) ||
      spot.userMedia().length > 0 ||
      spot.hasBounds() ||
      spot.type() !== SpotTypes.Other ||
      spot.access() !== SpotAccess.Other ||
      Boolean(spot.googlePlaceId()) ||
      Object.values(spot.amenities() ?? {}).some(
        (value) => value !== null && value !== undefined,
      )
    );
  }

  private _hasCustomName(spot: LocalSpot): boolean {
    const defaultName = $localize`Unnamed Spot`.trim().toLocaleLowerCase();
    return Object.values(spot.names()).some((entry) => {
      const name = entry?.text.trim();
      return Boolean(name && name.toLocaleLowerCase() !== defaultName);
    });
  }

  private _hasDescription(spot: LocalSpot): boolean {
    return Object.values(spot.descriptions() ?? {}).some((entry) =>
      Boolean(entry?.text.trim()),
    );
  }

  discardEdit() {
    // reset paths of editing polygon
    this.isEditing.set(false);

    // The backup only counts when it is of the Spot being edited. A backup
    // left from an earlier save must not bring that Spot back (and move the
    // map to it) when a new draft is thrown away.
    const selected = this.selectedSpot();
    const backup = this.uneditedSpot;
    delete this.uneditedSpot;

    if (
      backup instanceof Spot &&
      selected instanceof Spot &&
      backup.id === selected.id
    ) {
      // Restore the Spot as it was before the edit.
      this.selectedSpot.set(backup);
    } else {
      // A new Spot that was never saved: just drop the draft.
      this.selectedSpot.set(null);
    }
  }

  spotMarkerMoved(event: { coords: google.maps.LatLngLiteral }) {
    if (this.selectedSpot) {
      this.selectedSpot()?.location.set(event.coords);
      this.selectedSpot()?.location.set(event.coords); // reflect move on map
    } else {
      console.error(
        "User somehow could change the spot marker position without having a spot selected",
      );
    }
  }

  /**
   * Unselect the spot and close the bottom panel
   */
  closeSpot() {
    console.log("closeSpot called. isEditing:", this.isEditing());
    if (this.isEditing()) {
      // TODO show dialog
      alert(
        "You are currently editing a spot. Please save or discard your changes before closing the spot.",
      );
      return;
      //this.discardEdit();
    }

    // unselect
    this._spotOpenRequestVersion++;
    this.selectedSpot.set(null);
  }

  /**
   * Add the first bounds to a spot. This can be used if the spot has no bounds attached to it.
   */
  addBounds() {
    if (this.selectedSpot instanceof LocalSpot) {
      console.error(
        "The spot has no ID. It needs to be saved before bounds can be added to it.",
      );
      return;
    }

    const location = this.selectedSpot()?.location();
    if (!location) return;

    // Enable editing mode so the polygon becomes visible and editable
    if (!this.isEditing()) {
      this.startEdit();
    }

    // TODO fix with mercator projection (this brakes at the poles)
    const dist = 0.0001;
    let _paths: Array<Array<google.maps.LatLngLiteral>> = [
      [
        { lat: location.lat + dist, lng: location.lng + dist },
        { lat: location.lat - dist, lng: location.lng + dist },
        { lat: location.lat - dist, lng: location.lng - dist },
        { lat: location.lat + dist, lng: location.lng - dist },
      ],
    ];

    // Use the map component's updateSelectedSpotPaths method to properly update the paths
    if (this.map) {
      this.map.updateSelectedSpotPaths(_paths);
    } else {
      // Fallback if map is not available
      this.selectedSpot.update((spot) => {
        if (!spot) return spot;
        spot.paths.set(_paths);
        return spot;
      });
    }
  }

  private _debugMapEvent(
    event: string,
    payload: Record<string, unknown>,
  ): void {
    if (!this.isDebug()) return;

    console.debug("[MapDebug][SpotMap]", event, {
      detailKeys: Object.keys(payload).sort(),
      selectedSpot: this._getSelectedSpotKey(),
      timestamp: Math.round(performance.now()),
    });
  }

  private _getSelectedSpotKey(): string | null {
    const spot = this.selectedSpot();
    if (!spot) return null;
    return this._getSpotFocusKey(spot);
  }
}
