import { serverOpenProgress } from "../bottom-sheet/server-open-progress";
import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { NgOptimizedImage, NgTemplateOutlet } from "@angular/common";
import { SystemDatePipe } from "../../pipes/system-date.pipe";
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  LOCALE_ID,
  TemplateRef,
  computed,
  effect,
  inject,
  input,
  output,
  resource,
  signal,
  viewChild,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { MatCardModule } from "@angular/material/card";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MatSnackBar, MatSnackBarModule } from "@angular/material/snack-bar";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSelectModule } from "@angular/material/select";
import { MatInputModule } from "@angular/material/input";
import { MatExpansionModule } from "@angular/material/expansion";
import {
  MatDialog,
  MatDialogModule,
  MatDialogRef,
} from "@angular/material/dialog";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { map, startWith, take } from "rxjs/operators";
import { SpotListComponent } from "../spot-list/spot-list.component";
import {
  CommunityLandingPageData as CommunityPanelData,
  LandingPagesService,
} from "../../services/firebase/firestore/landing-pages.service";
import { Event as PkEvent } from "../../../db/models/Event";
import { MapInfoPanelComponent } from "../map-info-panel/map-info-panel.component";
import { EventCardComponent } from "../event-card/event-card.component";
import type {
  CommunityDirectorySpotSchema,
  CommunityInfoCardSchema,
  CommunityMergeInfoCardMode,
} from "../../../db/schemas/CommunityPageSchema";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import type { SpotId } from "../../../db/schemas/SpotSchema";
import { getSpotPriority } from "../../../db/schemas/SpotPriority";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { countries } from "../../../scripts/Countries";
import { buildSpotCanonicalPath } from "../../../scripts/SpotRouteHelpers";
import {
  communityInfoCardCategoryIcon,
  communityLocalizedText,
} from "../../../scripts/CommunityInfoCardHelpers";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { CommunityKnowledgeEditorComponent } from "../community-knowledge-editor/community-knowledge-editor.component";
import { CommunityEditsService } from "../../services/firebase/firestore/community-edits.service";
import { environment } from "../../../environments/environment.default";
import {
  EMPTY_EVENT_CALENDAR_FILTERS,
  eventCalendarFilterParams,
} from "../../shared/event-calendar-filters";
import { eventCalendarFeedName } from "../../shared/event-calendar-feed-name";
import { eventCalendarSubscribeLinks } from "../../shared/event-calendar-subscribe";
import {
  EventCalendarSubscribeDialogComponent,
  type EventCalendarSubscribeDialogData,
} from "../event-calendar-subscribe-dialog/event-calendar-subscribe-dialog.component";
import { AnalyticsService } from "../../services/analytics.service";
import {
  CommunitySearchPreview,
  SearchService,
} from "../../services/search.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import type {
  CommunityMergeLocalityOptionSchema,
  CommunityRegionOverrideActionResponse,
  CommunityRegionOverrideAdminSchema,
} from "../../../db/schemas/CommunityMergeAdminSchema";
import { CommunityLocalityPickerComponent } from "../community-locality-picker/community-locality-picker.component";
import {
  CommunityLocalityMergeConfirmDialogComponent,
  CommunityLocalityMergeConfirmData,
} from "../community-locality-merge-confirm-dialog/community-locality-merge-confirm-dialog.component";
import { AppHrefPipe } from "../../pipes/app-href.pipe";
import { communityPickTitle } from "../../localization/community-copy";
import { CommunitySpotDirectoryComponent } from "../community-spot-directory/community-spot-directory.component";
import {
  MapCommunityListComponent,
  type CommunityListItem,
} from "../map/map-community-list/map-community-list.component";

import { CommunityFollowsService } from "../../services/firebase/firestore/community-follows.service";
import { ShareCardService } from "../../services/share-card.service";
import { buildAbsoluteUrlNoLocale } from "../../../scripts/Helpers";

type CommunityInfoCardCtaView =
  | {
      label: string;
      target: "spot" | "event";
      path: string;
    }
  | {
      label: string;
      target: "url";
      url: string;
    };

/** One heading with Spot cards below it. */
interface SpotSection {
  key: string;
  title: string;
  spots: SpotPreviewData[];
  /** More than the cards when the page shows only some of these Spots. */
  total: number;
}

interface CommunityInfoCardView {
  id: string;
  title: string;
  body: string | null;
  icon: string;
  disclosure: string | null;
  disclosureIcon: string | null;
  cta: CommunityInfoCardCtaView | null;
  requiresSignInForCta: boolean;
  priority: number;
}

/** More communities than this go into a panel below the first ones. */
const FIRST_COMMUNITIES = 6;

/** Fallback radius when a community has neither a saved radius nor a circle. */
const DEFAULT_REGION_OVERRIDE_RADIUS_KM = 30;

/**
 * The radius the admin control starts at: the saved one, otherwise the
 * community's own circle on the map, so saving without changes includes the
 * localities inside that circle.
 */
export function initialRegionOverrideRadiusKm(
  override: CommunityRegionOverrideAdminSchema | null | undefined,
): number {
  if (override?.radiusKm != null) return override.radiusKm;
  const circle = override?.circleRadiusKm;
  if (typeof circle !== "number" || !(circle > 0)) {
    return DEFAULT_REGION_OVERRIDE_RADIUS_KM;
  }
  return Math.min(
    override!.maxRadiusKm,
    Math.max(override!.minRadiusKm, Math.ceil(circle)),
  );
}

/** Admin-only copy, like the rest of the merge tools. */
const REBUILD_NOTE =
  "Community pages update in about 2 minutes; you can leave this page.";

