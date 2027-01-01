import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
  LOCALE_ID,
  resource,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { ActivatedRoute } from "@angular/router";
import { environment } from "../../../../environments/environment.default";
import { ResizeObserverDirective } from "../../../directives/resize-observer.directive";
import { DateTimeFormatService } from "../../../services/date-time-format.service";
import { SearchService } from "../../../services/search.service";
import { SeriesService } from "../../../services/firebase/firestore/series.service";
import { AnalyticsService } from "../../../services/analytics.service";
import {
  type EventCalendarFilters,
  eventCalendarFilterParams,
  eventCountryName,
  readEventCalendarFilters,
} from "../../../shared/event-calendar-filters";
import { EVENT_REGION_LABELS } from "../../../../db/schemas/EventGeography";
import { eventCalendarFeedName } from "../../../shared/event-calendar-feed-name";
import {
  eventCalendarFeedBaseUrl,
  eventCalendarSubscribeLinks,
} from "../../../shared/event-calendar-subscribe";
import { EventCalendarComponent } from "../../events-page/event-calendar.component";
import {
  buildEventCalendarMonth,
  EXPANDABLE_CALENDAR_MIN_WIDTH,
  eventLocalDateKey,
  eventLocalDateKeys,
  localDateKey,
  shiftMonthKey,
} from "../../events-page/event-calendar.model";
import { EventDiscoveryListComponent } from "../../events-page/event-discovery-list.component";
import type { EventsDiscoveryView } from "../../events-page/event-discovery-view-toggle.component";
import {
  EventCalendarSubscribeDialogComponent,
  type EventCalendarSubscribeDialogData,
} from "../../event-calendar-subscribe-dialog/event-calendar-subscribe-dialog.component";

const PAGE_SIZE = 12;
/** The most results one search request returns. */
const SEARCH_PAGE_LIMIT = 250;
/** Same width as on the Events page, where event names fit into the days. */
const WIDE_CALENDAR_MIN_WIDTH = 1120;

/**
 * Upcoming events for partner websites, such as a national association
 * embedding its country's calendar or a local community embedding its city's.
 * It reads the same filter parameters as the Events page and the iCal feed
 * (`area`, `country`, `region`, `category`, `tier`, `series`), so all three
 * always agree.
 *
 * `view=calendar` shows a month to page through instead of the list. It is not
 * the endless calendar of the Events page: a scroll area inside the frame would
 * hold on to a swipe that should move the website around it.
 */
