import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  LOCALE_ID,
  OnDestroy,
  OnInit,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { FormControl, ReactiveFormsModule } from "@angular/forms";
import {
  MatAutocomplete,
  MatAutocompleteSelectedEvent,
  MatAutocompleteTrigger,
} from "@angular/material/autocomplete";
import { MatFormField, MatSuffix } from "@angular/material/form-field";
import { MatIconModule } from "@angular/material/icon";
import { MatButtonModule } from "@angular/material/button";
import { BehaviorSubject, from, merge, of, Subscription } from "rxjs";
import { AsyncPipe } from "@angular/common";
import { MatDividerModule } from "@angular/material/divider";
import { MatOptionModule } from "@angular/material/core";
import {
  CommunitySearchPreview,
  EventSearchPreview,
  SearchService,
} from "../../services/search.service";
import {
  countQueryTokens,
  GOOD_PLACE_MATCH_STRENGTH,
  LAST_SECTION_STRENGTH,
  orderSearchSections,
  readTextMatch,
  textMatchStrength,
  type SearchSectionCandidate,
  type SearchSectionKind,
} from "../../services/search-ranking";
import { MatInputModule } from "@angular/material/input";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { LocaleCode } from "../../../db/models/Interfaces";
import { SpotRatingComponent } from "../spot-rating/spot-rating.component";
import {
  SpotTypes,
  SpotTypesIcons,
  SpotTypesNames,
  SpotAccess,
  SpotAccessIcons,
  SpotAccessNames,
  parseSpotType,
  parseSpotAccess,
} from "../../../db/schemas/SpotTypeAndAccess";
import { AmenitiesMap } from "../../../db/schemas/Amenities";
import { getImportantAmenities } from "../../../db/models/Amenities";
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  map,
  scan,
  startWith,
  switchMap,
} from "rxjs/operators";
import { countries } from "../../../scripts/Countries";
import { AutocompleteOverlayRepositionDirective } from "../../directives/autocomplete-overlay-reposition.directive";
import { eventImageDisplaySrc } from "../event-display/event-display.helpers";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import { MapLinkResolverService } from "../../services/map-link-resolver.service";
import type { MapLinkResolution } from "../../services/map-link-resolver.service";
import { MatSnackBar } from "@angular/material/snack-bar";

export interface SearchSelection {
  type: "place" | "spot" | "community" | "event" | "map-link";
  id: string;
  /** The name of a Google place, as shown in the results. */
  placeName?: string;
  community?: CommunitySearchPreview;
  spot?: SearchSpotPreview;
  event?: EventSearchPreview;
  mapLink?: MapLinkResolution;
}

interface SearchSpotHitDocument {
  id: string;
  name?: unknown;
  thumbnail_url?: string;
  rating?: number;
  type?: string;
  access?: string;
  amenities?: AmenitiesMap;
  /** Server-copied localized town names. */
  place_names?: { locality?: Record<string, string> } | null;
  address?: {
    locality?: string;
    country?: {
      code?: string;
    } | null;
  } | null;
}

export interface SearchSpotPreview {
  name?: string;
  slug?: string;
  imageSrc?: string;
  locality?: string;
  rating?: number;
  amenities?: AmenitiesMap;
}

interface SearchSpotHit {
  document: SearchSpotHitDocument;
  preview?: SearchSpotPreview;
}

interface SearchSpotResults {
  hits: SearchSpotHit[];
  found?: number;
}

interface SearchFieldResults {
  query: string;
  isShortQuery: boolean;
  typesenseLoading: boolean;
  communitiesLoaded: boolean;
  communities: CommunitySearchPreview[];
  eventsLoaded: boolean;
  events: EventSearchPreview[];
  placesLoaded: boolean;
  displayedPlaces: google.maps.places.AutocompletePrediction[];
  displayedPlacePlacement: "top" | "bottom";
  previewCommunity: CommunitySearchPreview | null;
  spotsLoaded: boolean;
  spots: SearchSpotResults | null;
  /** Sections in display order: the section with the best match comes first. */
  sectionOrder: SearchSectionKind[];
}


interface NamedSearchResultLike {
  name?: unknown;
}