@Component({
  selector: "app-community-landing-page",
  imports: [
    AppHrefPipe,
    SystemDatePipe,
    NgOptimizedImage,
    NgTemplateOutlet,
    MatCardModule,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatSnackBarModule,
    MatTooltipModule,
    MatFormFieldModule,
    MatSelectModule,
    MatInputModule,
    MatExpansionModule,
    MatDialogModule,
    RouterLink,
    SpotListComponent,
    EventCardComponent,
    MapInfoPanelComponent,
    CommunityKnowledgeEditorComponent,
    CommunityLocalityPickerComponent,
    CommunitySpotDirectoryComponent,
    MapCommunityListComponent,
  ],
  templateUrl: "./community-landing-page.component.html",
  styleUrl: "./community-landing-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[style.--open-progress]": "openProgressHostStyle()",
  },
})
export class CommunityLandingPageComponent {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  private _route = inject(ActivatedRoute);
  private _router = inject(Router);
  private _authService = inject(AuthenticationService);
  private _landingPagesService = inject(LandingPagesService);
  private _communityEditsService = inject(CommunityEditsService);
  private _snackbar = inject(MatSnackBar);
  private _dialog = inject(MatDialog);
  private _locale = inject(LOCALE_ID);
  private _analytics = inject(AnalyticsService);
  private _searchService = inject(SearchService);
  private _notificationOptIn = inject(NotificationOptInService);

  private readonly follows = inject(CommunityFollowsService);
  readonly shareCards = inject(ShareCardService);
  readonly savingFollow = signal(false);
  readonly followStatus = resource({
    params: () => {
      const uid = this._authUser()?.uid;
      const data = this.communityData();
      return uid && data?.communityKey && !data.notFound
        ? { uid, communityKey: data.communityKey }
        : undefined;
    },
    loader: ({ params }) => this.follows.isFollowing(params.communityKey),
  });
  readonly following = computed(() =>
    this.followStatus.hasValue() && this.followStatus.value(),
  );
  readonly followLabel = computed(() =>
    this.followStatus.error()
      ? $localize`:@@community.follow_retry:Retry follow status`
      : this.following()
        ? $localize`:@@community.following:Following`
        : $localize`:@@community.follow:Follow`,
  );

  communityDataInput = input<CommunityPanelData | null | undefined>(undefined);
  panelMode = input(false);
  openProgress = input<number>(1);
  /** See serverOpenProgress. */
  readonly openProgressHostStyle = serverOpenProgress(() => this.openProgress());
  readonly knowledgeRevealProgress = computed(() =>
    this.panelMode() ? Math.min(1, Math.max(0, this.openProgress())) : 1,
  );
  backLabel = input<string | null>(null);
  backTypeLabel = input<string | null>(null);
  loading = input(false);
  loadingTitle = input<string>("");
  loadingTotalSpots = input<number | null>(null);
  loadingScope = input<CommunityPanelData["scope"] | undefined>(undefined);
  loadingCountryCode = input<string | null | undefined>(undefined);

  /** Emitted when the user closes the panel (panel mode only). */
  closePanel = output<void>();
  /** Emitted when the user taps the contextual panel back button. */
  back = output<void>();

  /** Emitted when the user clicks an event card in panel mode. */
  selectEvent = output<PkEvent>();

  /** Emitted when panel-mode navigation should stay inside the map panel. */
  openCommunityPath = output<string>();

  /** Emitted when the user clicks a spot card in panel mode. */
  selectSpot = output<SpotPreviewData>();
  /** Emitted when panel mode should close and show the map around this community. */
  exploreCommunitySpots = output<void>();

  isAdmin = computed(() => this._authService.isAdmin());
  private _authUser = toSignal(
    this._authService.authState$.pipe(
      startWith(this._authService.authState$.getValue()),
    ),
    { initialValue: this._authService.authState$.getValue() },
  );
  isSignedIn = computed(() => !!this._authUser());
  isEditingKnowledge = signal(false);
  isSavingKnowledge = signal(false);
  isSavingCommunityMerge = signal(false);
  isLoadingMergeTargets = signal(false);
  mergeTargetOptions = signal<CommunitySearchPreview[]>([]);
  selectedMergeTargetKey = signal("");
  mergeInfoCardMode = signal<CommunityMergeInfoCardMode>("move");
  isLoadingLocalityMerges = signal(false);
  localityMergeLoadFailed = signal(false);
  isSavingLocalityMerge = signal(false);
  localityMergeCandidates = signal<CommunityMergeLocalityOptionSchema[]>([]);
  mergedUnpublishedLocalities = signal<CommunityMergeLocalityOptionSchema[]>([]);
  selectedLocalityMergeKey = signal("");
  selectedLocalityMerge = computed(
    () =>
      this.localityMergeCandidates().find(
        (candidate) =>
          candidate.communityKey === this.selectedLocalityMergeKey(),
      ) ?? null,
  );
  private _localityMergeStateTargetKey = "";
  regionOverride = signal<CommunityRegionOverrideAdminSchema | null>(null);
  /** Radius typed by the admin; null while the field is empty or invalid. */
  regionOverrideRadiusKm = signal<number | null>(null);
  isSavingRegionOverride = signal(false);
  /** A merge or radius was saved; every community page is being rebuilt. */
  isRebuildingCommunityPages = signal(false);
  private readonly _destroyRef = inject(DestroyRef);
  canSaveRegionOverride = computed(() => {
    const state = this.regionOverride();
    const radiusKm = this.regionOverrideRadiusKm();
    return (
      !!state &&
      radiusKm !== null &&
      radiusKm >= state.minRadiusKm &&
      radiusKm <= state.maxRadiusKm &&
      radiusKm !== state.radiusKm
    );
  });
  /** What the typed radius would include, computed from the server's list. */
  regionOverridePreview = computed(() => {
    const state = this.regionOverride();
    const radiusKm = this.regionOverrideRadiusKm();
    if (!state || radiusKm === null) {
      return null;
    }
    const inside = state.localities.filter(
      (locality) => locality.distanceKm <= radiusKm,
    );
    const joining = inside.filter((locality) => locality.status === "available");
    const outside = state.localities.filter(
      (locality) =>
        locality.distanceKm > radiusKm && locality.status === "available",
    );
    return {
      radiusKm,
      joiningLocalityCount: joining.length,
      joiningSpotCount: joining.reduce(
        (total, locality) => total + locality.spotCount,
        0,
      ),
      outsideSpotCount: outside.reduce(
        (total, locality) => total + locality.spotCount,
        0,
      ),
      keepPageNames: inside
        .filter((locality) => locality.status === "has_page")
        .map((locality) => locality.displayName)
        .join(", "),
    };
  });
  private _communityKnowledgeDialogTemplate =
    viewChild<TemplateRef<unknown>>("communityKnowledgeDialog");
  private _communityKnowledgeDialogRef: MatDialogRef<unknown> | null = null;
  private _infoCardsOverride = signal<{
    communityKey: string;
    infoCards: CommunityInfoCardSchema[];
  } | null>(null);
  private _communityDataOverride = signal<CommunityPanelData | null>(null);
  private _privateInfoCards = signal<{
    communityKey: string;
    infoCards: CommunityInfoCardSchema[];
  } | null>(null);
  private _privateInfoCardLoads = new Set<string>();

