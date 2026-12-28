import { SpotPickerComponent } from "../../spot-picker/spot-picker.component";
import { EntityReferenceAutocompleteComponent, EntityReferenceOption } from "../../entity-reference-autocomplete/entity-reference-autocomplete.component";
import { embedSelectionQuery } from "../../../shared/embed-selection";
import {
  Component,
  computed,
  inject,
  PLATFORM_ID,
  signal,
  afterNextRender,
  ChangeDetectionStrategy,
  effect,
  LOCALE_ID,
  resource,
  untracked,
} from "@angular/core";
import { FormsModule, ReactiveFormsModule } from "@angular/forms";
import { MatButtonModule } from "@angular/material/button";
import { MatCheckboxModule } from "@angular/material/checkbox";
import { MatExpansionModule } from "@angular/material/expansion";
import { EmbeddingTermsComponent } from "../embedding-terms/embedding-terms.component";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { MatSlideToggleChange } from "@angular/material/slide-toggle";
import { CodeBlockComponent } from "../../code-block/code-block.component";
import { DomSanitizer, SafeResourceUrl } from "@angular/platform-browser";
import { APP_BASE_HREF, isPlatformBrowser } from "@angular/common";
import { MatTooltipModule } from "@angular/material/tooltip";
import { MatAutocompleteModule } from "@angular/material/autocomplete";
import { MatInputModule } from "@angular/material/input";
import { LocaleCode } from "../../../../db/models/Interfaces";
import { MatSelectModule } from "@angular/material/select";
import { languageCodes } from "../../../../scripts/Languages";
import { Event as PkEvent } from "../../../../db/models/Event";
import { EventsService } from "../../../services/firebase/firestore/events.service";
import { OrganizationsService } from "../../../services/firebase/firestore/organizations.service";
import { SpotMapComponent } from "../../spot-map/spot-map.component";
import {
  coerceMapEmbedContent,
  formatMapEmbedArea,
  type MapEmbedContent,
  noMapPadding,
  parseMapEmbedArea,
} from "../../../shared/map-embed";
import { debounceTime, Subject } from "rxjs";
import {
  ChipSelectorComponent,
  ChipSelectorOption,
} from "../../chip-selector/chip-selector.component";
import { buildUnembeddedUrlFromHref } from "../../../shared/embedded-url";
import { AnalyticsService } from "../../../services/analytics.service";
import { ActivatedRoute, ParamMap, Router, RouterLink } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  EMPTY_EVENT_CALENDAR_FILTERS,
  EVENT_CALENDAR_MAX_VALUES_PER_FILTER,
  type EventCalendarFilters,
  eventCalendarFilterParams,
  eventCountryFlag,
  eventCountryName,
  readEventCalendarFilters,
} from "../../../shared/event-calendar-filters";
import { EVENT_COUNTRY_CODES } from "../../../../db/schemas/EventGeography";
import {
  EVENT_REGION_KEYS,
  type EventRegionKey,
} from "../../../../db/schemas/EventSchema";
import {
  buildEmbedPageQueryParams,
  clampSafeAreaInset,
  defaultEmbedType as defaultEmbedTypeValue,
  embedTermsComment,
  embedCreditTextForLanguage,
  eventCommunitiesAfterSelection,
  EmbedLanguage,
  EmbedType,
  NO_SAFE_AREA,
  mapEmbedContentParams,
  normalizeEmbedLanguage,
  parseSafeAreaInsets,
  readEmbedPageEventId,
  readEmbedPageLanguage,
  readEmbedPageType,
  SafeAreaInsets,
  SupportedEmbedLanguage,
  supportedEmbedLanguageCodes,
  withSafeAreaQuery,
  withThemeQuery,
} from "./embed-page.helpers";
import { isThemePreference, type ThemePreference } from "../../../shared/theme";

@Component({
  selector: "app-embed-page",
  imports: [
    SpotPickerComponent, EntityReferenceAutocompleteComponent, SpotMapComponent,
    MatSlideToggleModule,
    FormsModule,
    MatButtonModule,
    MatCheckboxModule,
    MatExpansionModule,
    EmbeddingTermsComponent,
    ReactiveFormsModule,
    CodeBlockComponent,
    ChipSelectorComponent,
    MatTooltipModule,
    MatFormFieldModule,
    MatAutocompleteModule,
    MatInputModule,
    MatSelectModule,
    MatSlideToggleModule,
    RouterLink,
  ],
  templateUrl: "./embed-page.component.html",
  styleUrls: ["./embed-page.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: APP_BASE_HREF,
      useFactory: (platformId: Object) => {
        if (isPlatformBrowser(platformId)) {
          return window.location.origin;
        }
        return "/"; // fallback for server-side
      },
      deps: [PLATFORM_ID],
    },
  ],
})
export class EmbedPageComponent {
  sanitizer = inject(DomSanitizer);
  baseHref = inject(APP_BASE_HREF);
  private _platformId = inject(PLATFORM_ID);
  private _eventsService = inject(EventsService);
  private readonly _organizationsService = inject(OrganizationsService);
  private _analytics = inject(AnalyticsService);
  private _locale = inject<LocaleCode>(LOCALE_ID);
  private _route = inject(ActivatedRoute);
  private _router = inject(Router);
  private _queryParamsReady = signal<boolean>(false);