import { LocalizedPlacePipe } from "../../pipes/localized-place.pipe";
/** A country as Google's English place descriptions end with it. */
function googleCountryName(code: string | undefined): string {
  const country = code?.toUpperCase();
  if (!country || !/^[A-Z]{2}$/u.test(country)) return "";
  if (country === "GB") return "UK";
  return new Intl.DisplayNames("en", { type: "region" }).of(country) ?? "";
}

@Component({
  selector: "app-search-field",
  imports: [
    MatFormField,
    MatInputModule,
    MatIconModule,
    MatButtonModule,
    MatAutocompleteTrigger,
    MatAutocomplete,
    ReactiveFormsModule,
    MatDividerModule,
    MatOptionModule,
    MatSuffix,
    MatProgressSpinnerModule,
    AsyncPipe,
    LocalizedPlacePipe,
    SpotRatingComponent,
    AutocompleteOverlayRepositionDirective,
  ],
  templateUrl: "./search-field.component.html",
  styleUrl: "./search-field.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchFieldComponent implements OnInit, OnDestroy {
  readonly locale = inject(LOCALE_ID);
  private readonly dateTime = inject(DateTimeFormatService);

  appearance = input<"fill" | "outline">("fill");
  contextLabel = input<string | null>(null);

  spotSelected = output<SearchSelection>();
  communityPreviewChange = output<CommunitySearchPreview | null>();
  contextClear = output<void>();

  private _searchService = inject(SearchService);
  private readonly _mapLinkResolver = inject(MapLinkResolverService);
  private readonly _snackbar = inject(MatSnackBar);
  private readonly _autocompleteTrigger = viewChild(MatAutocompleteTrigger);
  private readonly _input =
    viewChild<ElementRef<HTMLInputElement>>("mapSearchInput");
  private _mapLinkRequestId = 0;
  private _spotSearchSubscription?: Subscription;
  private readonly _minSearchQueryLength = 2;
  private _lastPreviewCommunityKey: string | null = null;
  private readonly _locationLikePlaceTypes = new Set([
    "geocode",
    "country",
    "administrative_area_level_1",
    "administrative_area_level_2",
    "administrative_area_level_3",
    "administrative_area_level_4",
    "administrative_area_level_5",
    "locality",
    "postal_town",
    "sublocality",
    "sublocality_level_1",
    "sublocality_level_2",
    "sublocality_level_3",
    "sublocality_level_4",
    "sublocality_level_5",
    "neighborhood",
    "postal_code",
    "route",
    "street_address",
    "intersection",
    "plus_code",
  ]);
  private readonly _nonLocationPlaceTypes = new Set([
    "establishment",
    "point_of_interest",
    "premise",
    "subpremise",
  ]);

  spotSearchControl = new FormControl<string | SearchSelection>("");
  spotAndPlaceSearchResults$ = new BehaviorSubject<SearchFieldResults | null>(
    null
  );

  onlySpots = input(false);
  /** Search communities and Google places only, for example to choose a training area. */
  onlyAreas = input(false);
  /** Map links need the full search. */
  private readonly fullSearch = computed(() => !this.onlySpots() && !this.onlyAreas());
  readonly defaultPlaceholder = $localize`:@@search_field_default_placeholder:Find spots and more`;
  private readonly areaPlaceholder = $localize`:@@search_field_area_placeholder:Search for a town or address`;
  private readonly spotPlaceholder = $localize`:@@search_field_spot_placeholder:Search for a Spot`;
  readonly clearContextLabel = $localize`:@@search_field_clear_context:Clear search filters`;
  readonly openingMapLinkLabel = $localize`:@@searchField.openingMapsLink:Opening Maps link...`;
  protected readonly mapLinkLoading = signal(false);
  readonly placeholderText = computed(
    () => this.contextLabel() ||
      (this.onlyAreas()
        ? this.areaPlaceholder
        : this.onlySpots()
          ? this.spotPlaceholder
          : this.defaultPlaceholder)
  );

  ngOnInit() {
    // Debounce and cancel stale lookups to reduce API usage. Each search
    // (communities, spots, places) is fired independently and merged into
    // a running state — results show up as soon as they arrive instead of
    // waiting for the slowest (Google Places) to finish.
    this._spotSearchSubscription = this.spotSearchControl.valueChanges
      .pipe(
        map((value) => (typeof value === "string" ? value : "")),
        map((value) => value.trim()),
        debounceTime(250),
        distinctUntilChanged(),
        switchMap((query) => {
          if (query.length < this._minSearchQueryLength || (this.fullSearch() && this._mapLinkResolver.isSupportedUrl(query))) {
            return of(this.buildShortQueryResults(query));
          }
          // The search ignores punctuation and symbols, so a query without a
          // letter or digit would match on nothing it shows; say so instead.
          if (!/[\p{L}\p{N}]/u.test(query)) {
            return of({ ...this.buildShortQueryResults(query)!, isShortQuery: false });
          }

          const onlySpots = this.onlySpots();
          const onlyAreas = this.onlyAreas();

          const communities$ = onlySpots
            ? of<{ kind: "communities"; data: CommunitySearchPreview[] }>({
                kind: "communities",
                data: [],
              })
            : from(this._searchService.searchCommunities(query)).pipe(
                map((data) => ({
                  kind: "communities" as const,
                  // An area needs a position to search around.
                  data: onlyAreas
                    ? data.filter(({ boundsCenter }) => !!boundsCenter)
                    : data,
                })),
                catchError(() =>
                  of({ kind: "communities" as const, data: [] })
                )
              );

          const events$ = onlySpots || onlyAreas
            ? of<{ kind: "events"; data: EventSearchPreview[] }>({
                kind: "events",
                data: [],
              })
            : from(this._searchService.searchEvents(query)).pipe(
                map((data) => ({ kind: "events" as const, data })),
                catchError(() => of({ kind: "events" as const, data: [] }))
              );

          const spots$ = onlyAreas
            ? of({ kind: "spots" as const, data: { hits: [], found: 0 } as SearchSpotResults })
            : from(this._searchService.searchSpots(query)).pipe(
                map((data) => ({ kind: "spots" as const, data })),
                catchError(() =>
                  of({
                    kind: "spots" as const,
                    data: { hits: [], found: 0 },
                  })
                )
              );

          const places$ = onlySpots
            ? of<{
                kind: "places";
                data: google.maps.places.AutocompletePrediction[];
              }>({ kind: "places", data: [] })
            : from(
                onlyAreas
                  ? this._searchService.searchAreaPlaces(query)
                  : this._searchService.searchPlaces(query),
              ).pipe(
                map((data) => ({ kind: "places" as const, data })),
                catchError(() => of({ kind: "places" as const, data: [] }))
              );

          type Update =
            | { kind: "communities"; data: CommunitySearchPreview[] }
            | { kind: "events"; data: EventSearchPreview[] }
            | { kind: "spots"; data: SearchSpotResults }
            | {
                kind: "places";
                data: google.maps.places.AutocompletePrediction[];
              };

          interface PartialState {
            query: string;
            communitiesLoaded: boolean;
            communities: CommunitySearchPreview[];
            eventsLoaded: boolean;
            events: EventSearchPreview[];
            spotsLoaded: boolean;
            spots: SearchSpotResults | null;
            placesLoaded: boolean;
            places: google.maps.places.AutocompletePrediction[];
          }

          const initial: PartialState = {
            query,
            communitiesLoaded: onlySpots,
            communities: [],
            eventsLoaded: onlySpots || onlyAreas,
            events: [],
            spotsLoaded: onlyAreas,
            spots: null,
            placesLoaded: onlySpots,
            places: [],
          };

          return merge(communities$, events$, spots$, places$).pipe(
            scan<Update, PartialState>((state, update) => {
              switch (update.kind) {
                case "communities":
                  return {
                    ...state,
                    communitiesLoaded: true,
                    communities: update.data,
                  };
                case "events":
                  return {
                    ...state,
                    eventsLoaded: true,
                    events: update.data,
                  };
                case "spots":
                  return {
                    ...state,
                    spotsLoaded: true,
                    spots: update.data,
                  };
                case "places":
                  return {
                    ...state,
                    placesLoaded: true,
                    places: update.data,
                  };
              }
            }, initial),
            startWith(initial),
            map((state) => this.buildResults(state))
          );
        })
      )
      .subscribe((results) => {
        this.spotAndPlaceSearchResults$.next(results);
        this.emitCommunityPreviewChange(results?.previewCommunity ?? null);
      });
  }

  private buildShortQueryResults(query: string): SearchFieldResults | null {
    if (query.length === 0) {
      return null;
    }

    return {
      query,
      isShortQuery: true,
      typesenseLoading: false,
      communitiesLoaded: true,
      communities: [],
      eventsLoaded: true,
      events: [],
      placesLoaded: true,
      displayedPlaces: [],
      displayedPlacePlacement: "top",
      previewCommunity: null,
      spotsLoaded: true,
      spots: null,
      sectionOrder: [],
    };
  }

  private buildResults(state: {
    query: string;
    communitiesLoaded: boolean;
    communities: CommunitySearchPreview[];
    eventsLoaded: boolean;
    events: EventSearchPreview[];
    spotsLoaded: boolean;
    spots: SearchSpotResults | null;
    placesLoaded: boolean;
    places: google.maps.places.AutocompletePrediction[];
  }): SearchFieldResults {
    const communities = state.communities.slice(0, 3);
    const hasCommunityHits = communities.length > 0;
    const events = state.events.slice(0, 3);

    // Suppress Google Place row if a community matched. While communities
    // are still loading, show places immediately so slow Typesense responses
    // do not make the results pane feel empty.
    const displayedPlaces = this.onlyAreas()
      ? this.placesBesideCommunities(state.places, communities)
      : hasCommunityHits
        ? []
        : state.places.slice(0, 1);
    const displayedPlace = displayedPlaces[0] ?? null;

    const rawSpotHits = state.spots?.hits ?? [];
    const spotResults: SearchSpotResults | null = state.spots
      ? { ...state.spots, hits: rawSpotHits.slice(0, 5) }
      : null;
    const hasSpotHits = (spotResults?.hits?.length ?? 0) > 0;

    const previewCommunity =
      hasCommunityHits && communities[0].boundsCenter
        ? communities[0]
        : null;

    const displayedPlacePlacement =
      displayedPlace &&
      hasSpotHits &&
      !this.isGoodLocationMatch(displayedPlace, state.query)
        ? "bottom"
        : "top";

    // Each collection is already ordered by text relevance, so its first hit
    // is its strongest. Sections are then ordered by that strongest hit.
    const tokenCount = countQueryTokens(state.query);
    const placeStrength = !displayedPlace
      ? null // still loading
      : displayedPlacePlacement === "bottom"
        ? LAST_SECTION_STRENGTH
        : this.isGoodLocationMatch(displayedPlace, state.query)
          ? GOOD_PLACE_MATCH_STRENGTH
          : 50;
    // Only sections that render something (results or a loading row) take part.
    const candidates: SearchSectionCandidate[] = [];
    if (communities.length > 0 || !state.communitiesLoaded) {
      candidates.push({
        kind: "communities",
        strength: state.communitiesLoaded
          ? textMatchStrength(
              communities[0]?.textMatch,
              tokenCount,
              state.query,
              communities[0]?.displayName,
            )
          : null,
      });
    }
    if (events.length > 0 || !state.eventsLoaded) {
      candidates.push({
        kind: "events",
        strength: state.eventsLoaded
          ? textMatchStrength(
              events[0]?.textMatch,
              tokenCount,
              state.query,
              events[0]?.name,
            )
          : null,
      });
    }
    if (displayedPlace || !state.placesLoaded) {
      candidates.push({ kind: "places", strength: placeStrength });
    }
    if (hasSpotHits || !state.spotsLoaded) {
      candidates.push({
        kind: "spots",
        strength: state.spotsLoaded
          ? textMatchStrength(
              readTextMatch(spotResults?.hits?.[0]),
              tokenCount,
              state.query,
              this.getSpotName(
                spotResults?.hits?.[0]?.preview ?? spotResults?.hits?.[0]?.document,
              ),
            )
          : null,
      });
    }
    const sectionOrder = orderSearchSections(candidates);

    return {
      query: state.query,
      isShortQuery: false,
      typesenseLoading:
        !state.communitiesLoaded || !state.eventsLoaded || !state.spotsLoaded,
      communitiesLoaded: state.communitiesLoaded,
      communities,
      eventsLoaded: state.eventsLoaded,
      events,
      placesLoaded: state.placesLoaded,
      displayedPlaces,
      displayedPlacePlacement,
      previewCommunity,
      spotsLoaded: state.spotsLoaded,
      spots: spotResults,
      sectionOrder,
    };
  }

  /**
   * An area can be a quarter or an address of a town that is found as well, so
   * only the town itself is left out. A town of the same name in another country
   * stays.
   */
  private placesBesideCommunities(
    places: google.maps.places.AutocompletePrediction[],
    communities: CommunitySearchPreview[],
  ): google.maps.places.AutocompletePrediction[] {
    const listed = new Set(
      communities.map(({ displayName, countryCode }) =>
        this.normalizeSearchText(`${displayName}, ${googleCountryName(countryCode)}`),
      ),
    );
    return places
      .filter(
        ({ description }) => !listed.has(this.normalizeSearchText(description)),
      )
      .slice(0, 3);
  }

  ngOnDestroy(): void {
    this._mapLinkRequestId += 1;
    this.emitCommunityPreviewChange(null);
    this.spotAndPlaceSearchResults$.complete();
    this._spotSearchSubscription?.unsubscribe();
  }

  optionSelected(event: MatAutocompleteSelectedEvent) {
    this._mapLinkRequestId += 1;
    this.mapLinkLoading.set(false);
    console.log("optionSelected:", event);

    this.emitCommunityPreviewChange(null);
    this.spotSearchControl.setValue("");

    this.spotSelected.emit(event.option.value as SearchSelection);
    this._leaveField();
  }

  /**
   * Closes the on-screen keyboard once something is chosen. The autocomplete
   * focuses its input again right after the selection event, so wait for that.
   * The Spot picker keeps the focus, to add several Spots one after another.
   */
  private _leaveField(): void {
    if (this.onlySpots()) return;
    setTimeout(() => this._input()?.nativeElement.blur());
  }

  handleSearchInput(event?: Event): void {
    this._mapLinkRequestId += 1;
    this.mapLinkLoading.set(false);
    const value = event?.target instanceof HTMLInputElement ? event.target.value : "";
    if (value && this.fullSearch() && this._mapLinkResolver.isSupportedUrl(value)) {
      this.openMapLink(value);
    }
  }

  handlePaste(event: ClipboardEvent): void {
    if (!this.fullSearch()) return;
    const value = event.clipboardData?.getData("text/plain")?.trim() ?? "";
    if (!this._mapLinkResolver.isSupportedUrl(value)) {
      this.mapLinkLoading.set(false);
      return;
    }

    event.preventDefault();
    this.openMapLink(value);
  }

  private openMapLink(value: string): void {
    const requestId = ++this._mapLinkRequestId;
    this.mapLinkLoading.set(true);
    this.spotSearchControl.setValue(value, { emitEvent: false });
    queueMicrotask(() => {
      const trigger = this._autocompleteTrigger();
      if (trigger?.autocomplete) trigger.openPanel();
    });
    void this._mapLinkResolver.resolve(value).then(
      (mapLink) => {
        if (requestId !== this._mapLinkRequestId) return;
        this.finishMapLinkResolution();
        this.spotSelected.emit({
          type: "map-link",
          id: mapLink.provider,
          mapLink,
        });
        this._leaveField();
      },
      () => {
        if (requestId !== this._mapLinkRequestId) return;
        this.finishMapLinkResolution();
        this._snackbar.open(
          $localize`Couldn't open that Maps link. Try pasting a full Google Maps or Apple Maps link.`,
          $localize`Dismiss`,
          { duration: 6_000 },
        );
      },
    );
  }

  private finishMapLinkResolution(): void {
    this.mapLinkLoading.set(false);
    this.spotSearchControl.setValue("", { emitEvent: false });
    this._autocompleteTrigger()?.closePanel();
  }

  hasVisibleResults(results: SearchFieldResults): boolean {
    return (
      results.communities.length > 0 ||
      results.events.length > 0 ||
      (results.spots?.hits?.length ?? 0) > 0 ||
      results.displayedPlaces.length > 0
    );
  }

  isFullyLoaded(results: SearchFieldResults): boolean {
    return (
      results.communitiesLoaded &&
      results.eventsLoaded &&
      results.spotsLoaded &&
      results.placesLoaded
    );
  }

  private emitCommunityPreviewChange(
    community: CommunitySearchPreview | null
  ): void {
    const key = community?.communityKey ?? null;
    if (this._lastPreviewCommunityKey === key) {
      return;
    }

    this._lastPreviewCommunityKey = key;
    this.communityPreviewChange.emit(community);
  }

  private isLocationLikePlace(
    place: google.maps.places.AutocompletePrediction
  ): boolean {
    const placeTypes = (place.types ?? []).map((type) => type.toLowerCase());

    if (placeTypes.length === 0) {
      return false;
    }

    if (placeTypes.some((type) => this._nonLocationPlaceTypes.has(type))) {
      return false;
    }

    return placeTypes.some((type) => this._locationLikePlaceTypes.has(type));
  }

  private isGoodLocationMatch(
    place: google.maps.places.AutocompletePrediction,
    query: string
  ): boolean {
    if (!this.isLocationLikePlace(place)) {
      return false;
    }

    const normalizedQuery = this.normalizeSearchText(query);
    if (normalizedQuery.length < this._minSearchQueryLength) {
      return false;
    }

    const mainText = this.normalizeSearchText(
      place.structured_formatting?.main_text || place.description || ""
    );
    const description = this.normalizeSearchText(place.description || "");

    if (
      mainText === normalizedQuery ||
      description === normalizedQuery ||
      mainText.startsWith(normalizedQuery) ||
      description.startsWith(normalizedQuery)
    ) {
      return true;
    }

    const queryTokens = normalizedQuery
      .split(" ")
      .map((token) => token.trim())
      .filter((token) => token.length > 1);

    return (
      queryTokens.length > 0 &&
      queryTokens.every(
        (token) =>
          mainText.includes(token) || description.includes(token)
      )
    );
  }

  private normalizeSearchText(text: string): string {
    return text
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();
  }

  getSpotName(spot: NamedSearchResultLike | null | undefined): string {
    const rawName = spot?.name;

    if (!rawName) return $localize`Unnamed Spot`;

    // If the name is already a string, return it
    if (typeof rawName === "string") return rawName;

    // If the name is an object keyed by locale codes, try to pick the best one
    if (typeof rawName === "object") {
      const localizedNames = rawName as Record<string, unknown>;
      const nameLocales = Object.keys(localizedNames);
      if (nameLocales.length === 0) return $localize`Unnamed Spot`;

      const localeToShow: LocaleCode = nameLocales.includes(this.locale)
        ? (this.locale as LocaleCode)
        : (nameLocales[0] as LocaleCode);

      const candidate = localizedNames[localeToShow];

      if (typeof candidate === "string") return candidate;
      if (
        candidate &&
        typeof candidate === "object" &&
        "text" in candidate &&
        typeof candidate.text === "string"
      ) {
        return candidate.text;
      }

      // Fallback: try to find any string-ish value in the object
      for (const k of nameLocales) {
        const v = localizedNames[k];
        if (typeof v === "string") return v;
        if (
          v &&
          typeof v === "object" &&
          "text" in v &&
          typeof v.text === "string"
        ) {
          return v.text;
        }
      }
    }

    return $localize`Unnamed Spot`;
  }

  getPositiveSpotRating(hit: SearchSpotHit): number | null {
    const rating = hit.preview?.rating ?? hit.document.rating ?? null;

    if (typeof rating !== "number" || !Number.isFinite(rating) || rating <= 0) {
      return null;
    }

    return rating;
  }

  /**
   * Build a short locality/region/country description for a community result.
   * Example: "London, England, United Kingdom" or "Switzerland".
   */
  getCommunitySubtitle(community: CommunitySearchPreview): string {
    const parts: string[] = [];
    if (community.scope === "locality") {
      if (community.regionName) parts.push(community.regionName);
      if (community.countryName) parts.push(community.countryName);
    } else if (community.scope === "region") {
      if (community.countryName) parts.push(community.countryName);
    }
    return parts.join(", ");
  }

  getCommunityIcon(community: CommunitySearchPreview): string {
    switch (community.scope) {
      case "country":
        return "public";
      case "region":
        return "map";
      case "locality":
        return "location_city";
      default:
        return "groups";
    }
  }

  getCommunityFlag(community: CommunitySearchPreview): string {
    const countryCode = String(community.countryCode ?? "")
      .trim()
      .toUpperCase();
    return countryCode ? (countries[countryCode]?.emoji ?? "") : "";
  }

  /** First non-empty among sponsor logo, event logo, and banner. */
  getEventImage(event: EventSearchPreview): string | undefined {
    return eventImageDisplaySrc(
      event.sponsorLogoSrc || event.logoSrc || event.bannerSrc,
    );
  }

  /**
   * Compact subtitle for an event row: "{locality} · {date}".
   * Uses the start date; falls back to just the locality if dates
   * haven't been indexed yet.
   */
  getEventSubtitle(event: EventSearchPreview): string {
    const parts: string[] = [];
    if (event.localityString) parts.push(event.localityString);
    if (event.startSeconds) {
      const d = new Date(event.startSeconds * 1000);
      // Year-aware: include year for future or far-past events to avoid
      // ambiguous "Jul 12" entries.
      const now = new Date();
      const sameYear = d.getFullYear() === now.getFullYear();
      const formatter = this.dateTime.formatter({
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : { year: "numeric" }),
      });
      parts.push(formatter.format(d));
    }
    return parts.join(" · ");
  }

  /**
   * Maps Google Places types to Material Design icons
   * Returns the appropriate icon name based on place type
   */
  getPlaceIcon(placeTypes: string[] | undefined): string {
    if (!placeTypes || placeTypes.length === 0) {
      return "location_on";
    }

    const type = placeTypes[0].toLowerCase();

    // Map common Google Places types to Material icons
    const typeIconMap: Record<string, string> = {
      // Countries and regions
      country: "public",
      // Administrative areas
      administrative_area_level_1: "map",
      administrative_area_level_2: "location_city",
      administrative_area_level_3: "location_city",
      administrative_area_level_4: "location_city",
      administrative_area_level_5: "location_city",
      // Cities and towns
      locality: "location_city",
      // Streets and postal
      route: "directions",
      street_address: "home",
      postal_code: "mail",
      // Landmarks and attractions
      point_of_interest: "star",
      establishment: "storefront",
      // Default
      default: "location_on",
    };

    return typeIconMap[type] || typeIconMap["default"];
  }

  /**
   * Get the localized name for a spot type
   */
  getSpotTypeIcon(typeString?: string): string {
    if (!typeString) return SpotTypesIcons[SpotTypes.Other];
    const type = parseSpotType(typeString);
    return SpotTypesIcons[type];
  }

  /**
   * Get the localized name for a spot type
   */
  getSpotTypeName(typeString?: string): string {
    if (!typeString) return SpotTypesNames[SpotTypes.Other];
    const type = parseSpotType(typeString);
    return SpotTypesNames[type];
  }

  /**
   * Get the localized name for a spot access type
   */
  getSpotAccessIcon(accessString?: string): string {
    if (!accessString) return SpotAccessIcons[SpotAccess.Other];
    const access = parseSpotAccess(accessString);
    return SpotAccessIcons[access];
  }

  /**
   * Get the localized name for a spot access type
   */
  getSpotAccessName(accessString?: string): string {
    if (!accessString) return SpotAccessNames[SpotAccess.Other];
    const access = parseSpotAccess(accessString);
    return SpotAccessNames[access];
  }
  /**
   * Get important amenities to display using the centralized logic
   * shared with the Spot model's importantAmenitiesArray.
   */
  getSpotImportantAmenities(
    amenities?: AmenitiesMap,
    spotType?: string,
    spotAccess?: string
  ): { name?: string; icon?: string }[] {
    if (!amenities) return [];
    return getImportantAmenities(amenities, spotType, spotAccess);
  }
}