  constructor() {
    effect(() => {
      const communityKey = this.communityData()?.communityKey;
      if (!this.isSignedIn()) {
        this._privateInfoCards.set(null);
        this._privateInfoCardLoads.clear();
        return;
      }

      if (!communityKey) {
        return;
      }

      void this._loadPrivateInfoCards(communityKey);
    });
  }

  async shareCommunity(): Promise<void> {
    const data = this.communityData();
    if (!data?.communityKey || data.notFound) return;
    this._analytics.trackEvent("share_community_clicked", {
      ...this._communityAnalyticsProperties(),
      panel_mode: this.panelMode(),
    });
    await this.shareCards.share(
      { kind: "community", id: data.communityKey },
      buildAbsoluteUrlNoLocale(data.canonicalPath),
      data.displayName,
    );
  }

  /** Events page filtered to this community, for the "more events" link. */
  readonly eventsQueryParams = computed(() => {
    const communityKey = this.communityData()?.communityKey;
    return communityKey ? { area: communityKey } : null;
  });

  openEventCalendarSubscribe(): void {
    const data = this.communityData();
    if (!data?.communityKey || data.notFound) return;
    const filters = { ...EMPTY_EVENT_CALENDAR_FILTERS, communities: [data.communityKey] };
    const language = this._locale.split("-")[0];
    this._analytics.trackEvent("event_calendar_subscribe_opened", {
      ...this._communityAnalyticsProperties(),
      filtered: true,
      surface: "community",
    });
    this._dialog.open<
      EventCalendarSubscribeDialogComponent,
      EventCalendarSubscribeDialogData
    >(EventCalendarSubscribeDialogComponent, {
      data: {
        links: eventCalendarSubscribeLinks(
          environment.baseUrl || "https://pkspot.app",
          filters,
          eventCalendarFeedName(filters, language, [data.displayName]),
          language,
        ),
        filterSummary: data.displayName,
        embedQueryParams: { embedType: "events", ...eventCalendarFilterParams(filters) },
      },
      width: "560px",
      maxWidth: "calc(100vw - 32px)",
    });
  }

  async toggleFollow(): Promise<void> {
    const data = this.communityData();
    const uid = this._authUser()?.uid;
    if (!uid || !data?.communityKey || data.notFound || this.savingFollow()) return;
    if (this.followStatus.error()) {
      this.followStatus.reload();
      return;
    }
    if (!this.followStatus.hasValue() || this.followStatus.isLoading()) return;
    const wasFollowing = this.following();
    this.savingFollow.set(true);
    try {
      if (wasFollowing) await this.follows.unfollow(data.communityKey);
      else await this.follows.follow({
        id: data.communityKey,
        communityKey: data.communityKey,
        slug: data.preferredSlug,
        displayName: data.displayName,
        scope: data.scope,
        totalSpots: data.totalSpotCount,
        canonicalPath: data.canonicalPath,
        ...(data.hasCustomImage ? { imageUrl: data.imageUrl } : {}),
      });
      // The map panel can navigate while the write is in flight.
      if (this.communityData()?.communityKey === data.communityKey && this._authUser()?.uid === uid) {
        this.followStatus.set(!wasFollowing);
      }
    } catch {
      this._snackbar.open($localize`:@@community.follow_error:Could not update your community follow. Please try again.`, undefined, { duration: 5000 });
    } finally {
      this.savingFollow.set(false);
    }
  }

  onClose() {
    this.closePanel.emit();
  }

  onBack() {
    this.back.emit();
  }

  /** Maximum events shown above the spots before falling back to a "more" link. */
  private readonly EVENT_LIMIT = 3;
  /** Event previews embedded on the community document. */
  communityEvents = computed(() =>
    (this.communityData()?.eventPreviews ?? []).filter(
      (event) => !event.isPast(),
    ),
  );
  visibleEvents = computed(() =>
    this.communityEvents().slice(0, this.EVENT_LIMIT),
  );
  hasMoreEvents = computed(
    () => this.communityEvents().length > this.EVENT_LIMIT,
  );

  private _communityData = toSignal(
    this._route.data.pipe(
      map((data) => data["communityLanding"] as CommunityPanelData | undefined),
    ),
    {
      initialValue: this._route.snapshot.data["communityLanding"] as
        | CommunityPanelData
        | undefined,
    },
  );

  communityData = computed(() => {
    const sourceData =
      this.communityDataInput() ?? this._communityData() ?? undefined;
    const pageOverride = this._communityDataOverride();
    const data =
      sourceData &&
      pageOverride?.communityKey === sourceData.communityKey &&
      (pageOverride.directory?.page ?? 1) === (sourceData.directory?.page ?? 1)
        ? pageOverride
        : sourceData;
    const override = this._infoCardsOverride();
    if (!data || override?.communityKey !== data.communityKey) {
      return data;
    }

    return {
      ...data,
      infoCards: override.infoCards,
    };
  });

  heading = computed(() => {
    if (this.loading()) {
      return this.loadingTitle();
    }

    const data = this.communityData();
    return data?.displayName ?? "";
  });

  introText = computed(() => {
    const data = this.communityData();
    if (!data) {
      return "";
    }

    if (data.notFound) {
      return "We could not find a PK Spot community page for this route yet.";
    }

    return data.pagePath ? data.description : (data.intro ?? data.description);
  });

  scopeLabel = computed(() => {
    const scope = this.loading()
      ? this.loadingScope()
      : this.communityData()?.scope;
    if (!scope) {
      return "Community";
    }

    switch (scope) {
      case "country": return $localize`:@@community.scope.country:Country community`;
      case "region": return $localize`:@@community.scope.region:Regional community`;
      case "locality": return $localize`:@@community.scope.locality:Local community`;
    }
  });