  supportedLanguageCodes = supportedEmbedLanguageCodes;
  languages: Record<string, { name_english: string; name_native?: string }> =
    languageCodes;
  embedLanguage = signal<EmbedLanguage>("auto");
  /** The look of the embed; "system" follows each visitor's device. */
  embedTheme = signal<ThemePreference>("system");

  showSatelliteToggle = signal<boolean>(true);
  showGeolocation = signal<boolean>(false);

  /** All events the user can pick from. Loaded on init. */
  events = signal<PkEvent[]>([]);
  eventsLoading = signal<boolean>(true);

  /** Currently selected event id/slug for the embed. Empty until events load. */
  eventId = signal<string>("");
  showEventHeader = signal<boolean>(false);

  /** Display name for the currently selected event (for the form label). */
  selectedEventName = computed<string>(() => {
    const id = this.eventId();
    const event = this.events().find((e) => (e.slug ?? e.id) === id);
    return event?.name ?? "";
  });

  defaultEmbedType: EmbedType = defaultEmbedTypeValue;
  embedTypes: EmbedType[] = ["spot", "community", "events", "event", "event-map", "map"];
  embedTypeName: Record<EmbedType, string> = {
    spot: $localize`Spots`,
    community: $localize`Community`,
    map: $localize`Map`,
    events: $localize`Event calendar`,
    event: $localize`Event info`,
    "event-map": $localize`Event map`,
  };
  embedTypeOptions: ChipSelectorOption<EmbedType>[] = this.embedTypes.map(
    (embedType) => ({
      value: embedType,
      label: this.embedTypeName[embedType],
    }),
  );
  embedTypeSelectorLabel = "Embed type";

  spotIds = signal<string[]>([]);
  communityId = signal("");
  communitySlug = signal("");
  showSelectionMap = signal(true);
  /** Device insets for embeds shown inside a drawn phone; 0 everywhere by default. */
  safeArea = signal<SafeAreaInsets>(NO_SAFE_AREA);
  readonly safeAreaEdges = [
    { index: 0, label: $localize`:@@embed.safe_area.top:Top` },
    { index: 1, label: $localize`:@@embed.safe_area.right:Right` },
    { index: 2, label: $localize`:@@embed.safe_area.bottom:Bottom` },
    { index: 3, label: $localize`:@@embed.safe_area.left:Left` },
  ] as const;

  tab = signal<EmbedType>(this.defaultEmbedType);

  readonly mapContent = signal<MapEmbedContent>("all");
  readonly mapArea = signal("");
  readonly mapOrganization = signal("");
  readonly mapSettings = computed(() => ({
    content: this.mapContent(),
    community: this.communitySlug(),
    organization: this.mapOrganization(),
    area: this.mapArea(),
  }));
  readonly mapContentOptions: readonly { value: MapEmbedContent; label: string }[] = [
    { value: "all", label: $localize`:@@embed.map.all:All Spots` },
    { value: "community", label: $localize`:@@embed.map.community:The area of a community` },
    { value: "area", label: $localize`:@@embed.map.area:An area you choose` },
    { value: "organization", label: $localize`:@@embed.map.organization:Spots an organization verified` },
  ];
  /** Where the area map opens; read once, so the map does not follow itself. */
  readonly areaMapStart = computed(() =>
    this.mapContent() === "area" ? untracked(() => parseMapEmbedArea(this.mapArea())) : null,
  );
  readonly organizations = resource({
    params: () => (this.tab() === "map" && this.mapContent() === "organization" ? true : undefined),
    loader: async () =>
      (await this._organizationsService.getOrganizations())
        .map(({ id, slug, name }) => ({ value: slug || id, name }))
        .sort((left, right) => left.name.localeCompare(right.name, this._locale)),
  });
  private readonly _areaMoves = new Subject<google.maps.LatLngBounds>();
  /** The person used the area map, so its view replaces the area from the address. */
  private _areaMapUsed = false;
  readonly areaMapPadding = noMapPadding;

