import { LOCALE_ID, PLATFORM_ID, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { ActivatedRoute, convertToParamMap, Router } from "@angular/router";
import { BehaviorSubject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import { EventId, EventSchema } from "../../../db/schemas/EventSchema";
import { AnalyticsService } from "../../services/analytics.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { EventsService } from "../../services/firebase/firestore/events.service";
import { SeriesService } from "../../services/firebase/firestore/series.service";
import {
  EventDiscoverySearchResult,
  EventSearchPreview,
  SearchService,
} from "../../services/search.service";
import { EventDiscoveryIssuesDialogComponent } from "./event-discovery-issues-dialog.component";
import { EventsPageComponent } from "./events-page.component";
import { HomeCountryService } from "../../services/home-country.service";
import { MyEventContextService } from "../../services/my-event-context.service";
import { EventNotificationMigrationService } from "../../services/event-notification-migration.service";
import { NotificationPreferencesService } from "../../services/notification-preferences.service";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";

interface ScreenshotGlobal {
  __PKSPOT_SCREENSHOT_EVENT_INDEX__?: unknown;
}

const EMPTY_RESULT: EventDiscoverySearchResult = {
  items: [],
  found: 0,
  page: 1,
  facets: {
    categories: [],
    series: [],
    communities: [],
    listingTiers: [],
    regions: [],
    countries: [],
  },
  invalidItems: [],
  invalidItemCount: 0,
};

const INVALID_EVENT_PREVIEW: EventSearchPreview = {
  id: "missing-zone",
  slug: "missing-zone",
  name: "Event without a time zone",
  venueString: "Test Hall",
  localityString: "Zurich, Switzerland",
  isSponsored: false,
  hasOrganization: false,
  hasVenueSpot: false,
  venueSpotCount: 0,
  startSeconds: Date.parse("2026-08-14T10:00:00.000Z") / 1000,
  endSeconds: Date.parse("2026-08-14T18:00:00.000Z") / 1000,
  lifecycleStatus: "planned",
  eventLinks: [],
  ticketOptions: [],
  spotIds: [],
  communityKeys: ["country:ch"],
  seriesIds: [],
  eventCategories: ["jam"],
  listingTier: "formal",
  regionKeys: [],
  communityBroadcast: "none",
  rsvpCounts: { going: 2, interested: 1, notgoing: 0, total: 3 },
  seriesRoles: [],
  qualifiesToKeys: [],
  requiredQualifierKeys: [],
};

const flushResources = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

const buildEvent = (
  id: string,
  name: string,
  extra: Partial<EventSchema> = {},
): PkEvent =>
  new PkEvent(id as EventId, {
    name,
    slug: id,
    venue_string: "Test Venue",
    locality_string: "Zurich, Switzerland",
    start: "2026-08-14T10:00:00.000Z",
    end: "2026-08-15T10:00:00.000Z",
    time_zone: "Europe/Zurich",
    published: false,
    bounds: {
      north: 47.4,
      south: 47.3,
      east: 8.6,
      west: 8.5,
    },
    ...extra,
  } as unknown as EventSchema);

const buildAuthService = (
  user: { uid: string; data: null } | null = null,
  admin = false,
) => ({
  user: user ?? { data: null },
  authState$: new BehaviorSubject(user),
  isAdmin: signal(admin),
});

interface TestContext {
  component: EventsPageComponent;
  queryParams: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  router: { navigate: ReturnType<typeof vi.fn> };
  dialog: { open: ReturnType<typeof vi.fn> };
  searchService: {
    searchEventDiscovery: ReturnType<typeof vi.fn>;
    searchAllEventDiscovery: ReturnType<typeof vi.fn>;
    searchInvalidEventDiscovery: ReturnType<typeof vi.fn>;
  };
  eventsService: { getEvents: ReturnType<typeof vi.fn> };
  notificationMigration: { maybePrompt: ReturnType<typeof vi.fn> };
}

function createComponent(options?: {
  queryParams?: Record<string, string>;
  admin?: boolean;
  adult?: boolean;
  signedIn?: boolean;
  drafts?: PkEvent[];
  searchResult?: EventDiscoverySearchResult;
  invalidEvents?: EventSearchPreview[];
  goingEvents?: PkEvent[];
  savedEvents?: PkEvent[];
  personalEventsLoading?: boolean;
  platform?: "browser" | "server";
}): TestContext {
  const queryParams = new BehaviorSubject(
    convertToParamMap(options?.queryParams ?? {}),
  );
  const router = { navigate: vi.fn().mockResolvedValue(true) };
  const dialog = { open: vi.fn() };
  const searchService = {
    searchEventDiscovery: vi.fn().mockResolvedValue(
      options?.searchResult ?? EMPTY_RESULT,
    ),
    searchAllEventDiscovery: vi.fn().mockResolvedValue(
      options?.searchResult ?? EMPTY_RESULT,
    ),
    searchInvalidEventDiscovery: vi
      .fn()
      .mockResolvedValue(options?.invalidEvents ?? []),
  };
  const eventsService = {
    getEvents: vi.fn().mockResolvedValue(options?.drafts ?? []),
  };
  const notificationMigration = { maybePrompt: vi.fn().mockResolvedValue(undefined) };

  TestBed.configureTestingModule({
    providers: [
      { provide: SearchService, useValue: searchService },
      { provide: EventsService, useValue: eventsService },
      {
        provide: SeriesService,
        useValue: { getSeriesByIds: vi.fn().mockResolvedValue({}) },
      },
      {
        provide: AuthenticationService,
        useValue: buildAuthService(
          options?.signedIn ? { uid: "signed-in", data: null } : null,
          options?.admin,
        ),
      },
      {
        provide: AgeAssuranceService,
        useValue: {
          hasAdultFeatureEligibility: vi.fn().mockReturnValue(
            options?.adult ?? options?.admin === true,
          ),
        },
      },
      {
        provide: OrganizationsService,
        useValue: { getManagerOrganizations: vi.fn().mockResolvedValue([]) },
      },
      {
        provide: AnalyticsService,
        useValue: { trackEvent: vi.fn() },
      },
      {
        provide: ActivatedRoute,
        useValue: { queryParamMap: queryParams.asObservable() },
      },
      { provide: Router, useValue: router },
      { provide: MatDialog, useValue: dialog },
      { provide: HomeCountryService, useValue: { countryCode: signal(null), refresh: vi.fn() } },
      { provide: LOCALE_ID, useValue: "en-CH" },
      { provide: PLATFORM_ID, useValue: options?.platform ?? "browser" },
      {
        provide: MyEventContextService,
        useValue: {
          liveEvents: signal<PkEvent[]>([]),
          goingEvents: signal<PkEvent[]>(options?.goingEvents ?? []),
          savedEvents: signal<PkEvent[]>(options?.savedEvents ?? []),
          isLoading: signal(options?.personalEventsLoading ?? false),
          now: signal(new Date("2026-08-14T12:00:00.000Z")),
        },
      },
      {
        provide: EventNotificationMigrationService,
        useValue: notificationMigration,
      },
      {
        provide: NotificationPreferencesService,
        useValue: {
          loading: signal(false),
          preferences: signal({ event_reminders: false }),
          hasHandledPrompt: vi.fn(() => false),
        },
      },
    ],
  });

  return {
    component: TestBed.runInInjectionContext(() => new EventsPageComponent()),
    queryParams,
    router,
    dialog,
    searchService,
    eventsService,
    notificationMigration,
  };
}

describe("EventsPageComponent", () => {
  afterEach(() => {
    delete (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_EVENT_INDEX__;
    globalThis.localStorage?.removeItem("eventsDiscoveryView");
  });

  it("keeps error-state derivations readable and recovers after retry", async () => {
    const { component, searchService } = createComponent({
      platform: "server",
      queryParams: { view: "list" },
    });
    const failure = new Error("Typesense request failed with HTTP 403.");
    searchService.searchEventDiscovery.mockRejectedValue(failure);
    await flushResources();

    expect(component.discoveryResource.error()).toBe(failure);
    expect(component.discoveryResource.isLoading()).toBe(false);
    expect(component.events()).toEqual([]);
    expect(() => component.categoryFilterOptions()).not.toThrow();
    expect(() => component.facetSeriesIds()).not.toThrow();

    searchService.searchEventDiscovery.mockResolvedValue(EMPTY_RESULT);
    component.retry();
    await flushResources();
    expect(component.discoveryResource.error()).toBeUndefined();
    expect(component.discoveryResult()).toEqual(EMPTY_RESULT);
  });

  it("offers the event notification migration for future personal events", () => {
    const event = buildEvent("future-event", "Future Event", {
      published: true,
      end: "2026-08-15T10:00:00.000Z",
    });
    const { notificationMigration } = createComponent({
      signedIn: true,
      goingEvents: [event],
    });

    (TestBed as unknown as { flushEffects?: () => void }).flushEffects?.();

    expect(notificationMigration.maybePrompt).toHaveBeenCalledWith(1);
  });

  it("does not offer the migration for signed-out users", () => {
    const event = buildEvent("future-event", "Future Event", {
      published: true,
      end: "2026-08-15T10:00:00.000Z",
    });
    const { notificationMigration } = createComponent({ goingEvents: [event] });

    (TestBed as unknown as { flushEffects?: () => void }).flushEffects?.();

    expect(notificationMigration.maybePrompt).not.toHaveBeenCalled();
  });

  it("moves the view toggle below own events only when there are any", () => {
    expect(createComponent().component.showsOwnEvents()).toBe(false);

    TestBed.resetTestingModule();
    const event = buildEvent("future-event", "Future Event", {
      published: true,
      end: "2026-08-15T10:00:00.000Z",
    });
    const { component } = createComponent({ savedEvents: [event] });
    expect(component.showsMyEvents()).toBe(true);
    expect(component.showsOwnEvents()).toBe(true);
  });

  it("defaults to the calendar at every width, until the list is chosen", () => {
    const { component } = createComponent();

    component.containerWidth.set(1200);
    expect(component.view()).toBe("calendar");

    component.containerWidth.set(700);
    expect(component.view()).toBe("calendar");

    component.onViewChange("list");
    expect(component.view()).toBe("list");
  });

  it("keeps older list links without an explicit view on the list", () => {
    const { component, queryParams } = createComponent({
      queryParams: { when: "past" },
    });
    expect(component.view()).toBe("list");
    expect(component.period()).toBe("past");

    queryParams.next(convertToParamMap({ dates: "this-month" }));
    expect(component.view()).toBe("list");

    queryParams.next(convertToParamMap({ when: "past", month: "2026-08" }));
    expect(component.view()).toBe("calendar");
  });

  it("keeps calendar links without an explicit view backward compatible", () => {
    const { component } = createComponent({
      queryParams: {
        month: "2026-08",
        day: "2026-08-14",
      },
    });

    expect(component.view()).toBe("calendar");
    expect(component.month()).toBe("2026-08");
    expect(component.selectedDay()).toBe("2026-08-14");
  });

  it("honors explicit URL views and restores filters", () => {
    globalThis.localStorage?.setItem("eventsDiscoveryView", "list");
    const { component, queryParams } = createComponent({
      queryParams: {
        view: "calendar",
        month: "2028-02",
        day: "2028-02-29",
        q: "Swiss Jam",
        area: "country:ch",
        category: "jam,competition,unknown",
        series: "parkour-earth,swissjam",
        tier: "formal,community,unknown",
        region: "europe,north-america,unknown",
        when: "past",
      },
    });

    expect(component.view()).toBe("calendar");
    expect(component.month()).toBe("2028-02");
    expect(component.selectedDay()).toBe("2028-02-29");
    expect(component.query()).toBe("Swiss Jam");
    expect(component.areaKey()).toBe("country:ch");
    expect(component.selectedCategories()).toEqual(["jam", "competition"]);
    expect(component.selectedSeriesIds()).toEqual([
      "parkour-earth",
      "swissjam",
    ]);
    expect(component.selectedListingTiers()).toEqual(["formal", "community"]);
    expect(component.selectedRegions()).toEqual(["europe", "north-america"]);
    expect(component.period()).toBe("past");

    queryParams.next(convertToParamMap({ view: "list", when: "upcoming" }));
    expect(component.view()).toBe("list");
    expect(component.query()).toBe("");
    expect(component.selectedCategories()).toEqual([]);
    expect(component.selectedListingTiers()).toEqual([]);
    expect(component.selectedRegions()).toEqual([]);
  });

  it("uses Typesense for public results and never requests public Firestore events", async () => {
    const { component, searchService, eventsService } = createComponent({
      queryParams: {
        view: "list",
        area: "region:zh",
        category: "jam",
        tier: "community",
        region: "europe",
      },
    });
    await flushResources();

    expect(searchService.searchEventDiscovery).toHaveBeenCalledWith(
      expect.objectContaining({
        areaKeys: ["region:zh"],
        categories: ["jam"],
        listingTiers: ["community"],
        regionKeys: ["europe"],
        sort: "upcoming",
        page: 1,
        perPage: 24,
      }),
    );
    expect(searchService.searchAllEventDiscovery).not.toHaveBeenCalled();
    expect(eventsService.getEvents).not.toHaveBeenCalled();
    expect(component.events()).toEqual([]);
  });

  it("queries the buffered month through Typesense for calendar view", async () => {
    const { component, searchService } = createComponent({
      queryParams: { view: "calendar", month: "2026-08" },
    });
    await flushResources();

    const request = searchService.searchAllEventDiscovery.mock.calls[0]?.[0];
    expect(request).toEqual(
      expect.objectContaining({
        sort: "calendar",
        startsBeforeSeconds: expect.any(Number),
        endsAfterSeconds: expect.any(Number),
      }),
    );
    expect(request.startsBeforeSeconds).toBeGreaterThan(
      request.endsAfterSeconds,
    );
    expect(component.calendar().monthKey).toBe("2026-08");
  });

  it("keeps unfiltered counts when the continuous calendar results change", async () => {
    const { component } = createComponent({
      queryParams: { view: "calendar", month: "2026-08" },
      searchResult: {
        ...EMPTY_RESULT,
        facets: {
          categories: [{ value: "jam", count: 1 }, { value: "competition", count: 4 }],
          series: [{ value: "parkour-earth", count: 1 }],
          communities: [],
        },
      },
    });
    await flushResources();

    component.onContinuousCalendarResult({
      ...EMPTY_RESULT,
      facets: {
        categories: [{ value: "competition", count: 4 }],
        series: [{ value: "parkour-earth", count: 3 }],
        communities: [],
      },
    });

    expect(component.categoryFilterOptions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "competition", count: 4 }),
      expect.objectContaining({ id: "jam", count: 1 }),
    ]));
    expect(component.seriesFilterOptions()).toEqual([
      expect.objectContaining({ id: "parkour-earth", count: 1 }),
    ]);
  });

  it("hides unused filters but retains available alternatives with zero filtered results", async () => {
    const available = {
      ...EMPTY_RESULT,
      facets: {
        ...EMPTY_RESULT.facets,
        categories: [{ value: "jam", count: 2 }, { value: "camp", count: 1 }],
        series: [{ value: "series-a", count: 2 }, { value: "series-b", count: 1 }],
        listingTiers: [{ value: "formal", count: 3 }],
        regions: [{ value: "europe", count: 3 }],
      },
    };
    const { component, searchService } = createComponent({
      // A filtered deep link must work without visiting the unfiltered page first.
      queryParams: { view: "calendar", month: "2026-08", category: "jam" },
    });
    searchService.searchEventDiscovery.mockResolvedValue(available);
    await flushResources();
    component.onContinuousCalendarResult(EMPTY_RESULT);

    expect(component.categoryFilterOptions().map(option => [option.id, option.count]))
      .toEqual([["jam", 2], ["camp", 1]]);
    expect(component.seriesFilterOptions().map(option => [option.id, option.count])).toEqual([["series-a", 2], ["series-b", 1]]);
    expect(component.listingTierFilterOptions().map(option => [option.id, option.count])).toEqual([["formal", 3]]);
    expect(component.regionFilterOptions().map(option => [option.id, option.count])).toEqual([["europe", 3]]);
    expect(searchService.searchEventDiscovery).toHaveBeenCalledWith({
      query: "", areaKeys: [], perPage: 1, abortSignal: expect.any(AbortSignal),
    });
    expect(component.selectedCategories()).toEqual(["jam"]);
    const baselineCalls = searchService.searchEventDiscovery.mock.calls.length;
    component.toggleCategory("camp");
    await flushResources();
    expect(component.categoryFilterOptions().map(option => [option.id, option.count])).toEqual([["jam", 2], ["camp", 1]]);
    expect(searchService.searchEventDiscovery).toHaveBeenCalledTimes(baselineCalls);

    // Changing the search scope should drop choices that no longer have events.
    searchService.searchEventDiscovery.mockResolvedValue(EMPTY_RESULT);
    component.selectedCategories.set([]);
    component.query.set("no matching events");
    await flushResources();
    expect(component.categoryFilterOptions()).toEqual([]);
    expect(component.seriesFilterOptions()).toEqual([]);
    expect(component.listingTierFilterOptions()).toEqual([]);
    expect(component.regionFilterOptions()).toEqual([]);
  });

  it("loads list availability for the whole period, not the selected chips or page", async () => {
    const { component, searchService } = createComponent({
      queryParams: { view: "list", when: "past", category: "jam", area: "country:ch", q: "parkour" },
    });
    await flushResources();
    const availability = searchService.searchEventDiscovery.mock.calls
      .map(([request]) => request).find(request => request.perPage === 1);
    expect(availability).toEqual({
      query: "parkour", areaKeys: ["country:ch"], perPage: 1,
      endsBeforeSeconds: expect.any(Number), abortSignal: expect.any(AbortSignal),
    });
    const calls = searchService.searchEventDiscovery.mock.calls.length;
    component.resultLimit.set(48);
    await flushResources();
    expect(searchService.searchEventDiscovery).toHaveBeenCalledTimes(calls + 1);
    const counts = searchService.searchEventDiscovery.mock.calls
      .map(([request]) => request).filter(request => request.perPage === 1);
    expect(counts.filter(request => request.areaKeys)).toHaveLength(1);
    // The location chip counts past events outside the chosen community too.
    expect(counts.filter(request => !request.areaKeys)).toEqual([
      expect.objectContaining({ query: "parkour", endsBeforeSeconds: expect.any(Number) }),
    ]);
  });

  it("filters by country from the URL and offers countries of the selected continent", async () => {
    const { component, searchService, router } = createComponent({
      queryParams: { view: "list", country: "ch,xx", region: "europe" },
    });
    searchService.searchEventDiscovery.mockResolvedValue({
      ...EMPTY_RESULT,
      facets: {
        ...EMPTY_RESULT.facets,
        countries: [
          { value: "CH", count: 10 },
          { value: "AU", count: 3 },
          { value: "DE", count: 2 },
        ],
      },
    });
    await flushResources();

    expect(component.selectedCountries()).toEqual(["CH"]);
    expect(searchService.searchEventDiscovery).toHaveBeenCalledWith(
      expect.objectContaining({ countryCodes: ["CH"], regionKeys: ["europe"] }),
    );
    expect(component.countryFilterOptions().map((option) => [option.id, option.count]))
      .toEqual([["CH", 10], ["DE", 2]]);

    // The location chip offers every country and replaces the earlier places.
    expect(component.placeCountryOptions().map((option) => option.id))
      .toEqual(["CH", "AU", "DE"]);
    component.choosePlace({ countryCode: "DE" });
    expect(router.navigate).toHaveBeenLastCalledWith([], expect.objectContaining({
      queryParams: { area: null, region: null, country: "de" },
    }));
  });

  it("counts upcoming events per region for the location chip, whatever is selected", async () => {
    const { component, searchService } = createComponent({
      queryParams: { view: "calendar", region: "europe", area: "country:ch", q: "jam" },
    });
    searchService.searchEventDiscovery.mockResolvedValue({
      ...EMPTY_RESULT,
      found: 5,
      facets: { ...EMPTY_RESULT.facets, regions: [{ value: "europe", count: 4 }, { value: "asia", count: 1 }] },
    });
    await flushResources();

    expect(searchService.searchEventDiscovery).toHaveBeenCalledWith({
      query: "jam", endsAfterSeconds: expect.any(Number), perPage: 1, abortSignal: expect.any(AbortSignal),
    });
    expect(component.placeAvailability()?.found).toBe(5);
    expect(component.placeRegionOptions().map((option) => [option.id, option.count])).toEqual([
      ["europe", 4], ["north-america", 0], ["south-america", 0], ["asia", 1], ["africa", 0], ["oceania", 0],
    ]);
  });

  it("opens the subscription dialog with a feed URL for the active filters", async () => {
    const { component, dialog } = createComponent({
      queryParams: { view: "list", country: "ch", category: "jam" },
    });
    await flushResources();

    component.openSubscribeDialog();

    const data = dialog.open.mock.calls.at(-1)?.[1]?.data;
    expect(data.links.feedUrl).toBe(
      "https://pkspot.app/calendar/events.ics?country=ch&category=jam",
    );
    expect(data.filterSummary).toContain("Switzerland");
    expect(data.embedQueryParams).toEqual({
      embedType: "events",
      country: "ch",
      category: "jam",
    });
  });

  it("keeps an unavailable selected filter removable", async () => {
    const { component } = createComponent();
    component.selectedCategories.set(["camp"]);
    component.selectedSeriesIds.set(["removed-series"]);
    component.selectedListingTiers.set(["community"]);
    component.selectedRegions.set(["europe"]);
    await flushResources();
    expect(component.categoryFilterOptions().map(option => option.id)).toEqual(["camp"]);
    expect(component.seriesFilterOptions().map(option => option.id)).toEqual(["removed-series"]);
    expect(component.listingTierFilterOptions().map(option => option.id)).toEqual(["community"]);
    expect(component.regionFilterOptions().map(option => option.id)).toEqual(["europe"]);
  });

  it("keeps authorized drafts in a separate Firestore request", async () => {
    const draft = buildEvent("draft-jam", "Draft Jam");
    const { component, eventsService } = createComponent({
      admin: true,
      adult: false,
      signedIn: true,
      drafts: [draft],
    });
    await flushResources();

    expect(eventsService.getEvents).toHaveBeenCalledWith({
      includeUnpublished: true,
      sortByNext: true,
    });
    expect(component.drafts()).toEqual([draft]);
    // "Plan a session" stays hidden while `features.plannedSessions` is off.
    expect(component.createActions().map((action) => action.id)).toEqual([
      "event",
      "suggest",
    ]);
  });

  it("offers members only a suggestion while sessions and member publishing are off", async () => {
    const { component } = createComponent({ signedIn: true });
    await flushResources();

    expect(component.createActions().map((action) => action.id)).toEqual([
      "suggest",
    ]);
  });

  it("routes FAB selections to their matching authoring flows", () => {
    const { component, router } = createComponent({ signedIn: true });

    component.onCreateAction("community");
    component.onCreateAction("suggest");

    expect(router.navigate).toHaveBeenNthCalledWith(1, [
      "/events/session/new",
    ]);
    expect(router.navigate).toHaveBeenNthCalledWith(2, ["/events/suggest"]);
  });

  it("opens invalid event previews for admins only", async () => {
    const secondInvalidEvent: EventSearchPreview = {
      ...INVALID_EVENT_PREVIEW,
      id: "missing-end",
      slug: "missing-end",
      name: "Event without an end time",
      endSeconds: undefined,
    };
    const admin = createComponent({
      admin: true,
      signedIn: true,
      queryParams: {
        view: "calendar",
        month: "2026-08",
        area: "region:zh",
        category: "jam",
      },
      invalidEvents: [INVALID_EVENT_PREVIEW, secondInvalidEvent],
    });
    await flushResources();

    expect(admin.searchService.searchInvalidEventDiscovery).toHaveBeenCalledWith(
      { abortSignal: expect.any(AbortSignal) },
    );
    admin.component.openInvalidEventsDialog();

    expect(admin.dialog.open).toHaveBeenCalledWith(
      EventDiscoveryIssuesDialogComponent,
      expect.objectContaining({
        data: {
          events: [INVALID_EVENT_PREVIEW, secondInvalidEvent],
          seriesById: {},
        },
        maxHeight: "90vh",
      }),
    );

    TestBed.resetTestingModule();
    const visitor = createComponent({
      invalidEvents: [INVALID_EVENT_PREVIEW, secondInvalidEvent],
    });
    await flushResources();

    visitor.component.openInvalidEventsDialog();

    expect(
      visitor.searchService.searchInvalidEventDiscovery,
    ).not.toHaveBeenCalled();
    expect(visitor.dialog.open).not.toHaveBeenCalled();
  });

  it("uses deterministic Typesense-shaped data for screenshots", async () => {
    (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_EVENT_INDEX__ = {
      events: [
        {
          id: "visual-jam",
          name: "Visual Jam",
          slug: "visual-jam",
          venue_string: "Fixture Hall",
          locality_string: "Zurich, Switzerland",
          location_raw: { lat: 47.3769, lng: 8.5417 },
          start: "2026-08-01T10:00:00.000Z",
          end: "2026-08-02T18:00:00.000Z",
          time_zone: "Europe/Zurich",
          event_categories: ["jam"],
          series_ids: ["visual-series"],
        },
      ],
      seriesById: {
        "visual-series": { id: "visual-series", name: "Visual Series" },
      },
    };
    const { component, searchService, eventsService } = createComponent({
      queryParams: { view: "calendar", month: "2026-08" },
    });
    await flushResources();

    expect(component.events().map((event) => event.name)).toEqual([
      "Visual Jam",
    ]);
    expect(component.events()[0]?.timeZone).toBe("Europe/Zurich");
    expect(component.seriesById()["visual-series"]?.name).toBe(
      "Visual Series",
    );
    expect(searchService.searchAllEventDiscovery).not.toHaveBeenCalled();
    expect(eventsService.getEvents).not.toHaveBeenCalled();
  });

  it("applies every filters dialog change in one navigation", () => {
    const { component, router } = createComponent();
    router.navigate.mockClear();

    component.applyDialogFilters({
      regions: ["europe", "asia"],
      countryCodes: ["CH"],
      seriesIds: ["visual-series"],
      listingTiers: [],
      dateRange: null,
    });

    expect(router.navigate).toHaveBeenCalledOnce();
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: {
        region: "europe,asia",
        country: "ch",
        series: "visual-series",
        tier: null,
        dates: null,
      },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });
  });

  it("updates shareable query parameters for navigation and filters", () => {
    const { component, router } = createComponent();

    component.toggleCategory("competition");
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: { category: "competition" },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });

    component.choosePlace({ region: "europe" });
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: { area: null, region: "europe", country: null },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });

    component.changeMonth(1);
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: {
        month: expect.stringMatching(/^\d{4}-\d{2}$/u),
        day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/u),
      },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });

    component.selectDay("2026-08-14");
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: { day: "2026-08-14" },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });

    component.onPeriodChange("upcoming");
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: { when: "upcoming" },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });

    component.onViewChange("calendar");
    expect(router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: {
        view: "calendar",
        month: component.month(),
        day: component.selectedDay(),
      },
      queryParamsHandling: "merge",
      replaceUrl: false,
      scroll: "manual",
    });
  });

  it("adds calendar and list defaults to the URL without creating history entries", () => {
    const calendar = createComponent({
      queryParams: { view: "calendar" },
    });

    calendar.component.onContainerResize({ width: 1200 } as DOMRectReadOnly);

    expect(calendar.router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: {
        month: calendar.component.month(),
        day: calendar.component.selectedDay(),
      },
      queryParamsHandling: "merge",
      replaceUrl: true,
      scroll: "manual",
    });

    TestBed.resetTestingModule();
    const list = createComponent({ queryParams: { view: "list" } });
    list.component.onContainerResize({ width: 700 } as DOMRectReadOnly);

    expect(list.router.navigate).toHaveBeenLastCalledWith([], {
      relativeTo: expect.anything(),
      queryParams: { when: "upcoming" },
      queryParamsHandling: "merge",
      replaceUrl: true,
      scroll: "manual",
    });
  });

  it("restores an earlier calendar month and day from browser history", () => {
    const { component, queryParams } = createComponent({
      queryParams: {
        view: "calendar",
        month: "2026-08",
        day: "2026-08-14",
        category: "jam",
      },
    });

    queryParams.next(
      convertToParamMap({
        view: "calendar",
        month: "2026-07",
        day: "2026-07-05",
      }),
    );

    expect(component.month()).toBe("2026-07");
    expect(component.selectedDay()).toBe("2026-07-05");
    expect(component.selectedCategories()).toEqual([]);
  });

  it("keeps the current calendar visible while filters refresh", async () => {
    const initialResult = { ...EMPTY_RESULT, found: 1 };
    const refreshedResult = { ...EMPTY_RESULT, found: 2 };
    const { component, queryParams, searchService } = createComponent({
      queryParams: {
        view: "calendar",
        month: "2026-08",
        day: "2026-08-14",
        category: "jam",
      },
      searchResult: initialResult,
    });
    await flushResources();

    // Read the lazy linked signal as the rendered calendar would.
    expect(component.discoveryResult()).toBe(initialResult);

    let resolveRefresh!: (result: EventDiscoverySearchResult) => void;
    searchService.searchAllEventDiscovery.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      }),
    );

    queryParams.next(
      convertToParamMap({
        view: "calendar",
        month: "2026-08",
        day: "2026-08-14",
        category: "competition",
      }),
    );
    await flushResources();

    expect(component.discoveryResource.isLoading()).toBe(true);
    expect(component.discoveryResult()).toBe(initialResult);

    resolveRefresh(refreshedResult);
    await flushResources();

    expect(component.discoveryResource.isLoading()).toBe(false);
    expect(component.discoveryResult()).toBe(refreshedResult);
  });

  it("accepts continuous-calendar selections beyond the anchor month", async () => {
    const { component, queryParams, router } = createComponent({
      queryParams: { view: "calendar", month: "2026-08", day: "2026-08-01" },
    });
    await flushResources();
    router.navigate.mockClear();
    queryParams.next(convertToParamMap({
      view: "calendar", month: "2026-08", day: "2026-09-19",
    }));
    await flushResources();

    expect(component.selectedDay()).toBe("2026-09-19");
    expect(component.month()).toBe("2026-08");
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it("does not reload calendar results when only the selected day changes", async () => {
    const { component, queryParams, searchService } = createComponent({
      queryParams: {
        view: "calendar",
        month: "2026-08",
        day: "2026-08-14",
        category: "jam",
        series: "swissjam",
      },
    });
    await flushResources();
    searchService.searchAllEventDiscovery.mockClear();

    queryParams.next(
      convertToParamMap({
        view: "calendar",
        month: "2026-08",
        day: "2026-08-15",
        category: "jam",
        series: "swissjam",
      }),
    );
    await flushResources();

    expect(component.selectedDay()).toBe("2026-08-15");
    expect(searchService.searchAllEventDiscovery).not.toHaveBeenCalled();
  });
});