  parentBreadcrumb = computed(() => {
    const data = this.communityData();
    if (!data || data.breadcrumbs.length < 3) {
      return null;
    }

    return data.breadcrumbs[data.breadcrumbs.length - 2] ?? null;
  });

  countryBreadcrumb = computed(() => {
    const data = this.communityData();
    if (!data) {
      return null;
    }

    return (
      data.breadcrumbs.find(
        (breadcrumb) => breadcrumb.name === data.country.name,
      ) ??
      data.breadcrumbs[1] ??
      null
    );
  });

  totalSpotCount = computed(() => this.communityData()?.totalSpotCount ?? 0);
  topRatedCount = computed(() => this.communityData()?.topRatedCount ?? 0);
  dryCount = computed(() => this.communityData()?.dryCount ?? 0);
  countryFlag = computed(() =>
    this._getCountryFlag(
      this.loading()
        ? this.loadingCountryCode()
        : this.communityData()?.country.code,
    ),
  );
  readonly firstCommunities = computed(() => this.communityLists().first);
  readonly moreCommunities = computed(() => this.communityLists().more);
  private readonly communityLists = computed(() => {
    const communities = this.communityData()?.communities ?? [];
    // One or two left over are better on the page than behind a click.
    const isLong = communities.length > FIRST_COMMUNITIES + 2;
    return {
      first: isLong ? communities.slice(0, FIRST_COMMUNITIES) : communities,
      more: isLong ? communities.slice(FIRST_COMMUNITIES) : [],
    };
  });
  communityInfoCards = computed(() =>
    this._toCommunityInfoCards(this._allInfoCards()),
  );
  communityKnowledgeCards = computed(() => this._allInfoCards());
  signInQueryParams = computed(() => ({
    returnUrl: this.communityData()?.canonicalPath ?? "/map",
  }));
  contactQueryParams = computed(() => {
    const data = this.communityData();
    return {
      topic: "general",
      ...(data?.canonicalPath ? { source: data.canonicalPath } : {}),
      ...(data?.displayName ? { community: data.displayName } : {}),
    };
  });
  canEditKnowledge = computed(
    () => this.isAdmin() && !!this.communityData()?.communityKey,
  );
  canSuggestKnowledge = computed(
    () =>
      (this.isSignedIn() || this.isAdmin()) &&
      !!this.communityData()?.communityKey,
  );
  knowledgeEditActionLabel = computed(() =>
    this.canEditKnowledge()
      ? $localize`:@@community.editor_open_admin:Edit community cards`
      : $localize`:@@community.editor_open_suggestion:Suggest community card`,
  );
  knowledgeEditorCards = computed(() =>
    this.canEditKnowledge() ? this._allInfoCards() : [],
  );
  communityPickSections = computed(() =>
    (this.communityData()?.communityPicks ?? [])
      .filter((section) => section.spots.length > 0)
      .map((section) => ({
        ...section,
        spots: [...section.spots].sort((left, right) => {
          const priorityDifference =
            this._spotPreviewPriority(right) -
            this._spotPreviewPriority(left);
          if (priorityDifference !== 0) return priorityDifference;
          return (right.numReviews ?? right.num_reviews ?? 0) -
            (left.numReviews ?? left.num_reviews ?? 0);
        }),
      })),
  );
  /**
   * The best Spots first, then the places that were built for training or are
   * indoors, then the rest. A section without Spots does not exist.
   */
  readonly spotSections = computed<SpotSection[]>(() => {
    const data = this.communityData();
    if (!data) return [];
    const { places, placeCounts } = data;
    const picks: SpotSection[] = this.communityPickSections()
      // For apps up to 1.3.3, which do not know the sections in `places`.
      .filter(({ category }) => !places || category !== "parkour")
      .map(({ category, title, spots }) => ({
        key: category,
        title,
        spots,
        total: spots.length,
      }));
    const isLeading = ({ key }: SpotSection) =>
      key === "standout" || key === "fallback";
    if (!places && picks.length === 0) {
      const spots = data.spots.length > 0 ? data.spots : data.topRatedSpots;
      picks.push({
        key: "fallback",
        title: communityPickTitle("fallback"),
        spots,
        total: spots.length,
      });
    }
    const sections = [
      ...picks.filter(isLeading),
      {
        key: "gyms",
        title: $localize`:@@community.section.gyms:Parkour gyms`,
        spots: places?.gyms ?? [],
        total: placeCounts?.gyms ?? 0,
      },
      {
        key: "parks",
        title: $localize`:@@community.picks.parkour:Parkour parks`,
        spots: places?.parks ?? [],
        total: placeCounts?.parks ?? 0,
      },
      {
        key: "indoor",
        title: $localize`:@@community.section.indoor:More indoor options`,
        spots: places?.indoor ?? [],
        total: 0,
      },
      ...picks.filter((section) => !isLeading(section)),
    ];
    return sections.filter(({ spots }) => spots.length > 0);
  });

  onSelectEvent(event: PkEvent): void {
    this._analytics.trackEvent("community_event_selected", {
      ...this._communityAnalyticsProperties(),
      event_id: event.id,
      event_slug: event.slug ?? null,
      event_name: event.name,
      panel_mode: this.panelMode(),
    });
    this.selectEvent.emit(event);
  }

  onCommunityPathClick(event: MouseEvent, path: string): void {
    event.preventDefault();
    this._analytics.trackEvent("community_breadcrumb_clicked", {
      ...this._communityAnalyticsProperties(),
      destination: path,
      panel_mode: this.panelMode(),
    });
    this.openCommunityPath.emit(path);
  }

  onSelectSpot(spot: SpotPreviewData | Spot | LocalSpot): void {
    if ("clone" in spot) {
      return;
    }

    this._analytics.trackEvent("community_spot_selected", {
      ...this._communityAnalyticsProperties(),
      spot_id: spot.id,
      spot_slug: spot.slug ?? null,
      spot_name: spot.name,
      panel_mode: this.panelMode(),
    });
    this.selectSpot.emit(spot);
  }