  /** Filters for the event calendar embed, shared with the iCal feed. */
  eventFilters = signal<EventCalendarFilters>(EMPTY_EVENT_CALENDAR_FILTERS);
  showSubscribeButton = signal(true);
  readonly eventCommunityKey = computed(() => this.eventFilters().communities[0] ?? "");
  readonly maxEventCountries = EVENT_CALENDAR_MAX_VALUES_PER_FILTER;
  /** The feed and the embed read at most this many countries. */
  readonly eventCountryLimitReached = computed(
    () => this.eventFilters().countries.length >= this.maxEventCountries,
  );
  readonly selectedEventCountries = computed(() => new Set(this.eventFilters().countries));
  readonly countryOptions = EVENT_COUNTRY_CODES.map((code) => ({
    code,
    label: `${eventCountryFlag(code)} ${eventCountryName(code, this._locale)}`,
    name: eventCountryName(code, this._locale),
  })).sort((left, right) => left.name.localeCompare(right.name, this._locale));
  readonly regionOptions = EVENT_REGION_KEYS.map((region) => ({
    value: region,
    label: this._regionLabel(region),
  }));

  effectiveEmbedLanguage = computed<SupportedEmbedLanguage>(() => {
    const language = this.embedLanguage();
    return language === "auto" ? normalizeEmbedLanguage(this._locale) : language;
  });

  embedCreditText = computed(() => {
    if (this.tab() === "event" || this.tab() === "event-map" || this.tab() === "events") return embedCreditTextForLanguage(this.effectiveEmbedLanguage());
    return { iframeTitle: $localize`PK Spot embedded content`, interactiveLabel: this.embedTypeName[this.tab()], dataByLabel: $localize`Data by` };
  });

  /** The embed URL with its look and the device insets, as the iframe and the code load it. */
  unsafeIframeUrl = computed<string>(() =>
    withSafeAreaQuery(withThemeQuery(this._contentUrl(), this.embedTheme()), this.safeArea()),
  );

  private readonly _contentUrl = computed<string>(() => {
    const baseUrl = `${this.baseHref}`;
    const tab = this.tab();
    const language = this.embedLanguage();
    const eventId = this.eventId();

    let url =
      baseUrl + (language === "auto" ? "" : "/" + language) + "/embedded/";

    switch (tab) {
      case "spot":
        if (!this.spotIds().length) return "";
        url += "results?" + embedSelectionQuery(this.spotIds().map(id => ({ kind: "spot", id })), this.showSelectionMap());
        break;
      case "community":
        if (!this.communitySlug()) return "";
        url += "results?" + embedSelectionQuery([{ kind: "community", id: this.communitySlug() }], false);
        break;
      case "events": {
        const params = new URLSearchParams(
          eventCalendarFilterParams(this.eventFilters()),
        );
        if (!this.showSubscribeButton()) params.set("showSubscribe", "false");
        url += "events" + (params.size ? `?${params}` : "");
        break;
      }
      case "map": {
        const content = mapEmbedContentParams(this.mapSettings());
        if (!content) return "";
        // Commas are allowed in a query and keep the copied area readable.
        url += "map?" + new URLSearchParams({ ...content, showSatelliteToggle: String(this.showSatelliteToggle()), showGeolocation: String(this.showGeolocation()) }).toString().replaceAll("%2C", ",");
        break;
      }
      case "event":
        if (!eventId) return "";
        url += "events/";
        url += encodeURIComponent(eventId);
        url += this.showEventHeader()
          ? "?showHeader=true"
          : "?showHeader=false";
        break;
      case "event-map":
        if (!eventId) return "";
        url += "events/";
        url += encodeURIComponent(eventId);
        url += "/map";
        url += this.showEventHeader()
          ? "?showHeader=true"
          : "?showHeader=false";
        break;
    }

    return url;
  });

  safeIframeUrl = computed<SafeResourceUrl>(() => {
    const url = this.unsafeIframeUrl();
    return this.sanitizer.bypassSecurityTrustResourceUrl(url);
  });

  publicContentUrl = computed<string>(() => {
    // The look and the insets only matter inside a frame, so the public link leaves them out.
    const url = this._contentUrl();
    if (!url) return "";
    return buildUnembeddedUrlFromHref(url, { includeEmbedCtaUtm: false });
  });

  /**
   * The code is shown only after the website owner accepted the Embedding
   * Terms (Terms of Service, section 17). Google's Maps Platform terms ask us
   * to bind websites that embed the map to a notice about Google Maps, so this
   * starts unticked on every visit and is never remembered.
   */
  embedTermsAccepted = signal(false);

