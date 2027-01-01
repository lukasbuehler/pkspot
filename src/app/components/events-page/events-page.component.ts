import { Event as PkEvent } from '../../../db/models/Event';
import type { EventId } from '../../../db/schemas/EventSchema';
import type { LocaleCode } from '../../../db/models/Interfaces';
import { Timestamp } from 'firebase/firestore';
import { MatExpansionModule } from '@angular/material/expansion';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  linkedSignal,
  LOCALE_ID,
  resource,
  signal,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { ActivatedRoute, ParamMap, Router } from "@angular/router";
import {
  type EventCategory,
  type EventListingTier,
  type EventRegionKey,
  type EventSchema,
} from "../../../db/schemas/EventSchema";
import { AnalyticsService } from "../../services/analytics.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { EventsService } from "../../services/firebase/firestore/events.service";
import {
  type SeriesDocument,
  SeriesService,
} from "../../services/firebase/firestore/series.service";
import {
  type EventDiscoveryFacets,
  type EventDiscoveryItem,
  type EventDiscoverySearchResult,
  type EventSearchPreview,
  SearchService,
} from "../../services/search.service";
import { ResizeObserverDirective } from "../../directives/resize-observer.directive";
import { eventCategoryIcon, eventImageDisplaySrc } from "../event-display/event-display.helpers";
import { EventCardComponent } from "../event-card/event-card.component";
import {
  type FabMenuAction,
  FabMenuComponent,
} from "../fab-menu/fab-menu.component";
import {
  buildEventCalendarMonth,
  EXPANDABLE_CALENDAR_MIN_WIDTH,
  currentMonthKey,
  eventLocalDateKey,
  isDayKey,
  isMonthKey,
  shiftMonthKey,
} from "./event-calendar.model";
import { EventCalendarComponent } from "./event-calendar.component";
import { EventDiscoveryListComponent } from "./event-discovery-list.component";
import {
  EventDiscoveryIssuesDialogComponent,
  type EventDiscoveryIssuesDialogData,
} from "./event-discovery-issues-dialog.component";
import {
  type EventCategoryFilterOption,
  EventDiscoveryToolbarComponent,
  type EventListingTierFilterOption,
  type EventSeriesFilterOption,
  type EventsListPeriod,
} from "./event-discovery-toolbar.component";
import type {
  EventCountryFilterOption,
  EventPlaceChoice,
  EventRegionFilterOption,
} from "./event-place-chip.component";
import type { EventFiltersDialogResult } from "./event-filters-dialog.component";
import {
  eventDateRangeWindow,
  isEventDateRange,
  type EventDateRange,
} from "./event-date-range";
import {
  EventDiscoveryViewToggleComponent,
  type EventsDiscoveryView,
} from "./event-discovery-view-toggle.component";
import { EventNowNextCardComponent } from "../event-now-next-card/event-now-next-card.component";
import {
  DateTimeFormatService,
  type WeekStart,
} from "../../services/date-time-format.service";
import { HomeCountryService } from "../../services/home-country.service";
import { MyEventContextService } from "../../services/my-event-context.service";
import { environment } from "../../../environments/environment.default";
import { memberEventPublishing } from "../../shared/member-event-publishing";
import {
  ContinuousEventCalendarComponent,
  type ContinuousEventCalendarLoader,
} from "./continuous-event-calendar.component";
import { MyEventsPanelComponent } from "../my-events-panel/my-events-panel.component";
import { EventNotificationMigrationService } from "../../services/event-notification-migration.service";
import { NotificationPreferencesService } from "../../services/notification-preferences.service";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import {
  type EventCalendarFilters,
  eventCalendarFilterParams,
  eventCountryCommunityKey,
  eventCountryFlag,
  eventCountryName,
  mergeEventCountryFacets,
  parseEventCountryCodes,
} from "../../shared/event-calendar-filters";
import {
  eventCalendarFeedBaseUrl,
  eventCalendarSubscribeLinks,
} from "../../shared/event-calendar-subscribe";
import { eventCalendarFeedName } from "../../shared/event-calendar-feed-name";
import {
  deriveEventCountryCode,
  eventRegionsForCountry,
} from "../../../db/schemas/EventGeography";
import { isCommunityKey } from "../../../db/schemas/EventCommunities";
import {
  EventCalendarSubscribeDialogComponent,
  type EventCalendarSubscribeDialogData,
} from "../event-calendar-subscribe-dialog/event-calendar-subscribe-dialog.component";

type EventCreateAction = "event" | "community" | "suggest" | "session";

interface EventFabMenuAction extends FabMenuAction {
  id: EventCreateAction;
}

type ScreenshotEventSchema = Omit<
  EventSchema,
  "end" | "location" | "start"
> & {
  id: string;
  end: string;
  start: string;
};

interface ScreenshotEventIndex {
  events: ScreenshotEventSchema[];
  drafts?: ScreenshotEventSchema[];
  seriesById?: Record<string, SeriesDocument>;
}

interface ScreenshotGlobal {
  __PKSPOT_SCREENSHOT_EVENT_INDEX__?: ScreenshotEventIndex;
}

interface DiscoveryRequest {
  view: EventsDiscoveryView;
  query: string;
  areaKeys: string[];
  categories: EventCategory[];
  listingTiers: EventListingTier[];
  regionKeys: EventRegionKey[];
  countryCodes: string[];
  seriesIds: string[];
  period: EventsListPeriod;
  dateRange?: EventDateRange | null;
  month: string;
  /** Decides which days of the neighbouring months the calendar shows. */
  weekStart?: WeekStart;
  limit: number;
  rangeStartSeconds?: number;
  rangeEndSeconds?: number;
}

const WIDE_CALENDAR_MIN_WIDTH = 1120;
const LIST_PAGE_SIZE = 24;