  onSelectDirectorySpot(spot: CommunityDirectorySpotSchema): void {
    const data = this.communityData();
    this._analytics.trackEvent("community_directory_spot_selected", {
      ...this._communityAnalyticsProperties(),
      spot_id: spot.id,
      page: data?.directory?.page ?? 1,
    });
    if (!this.panelMode()) {
      void this._router.navigateByUrl(buildSpotCanonicalPath(spot.slug || spot.id));
      return;
    }
    // Enough for the panel to show something until the Spot has loaded.
    this.selectSpot.emit({
      id: spot.id as SpotId,
      slug: spot.slug,
      name: spot.name,
      locality: spot.locality ?? data?.displayName ?? "",
      type: spot.type,
      rating: spot.rating,
      imageSrc: "",
      isIconic: false,
    });
  }

  onSelectCommunity(community: CommunityListItem): void {
    const path = community.canonicalPath;
    if (!path) return;
    this._analytics.trackEvent("community_link_clicked", {
      ...this._communityAnalyticsProperties(),
      destination: path,
      panel_mode: this.panelMode(),
    });
    this.openPath(path);
  }

  /** Opens another community, or another page of this one. */
  openPath(path: string): void {
    if (this.panelMode()) {
      this.openCommunityPath.emit(path);
    } else {
      void this._router.navigateByUrl(path);
    }
  }

  exploreMapQueryParams(): Record<string, string> {
    const slug = this.communityData()?.preferredSlug;
    return slug ? { community: slug } : {};
  }

  onExploreCommunitySpots(event: MouseEvent): void {
    this._analytics.trackEvent("community_explore_map_clicked", {
      ...this._communityAnalyticsProperties(),
      mode: "all",
      panel_mode: this.panelMode(),
    });
    if (!this.panelMode()) {
      return;
    }

    event.preventDefault();
    this.exploreCommunitySpots.emit();
  }

  startKnowledgeEdit(): void {
    if (!this.canSuggestKnowledge()) {
      return;
    }
    this._analytics.trackEvent("community_knowledge_edit_opened", {
      ...this._communityAnalyticsProperties(),
      publishes_immediately: this.canEditKnowledge(),
    });
    const data = this.communityData();
    if (this.canEditKnowledge()) {
      this.selectedMergeTargetKey.set(
        data?.merge_into?.target_community_key ?? "",
      );
      this.mergeInfoCardMode.set(data?.merge_into?.info_cards ?? "move");
      void this.loadMergeTargetOptions();
      if (data?.scope === "locality") {
        void this.loadLocalityMergeAdminState();
      }
    }
    this.isEditingKnowledge.set(true);
    this._openCommunityKnowledgeDialog();
  }

  cancelKnowledgeEdit(): void {
    this._analytics.trackEvent("community_knowledge_edit_cancelled", {
      ...this._communityAnalyticsProperties(),
    });
    this.isEditingKnowledge.set(false);
    this._communityKnowledgeDialogRef?.close();
  }

  async saveKnowledgeCards(cards: CommunityInfoCardSchema[]): Promise<void> {
    const data = this.communityData();
    if (!data || !this.canSuggestKnowledge()) {
      return;
    }

    if (!this.canEditKnowledge() && cards.length === 0) {
      this._snackbar.open(
        $localize`Add at least one community card before submitting`,
        undefined,
        { duration: 3000 },
      );
      return;
    }

    this.isSavingKnowledge.set(true);
    this._analytics.trackEvent("community_knowledge_save_clicked", {
      ...this._communityAnalyticsProperties(),
      card_count: cards.length,
      publishes_immediately: this.canEditKnowledge(),
    });
    try {
      if (!this.canEditKnowledge()) {
        await Promise.all(
          cards.map((card) =>
            this._communityEditsService.submitKnowledgeSuggestion({
              communityKey: data.communityKey,
              communityDisplayName: data.displayName,
              communityPath: data.canonicalPath,
              card,
            }),
          ),
        );
        this.isEditingKnowledge.set(false);
        const dialogRef = this._communityKnowledgeDialogRef;
        dialogRef
          ?.afterClosed()
          .pipe(take(1))
          .subscribe(() => {
            void this._notificationOptIn.maybePrompt(
              "community_info_updates",
            );
          });
        this._communityKnowledgeDialogRef?.close();
        if (!dialogRef) {
          void this._notificationOptIn.maybePrompt("community_info_updates");
        }
        this._snackbar.open(
          $localize`Community card suggestion submitted for review`,
          undefined,
          { duration: 3000 },
        );
        this._analytics.trackEvent("community_knowledge_suggested", {
          ...this._communityAnalyticsProperties(),
          card_count: cards.length,
        });
        return;
      }

      await this._communityEditsService.saveKnowledgeCards({
        communityKey: data.communityKey,
        communityDisplayName: data.displayName,
        communityPath: data.canonicalPath,
        cards,
      });
      const publicInfoCards = cards.map((card) =>
        this._hasSignedInOnlyCta(card)
          ? this._publicCommunityInfoCard(card)
          : card,
      );
      const privateInfoCards = cards.filter((card) =>
        this._hasSignedInOnlyCta(card),
      );
      this._infoCardsOverride.set({
        communityKey: data.communityKey,
        infoCards: publicInfoCards,
      });
      this._privateInfoCards.set({
        communityKey: data.communityKey,
        infoCards: privateInfoCards,
      });
      this.isEditingKnowledge.set(false);
      this._communityKnowledgeDialogRef?.close();
      this._snackbar.open($localize`Community knowledge saved`, undefined, {
        duration: 3000,
      });
      this._analytics.trackEvent("community_knowledge_saved", {
        ...this._communityAnalyticsProperties(),
        card_count: cards.length,
      });
    } catch (error) {
      this.featureTelemetry.failure("community-landing-page", "saveKnowledgeCards", error);
      console.error("Failed to save community knowledge cards", error);
      this._analytics.trackEvent("community_knowledge_save_failed", {
        ...this._communityAnalyticsProperties(),
        card_count: cards.length,
      });
      this._snackbar.open(
        $localize`Failed to save community knowledge`,
        undefined,
        { duration: 5000 },
      );
    } finally {
      this.isSavingKnowledge.set(false);
    }
  }