@Component({
  selector: "app-embedded-events-page",
  imports: [
    MatButtonModule,
    MatIconModule,
    EventCalendarComponent,
    EventDiscoveryListComponent,
    ResizeObserverDirective,
  ],
  templateUrl: "./embedded-events-page.component.html",
  styleUrl: "./embedded-events-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmbeddedEventsPageComponent {
  private readonly _route = inject(ActivatedRoute);
  private readonly _search = inject(SearchService);
  private readonly _series = inject(SeriesService);
  private readonly _dialog = inject(MatDialog);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _locale = inject(LOCALE_ID);
  private readonly _dateTime = inject(DateTimeFormatService);

  private readonly _params = toSignal(this._route.queryParamMap, {
    initialValue: this._route.snapshot.queryParamMap,
  });
  readonly filters = computed(() =>
    readEventCalendarFilters((key) => this._params().getAll(key)),
  );
  readonly showSubscribe = computed(
    () => this._params().get("showSubscribe") !== "false",
  );
  readonly view = computed<EventsDiscoveryView>(() =>
    this._params().get("view") === "calendar" ? "calendar" : "list",
  );
  readonly limit = signal(PAGE_SIZE);
  private readonly _width = signal(0);
  readonly wideCalendar = computed(() => this._width() >= WIDE_CALENDAR_MIN_WIDTH);
  readonly expandableCalendar = computed(
    () => this._width() >= EXPANDABLE_CALENDAR_MIN_WIDTH,
  );

  /** Names of the selected communities and the communities merged into them. */
  readonly communitiesResource = resource({
    params: () => {
      const keys = this.filters().communities;
      return keys.length > 0 ? keys : undefined;
    },
    loader: ({ params, abortSignal }) =>
      this._search.getCommunityPreviewsByKeys(params, abortSignal),
  });
  private readonly _communities = computed(() =>
    this.communitiesResource.hasValue() ? this.communitiesResource.value() : [],
  );
  private readonly _communityKeys = computed(() => {
    const keys = this.filters().communities;
    return keys.length === 0
      ? []
      : [
          ...new Set([
            ...keys,
            ...this._communities().flatMap((community) => community.mergedCommunityKeys ?? []),
          ]),
        ];
  });

  readonly eventsResource = resource({
    params: () => ({
      filters: this.filters(),
      communityKeys: this._communityKeys(),
      limit: this.limit(),
    }),
    loader: async ({ params, abortSignal }) => {
      // Search returns at most SEARCH_PAGE_LIMIT per page, so longer lists
      // load the pages they cover and join them.
      const perPage = Math.min(params.limit, SEARCH_PAGE_LIMIT);
      const pageCount = Math.ceil(params.limit / perPage);
      const endsAfterSeconds = Math.floor(Date.now() / 1000);
      const pages = await Promise.all(
        Array.from({ length: pageCount }, (_, index) =>
          this._search.searchEventDiscovery({
            areaKeys: params.communityKeys,
            countryCodes: params.filters.countries,
            regionKeys: params.filters.regions,
            categories: params.filters.categories,
            listingTiers: params.filters.listingTiers,
            seriesIds: params.filters.seriesIds,
            endsAfterSeconds,
            sort: "upcoming",
            page: index + 1,
            perPage,
            abortSignal,
          }),
        ),
      );
      return {
        ...pages[0],
        items: pages.flatMap((page) => page.items).slice(0, params.limit),
      };
    },
  });
  readonly result = computed(() =>
    this.eventsResource.hasValue() ? this.eventsResource.value() : null,
  );
  readonly events = computed(() => this.result()?.items ?? []);

  /** The day the visitor chose, until the filters change. */
  private readonly _chosenDay = linkedSignal<EventCalendarFilters, string | null>({
    source: this.filters,
    computation: () => null,
  });
  /**
   * The calendar opens on the next event, because a small club often has none
   * in the current month. An event under way opens on its current day, at the
   * venue: that can be another date than here.
   */
  private readonly _openingDay = computed(() => {
    const now = new Date();
    const [next] = this.events();
    if (!next) return localDateKey(now);
    const today = next.timeZone ? eventLocalDateKey(now, next.timeZone) : localDateKey(now);
    const days = eventLocalDateKeys(next);
    return days.find((day) => day >= today) ?? days.at(-1) ?? today;
  });
  readonly selectedDay = computed(() => this._chosenDay() ?? this._openingDay());
  private readonly _month = computed(() => this.selectedDay().slice(0, 7));
  readonly calendarResource = resource({
    // Waits for the upcoming events, which decide the month it opens on.
    params: () =>
      this.view() === "calendar" && this.result()
        ? {
            filters: this.filters(),
            communityKeys: this._communityKeys(),
            month: this._month(),
            weekStart: this._dateTime.weekStart(),
          }
        : undefined,
    loader: async ({ params, abortSignal }) => {
      const range = buildEventCalendarMonth(params.month, params.weekStart, []);
      const { items } = await this._search.searchAllEventDiscovery({
        areaKeys: params.communityKeys,
        countryCodes: params.filters.countries,
        regionKeys: params.filters.regions,
        categories: params.filters.categories,
        listingTiers: params.filters.listingTiers,
        seriesIds: params.filters.seriesIds,
        startsBeforeSeconds: range.queryEndSeconds,
        endsAfterSeconds: range.queryStartSeconds,
        sort: "calendar",
        abortSignal,
      });
      return items;
    },
  });
  /** While a month loads, the upcoming events already show their days. */
  private readonly _calendarEvents = computed(() =>
    this.calendarResource.hasValue() ? this.calendarResource.value() : this.events(),
  );
  readonly calendar = computed(() =>
    buildEventCalendarMonth(this._month(), this._dateTime.weekStart(), this._calendarEvents()),
  );

  readonly seriesResource = resource({
    params: () => {
      const ids = [...new Set([...this.events(), ...this._calendarEvents()].flatMap((event) => event.seriesIds))];
      return ids.length > 0 ? ids : undefined;
    },
    loader: ({ params }) => this._series.getSeriesByIds(params),
  });
  readonly seriesById = computed(() =>
    (this.seriesResource.hasValue() ? this.seriesResource.value() : undefined) ?? {},
  );

  loadMore(): void {
    this.limit.update((limit) => limit + PAGE_SIZE);
  }

  retry(): void {
    if (this.eventsResource.error()) this.eventsResource.reload();
    if (this.calendarResource.error()) this.calendarResource.reload();
  }

  onResize(rect: DOMRectReadOnly): void {
    this._width.set(Math.round(rect.width));
  }

  changeMonth(offset: number): void {
    const month = shiftMonthKey(this._month(), offset);
    const today = localDateKey(new Date());
    this._chosenDay.set(today.startsWith(month) ? today : `${month}-01`);
  }

  selectDay(day: string): void {
    this._chosenDay.set(day);
  }

  goToToday(): void {
    this._chosenDay.set(localDateKey(new Date()));
  }

  openSubscribe(): void {
    const filters = this.filters();
    const language = this._locale.split("-")[0];
    const communityNames = this._communities().map((community) => community.displayName);
    this._analytics.trackEvent("event_calendar_subscribe_opened", {
      filtered: Object.keys(eventCalendarFilterParams(filters)).length > 0,
      surface: "embed",
    });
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
        // Partner sites mostly filter by place; name it so subscribers know what they get.
        filterSummary: [
          ...communityNames,
          ...filters.countries.map((code) => eventCountryName(code, this._locale)),
          ...filters.regions.map((region) => EVENT_REGION_LABELS[region]),
        ].join(" · "),
      },
      width: "560px",
      maxWidth: "calc(100vw - 32px)",
    });
  }
}