  iframeCode = computed<string>(() => {
    const url = this.unsafeIframeUrl();
    const publicUrl = this.publicContentUrl();
    if (!url) return "";
    const creditText = this.embedCreditText();
    return `${embedTermsComment(url)}
<div style="width:100%;max-width:100%;height:620px;border-radius:8px;overflow:hidden;">
  <iframe src="${url}" title="${creditText.iframeTitle}" loading="lazy" style="display:block;width:100%;height:calc(100% - 22px);border:0;overflow:hidden;"></iframe>
  <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin:4px 12px 0;font:11px/1.35 system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#6f7378;">
    <span>${creditText.interactiveLabel}</span>
    <span>${creditText.dataByLabel} <a href="${publicUrl}" target="_top" rel="noopener" style="color:inherit;text-decoration:underline;">PK Spot</a></span>
  </div>
</div>`;
  });

  embedAnalyticsProperties = computed<Record<string, unknown>>(() => ({
    embed_type: this.tab(),
    event_id: this.eventId() || null,
    embed_language: this.embedLanguage(),
    embed_theme: this.embedTheme(),
    show_event_header: this.showEventHeader(),
    show_satellite_toggle: this.showSatelliteToggle(),
    show_geolocation: this.showGeolocation(),
    map_content: this.mapContent(),
  }));

  constructor() {
    this._applyEmbedPageQueryParams(this._route.snapshot.queryParamMap);
    this._route.queryParamMap
      .pipe(takeUntilDestroyed())
      .subscribe((paramMap) => this._applyEmbedPageQueryParams(paramMap));

    // The preview reloads with every new area, so wait until the map rests.
    this._areaMoves
      .pipe(debounceTime(600), takeUntilDestroyed())
      .subscribe((bounds) => {
        const area = parseMapEmbedArea(formatMapEmbedArea(bounds.toJSON()));
        if (area) this.mapArea.set(formatMapEmbedArea(area));
      });

    effect(() => {
      if (!isPlatformBrowser(this._platformId) || !this._queryParamsReady()) {
        return;
      }

      const queryParams = buildEmbedPageQueryParams({
        eventId: this.eventId(),
        embedType: this.tab(),
        language: this.embedLanguage(),
        map: this.mapSettings(),
        spotIds: this.spotIds(), communityId: this.communityId(), communitySlug: this.communitySlug(), showMap: this.showSelectionMap(),
        eventFilters: this.eventFilters(),
        showSubscribe: this.showSubscribeButton(),
        safeArea: this.safeArea(),
        theme: this.embedTheme(),
      });

      if (this._queryParamsMatch(queryParams)) {
        return;
      }

      void this._router.navigate([], {
        relativeTo: this._route,
        queryParams,
        replaceUrl: true,
      });
    });

    if (isPlatformBrowser(this._platformId)) {
      afterNextRender(() => {
        void this._loadEvents();
      });
    }
  }

  onSafeAreaInsetChange(index: number, value: unknown): void {
    const next = [...this.safeArea()] as [number, number, number, number];
    next[index] = clampSafeAreaInset(value);
    this.safeArea.set(next);
  }

  onEmbedTypeChange(value: string | null): void {
    if (value === "map" || value === "event" || value === "event-map" || value === "events" || value === "spot" || value === "community") {
      this.tab.set(value);
      this._analytics.trackEvent("embed_option_changed", {
        ...this.embedAnalyticsProperties(),
        option: "embed_type",
        value,
      });
    }
  }