  async loadMergeTargetOptions(): Promise<void> {
    if (this.mergeTargetOptions().length > 0 || this.isLoadingMergeTargets()) {
      return;
    }

    this.isLoadingMergeTargets.set(true);
    try {
      const current = this.communityData();
      const communities = await this._searchService.listCommunities(500);
      this.mergeTargetOptions.set(
        communities
          .filter(
            (community) =>
              community.communityKey !== current?.communityKey &&
              community.scope === current?.scope,
          )
          .sort((left, right) => {
            if (right.totalSpots !== left.totalSpots) {
              return right.totalSpots - left.totalSpots;
            }
            return left.displayName.localeCompare(right.displayName);
          }),
      );
    } catch (error) {
      console.warn("Failed to load community merge targets", error);
      this._snackbar.open($localize`Failed to load communities`, undefined, {
        duration: 5000,
      });
    } finally {
      this.isLoadingMergeTargets.set(false);
    }
  }

  async saveCommunityMerge(): Promise<void> {
    const data = this.communityData();
    const target_community_key = this.selectedMergeTargetKey().trim();
    if (!data || !this.canEditKnowledge() || !target_community_key) {
      return;
    }

    this.isSavingCommunityMerge.set(true);
    try {
      await this._landingPagesService.updateCommunityMergeInto(
        data.communityKey,
        target_community_key,
        this.mergeInfoCardMode(),
      );
      this._snackbar.open($localize`Community merge queued`, undefined, {
        duration: 3000,
      });
    } catch (error) {
      this.featureTelemetry.failure("community-landing-page", "saveCommunityMerge", error);
      console.error("Failed to queue community merge", error);
      this._snackbar.open($localize`Failed to queue community merge`, undefined, {
        duration: 5000,
      });
    } finally {
      this.isSavingCommunityMerge.set(false);
    }
  }

  async loadLocalityMergeAdminState(force = false): Promise<void> {
    const data = this.communityData();
    if (
      !data ||
      !this.canEditKnowledge() ||
      data.scope !== "locality" ||
      this.isLoadingLocalityMerges() ||
      (!force && this._localityMergeStateTargetKey === data.communityKey)
    ) {
      return;
    }

    this.isLoadingLocalityMerges.set(true);
    this.localityMergeLoadFailed.set(false);
    try {
      const state = await this._landingPagesService.getCommunityMergeAdminState(
        data.communityKey,
      );
      this._localityMergeStateTargetKey = data.communityKey;
      this.localityMergeCandidates.set(state.candidates);
      this.mergedUnpublishedLocalities.set(state.mergedLocalities);
      this.regionOverride.set(state.regionOverride ?? null);
      this.regionOverrideRadiusKm.set(
        initialRegionOverrideRadiusKm(state.regionOverride),
      );
      if (
        !state.candidates.some(
          (candidate) =>
            candidate.communityKey === this.selectedLocalityMergeKey(),
        )
      ) {
        this.selectedLocalityMergeKey.set("");
      }
    } catch (error) {
      this.featureTelemetry.failure("community-landing-page", "loadLocalityMergeAdminState", error);
      console.error("Failed to load unpublished locality merges", error);
      this.localityMergeLoadFailed.set(true);
      this._snackbar.open("Failed to load unpublished localities", undefined, {
        duration: 5000,
      });
    } finally {
      this.isLoadingLocalityMerges.set(false);
    }
  }

  confirmMergeUnpublishedLocality(): void {
    const data = this.communityData();
    const locality = this.selectedLocalityMerge();
    if (!data || !locality || this.isSavingLocalityMerge()) {
      return;
    }
    this._openLocalityMergeConfirmation("merge", locality, data.displayName);
  }

  confirmUnmergeUnpublishedLocality(
    locality: CommunityMergeLocalityOptionSchema,
  ): void {
    const data = this.communityData();
    if (!data || this.isSavingLocalityMerge()) {
      return;
    }
    this._openLocalityMergeConfirmation("unmerge", locality, data.displayName);
  }

  private _openLocalityMergeConfirmation(
    action: CommunityLocalityMergeConfirmData["action"],
    locality: CommunityMergeLocalityOptionSchema,
    targetDisplayName: string,
  ): void {
    this._dialog
      .open<
        CommunityLocalityMergeConfirmDialogComponent,
        CommunityLocalityMergeConfirmData,
        boolean
      >(CommunityLocalityMergeConfirmDialogComponent, {
        data: { action, locality, targetDisplayName },
        width: "min(520px, calc(100vw - 32px))",
        maxWidth: "520px",
      })
      .afterClosed()
      .pipe(take(1))
      .subscribe((confirmed) => {
        if (confirmed) {
          void this._saveUnpublishedLocalityMerge(action, locality);
        }
      });
  }

  private async _saveUnpublishedLocalityMerge(
    action: CommunityLocalityMergeConfirmData["action"],
    locality: CommunityMergeLocalityOptionSchema,
  ): Promise<void> {
    const data = this.communityData();
    if (!data || !this.canEditKnowledge()) {
      return;
    }
    this.isSavingLocalityMerge.set(true);
    let rebuildSeq: number | undefined;
    try {
      const result =
        action === "merge"
          ? await this._landingPagesService.mergeUnpublishedLocality(
              locality.communityKey,
              data.communityKey,
            )
          : await this._landingPagesService.unmergeUnpublishedLocality(
              locality.communityKey,
              data.communityKey,
            );
      rebuildSeq = result?.rebuildSeq;
      await Promise.all([
        this.loadLocalityMergeAdminState(true),
        this._refreshCommunityPage(data),
      ]);
      const saved =
        action === "merge"
          ? `${locality.displayName} now belongs to ${data.displayName}`
          : `${locality.displayName} is no longer merged into ${data.displayName}`;
      this._snackbar.open(
        rebuildSeq === undefined ? saved : `${saved}. ${REBUILD_NOTE}`,
        undefined,
        { duration: 5000 },
      );
    } catch (error) {
      this.featureTelemetry.failure("community-landing-page", "_saveUnpublishedLocalityMerge", error);
      console.error(`Failed to ${action} unpublished locality`, error);
      this._snackbar.open(
        action === "merge"
          ? "Failed to merge locality"
          : "Failed to undo locality merge",
        undefined,
        { duration: 5000 },
      );
    } finally {
      this.isSavingLocalityMerge.set(false);
    }
    this._followCommunityRebuild(data, rebuildSeq);
  }