@Component({
  selector: "app-events-page",
  imports: [
    MatExpansionModule,
    MatButtonModule,
    MatIconModule,
    ResizeObserverDirective,
    EventCardComponent,
    EventCalendarComponent,
    EventDiscoveryListComponent,
    EventDiscoveryToolbarComponent,
    EventDiscoveryViewToggleComponent,
    EventNowNextCardComponent,
    MyEventsPanelComponent,
    ContinuousEventCalendarComponent,
    FabMenuComponent,
  ],
  templateUrl: "./events-page.component.html",
  styleUrl: "./events-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventsPageComponent {
  private readonly _search = inject(SearchService);
  private readonly _events = inject(EventsService);
  private readonly _series = inject(SeriesService);
  private readonly _auth = inject(AuthenticationService);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _dialog = inject(MatDialog);
  private readonly _route = inject(ActivatedRoute);
  private readonly _router = inject(Router);
  private readonly _locale = inject(LOCALE_ID);
  private readonly _dateTime = inject(DateTimeFormatService);
  private readonly _notificationMigration = inject(
    EventNotificationMigrationService,
  );
  private readonly _notificationPreferences = inject(
    NotificationPreferencesService,
  );
  private readonly _ageAssurance = inject(AgeAssuranceService);
  private readonly _organizations = inject(OrganizationsService);
  readonly myEventContext = inject(MyEventContextService);
  readonly continuousCalendarEnabled =
    environment.features.continuousEventCalendar;
  private readonly _authState = toSignal(this._auth.authState$, {
    initialValue: this._auth.authState$.value,
  });
  private _hasValidMonthParam = false;
  private _hasValidDayParam = false;
  private _hasPeriodParam = false;
  private _urlCanonicalizationPending = false;
  private _migrationCheckStarted = false;

  readonly isAdmin = computed(() => this._auth.isAdmin());
  readonly isSignedIn = computed(() => !!this._authState()?.uid);
  readonly canAuthorCommunity = computed(
    () => this.isSignedIn() && this._ageAssurance.hasAdultFeatureEligibility(),
  );
  readonly managedFormalOrganizationCount = signal(0);
  readonly canAuthorFormal = computed(
    () =>
      this.isSignedIn() && (this.isAdmin() ||
      (memberEventPublishing() &&
        this.canAuthorCommunity() &&
        this.managedFormalOrganizationCount() > 0)),
  );
  readonly nonLiveGoingEvents = computed(() =>
    this.myEventContext
      .goingEvents()
      .filter((event) => !event.isLive(this.myEventContext.now())),
  );
  readonly showsMyEvents = computed(
    () =>
      this.nonLiveGoingEvents().length > 0 ||
      this.myEventContext.savedEvents().length > 0,
  );
  /** Whether live or own events stand between the page title and all events. */
  readonly showsOwnEvents = computed(
    () => this.showsMyEvents() || this.myEventContext.liveEvents().length > 0,
  );
  readonly upcomingMigrationEventCount = computed(() => {
    const now = this.myEventContext.now().getTime();
    return new Set(
      [
        ...this.myEventContext.goingEvents(),
        ...this.myEventContext.savedEvents(),
      ]
        .filter(
          (event) =>
            event.end.getTime() > now && event.lifecycleStatus !== "cancelled",
        )
        .map((event) => event.id),
    ).size;
  });
  readonly createMenuLabel = $localize`:@@events.create_menu_tooltip:Create event`;
  readonly createActions = computed<EventFabMenuAction[]>(() => {
    // Keep the launcher available after sign-in so the authoring pages can
    // explain and resolve an unavailable adult-assurance state. Publishing is
    // still protected by the server-side authoring checks.
    if (!this.isSignedIn()) return [];
    const actions: EventFabMenuAction[] = [
      ...(environment.features.plannedSessions
        ? [
            {
              id: "session" as const,
              icon: "groups",
              label: $localize`:@@planned.plan:Plan a session`,
            },
          ]
        : []),
      {
        id: "suggest",
        icon: "rate_review",
        label: $localize`:@@events.suggest_event:Suggest an Event`,
      },
    ];
    if (this.canAuthorFormal()) {
      actions.unshift({
        id: "event",
        icon: "calendar_add_on",
        label: $localize`:@@events.create:Create Event`,
      });
    }
    return actions;
  });

  readonly containerWidth = signal(0);
  readonly explicitView = signal<EventsDiscoveryView | null>(null);
  /**
   * Links from before the calendar became the default carry list settings
   * without naming the view; they keep opening the list.
   */
  readonly listLinkOpened = signal(false);
  readonly query = signal("");
  readonly areaKey = signal("");
  readonly selectedCategories = signal<EventCategory[]>([], {
    equal: sameOrderedValues,
  });
  readonly selectedSeriesIds = signal<string[]>([], {
    equal: sameOrderedValues,
  });
  readonly selectedListingTiers = signal<EventListingTier[]>([], {
    equal: sameOrderedValues,
  });
  readonly selectedRegions = signal<EventRegionKey[]>([], {
    equal: sameOrderedValues,
  });
  /** Uppercase ISO country codes from the `country` URL parameter. */
  readonly selectedCountries = signal<string[]>([], {
    equal: sameOrderedValues,
  });
  readonly period = signal<EventsListPeriod>("upcoming");
  readonly dateRange = signal<EventDateRange | null>(null);
  readonly month = signal(currentMonthKey());
  readonly requestedDay = signal("");
  readonly resultLimit = signal(LIST_PAGE_SIZE);

  readonly wideCalendar = computed(
    () => this.containerWidth() >= WIDE_CALENDAR_MIN_WIDTH,
  );
  readonly expandableCalendar = computed(
    () => this.containerWidth() >= EXPANDABLE_CALENDAR_MIN_WIDTH,
  );
  readonly view = computed<EventsDiscoveryView>(
    () =>
      this.explicitView() ?? (this.listLinkOpened() ? "list" : "calendar"),
  );
  readonly calendarRange = computed(() =>
    buildEventCalendarMonth(this.month(), this._dateTime.weekStart(), []),
  );
  readonly selectedDay = computed(() => {
    const requested = this.requestedDay();
    if (this._isSelectableDay(requested)) {
      return requested;
    }
    return defaultDayForMonth(this.month());
  });
  /** The community in the `area` parameter, for its name and merged keys. */
  readonly areaCommunityResource = resource({
    params: () => (isCommunityKey(this.areaKey()) ? [this.areaKey()] : undefined),
    loader: async ({ params, abortSignal }) =>
      (await this._search.getCommunityPreviewsByKeys(params, abortSignal))[0] ?? null,
  });
  private readonly _areaCommunity = computed(() =>
    this.areaCommunityResource.hasValue() ? this.areaCommunityResource.value() : null,
  );
  /** Country communities use the localized country name, like the country chips. */
  readonly areaCommunityName = computed(() => {
    const country = /^country:([a-z]{2})$/u.exec(this.areaKey())?.[1];
    return country
      ? eventCountryName(country, this._locale)
      : (this._areaCommunity()?.displayName ?? "");
  });
  readonly discoveryAreaKeys = computed(() => {
    const key = this.areaKey();
    if (!key) return [];
    // A link from a community page only carries its key; add the communities
    // merged into it, like the picker does, so their events are listed too.
    return [
      ...new Set([
        key,
        ...(this._areaCommunity()?.mergedCommunityKeys ?? []),
      ]),
    ];
  });
  readonly usesContinuousCalendar = computed(
    () => this.view() === "calendar" && this.continuousCalendarEnabled,
  );

  readonly discoveryResource = resource({
    params: (): DiscoveryRequest => ({
      view: this.view(),
      query: this.query(),
      areaKeys: this.discoveryAreaKeys(),
      categories: this.selectedCategories(),
      listingTiers: this.selectedListingTiers(),
      regionKeys: this.selectedRegions(),
      countryCodes: this.selectedCountries(),
      seriesIds: this.selectedSeriesIds(),
      period: this.period(),
      dateRange: this.dateRange(),
      month: this.month(),
      // The list does not depend on it, so it is not loaded again.
      weekStart:
        this.view() === "calendar" ? this._dateTime.weekStart() : undefined,
      limit: this.resultLimit(),
    }),
    loader: async ({ params, abortSignal }) => {
      const screenshot = this._screenshotDiscovery(params);
      if (screenshot) return screenshot;

      const common = {
        query: params.query,
        areaKeys: params.areaKeys,
        categories: params.categories,
        listingTiers: params.listingTiers,
        regionKeys: params.regionKeys,
        countryCodes: params.countryCodes,
        seriesIds: params.seriesIds,
        abortSignal,
      };
      if (params.view === "calendar") {
        const range = buildEventCalendarMonth(
          params.month,
          params.weekStart ?? this._dateTime.weekStart(),
          [],
        );
        return this._search.searchAllEventDiscovery({
          ...common,
          startsBeforeSeconds: range.queryEndSeconds,
          endsAfterSeconds: range.queryStartSeconds,
          sort: "calendar",
        });
      }

      const nowSeconds = Math.floor(Date.now() / 1000);
      return this._search.searchEventDiscovery({
        ...common,
        ...(params.period === "past"
          ? { endsBeforeSeconds: nowSeconds, sort: "past" as const }
          : params.dateRange
            ? { ...eventDateRangeWindow(params.dateRange, new Date()), sort: "upcoming" as const }
            : { endsAfterSeconds: nowSeconds, sort: "upcoming" as const }),
        page: 1,
        perPage: Math.min(params.limit, 250),
      });
    },
  });

  readonly discoveryResult = linkedSignal({
    // Resource.value() throws after a rejected load. Keep derivations readable
    // so the error/retry UI can render, including during SSR.
    source: () => this.discoveryResource.hasValue() ? this.discoveryResource.value() : undefined,
    computation: (result, previous): EventDiscoverySearchResult | null =>
      result ?? previous?.value ?? null,
  });
  readonly continuousCalendarResult =
    signal<EventDiscoverySearchResult | null>(null);
  readonly filterDiscoveryResult = computed(() =>
    this.usesContinuousCalendar()
      ? (this.continuousCalendarResult() ?? this.discoveryResult())
      : this.discoveryResult(),
  );
  readonly events = computed(() => this.discoveryResult()?.items ?? []);
  /** True while the "No matching events" state, with its own reset button, is shown. */
  readonly showsEmptyState = computed(
    () =>
      !this.usesContinuousCalendar() &&
      !!this.discoveryResult() &&
      this.events().length === 0,
  );
  readonly invalidEventsResource = resource({
    params: () => (this.isAdmin() ? true : undefined),
    loader: async ({ abortSignal }) =>
      this._screenshotInvalidEvents() ??
      (await this._search.searchInvalidEventDiscovery({ abortSignal })),
  });
  readonly invalidEvents = computed(
    () => this.invalidEventsResource.hasValue() ? this.invalidEventsResource.value() : [],
  );
  private readonly _homeCountry = inject(HomeCountryService);
  readonly homeCountry = this._homeCountry.countryCode;
  readonly calendar = computed(() =>
    buildEventCalendarMonth(
      this.month(),
      this._dateTime.weekStart(),
      this.events(),
      new Date(),
      this.homeCountry(),
    ),
  );
  // Chip visibility and counts are independent of selections and pagination. The continuous
  // calendar can browse any month, so its pool includes all dates.
  readonly availableFiltersResource = resource({
    params: () => ({
      query: this.query(),
      areaKeys: this.discoveryAreaKeys(),
      period: this.view() === "list" ? this.period() : null,
    }),
    loader: async ({ params, abortSignal }) => {
      const screenshot = this._screenshotDiscovery({
        ...params,
        period: params.period ?? "upcoming",
        view: "list",
        month: "",
        limit: Number.POSITIVE_INFINITY,
        categories: [], listingTiers: [], regionKeys: [], countryCodes: [], seriesIds: [],
      }, params.period === null);
      if (screenshot) return screenshot;

      const nowSeconds = Math.floor(Date.now() / 1000);
      const result = await this._search.searchEventDiscovery({
        query: params.query,
        areaKeys: params.areaKeys,
        ...(params.period === "past" ? { endsBeforeSeconds: nowSeconds }
          : params.period === "upcoming" ? { endsAfterSeconds: nowSeconds } : {}),
        // Typesense facets cover every match, even when only one hit is fetched.
        perPage: 1,
        abortSignal,
      });
      return result;
    },
  });
  private readonly availableFacets = computed(() =>
    this.availableFiltersResource.hasValue()
      ? this.availableFiltersResource.value().facets : this.filterDiscoveryResult()?.facets,
  );
  /**
   * Counts for the location chip: every place, whatever place is chosen now.
   * They cover upcoming events, or past ones in the past list. Undefined when
   * the request above already answers that.
   */
  readonly placeAvailabilityResource = resource({
    params: () => {
      const past = this.view() === "list" && this.period() === "past";
      return this.view() === "list" && this.discoveryAreaKeys().length === 0
        ? undefined
        : { query: this.query(), past };
    },
    loader: async ({ params, abortSignal }) => {
      const screenshot = this._screenshotDiscovery({
        query: params.query,
        period: params.past ? "past" : "upcoming",
        view: "list",
        month: "",
        limit: Number.POSITIVE_INFINITY,
        areaKeys: [], categories: [], listingTiers: [], regionKeys: [], countryCodes: [], seriesIds: [],
      });
      if (screenshot) return screenshot;

      const nowSeconds = Math.floor(Date.now() / 1000);
      return this._search.searchEventDiscovery({
        query: params.query,
        ...(params.past
          ? { endsBeforeSeconds: nowSeconds }
          : { endsAfterSeconds: nowSeconds }),
        perPage: 1,
        abortSignal,
      });
    },
  });
  readonly placeAvailability = computed(() => {
    const resource =
      this.view() === "list" && this.discoveryAreaKeys().length === 0
        ? this.availableFiltersResource
        : this.placeAvailabilityResource;
    return resource.hasValue() ? resource.value() : undefined;
  });
  readonly facetSeriesIds = computed(() => [...new Set([
    ...(this.availableFacets()?.series.filter(facet => facet.count > 0)
      .map(facet => facet.value) ?? []),
    ...this.selectedSeriesIds(),
  ])]);

  private filterIsAvailable(
    facets: EventDiscoveryFacets[keyof EventDiscoveryFacets] | undefined,
    id: string,
    selected: readonly string[],
  ): boolean {
    // Keep an active URL/filter choice removable even if its events disappeared.
    return selected.includes(id) || !!facets?.some(facet => facet.value === id && facet.count > 0);
  }

  readonly seriesResource = resource({
    params: () => {
      const ids = [...new Set([
        ...this.facetSeriesIds(),
        ...this.invalidEvents().flatMap(event => event.seriesIds),
      ])];
      return ids.length > 0 ? ids : undefined;
    },
    loader: async ({ params }) =>
      this._screenshotSeriesById() ?? this._series.getSeriesByIds(params),
  });
  readonly seriesById = computed(
    () => (this.seriesResource.hasValue() ? this.seriesResource.value() : undefined) ?? this._screenshotSeriesById() ?? {},
  );

  readonly categoryFilterOptions = computed<EventCategoryFilterOption[]>(() => {
    const counts = new Map(
      (this.availableFacets()?.categories ?? []).map((facet) => [
        facet.value,
        facet.count,
      ]),
    );
    return EVENT_CATEGORY_FILTERS.filter(category => this.filterIsAvailable(
      this.availableFacets()?.categories, category, this.selectedCategories(),
    )).map((category) => ({
      id: category,
      icon: eventCategoryIcon(category),
      label: categoryLabel(category),
      count: counts.get(category) ?? 0,
    }));
  });

  readonly seriesFilterOptions = computed<EventSeriesFilterOption[]>(() => {
    const counts = new Map(
      (this.availableFacets()?.series ?? []).map((facet) => [
        facet.value,
        facet.count,
      ]),
    );
    return this.facetSeriesIds()
      .map((id) => ({
        id,
        label: this.seriesById()[id]?.name ?? seriesFallbackLabel(id),
        count: counts.get(id) ?? 0,
        logoSrc: eventImageDisplaySrc(this.seriesById()[id]?.logo_src),
        logoBackground:
          this.seriesById()[id]?.logo_background_color ??
          "var(--app-logo-backing)",
      }))
      .sort((left, right) => left.label.localeCompare(right.label));
  });

  readonly listingTierFilterOptions = computed<EventListingTierFilterOption[]>(
    () => {
      const counts = new Map(
        (this.availableFacets()?.listingTiers ?? []).map(
          (facet) => [facet.value, facet.count],
        ),
      );
      const options: EventListingTierFilterOption[] = [
        {
          id: "formal",
          label: $localize`:@@events.listing_tier_event:Events`,
          count: counts.get("formal") ?? 0,
        },
        {
          id: "community",
          label: $localize`:@@events.listing_tier_community:Community events`,
          count: counts.get("community") ?? 0,
        },
      ];
      return options.filter(option => this.filterIsAvailable(
        this.availableFacets()?.listingTiers, option.id, this.selectedListingTiers(),
      ));
    },
  );

  /**
   * Countries with matching events. With a continent selected, only its
   * countries are offered so the two filters cannot exclude each other.
   */
  readonly countryFilterOptions = computed<EventCountryFilterOption[]>(() => {
    const regions = this.selectedRegions();
    const selected = this.selectedCountries();
    const facets = this.availableFacets()?.countries ?? [];
    const counts = new Map(facets.map((facet) => [facet.value, facet.count]));
    const codes = [
      ...facets.map((facet) => facet.value),
      ...selected.filter((code) => !counts.has(code)),
    ].filter((code) =>
      selected.includes(code) ||
      regions.length === 0 ||
      eventRegionsForCountry(code).some((region) => regions.includes(region)),
    );
    return codes.map((code) => ({
      id: code,
      label: eventCountryName(code, this._locale),
      flag: eventCountryFlag(code),
      count: counts.get(code) ?? 0,
    }));
  });

  /** Filters shared with the iCal feed and the calendar embed. */
  readonly calendarFilters = computed<EventCalendarFilters>(() => ({
    communities: isCommunityKey(this.areaKey()) ? [this.areaKey()] : [],
    countries: this.selectedCountries(),
    regions: this.selectedRegions(),
    categories: this.selectedCategories(),
    listingTiers: this.selectedListingTiers(),
    seriesIds: this.selectedSeriesIds(),
  }));

  readonly regionFilterOptions = computed<EventRegionFilterOption[]>(() => {
    const counts = new Map(
      (this.availableFacets()?.regions ?? []).map((facet) => [
        facet.value,
        facet.count,
      ]),
    );
    return EVENT_REGION_FILTERS.filter(region => this.filterIsAvailable(
      this.availableFacets()?.regions, region, this.selectedRegions(),
    )).map((region) => ({
      id: region,
      label: regionLabel(region),
      count: counts.get(region) ?? 0,
    }));
  });

  readonly placeRegionOptions = computed<EventRegionFilterOption[]>(() => {
    const facets = this.placeAvailability()?.facets.regions ?? [];
    return EVENT_REGION_MENU_ORDER.map((region) => ({
      id: region,
      label: regionLabel(region),
      count: facets.find((facet) => facet.value === region)?.count ?? 0,
    }));
  });

  readonly placeCountryOptions = computed<EventCountryFilterOption[]>(() => {
    const facets = this.placeAvailability()?.facets.countries ?? [];
    return [
      ...facets.filter((facet) => facet.count > 0),
      // Keep a chosen country named, even without events.
      ...this.selectedCountries()
        .filter((code) => !facets.some((facet) => facet.value === code && facet.count > 0))
        .map((code) => ({ value: code, count: 0 })),
    ].map(({ value, count }) => ({
      id: value,
      label: eventCountryName(value, this._locale),
      flag: eventCountryFlag(value),
      count,
    }));
  });

  readonly draftsResource = resource({
    params: () => (this.isAdmin() ? true : undefined),
    loader: async () => {
      const fixture = this._screenshotEventIndex();
      if (fixture) return (fixture.drafts ?? []).map(event => new PkEvent(event.id as EventId, {
        ...event,
        start: Timestamp.fromDate(new Date(event.start)),
        end: Timestamp.fromDate(new Date(event.end)),
      }, this._locale as LocaleCode));
      const events = await this._events.getEvents({
        includeUnpublished: true,
        sortByNext: true,
      });
      return events.filter((event) => !event.published);
    },
  });
  readonly drafts = computed(() => this.draftsResource.hasValue() ? this.draftsResource.value() : []);
  readonly loadContinuousCalendarEvents: ContinuousEventCalendarLoader = (
    request,
  ) => {
    const screenshot = this._screenshotDiscovery({
      view: "calendar",
      query: request.query,
      areaKeys: request.areaKeys,
      categories: request.categories,
      listingTiers: request.listingTiers,
      regionKeys: request.regionKeys,
      countryCodes: request.countryCodes,
      seriesIds: request.seriesIds,
      period: this.period(),
      month: this.month(),
      limit: LIST_PAGE_SIZE,
      rangeStartSeconds: request.endsAfterSeconds,
      rangeEndSeconds: request.startsBeforeSeconds,
    });
    if (screenshot) return Promise.resolve(screenshot);

    return this._search.searchAllEventDiscovery({
      query: request.query,
      areaKeys: request.areaKeys,
      categories: request.categories,
      listingTiers: request.listingTiers,
      regionKeys: request.regionKeys,
      countryCodes: request.countryCodes,
      seriesIds: request.seriesIds,
      startsBeforeSeconds: request.startsBeforeSeconds,
      endsAfterSeconds: request.endsAfterSeconds,
      sort: "calendar",
      abortSignal: request.abortSignal,
    });
  };

  constructor() {
    afterNextRender(() => void this._homeCountry.refresh());
    this._route.queryParamMap
      .pipe(takeUntilDestroyed())
      .subscribe((params) => this._readQueryParams(params));

    this._auth.authState$
      .pipe(takeUntilDestroyed())
      .subscribe(() => void this._loadManagedFormalOrganizations());

    effect(() => {
      if (
        this._migrationCheckStarted ||
        !this.isSignedIn() ||
        this.myEventContext.isLoading() ||
        this._notificationPreferences.loading() ||
        this._notificationPreferences.preferences().event_reminders ||
        this._notificationPreferences.hasHandledPrompt(
          "event_notifications_migration",
        )
      ) return;
      const count = this.upcomingMigrationEventCount();
      this._migrationCheckStarted = true;
      void this._notificationMigration.maybePrompt(count);
    });
  }

  private async _loadManagedFormalOrganizations(): Promise<void> {
    if (!this.isSignedIn()) {
      this.managedFormalOrganizationCount.set(0);
      return;
    }
    try {
      const organizations = await this._organizations.getManagerOrganizations();
      this.managedFormalOrganizationCount.set(organizations.length);
    } catch (error) {
      console.warn("Unable to load formal-event organization permissions", error);
      this.managedFormalOrganizationCount.set(0);
    }
  }

  onContainerResize(rect: DOMRectReadOnly): void {
    this.containerWidth.set(Math.round(rect.width));
    this._ensureShareableUrlDefaults();
  }

  onViewChange(view: EventsDiscoveryView): void {
    this.explicitView.set(view);
    this._analytics.trackEvent("events_view_changed", { view });
    void this._updateQueryParams(
      view === "calendar"
        ? { view, month: this.month(), day: this.selectedDay() }
        : { view, when: this.period() },
    );
  }

  onPeriodChange(period: EventsListPeriod): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({ when: period });
  }

  onQueryChange(query: string): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({ q: query || null });
  }

  toggleCategory(category: EventCategory): void {
    const values = this.selectedCategories().includes(category)
      ? this.selectedCategories().filter((item) => item !== category)
      : [...this.selectedCategories(), category];
    void this._updateQueryParams({
      category: serializeList(values),
    });
  }

  toggleSeries(seriesId: string): void {
    const values = this.selectedSeriesIds().includes(seriesId)
      ? this.selectedSeriesIds().filter((item) => item !== seriesId)
      : [...this.selectedSeriesIds(), seriesId];
    void this._updateQueryParams({ series: serializeList(values) });
  }

  toggleListingTier(tier: EventListingTier): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({
      tier: serializeList(toggleValue(this.selectedListingTiers(), tier)),
    });
  }

  /** The location chip picks one place, which replaces any earlier one. */
  choosePlace(place: EventPlaceChoice): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({
      area: null,
      region: place.region ?? null,
      country: place.countryCode?.toLowerCase() ?? null,
    });
  }

  /** Applies the filters dialog's selection in one navigation. */
  applyDialogFilters(result: EventFiltersDialogResult): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({
      region: serializeList(result.regions),
      country: serializeList(result.countryCodes.map((code) => code.toLowerCase())),
      series: serializeList(result.seriesIds),
      tier: serializeList(result.listingTiers),
      dates: result.dateRange,
    });
  }

  clearDateRange(): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({ dates: null });
  }

  clearFilters(): void {
    this.resultLimit.set(LIST_PAGE_SIZE);
    void this._updateQueryParams({
      q: null,
      area: null,
      category: null,
      series: null,
      tier: null,
      region: null,
      country: null,
      dates: null,
    });
  }

  changeMonth(offset: number): void {
    const month = shiftMonthKey(this.month(), offset);
    void this._updateQueryParams({
      month,
      day: defaultDayForMonth(month),
    });
  }

  goToToday(): void {
    const month = currentMonthKey();
    const day = eventLocalDateKey(
      new Date(),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
    void this._updateQueryParams({ month, day });
  }

  selectDay(day: string): void {
    void this._updateQueryParams({ day });
  }

  jumpToCalendarDate(day: string): void {
    void this._updateQueryParams({
      month: day.slice(0, 7),
      day,
    });
  }

  onContinuousCalendarResult(result: EventDiscoverySearchResult): void {
    this.continuousCalendarResult.set(result);
  }

  loadMore(): void {
    this.resultLimit.update((limit) => Math.min(250, limit + LIST_PAGE_SIZE));
  }

  retry(): void {
    this.discoveryResource.reload();
    this.availableFiltersResource.reload();
  }

  async openSubscribeDialog(): Promise<void> {
    const filters = this.calendarFilters();
    // The chip's name, or a lookup when the dialog opens before it loaded.
    const communityNames =
      filters.communities.length === 0
        ? []
        : this.areaCommunityName()
          ? [this.areaCommunityName()]
          : (await this._search
              .getCommunityPreviewsByKeys(filters.communities)
              .catch(() => []))
              .map((community) => community.displayName);
    const summary = [
      ...communityNames,
      ...filters.countries.map((code) => eventCountryName(code, this._locale)),
      ...filters.regions.map(regionLabel),
      ...filters.categories.map(categoryLabel),
      ...filters.seriesIds.map(
        (id) => this.seriesById()[id]?.name ?? seriesFallbackLabel(id),
      ),
    ].join(" · ");
    this._analytics.trackEvent("event_calendar_subscribe_opened", {
      filtered: summary.length > 0,
    });
    const language = this._locale.split("-")[0];
    this._dialog.open<
      EventCalendarSubscribeDialogComponent,
      EventCalendarSubscribeDialogData
    >(EventCalendarSubscribeDialogComponent, {
      data: {
        links: eventCalendarSubscribeLinks(
          eventCalendarFeedBaseUrl(environment.baseUrl || "https://pkspot.app"),
          filters,
          eventCalendarFeedName(filters, language, communityNames),
          language,
        ),
        filterSummary: summary,
        embedQueryParams: {
          embedType: "events",
          ...eventCalendarFilterParams(filters),
        },
      },
      width: "560px",
      maxWidth: "calc(100vw - 32px)",
    });
  }

  openInvalidEventsDialog(): void {
    const invalidEvents = this.invalidEvents();
    if (!this.isAdmin() || invalidEvents.length === 0) return;

    this._dialog.open<
      EventDiscoveryIssuesDialogComponent,
      EventDiscoveryIssuesDialogData
    >(EventDiscoveryIssuesDialogComponent, {
      data: {
        events: invalidEvents,
        seriesById: this.seriesById(),
      },
      width: "860px",
      maxWidth: "calc(100vw - 2rem)",
      maxHeight: "90vh",
      ariaLabel: $localize`Events needing a data update`,
    });
  }

  onCreateAction(action: string): void {
    const routes: Record<EventCreateAction, string[]> = {
      event: ["/events/new"],
      session: ["/events/session/new"],
      community: ["/events/session/new"],
      suggest: ["/events/suggest"],
    };
    if (!(action in routes)) return;
    this._analytics.trackEvent("event_create_clicked", {
      surface: "events_page",
      kind: action,
    });
    void this._router.navigate(routes[action as EventCreateAction]);
  }

  private _readQueryParams(params: ParamMap): void {
    const view = params.get("view");
    const explicitView =
      view === "list" || view === "calendar" ? view : null;
    this.explicitView.set(explicitView);
    this.listLinkOpened.set(
      explicitView === null &&
        (params.has("when") || params.has("dates")) &&
        !params.has("month") &&
        !params.has("day"),
    );
    this.query.set(params.get("q")?.trim() ?? "");
    const area = params.get("area")?.trim() ?? "";
    this.areaKey.set(area);
    this.selectedCategories.set(
      parseList(params, "category").filter(isEventCategory),
    );
    this.selectedSeriesIds.set(parseList(params, "series"));
    this.selectedListingTiers.set(
      parseList(params, "tier").filter(isEventListingTier),
    );
    this.selectedRegions.set(parseList(params, "region").filter(isEventRegionKey));
    this.selectedCountries.set(parseEventCountryCodes(parseList(params, "country")));
    this.period.set(params.get("when") === "past" ? "past" : "upcoming");
    const dates = params.get("dates");
    this.dateRange.set(isEventDateRange(dates) ? dates : null);
    const month = params.get("month") ?? "";
    this._hasValidMonthParam = isMonthKey(month);
    this.month.set(this._hasValidMonthParam ? month : currentMonthKey());
    const requestedDay = params.get("day") ?? "";
    this.requestedDay.set(requestedDay);
    this._hasValidDayParam = this._isSelectableDay(requestedDay);
    this._hasPeriodParam =
      params.get("when") === "upcoming" || params.get("when") === "past";
    this.resultLimit.set(LIST_PAGE_SIZE);
  }

  private _updateQueryParams(
    queryParams: Record<string, string | null>,
    replaceUrl = false,
  ): Promise<boolean> {
    return this._router.navigate([], {
      relativeTo: this._route,
      queryParams,
      queryParamsHandling: "merge",
      replaceUrl,
      // Filters, dates and views change the page in place; without this the
      // router scrolls to the top as after opening a new page.
      scroll: "manual",
    });
  }

  private _isSelectableDay(day: string): boolean {
    // The continuous grid can extend far beyond its original month anchor.
    return isDayKey(day) && (this.usesContinuousCalendar() ||
      this.calendarRange().days.some((candidate) => candidate.key === day));
  }

  private _ensureShareableUrlDefaults(): void {
    if (this._urlCanonicalizationPending) return;

    const queryParams: Record<string, string | null> = {};
    if (this.view() === "calendar") {
      if (!this._hasValidMonthParam) queryParams["month"] = this.month();
      if (!this._hasValidDayParam) queryParams["day"] = this.selectedDay();
    } else if (!this._hasPeriodParam) {
      queryParams["when"] = this.period();
    }
    if (Object.keys(queryParams).length === 0) return;

    this._urlCanonicalizationPending = true;
    void this._updateQueryParams(queryParams, true).finally(() => {
      this._urlCanonicalizationPending = false;
    });
  }

  private _screenshotEventIndex(): ScreenshotEventIndex | null {
    return (
      (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_EVENT_INDEX__ ?? null
    );
  }

  private _screenshotSeriesById(): Record<string, SeriesDocument> | null {
    return this._screenshotEventIndex()?.seriesById ?? null;
  }

  private _screenshotDiscovery(
    request: DiscoveryRequest,
    allDates = false,
  ): EventDiscoverySearchResult | null {
    const fixture = this._screenshotEventIndex();
    if (!fixture) return null;
    const query = request.query.toLocaleLowerCase();
    const monthRange =
      request.view === "calendar"
        ? buildEventCalendarMonth(
            request.month,
            request.weekStart ?? this._dateTime.weekStart(),
            [],
          )
        : null;
    const range =
      monthRange === null
        ? null
        : {
            queryStartSeconds:
              request.rangeStartSeconds ?? monthRange.queryStartSeconds,
            queryEndSeconds:
              request.rangeEndSeconds ?? monthRange.queryEndSeconds,
          };
    const now = Math.floor(Date.now() / 1000);
    const previews = fixture.events.map((event) =>
      screenshotEventPreview(event),
    );
    const invalidItems = previews.filter(
      (event) =>
        !event.id ||
        event.startSeconds === undefined ||
        event.endSeconds === undefined ||
        (event.timing?.mode !== "date_only" && !event.timeZone),
    );
    let items = previews
      .map((event) => discoveryItemFromPreview(event))
      .filter((event): event is EventDiscoveryItem => !!event)
      .filter((event) => {
        if (
          query &&
          ![
            event.name,
            event.venueString,
            event.localityString,
            event.description,
          ]
            .filter(Boolean)
            .some((value) => value!.toLocaleLowerCase().includes(query))
        ) {
          return false;
        }
        if (
          request.areaKeys.length > 0 &&
          !event.communityKeys.some((key) => request.areaKeys.includes(key))
        ) {
          return false;
        }
        if (
          request.categories.length > 0 &&
          !event.eventCategories.some((category) =>
            request.categories.includes(category as EventCategory),
          )
        ) {
          return false;
        }
        if (
          request.seriesIds.length > 0 &&
          !event.seriesIds.some((id) => request.seriesIds.includes(id))
        ) {
          return false;
        }
        if (
          request.listingTiers.length > 0 &&
          !request.listingTiers.includes(event.listingTier)
        ) {
          return false;
        }
        if (
          request.regionKeys.length > 0 &&
          !event.regionKeys.some((region) => request.regionKeys.includes(region))
        ) {
          return false;
        }
        if (
          request.countryCodes.length > 0 &&
          !request.countryCodes.some(
            (code) =>
              event.countryCode?.toUpperCase() === code ||
              event.communityKeys.includes(eventCountryCommunityKey(code)),
          )
        ) {
          return false;
        }
        if (allDates) return true;
        if (range) {
          return (
            event.startSeconds <= range.queryEndSeconds &&
            event.endSeconds >= range.queryStartSeconds
          );
        }
        return request.period === "past"
          ? event.endSeconds < now
          : event.endSeconds >= now;
      })
      .sort((left, right) =>
        request.period === "past"
          ? right.startSeconds - left.startSeconds
          : left.startSeconds - right.startSeconds,
      );
    const found = items.length;
    if (request.view === "list") items = items.slice(0, request.limit);
    return {
      items,
      found,
      page: 1,
      facets: buildFixtureFacets(items),
      invalidItems,
      invalidItemCount: invalidItems.length,
    };
  }

  private _screenshotInvalidEvents(): EventSearchPreview[] | null {
    const fixture = this._screenshotEventIndex();
    if (!fixture) return null;
    return fixture.events
      .map((event) => screenshotEventPreview(event))
      .filter(isInvalidEventPreview);
  }
}

const EVENT_CATEGORY_FILTERS = [
  "competition",
  "jam",
  "camp",
  "workshop",
  "show",
  "awards",
  "social",
  "travel",
] satisfies EventCategory[];

const EVENT_CATEGORY_SET: ReadonlySet<EventCategory> = new Set(
  EVENT_CATEGORY_FILTERS,
);

const EVENT_LISTING_TIER_SET: ReadonlySet<EventListingTier> = new Set([
  "formal",
  "community",
]);
const EVENT_REGION_FILTERS = [
  "africa",
  "asia",
  "europe",
  "north-america",
  "south-america",
  "oceania",
] satisfies EventRegionKey[];
/** Fixed order, so the legend does not move when the counts change. */
const EVENT_REGION_MENU_ORDER = [
  "europe",
  "north-america",
  "south-america",
  "asia",
  "africa",
  "oceania",
] satisfies EventRegionKey[];
const EVENT_REGION_SET: ReadonlySet<EventRegionKey> = new Set(
  EVENT_REGION_FILTERS,
);

function isEventCategory(value: string): value is EventCategory {
  return EVENT_CATEGORY_SET.has(value as EventCategory);
}

function isEventListingTier(value: string): value is EventListingTier {
  return EVENT_LISTING_TIER_SET.has(value as EventListingTier);
}

function isEventRegionKey(value: string): value is EventRegionKey {
  return EVENT_REGION_SET.has(value as EventRegionKey);
}

function categoryLabel(category: EventCategory): string {
  switch (category) {
    case "competition":
      return $localize`:@@event_category.competition:Competition`;
    case "jam":
      return $localize`:@@event_category.jam:Jam`;
    case "camp":
      return $localize`:@@event_category.camp:Camp`;
    case "workshop":
      return $localize`:@@event_category.workshop:Workshop`;
    case "show":
      return $localize`:@@event_category.show:Show`;
    case "awards":
      return $localize`:@@event_category.awards:Awards`;
    case "social":
      return $localize`:@@event_category.social:Social`;
    case "travel":
      return $localize`:@@event_category.travel:Travel`;
    case "other":
      return $localize`:@@event_category.other:Other`;
  }
}

function regionLabel(region: EventRegionKey): string {
  switch (region) {
    case "africa":
      return $localize`:@@event_region.africa:Africa`;
    case "asia":
      return $localize`:@@event_region.asia:Asia`;
    case "europe":
      return $localize`:@@event_region.europe:Europe`;
    case "north-america":
      return $localize`:@@event_region.north_america:North America`;
    case "south-america":
      return $localize`:@@event_region.south_america:South America`;
    case "oceania":
      return $localize`:@@event_region.oceania:Oceania`;
  }
}

function defaultDayForMonth(month: string, now = new Date()): string {
  const today = eventLocalDateKey(
    now,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  return today.startsWith(`${month}-`) ? today : `${month}-01`;
}

function sameOrderedValues<T>(
  left: readonly T[],
  right: readonly T[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function toggleValue<T>(values: readonly T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}


function parseList(params: ParamMap, key: string): string[] {
  return [
    ...new Set(
      params
        .getAll(key)
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
}

function serializeList(values: readonly string[]): string | null {
  return values.length > 0 ? values.join(",") : null;
}

function seriesFallbackLabel(seriesId: string): string {
  return seriesId
    .split("-")
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
}

function screenshotEventPreview(
  event: ScreenshotEventSchema,
): EventSearchPreview {
  const startSeconds = Math.floor(Date.parse(event.start) / 1000);
  const endSeconds = Math.floor(Date.parse(event.end) / 1000);
  const timeZone = validTimeZone(event.time_zone);
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    venueString: event.venue_string,
    localityString: event.locality_string,
    bannerSrc: event.banner_src,
    bannerFit: event.banner_fit,
    bannerAccentColor: event.banner_accent_color,
    logoSrc: event.logo_src,
    logoFit: event.logo_fit,
    logoBackgroundColor: event.logo_background_color,
    sponsorName: event.sponsor?.name,
    sponsorLogoSrc: event.sponsor?.logo_src,
    sponsorLogoFit: event.sponsor?.logo_fit,
    sponsorLogoBackgroundColor: event.sponsor?.logo_background_color,
    isSponsored: event.is_promoted ?? event.is_sponsored ?? false,
    hasOrganization: event.organizer?.type === "organization",
    hasVenueSpot: (event.spot_ids?.length ?? 0) > 0,
    venueSpotCount: event.spot_ids?.length ?? 0,
    startSeconds: Number.isFinite(startSeconds) ? startSeconds : undefined,
    endSeconds: Number.isFinite(endSeconds) ? endSeconds : undefined,
    timing: event.timing,
    activeUntilSeconds: event.active_until_seconds,
    timeZone: timeZone ?? undefined,
    lifecycleStatus: event.lifecycle_status ?? "planned",
    location: event.location_raw
      ? [event.location_raw.lat, event.location_raw.lng]
      : undefined,
    eventLinks: event.event_links ?? [],
    ticketOptions: event.ticket_options ?? [],
    isFree: event.is_free === true,
    spotIds: event.spot_ids ?? [],
    communityKeys: event.community_keys ?? [],
    seriesIds: event.series_ids ?? [],
    eventCategories: event.event_categories ?? [],
    listingTier: event.listing_tier ?? "formal",
    countryCode: event.country_code,
    regionKeys: event.region_keys ?? [],
    communityBroadcast: event.community_broadcast ?? "none",
    rsvpCounts: event.rsvp_counts ?? {
      going: 0,
      interested: 0,
      notgoing: 0,
      total: 0,
    },
    seriesRoles: event.series_roles ?? [],
    qualifiesToKeys: event.qualifies_to_keys ?? [],
    requiredQualifierKeys: event.required_qualifier_keys ?? [],
  };
}

function discoveryItemFromPreview(
  event: EventSearchPreview,
): EventDiscoveryItem | null {
  if (
    !event.id ||
    event.startSeconds === undefined ||
    event.endSeconds === undefined ||
    (event.timing?.mode !== "date_only" && !event.timeZone)
  ) {
    return null;
  }
  return {
    ...event,
    startSeconds: event.startSeconds,
    endSeconds: event.endSeconds,
    timeZone: event.timeZone,
    lifecycleStatus: event.lifecycleStatus ?? "planned",
    rsvpCounts: event.rsvpCounts ?? {
      going: 0,
      interested: 0,
      notgoing: 0,
      total: 0,
    },
  };
}

function validTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format(0);
    return value;
  } catch {
    return null;
  }
}

function isInvalidEventPreview(event: EventSearchPreview): boolean {
  return (
    !event.id ||
    event.startSeconds === undefined ||
    event.endSeconds === undefined ||
    (event.timing?.mode !== "date_only" && !event.timeZone)
  );
}

function buildFixtureFacets(
  items: readonly EventDiscoveryItem[],
): EventDiscoveryFacets {
  const count = (values: string[]): { value: string; count: number }[] => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return [...counts].map(([value, valueCount]) => ({
      value,
      count: valueCount,
    }));
  };
  return {
    categories: count(items.flatMap((event) => event.eventCategories)),
    series: count(items.flatMap((event) => event.seriesIds)),
    communities: count(items.flatMap((event) => event.communityKeys)),
    listingTiers: count(items.map((event) => event.listingTier)),
    regions: count(items.flatMap((event) => event.regionKeys)),
    // Mirrors Functions, which materialize `country_code` from the country key.
    countries: mergeEventCountryFacets(
      [],
      count(items.flatMap((event) => {
        const country = deriveEventCountryCode(event.countryCode, event.communityKeys);
        return country ? [country] : [];
      })),
    ),
  };
}