  onMapContentChange(content: MapEmbedContent): void {
    // The area map opens anew, on the area chosen so far.
    this._areaMapUsed = false;
    this.mapContent.set(content);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "map_content",
      value: content,
    });
  }

  onAreaMapUse(): void {
    this._areaMapUsed = true;
  }

  onAreaMapMove(bounds: google.maps.LatLngBounds): void {
    // Opening the map shows a little more than the saved area; that alone must not change it.
    if (this.areaMapStart() && !this._areaMapUsed) return;
    this._areaMoves.next(bounds);
  }

  onEventCommunitySelection(option: EntityReferenceOption | null): void {
    const key = option?.communityPreview?.communityKey ?? option?.id ?? "";
    const current = this.eventFilters().communities;
    const communities = eventCommunitiesAfterSelection(current, key);
    if (communities === current) return;
    this.eventFilters.update((filters) => ({ ...filters, communities: [...communities] }));
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "event_community",
      value: communities.join(","),
    });
  }

  onEventCountriesChange(selection: string[]): void {
    const countries = selection.slice(0, this.maxEventCountries);
    this.eventFilters.update((filters) => ({ ...filters, countries }));
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "event_countries",
      value: countries.join(","),
    });
  }

  onEventRegionsChange(regions: EventRegionKey[]): void {
    this.eventFilters.update((filters) => ({ ...filters, regions }));
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "event_regions",
      value: regions.join(","),
    });
  }

  onShowSubscribeChange(event: MatSlideToggleChange): void {
    this.showSubscribeButton.set(event.checked);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "show_subscribe",
      value: event.checked,
    });
  }

  private _regionLabel(region: EventRegionKey): string {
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

  onCommunitySelection(option: EntityReferenceOption | null): void {
    this.communityId.set(option?.id ?? "");
    this.communitySlug.set(option?.communityPreview?.slug ?? "");
  }

  onEventSelectionChange(value: string): void {
    this.eventId.set(value);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "event",
      value,
    });
  }

  onLanguageChange(value: EmbedLanguage): void {
    this.embedLanguage.set(value);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "language",
      value,
    });
  }

  onThemeChange(value: ThemePreference): void {
    this.embedTheme.set(value);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "theme",
      value,
    });
  }

  onShowEventHeaderChange(event: MatSlideToggleChange): void {
    this.showEventHeader.set(event.checked);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "show_event_header",
      value: event.checked,
    });
  }

  onShowSatelliteToggleChange(event: MatSlideToggleChange): void {
    this.showSatelliteToggle.set(event.checked);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "show_satellite_toggle",
      value: event.checked,
    });
  }

  onShowGeolocationChange(event: MatSlideToggleChange): void {
    this.showGeolocation.set(event.checked);
    this._analytics.trackEvent("embed_option_changed", {
      ...this.embedAnalyticsProperties(),
      option: "show_geolocation",
      value: event.checked,
    });
  }

  trackPublicContentClick(): void {
    this._analytics.trackOutboundLinkClick(
      "embed_page",
      "embedded_credit",
      this.publicContentUrl(),
      "PK Spot",
      this.embedAnalyticsProperties(),
    );
  }

  private async _loadEvents() {
    try {
      const events = await this._eventsService.getEvents({ sortByNext: true });
      this.events.set(events);
      // Default-select the first non-past event, or the first event if all are past.
      const firstUpcoming = events.find((e) => !e.isPast()) ?? events[0];
      if (firstUpcoming && !this.eventId()) {
        this.eventId.set(firstUpcoming.slug ?? firstUpcoming.id);
      }
    } catch (err) {
      console.warn("EmbedPage: failed to load events", err);
    } finally {
      this.eventsLoading.set(false);
    }
  }

  private _applyEmbedPageQueryParams(paramMap: ParamMap): void {
    this.tab.set(readEmbedPageType(paramMap) ?? this.defaultEmbedType);
    this.eventId.set(readEmbedPageEventId(paramMap) ?? "");

    this.spotIds.set((paramMap.get("spotIds") ?? "").split(",").filter(id => /^[\w:.-]{1,160}$/.test(id)).slice(0, 10));
    this.communityId.set(paramMap.get("communityId") ?? "");
    this.communitySlug.set(paramMap.get("communitySlug") ?? "");
    this.showSelectionMap.set(paramMap.get("showMap") !== "false");
    this.mapContent.set(coerceMapEmbedContent(paramMap.get("mapContent")));
    const area = parseMapEmbedArea(paramMap.get("area"));
    if (area) this.mapArea.set(formatMapEmbedArea(area));
    this.mapOrganization.set(paramMap.get("organization") ?? "");
    this.eventFilters.set(readEventCalendarFilters((key) => paramMap.getAll(key)));
    this.showSubscribeButton.set(paramMap.get("showSubscribe") !== "false");
    this.safeArea.set(parseSafeAreaInsets(paramMap.get("safeArea")));
    const language = readEmbedPageLanguage(paramMap);
    this.embedLanguage.set(language ?? "auto");
    const theme = paramMap.get("theme");
    this.embedTheme.set(isThemePreference(theme) ? theme : "system");

    this._queryParamsReady.set(true);
  }

  private _queryParamsMatch(
    queryParams: Record<string, string | null>,
  ): boolean {
    const current = this._route.snapshot.queryParamMap;
    const expectedKeys = new Set(
      Object.entries(queryParams)
        .filter(([, value]) => value !== null)
        .map(([key]) => key),
    );

    if (current.keys.some((key) => !expectedKeys.has(key))) {
      return false;
    }

    return Object.entries(queryParams).every(([key, value]) => {
      return (current.get(key) ?? null) === value;
    });
  }
}