  setRegionOverrideRadius(event: globalThis.Event): void {
    const value = (event.target as HTMLInputElement | null)?.valueAsNumber;
    this.regionOverrideRadiusKm.set(
      typeof value === "number" && Number.isFinite(value) ? value : null,
    );
  }

  async saveRegionOverride(): Promise<void> {
    const data = this.communityData();
    const radiusKm = this.regionOverrideRadiusKm();
    if (
      !data ||
      radiusKm === null ||
      !this.canSaveRegionOverride() ||
      this.isSavingRegionOverride()
    ) {
      return;
    }
    await this._runRegionOverrideAction(data, "save", () =>
      this._landingPagesService.setCommunityRegionOverride(
        data.communityKey,
        radiusKm,
      ),
    );
  }

  async removeRegionOverride(): Promise<void> {
    const data = this.communityData();
    if (!data || this.isSavingRegionOverride()) {
      return;
    }
    await this._runRegionOverrideAction(data, "remove", () =>
      this._landingPagesService.removeCommunityRegionOverride(
        data.communityKey,
      ),
    );
  }

  private async _runRegionOverrideAction(
    data: CommunityPanelData,
    action: "save" | "remove",
    run: () => Promise<CommunityRegionOverrideActionResponse>,
  ): Promise<void> {
    if (!this.canEditKnowledge()) {
      return;
    }
    this.isSavingRegionOverride.set(true);
    let rebuildSeq: number | undefined;
    try {
      const result = await run();
      rebuildSeq = result.rebuildSeq;
      await Promise.all([
        this.loadLocalityMergeAdminState(true),
        this._refreshCommunityPage(data),
      ]);
      const saved = `${data.displayName}: ${result.addedLocalityCount} localities added, ${result.removedLocalityCount} released`;
      this._snackbar.open(
        rebuildSeq === undefined ? saved : `${saved}. ${REBUILD_NOTE}`,
        undefined,
        { duration: 5000 },
      );
    } catch (error) {
      this.featureTelemetry.failure(
        "community-landing-page",
        "_runRegionOverrideAction",
        error,
      );
      console.error(`Failed to ${action} community region override`, error);
      this._snackbar.open(
        action === "save"
          ? "Failed to save the region radius"
          : "Failed to remove the region radius",
        undefined,
        { duration: 5000 },
      );
    } finally {
      this.isSavingRegionOverride.set(false);
    }
    this._followCommunityRebuild(data, rebuildSeq);
  }

  /**
   * Saves answer before the rebuild of every community page. Follows that
   * rebuild and refreshes this page once its counts and lists are current.
   * Functions without the rebuild queue send no `rebuildSeq`; they rebuilt
   * before answering.
   */
  private _followCommunityRebuild(
    data: CommunityPanelData,
    rebuildSeq: number | undefined,
  ): void {
    if (rebuildSeq === undefined) return;
    this.isRebuildingCommunityPages.set(true);
    this._landingPagesService
      .communityRebuildDone(rebuildSeq)
      .pipe(takeUntilDestroyed(this._destroyRef))
      .subscribe({
        next: () => {
          this.isRebuildingCommunityPages.set(false);
          void Promise.all([
            this.loadLocalityMergeAdminState(true),
            this._refreshCommunityPage(data),
          ]);
          this._snackbar.open("Community pages updated", undefined, {
            duration: 4000,
          });
        },
        error: (error: unknown) => {
          this.isRebuildingCommunityPages.set(false);
          this.featureTelemetry.failure(
            "community-landing-page",
            "_followCommunityRebuild",
            error,
          );
          console.error("Community page rebuild did not finish", error);
          this._snackbar.open(
            "Your change is saved, but the community pages did not finish updating. Save again to retry.",
            undefined,
            { duration: 8000 },
          );
        },
      });
  }

  private async _refreshCommunityPage(
    current: CommunityPanelData,
  ): Promise<void> {
    const refreshed = await this._landingPagesService.getCommunityPage(
      current.preferredSlug,
      current.directory?.page,
    );
    if (refreshed?.communityKey === current.communityKey) {
      this._communityDataOverride.set(refreshed);
    }
  }

  trackCommunityInfoCtaClick(
    card: CommunityInfoCardView,
    cta: CommunityInfoCardCtaView,
  ): void {
    this._analytics.trackEvent("community_info_cta_clicked", {
      ...this._communityAnalyticsProperties(),
      card_id: card.id,
      card_title: card.title,
      cta_label: cta.label,
      cta_target: cta.target,
      destination: cta.target === "url" ? cta.url : cta.path,
      panel_mode: this.panelMode(),
    });
  }

  trackCommunityContactCtaClick(): void {
    this._analytics.trackContactChannelClick("contact_form", "community_page", {
      ...this._communityAnalyticsProperties(),
      cta_id: "community_knowledge",
    });
  }

  lastUpdatedDate = computed(() => {
    const data = this.communityData();
    const timestamp = data?.sourceMaxUpdatedAt ?? data?.generatedAt;

    if (!timestamp) {
      return null;
    }

    if (timestamp instanceof Date) {
      return timestamp;
    }

    if (typeof (timestamp as { toDate?: () => Date }).toDate === "function") {
      return (timestamp as { toDate: () => Date }).toDate();
    }

    if (typeof (timestamp as { seconds?: number }).seconds === "number") {
      return new Date((timestamp as { seconds: number }).seconds * 1000);
    }

    return null;
  });

  private _toCommunityInfoCards(
    cards: CommunityInfoCardSchema[],
  ): CommunityInfoCardView[] {
    return cards
      .filter((card) => card.visibility !== "hidden")
      .map((card, index) => {
        const title = communityLocalizedText(card.title, this._locale);
        const cta = this._communityInfoCardCta(card);
        return {
          id: card.id || `${index}-${title}`,
          title,
          body: communityLocalizedText(card.body, this._locale) || null,
          icon: communityInfoCardCategoryIcon(card.category),
          disclosure: this._communityInfoDisclosure(card),
          disclosureIcon: this._communityInfoDisclosureIcon(card),
          cta,
          requiresSignInForCta:
            !this.isSignedIn() && !cta && card.ctaVisibility === "signed-in",
          priority: card.priority ?? index,
        };
      })
      .filter((card) => card.title.length > 0)
      .sort(
        (left, right) =>
          left.priority - right.priority || left.id.localeCompare(right.id),
      );
  }

  private _openCommunityKnowledgeDialog(): void {
    if (this._communityKnowledgeDialogRef) {
      return;
    }

    const template = this._communityKnowledgeDialogTemplate();
    if (!template) {
      return;
    }

    this._communityKnowledgeDialogRef = this._dialog.open(template, {
      width: this.canEditKnowledge()
        ? "min(960px, calc(100vw - 32px))"
        : "min(800px, calc(100vw - 32px))",
      maxWidth: this.canEditKnowledge() ? "960px" : "800px",
      maxHeight: "calc(100vh - 32px)",
      autoFocus: "dialog",
      restoreFocus: true,
      panelClass: "community-knowledge-dialog-panel",
    });

    this._communityKnowledgeDialogRef.afterClosed().subscribe(() => {
      this._communityKnowledgeDialogRef = null;
      this.isEditingKnowledge.set(false);
    });
  }

  private _allInfoCards(): CommunityInfoCardSchema[] {
    const data = this.communityData();
    if (!data) {
      return [];
    }

    const privateCards = this._privateInfoCards();
    if (privateCards?.communityKey !== data.communityKey) {
      return data.infoCards ?? [];
    }

    const mergedCards = new Map<string, CommunityInfoCardSchema>();
    for (const card of data.infoCards ?? []) {
      mergedCards.set(card.id, card);
    }
    for (const privateCard of privateCards.infoCards) {
      const publicCard = mergedCards.get(privateCard.id);
      mergedCards.set(privateCard.id, {
        ...publicCard,
        ...privateCard,
      });
    }

    return Array.from(mergedCards.values());
  }

  private _hasSignedInOnlyCta(card: CommunityInfoCardSchema): boolean {
    return (
      card.cta?.target === "url" &&
      (card.ctaVisibility === "signed-in" ||
        (card.ctaVisibility !== "public" && card.category === "chat"))
    );
  }

  private _publicCommunityInfoCard(
    card: CommunityInfoCardSchema,
  ): CommunityInfoCardSchema {
    const publicCard = { ...card };
    delete publicCard.cta;
    return {
      ...publicCard,
      ctaVisibility: "signed-in",
    };
  }

  private async _loadPrivateInfoCards(communityKey: string): Promise<void> {
    if (this._privateInfoCardLoads.has(communityKey)) {
      return;
    }

    this._privateInfoCardLoads.add(communityKey);
    try {
      const infoCards =
        await this._landingPagesService.getCommunityPrivateInfoCards(
          communityKey,
        );
      this._privateInfoCards.set({ communityKey, infoCards });
    } catch (error) {
      this._privateInfoCardLoads.delete(communityKey);
      console.warn("Failed to load private community info cards", error);
    }
  }

  private _communityInfoDisclosure(
    card: CommunityInfoCardSchema,
  ): string | null {
    switch (card.commercialDisclosure) {
      case "classes":
        return $localize`:@@community.info_disclosure_classes:Classes and coaching`;
      case "paid-partnership":
        return $localize`:@@community.info_disclosure_paid:Paid promotion`;
      case "shop":
        return $localize`:@@community.info_disclosure_shop:Shop or service`;
      default:
        return null;
    }
  }

  private _communityInfoDisclosureIcon(
    card: CommunityInfoCardSchema,
  ): string | null {
    switch (card.commercialDisclosure) {
      case "classes":
        return "school";
      case "paid-partnership":
        return "paid";
      case "shop":
        return "storefront";
      default:
        return null;
    }
  }

  private _communityInfoCardCta(
    card: CommunityInfoCardSchema,
  ): CommunityInfoCardCtaView | null {
    const cta = card.cta;
    if (!cta) {
      return null;
    }

    const label = this._localizedCommunityCtaLabel(
      communityLocalizedText(cta.label, this._locale),
    );
    if (!label) {
      return null;
    }

    switch (cta.target) {
      case "spot":
        if (!cta.spotId.trim()) {
          return null;
        }
        return {
          label,
          target: "spot",
          path: buildSpotCanonicalPath(cta.spotId),
        };
      case "event":
        if (!cta.eventId.trim()) {
          return null;
        }
        return {
          label,
          target: "event",
          path: `/events/${encodeURIComponent(cta.eventId)}`,
        };
      case "url": {
        const url = this._safeExternalUrl(cta.url);
        return url
          ? {
              label,
              target: "url",
              url,
            }
          : null;
      }
    }
  }

  private _safeExternalUrl(value: string | null | undefined): string | null {
    if (!value) {
      return null;
    }

    try {
      const url = new URL(value);
      if (url.protocol === "http:" || url.protocol === "https:") {
        return url.toString();
      }
      return null;
    } catch {
      return null;
    }
  }

  private _localizedCommunityCtaLabel(label: string): string {
    switch (label.trim().toLowerCase()) {
      case "open link":
        return $localize`:@@community.editor_default_open_link:Open link`;
      case "view spot":
        return $localize`:@@community.editor_default_view_spot:View spot`;
      case "view event":
        return $localize`:@@community.editor_default_view_event:View event`;
      default:
        return label;
    }
  }

  private _communityAnalyticsProperties(): Record<string, unknown> {
    const data = this.communityData();
    return {
      community_key: data?.communityKey ?? null,
      community_slug: data?.preferredSlug ?? null,
      community_name: data?.displayName ?? null,
      community_scope: data?.scope ?? null,
      country_code: data?.country.code ?? null,
    };
  }

  private _getCountryFlag(countryCode: string | null | undefined): string {
    const normalizedCode = String(countryCode ?? "")
      .trim()
      .toUpperCase();
    return normalizedCode ? (countries[normalizedCode]?.emoji ?? "") : "";
  }

  private _spotPreviewPriority(spot: SpotPreviewData): number {
    return getSpotPriority({
      recent_activity_min_30d: spot.recent_activity_min_30d,
      rating: spot.rating,
      access: spot.access,
      isIconic: spot.isIconic,
      isReported: spot.isReported,
      hasMedia: spot.imageSrc.trim().length > 0,
    });
  }
}
