import { normalizeRecentActivityMin30d } from "../../db/schemas/CheckInActivitySchema";
import { communityPreviewNames } from "../../scripts/CommunityPlaceNames";
import { isPlatformServer } from "@angular/common";
import { Injectable, LOCALE_ID, PLATFORM_ID, inject } from "@angular/core";
import type { PlaceLabelNames } from "../../scripts/LocalizedPlaceLabels";
import { TypesenseSearchClient } from "./typesense-search-client";
import { environment } from "../../environments/environment.default";
import { MapsApiService } from "./maps-api.service";
import { AmenitiesMap } from "../../db/schemas/Amenities";
import { SpotAccess, SpotTypes } from "../../db/schemas/SpotTypeAndAccess";
import { SpotPreviewData } from "../../db/schemas/SpotPreviewData";
import { GeoPoint } from "firebase/firestore";
import {
  getDisplayCountryName,
  getDisplayLocalityString,
} from "../../scripts/AddressHelpers";
import {
  SpotFilterMode,
  SPOT_FILTER_CONFIGS,
} from "../components/spot-map/spot-filter-config";
import { Event as PkEvent } from "../../db/models/Event";
import { AssetUrlService } from "./asset-url.service";
import {
  deriveEventOrganizerSearchFields,
  isEventOrganizerKind,
  type EventOrganizerKind,
  type EventOrganizerSearchFields,
} from "../../db/schemas/EventOrganizerSearchFields";
import {
  eventOrganizerPreviewFields,
  type EventOrganizerPreviewFields,
} from "../components/events-page/event-search-preview-from-event";
import type {
  BorderSource,
  CommunityBorderSchema,
} from "../../db/schemas/CommunityPageSchema";
import type { EventRSVPCountsSchema } from "../../db/schemas/EventRSVPSchema";
import type {
  EventCategory,
  EventCommunityBroadcastMode,
  EventKind,
  EventListingTier,
  EventRegionKey,
  EventLinkKind,
  EventLinkSchema,
  EventLifecycleStatus,
  EventTicketAvailability,
  EventTicketBadge,
  EventTicketOptionSchema,
  EventTimingSchema,
  EventSchema as PkEventSchema,
} from "../../db/schemas/EventSchema";
import type { UserReferenceSchema } from "../../db/schemas/UserSchema";
import { getSpotPriority } from "../../db/schemas/SpotPriority";
import {
  eventCountryCommunityKey,
  eventCountryTypesenseFilter,
  mergeEventCountryFacets,
  parseEventCountryCodes,
} from "../shared/event-calendar-filters";
import {
  compareEventsByTiming,
  readTextMatch,
  reorderWithinTiers,
  textMatchTier,
  type SearchTextMatch,
} from "./search-ranking";

/** How many Spots the map loads as presence dots per viewport. */
export const MAP_SPOT_PRESENCE_LIMIT = 1000;
/** Keeps the address of the request short enough. */
const COMMUNITY_BORDERS_PER_REQUEST = 50;

/** Google's own group of towns, quarters, postal codes, regions and countries. */
const REGION_PLACE_TYPES: readonly string[] = ["(regions)"];
/** A new request may name at most five types, and no group beside them. */
const ADDRESS_PLACE_TYPES: readonly string[] = [
  "street_address",
  "premise",
  "route",
  "neighborhood",
  "locality",
];
/** Server renders give up on Typesense after this long. */
export const SSR_TYPESENSE_TIMEOUT_MS = 3000;


export function getMapSpotSearchLimit(viewportZoom: number | undefined): number {
  if (typeof viewportZoom !== "number" || !Number.isFinite(viewportZoom)) {
    return 10;
  }

  if (viewportZoom < 6) return 160;
  if (viewportZoom < 10) return 120;
  if (viewportZoom < 12) return 160;
  if (viewportZoom < 14) return 200;
  return 250;
}

/**
 * The indexed tile level (even, z2–z16) that groups presence points into
 * squares of 16 or 32 screen pixels at this map zoom, or undefined from map
 * zoom 14, where a z16 tile is 64 px or more and Spots are sparse enough to
 * load ungrouped.
 */
export function getSpotPresenceGroupTileZoom(
  mapZoom: number | undefined,
): number | undefined {
  if (typeof mapZoom !== "number" || !Number.isFinite(mapZoom)) return undefined;
  const zoom = Math.max(0, Math.floor(mapZoom));
  if (zoom >= 14) return undefined;
  return Math.max(2, (zoom + 4) & ~1);
}

@Injectable({
  providedIn: "root",
})
export class SearchService {
  constructor(private _mapsService: MapsApiService) {}

  private readonly _assetUrls = inject(AssetUrlService);
  private readonly _locale = inject(LOCALE_ID);

  // Map lists only render previews. Omit descriptions, links and other detail
  // fields so a background community list does not compete with map tiles.
  private readonly communityPreviewFields = [
    "id", "communityKey", "displayName", "preferredSlug", "canonicalPath",
    "scope", "geography", "counts.totalSpots", "image.url",
    "merged_community_keys", "bounds_center", "bounds_radius_m",
    "border.box", "border.query", "place_localization.names",
    "place_localization.region.names", "place_name_overrides",
  ].join(",");

  readonly TYPESENSE_COLLECTION_SPOTS = "spots_v2";
  readonly TYPESENSE_COLLECTION_COMMUNITIES = "communities_v1";
  readonly TYPESENSE_COLLECTION_EVENTS = "events_v1";
  readonly TYPESENSE_COLLECTION_USERS = "users_v1";
  readonly SPOT_SORT_BY_RATING = "rating:desc";
  /** Text relevance first; rating only separates equally relevant Spots. */
  readonly SPOT_SORT_BY_RELEVANCE_AND_RATING = "_text_match:desc,rating:desc";
  readonly COMMUNITY_SORT_BY_RELEVANCE_AND_SIZE =
    "_text_match:desc,counts.totalSpots:desc";
  /** Text relevance first; newest start only separates equally relevant Events. */
  readonly EVENT_SORT_BY_RELEVANCE_AND_START =
    "_text_match:desc,start_seconds:desc";
  /**
   * Every query word has to match somewhere in a result (words may match in
   * different fields). Typesense's default drops words until something
   * matches, which is what put loosely related results into the dropdown.
   */
  private readonly STRICT_TOKEN_MATCHING = 0;
  /**
   * Community and Event names are short, and a single typo in a four-letter
   * word ("Bern") matched unrelated descriptions. Typos start at five letters
   * and two typos at eight; Spot search keeps Typesense's defaults.
   */
  private readonly NAME_TYPO_TOLERANCE = {
    min_len_1typo: 5,
    min_len_2typo: 8,
  };
  private readonly MAP_GROUP_LIMIT = 2;
  private readonly SPOT_GROUP_LIMIT = 5;
  private readonly SPOT_OVERVIEW_GROUP_LIMIT = 1;

  private readonly client = new TypesenseSearchClient({
    nodes: [
      {
        host: environment.keys.typesense.host,
        port: 443,
        protocol: "https",
      },
    ],
    apiKey: environment.keys.typesense.apiKey,
    // A slow Typesense must not hold SSR renders (and Cloud Run slots) open;
    // pages render without search data and the browser loads it after hydration.
    requestTimeoutMs: isPlatformServer(inject(PLATFORM_ID))
      ? SSR_TYPESENSE_TIMEOUT_MS
      : undefined,
  });

  spotSearchParameters = {
    // Localized town names come last, so a Spot's own name always ranks first.
    query_by: "name_search,description_search,address.formatted,localized_search_names",
    query_by_weights: "10,2,4,6",
    sort_by: this.SPOT_SORT_BY_RELEVANCE_AND_RATING,
    drop_tokens_threshold: this.STRICT_TOKEN_MATCHING,
    per_page: 5,
    page: 1,
  };

  communitySearchParameters = {
    query_by:
      "displayName,allSlugs,search_aliases,localized_search_names,geography.localityName,geography.regionName,geography.countryName,title,description",
    query_by_weights: "6,6,5,5,4,3,3,2,1",
    filter_by: "published:!=false",
    sort_by: this.COMMUNITY_SORT_BY_RELEVANCE_AND_SIZE,
    drop_tokens_threshold: this.STRICT_TOKEN_MATCHING,
    ...this.NAME_TYPO_TOLERANCE,
    per_page: 3,
    page: 1,
  };

  eventSearchParameters = {
    query_by: "name,slug,locality_string,localized_search_names,venue_string,description",
    query_by_weights: "6,5,4,4,3,1",
    filter_by: "published:!=false",
    sort_by: this.EVENT_SORT_BY_RELEVANCE_AND_START,
    drop_tokens_threshold: this.STRICT_TOKEN_MATCHING,
    ...this.NAME_TYPO_TOLERANCE,
    per_page: 3,
    page: 1,
  };

  private getNumericRating(hit: any): number | undefined {
    const doc = hit?.document || hit;
    const rating = doc?.rating;
    if (typeof rating !== "number" || !Number.isFinite(rating) || rating <= 0) {
      return undefined;
    }
    return rating;
  }

  private hasSpotMedia(hit: any): boolean {
    const doc = hit?.document || hit;
    return [
      doc?.thumbnail_small_url,
      doc?.thumbnail_medium_url,
      doc?.thumbnail_url,
      doc?.image_url,
    ].some((value) => typeof value === "string" && value.trim().length > 0);
  }

  /**
   * Typesense returns Spots best text match first. Within a run of equally
   * relevant hits, order by derived priority (rating, activity, media boost).
   */
  private sortHitsByPriorityThenMedia(hits: any[]): any[] {
    return reorderWithinTiers(
      hits,
      (hit) => textMatchTier(readTextMatch(hit)),
      (a, b) => {
        const priorityDifference =
          this.getSpotPriorityFromHit(b) - this.getSpotPriorityFromHit(a);
        if (priorityDifference !== 0) {
          return priorityDifference;
        }

        const hasMediaA = this.hasSpotMedia(a);
        const hasMediaB = this.hasSpotMedia(b);

        if (hasMediaA === hasMediaB) return 0;
        return hasMediaA ? -1 : 1;
      },
    );
  }

  private getSpotPriorityFromHit(hit: any): number {
    const doc = hit?.document || hit;
    return getSpotPriority({
      recent_activity_min_30d: doc?.recent_activity_min_30d,
      rating: doc?.rating,
      access: doc?.access,
      isIconic: doc?.is_iconic ?? doc?.isIconic,
      isReported: doc?.is_reported ?? doc?.isReported,
      hasMedia: this.hasSpotMedia(hit),
    });
  }

  private static _tileGroupFieldsForZoom(
    zoom: number | undefined,
    zoomOffset = 0,
  ): string | undefined {
    if (typeof zoom !== "number" || !Number.isFinite(zoom)) {
      return undefined;
    }

    const evenZoom = Math.max(2, Math.min(16, Math.floor(zoom))) & ~1;
    const groupZoom = Math.min(16, evenZoom + zoomOffset);
    return `tile_coordinates.z${groupZoom}.x,tile_coordinates.z${groupZoom}.y`;
  }

  private static _flattenTypesenseHits(result: unknown): any[] {
    const groupedHits = (result as { grouped_hits?: unknown } | null)
      ?.grouped_hits;
    if (Array.isArray(groupedHits)) {
      return groupedHits.flatMap((group) => {
        const hits = (group as { hits?: unknown } | null)?.hits;
        return Array.isArray(hits) ? hits : [];
      });
    }

    const hits = (result as { hits?: unknown } | null)?.hits;
    return Array.isArray(hits) ? hits : [];
  }

  private static _flattenTypesenseHitsRoundRobin(result: unknown): any[] {
    const groupedHits = (result as { grouped_hits?: unknown } | null)
      ?.grouped_hits;
    if (!Array.isArray(groupedHits)) {
      return SearchService._flattenTypesenseHits(result);
    }

    const groupedHitLists = groupedHits
      .map((group) => {
        const hits = (group as { hits?: unknown } | null)?.hits;
        return Array.isArray(hits) ? hits : [];
      })
      .filter((hits) => hits.length > 0);

    const maxGroupLength = groupedHitLists.reduce(
      (max, hits) => Math.max(max, hits.length),
      0,
    );
    const hits: any[] = [];

    for (let hitIndex = 0; hitIndex < maxGroupLength; hitIndex++) {
      for (const groupHits of groupedHitLists) {
        const hit = groupHits[hitIndex];
        if (hit) {
          hits.push(hit);
        }
      }
    }

    return hits;
  }

  public getSpotPreviewFromHit(hit: any): SpotPreviewData {
    try {
      const doc = hit.document || hit;
      const rawName = doc.name;
      let displayName = "";
      if (!rawName) displayName = "Unnamed Spot";
      else if (typeof rawName === "string") displayName = rawName;
      else if (typeof rawName === "object") {
        const locales = Object.keys(rawName);
        if (locales.length === 0) displayName = "Unnamed Spot";
        else {
          const candidate = rawName[locales[0]];
          if (typeof candidate === "string") displayName = candidate;
          else if (candidate && typeof candidate.text === "string")
            displayName = candidate.text;
          else displayName = JSON.stringify(candidate) || "Unnamed Spot";
        }
      }

      let location: GeoPoint | undefined = undefined;
      if (doc.location) {
        if (Array.isArray(doc.location) && doc.location.length >= 2) {
          location = new GeoPoint(doc.location[0], doc.location[1]);
        } else {
          const locationPoint = SearchService._readGeopoint(doc.location);
          if (locationPoint) {
            location = new GeoPoint(locationPoint[0], locationPoint[1]);
          }
        }
      }

      // Build a complete locality string matching the cluster logic
      const localityString = getDisplayLocalityString(doc.address ?? null);

      // Reconstruct AmenitiesMap from separate arrays if needed (matching cluster logic)
      let amenities = doc.amenities;
      if (
        !amenities &&
        ((doc.amenities_true && Array.isArray(doc.amenities_true)) ||
          (doc.amenities_false && Array.isArray(doc.amenities_false)))
      ) {
        amenities = {};
        if (doc.amenities_true) {
          doc.amenities_true.forEach((key: string) => {
            amenities[key] = true;
          });
        }
        if (doc.amenities_false) {
          doc.amenities_false.forEach((key: string) => {
            amenities[key] = false;
          });
        }
      }

      // Robust isIconic check (matching cluster logic)
      let isIconic = false;
      const rawIsIconic = doc.isIconic ?? doc.is_iconic;
      if (typeof rawIsIconic === "boolean") {
        isIconic = rawIsIconic;
      } else if (typeof rawIsIconic === "string") {
        isIconic = rawIsIconic.toLowerCase() === "true";
      } else if (typeof rawIsIconic === "number") {
        isIconic = rawIsIconic === 1;
      }

      let hideStreetview = false;
      const rawHideStreetview = doc.hideStreetview ?? doc.hide_streetview;
      if (typeof rawHideStreetview === "boolean") {
        hideStreetview = rawHideStreetview;
      } else if (typeof rawHideStreetview === "number") {
        hideStreetview = rawHideStreetview === 1;
      } else if (typeof rawHideStreetview === "string") {
        hideStreetview = rawHideStreetview.toLowerCase() === "true";
      }

      const boundsRaw =
        SearchService._readLatLngList(doc.bounds_raw) ??
        SearchService._readLatLngList(doc.bounds);
      const bounds = boundsRaw?.map(
        (point) => new GeoPoint(point.lat, point.lng),
      );
      const boundsCenter = SearchService._readGeopoint(doc.bounds_center);

      const preview: SpotPreviewData = {
        name: displayName,
        id: doc.id || hit.document?.id || "",
        slug: doc.slug || undefined,
        location: location,
        location_raw: SearchService._readLatLngLiteral(doc.location_raw),
        type: doc.type,
        access: doc.access,
        locality: localityString,
        localityNames: SearchService._readPlaceNames(doc.place_names)?.locality,
        countryName: getDisplayCountryName(doc.address ?? null),
        imageSrc:
          doc.thumbnail_medium_url ||
          doc.thumbnail_small_url ||
          doc.thumbnail_url ||
          doc.image_url ||
          "",
        isIconic: isIconic,
        isReported: doc.is_reported === true || doc.isReported === true,
        reportReason:
          typeof doc.report_reason === "string"
            ? doc.report_reason
            : typeof doc.reportReason === "string"
              ? doc.reportReason
              : undefined,
        hideStreetview: hideStreetview,
        recent_activity_min_30d: normalizeRecentActivityMin30d(doc.recent_activity_min_30d),
        rating: doc.rating ?? undefined,
        num_reviews: doc.num_reviews ?? undefined,
        amenities: amenities || undefined,
        bounds,
        bounds_raw: boundsRaw,
        bounds_center: boundsCenter
          ? new GeoPoint(boundsCenter[0], boundsCenter[1])
          : undefined,
        bounds_radius_m: SearchService._readFloat(doc.bounds_radius_m),
      } as SpotPreviewData;

      return preview;
    } catch (err) {
      console.error("Error mapping hit to preview:", err);
      return {} as SpotPreviewData;
    }
  }

  public getCommunityPreviewFromHit(hit: any): CommunitySearchPreview {
    const doc = hit?.document || hit;
    const geography = doc?.geography || {};
    const totalSpots =
      typeof doc?.["counts.totalSpots"] === "number"
        ? doc["counts.totalSpots"]
        : (doc?.counts?.totalSpots ?? 0);

    // Typesense geopoints can arrive as arrays or objects depending on the
    // client/extension path, and numeric fields are occasionally serialized
    // as strings. Use the same defensive readers as event previews so map
    // communities do not silently lose their marker geometry.
    const boundsCenter = SearchService._readGeopoint(doc?.bounds_center);
    const boundsRadiusM = SearchService._readFloat(doc?.bounds_radius_m);

    return {
      id: doc?.id ?? doc?.communityKey ?? "",
      communityKey: doc?.communityKey ?? doc?.id ?? "",
      slug: doc?.preferredSlug ?? "",
      ...communityPreviewNames(doc ?? {}, this._locale),
      scope: doc?.scope,
      countryCode:
        doc?.["geography.countryCode"] ?? geography?.countryCode ?? undefined,
      totalSpots,
      imageUrl: this._assetUrls.resolveBundledAssetUrl(
        doc?.["image.url"] ?? doc?.image?.url ?? undefined,
      ),
      canonicalPath: doc?.canonicalPath ?? undefined,
      mergedCommunityKeys: Array.isArray(doc?.merged_community_keys)
        ? doc.merged_community_keys
        : [],
      boundsCenter,
      boundsRadiusM,
      borderBox: readBorderBox(doc?.border?.box),
      borderQuery: readString(doc?.border?.query),
      textMatch: readTextMatch(hit),
    };
  }

  /**
   * List all published communities from typesense, sorted by spot count desc.
   * Used by the map page to populate the "popular communities" SEO list and
   * the viewport-driven community detection in the map island.
   */
  public async listCommunities(
    maxResults: number = 1_000,
  ): Promise<CommunitySearchPreview[]> {
    try {
      const perPage = Math.min(250, Math.max(1, maxResults));
      const firstPage = await this.client
        .collections(this.TYPESENSE_COLLECTION_COMMUNITIES)
        .documents()
        .search(
          {
            q: "*",
            query_by: "displayName",
            filter_by: "published:!=false",
            sort_by: "counts.totalSpots:desc",
            include_fields: this.communityPreviewFields,
            highlight_fields: "none",
            per_page: perPage,
            page: 1,
          },
          {},
        );

      const hits = [...((firstPage as any)?.hits || [])];
      const found = SearchService._readFound(firstPage);
      const targetCount = Math.min(maxResults, found);
      const remainingPages = Math.ceil((targetCount - hits.length) / perPage);

      if (remainingPages > 0) {
        const pageRequests = Array.from(
          { length: remainingPages },
          (_, index) =>
            this.client
              .collections(this.TYPESENSE_COLLECTION_COMMUNITIES)
              .documents()
              .search(
                {
                  q: "*",
                  query_by: "displayName",
                  filter_by: "published:!=false",
                  sort_by: "counts.totalSpots:desc",
                  include_fields: this.communityPreviewFields,
                  highlight_fields: "none",
                  per_page: perPage,
                  page: index + 2,
                },
                {},
              ),
        );

        const settledPages = await Promise.allSettled(pageRequests);
        for (const page of settledPages) {
          if (page.status === "fulfilled") {
            hits.push(...(((page.value as any)?.hits || []) as any[]));
          }
        }
      }

      return hits.map((hit: any) => this.getCommunityPreviewFromHit(hit));
    } catch (error) {
      console.error("typesense list communities error:", error);
      return [];
    }
  }

  public async searchCommunities(
    query: string,
  ): Promise<CommunitySearchPreview[]> {
    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_COMMUNITIES)
        .documents()
        .search({ q: query, ...this.communitySearchParameters }, {});

      const hits = (result as any)?.hits || [];
      return hits.map((hit: any) => this.getCommunityPreviewFromHit(hit));
    } catch (error) {
      console.error("typesense communities error:", error);
      return [];
    }
  }

  /**
   * The coarse borders of communities, to draw many of them on the map. A
   * community without a border is missing in the answer.
   */
  public async getCommunityBorders(
    communityKeys: readonly string[],
  ): Promise<Map<string, CommunityBorderSchema>> {
    const keys = SearchService._uniqueFilterValues(communityKeys);
    const pages: string[][] = [];
    for (let i = 0; i < keys.length; i += COMMUNITY_BORDERS_PER_REQUEST) {
      pages.push(keys.slice(i, i + COMMUNITY_BORDERS_PER_REQUEST));
    }
    const results = await Promise.all(
      pages.map((page) =>
        this.client
          .collections<{ communityKey?: string; border?: unknown }>(
            this.TYPESENSE_COLLECTION_COMMUNITIES,
          )
          .documents()
          .search({
            q: "*",
            query_by: "displayName",
            filter_by: SearchService._arrayFilter("communityKey", page),
            include_fields: "communityKey,border",
            highlight_fields: "none",
            per_page: page.length,
            page: 1,
          }),
      ),
    );
    return new Map(
      results.flatMap(({ hits }) =>
        (hits ?? []).flatMap(({ document: { communityKey, border } }) => {
          const known = readCommunityBorder(border);
          return communityKey && known ? [[communityKey, known] as const] : [];
        }),
      ),
    );
  }

  /** The pages of these communities. A merged community gives the page it is part of now. */
  public async getCommunityPreviewsByKeys(
    communityKeys: readonly string[],
    abortSignal?: AbortSignal,
  ): Promise<CommunitySearchPreview[]> {
    const keys = SearchService._uniqueFilterValues(communityKeys);
    if (keys.length === 0) return [];

    const screenshotFixture = readScreenshotTrainPageFixture();
    if (screenshotFixture) {
      const order = new Map(keys.map((key, index) => [key, index]));
      return screenshotFixture.communities
        .filter((community) => order.has(community.communityKey))
        .sort(
          (left, right) =>
            (order.get(left.communityKey) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(right.communityKey) ?? Number.MAX_SAFE_INTEGER),
        );
    }

    const result = await this.client
      .collections(this.TYPESENSE_COLLECTION_COMMUNITIES)
      .documents()
      .search(
        {
          q: "*",
          query_by: "displayName",
          filter_by: SearchService._joinFilters([
            "published:!=false",
            `(${SearchService._arrayFilter("communityKey", keys)} || ${SearchService._arrayFilter("merged_community_keys", keys)})`,
          ]),
          per_page: Math.min(keys.length, 250),
          page: 1,
          highlight_fields: "none",
        },
        { abortSignal },
      );
    const hits = (result as { hits?: unknown[] }).hits ?? [];
    const previews: CommunitySearchPreview[] = hits.map((hit) =>
      this.getCommunityPreviewFromHit(hit),
    );
    const order = new Map(keys.map((key, index) => [key, index]));
    const position = (preview: CommunitySearchPreview) =>
      Math.min(
        ...[preview.communityKey, ...(preview.mergedCommunityKeys ?? [])].map(
          (key) => order.get(key) ?? Number.MAX_SAFE_INTEGER,
        ),
      );
    return previews.sort((left, right) => position(left) - position(right));
  }

  public async searchSpots(query: string) {
    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_SPOTS)
        .documents()
        .search({ q: query, ...this.spotSearchParameters }, {});

      const hits = this.sortHitsByPriorityThenMedia(
        (result as any).hits || [],
      ).map((hit: any) => {
        hit.preview = this.getSpotPreviewFromHit(hit);
        return hit;
      });

      return { hits, found: (result as any).found ?? hits.length };
    } catch (error) {
      console.error("typesense spots error:", error);
      return { hits: [], found: 0 };
    }
  }

  public async searchPlaces(query: string) {
    try {
      // Pages without a map load the API with their first search.
      if (!(await this._mapsService.ensureGoogleMapsApi())) return [];
      return await this._mapsService.autocompletePlaceSearch(query, [
        "geocode",
      ]);
    } catch (error) {
      console.error("google maps places autocomplete API error:", error);
      return [];
    }
  }

  /**
   * Google places that describe an area: towns, quarters, regions and postal
   * codes, never a business. Streets and addresses are asked for when the query
   * looks like one ("Langstrasse 20") or when no area has that name.
   */
  public async searchAreaPlaces(
    query: string,
  ): Promise<google.maps.places.AutocompletePrediction[]> {
    try {
      if (!(await this._mapsService.ensureGoogleMapsApi())) return [];
      const find = (kinds: readonly string[]) =>
        this._mapsService.autocompletePlaceSearch(
          query,
          undefined,
          undefined,
          undefined,
          kinds,
        );
      const looksLikeAddress = /\p{L}{2}/u.test(query) && /\d/.test(query);
      const first = looksLikeAddress ? ADDRESS_PLACE_TYPES : REGION_PLACE_TYPES;
      const second = looksLikeAddress ? REGION_PLACE_TYPES : ADDRESS_PLACE_TYPES;
      const places = await find(first);
      return places.length > 0 ? places : await find(second);
    } catch (error) {
      console.error("google maps area autocomplete error:", error);
      return [];
    }
  }

  public async searchEverything(query: string) {
    // Search for spots
    // Search for places
    // Search for challenges
    // Search for users
    // Search for events
    // Search for posts
    // TODO: Implement this
  }

  /**
   * Find users who explicitly opted into public search. Event access grants
   * still store only the stable uid; the returned profile fields are display
   * helpers and never participate in authorization.
   */
  public async searchUsers(query: string): Promise<UserReferenceSchema[]> {
    const normalized = query.trim();
    if (normalized.length < 2) return [];

    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_USERS)
        .documents()
        .search(
          {
            q: normalized,
            query_by: "display_name",
            filter_by: "public_search:=true",
            per_page: 8,
            page: 1,
          },
          {},
        );
      return SearchService._flattenTypesenseHits(result)
        .map((hit): UserReferenceSchema | null => {
          const document = (hit as { document?: unknown }).document ?? hit;
          if (!document || typeof document !== "object") return null;
          const user = document as Record<string, unknown>;
          if (typeof user["id"] !== "string" || !user["id"]) return null;
          return {
            uid: user["id"],
            display_name:
              typeof user["display_name"] === "string"
                ? user["display_name"]
                : undefined,
            profile_picture:
              typeof user["profile_picture"] === "string"
                ? user["profile_picture"]
                : undefined,
          };
        })
        .filter((user): user is UserReferenceSchema => user !== null);
    } catch (error) {
      console.error("typesense users error:", error);
      return [];
    }
  }

  /**
   * Fetch spot previews by explicit spot IDs using Typesense.
   * IDs are queried in chunks to keep the filter string and response size bounded.
   */
  public async searchSpotPreviewsByIds(
    spotIds: string[],
    chunkSize: number = 180,
  ): Promise<SpotPreviewData[]> {
    const uniqueIds = Array.from(
      new Set((spotIds || []).filter((id) => typeof id === "string" && !!id)),
    );

    if (uniqueIds.length === 0) {
      return [];
    }

    const safeChunkSize = Math.max(1, Math.min(240, chunkSize));
    const chunks: string[][] = [];

    for (let i = 0; i < uniqueIds.length; i += safeChunkSize) {
      chunks.push(uniqueIds.slice(i, i + safeChunkSize));
    }

    const settled = await Promise.allSettled(
      chunks.map((idsChunk) =>
        this.client
          .collections(this.TYPESENSE_COLLECTION_SPOTS)
          .documents()
          .search(
            {
              q: "*",
              filter_by: `id:=[${idsChunk.join(",")}]`,
              per_page: idsChunk.length,
              page: 1,
            },
            {},
          ),
      ),
    );

    const previewById = new Map<string, SpotPreviewData>();

    for (const result of settled) {
      if (result.status !== "fulfilled") continue;

      const hits = ((result.value as any)?.hits || []) as any[];
      for (const hit of hits) {
        const preview = this.getSpotPreviewFromHit(hit);
        if (preview?.id) {
          previewById.set(preview.id, preview);
        }
      }
    }

    // Preserve caller order for deterministic list/map behavior.
    return uniqueIds
      .map((id) => previewById.get(id))
      .filter((preview): preview is SpotPreviewData => !!preview);
  }

  /**
   * Search for spots in bounds using a filter mode from the centralized config.
   * This is the preferred method for filter-based searches.
   */
  public searchSpotsInBoundsWithFilter(
    bounds: google.maps.LatLngBounds,
    filterMode: SpotFilterMode,
    num_spots: number = 10,
    viewportZoom?: number,
  ): Promise<{ hits: any[]; found: number }> {
    const config = SPOT_FILTER_CONFIGS.get(filterMode);
    if (!config) {
      return Promise.resolve({ hits: [], found: 0 });
    }
    return this.searchSpotsInBounds(
      bounds,
      num_spots,
      config.types,
      config.accesses,
      config.amenities_true,
      config.amenities_false,
      viewportZoom,
    );
  }

  /**
   * @deprecated Use searchSpotsInBoundsWithFilter(bounds, SpotFilterMode.Dry) instead
   */
  public async searchDrySpotsInBounds(
    bounds: google.maps.LatLngBounds,
    num_spots: number = 10,
  ) {
    return this.searchSpotsInBoundsWithFilter(
      bounds,
      SpotFilterMode.Dry,
      num_spots,
    );
  }

  /**
   * @deprecated Use searchSpotsInBoundsWithFilter(bounds, SpotFilterMode.ForParkour) instead
   */
  public searchSpotsForParkourInBounds(
    bounds: google.maps.LatLngBounds,
    num_spots: number = 10,
  ) {
    return this.searchSpotsInBoundsWithFilter(
      bounds,
      SpotFilterMode.ForParkour,
      num_spots,
    );
  }

  /**
   * @deprecated Use searchSpotsInBoundsWithFilter(bounds, SpotFilterMode.Indoor) instead
   */
  public searchIndoorSpotsInBounds(
    bounds: google.maps.LatLngBounds,
    num_spots: number = 10,
  ) {
    return this.searchSpotsInBoundsWithFilter(
      bounds,
      SpotFilterMode.Indoor,
      num_spots,
    );
  }

  /**
   * Search spots using custom filter parameters from the dialog.
   * This is a convenience wrapper around searchSpotsInBounds.
   */
  public searchSpotsWithCustomFilter(
    bounds: google.maps.LatLngBounds,
    params: {
      types?: SpotTypes[];
      accesses?: SpotAccess[];
      amenities_true?: (keyof AmenitiesMap)[];
      amenities_false?: (keyof AmenitiesMap)[];
    },
    num_spots: number = 10,
    viewportZoom?: number,
  ): Promise<{ hits: any[]; found: number }> {
    return this.searchSpotsInBounds(
      bounds,
      num_spots,
      params.types,
      params.accesses,
      params.amenities_true,
      params.amenities_false,
      viewportZoom,
    );
  }

  public async searchSpotsInRawBounds(
    north: number,
    south: number,
    east: number,
    west: number,
    num_spots: number = 10,
    types?: SpotTypes[],
    accesses?: SpotAccess[],
    amenities_true?: (keyof AmenitiesMap)[],
    amenities_false?: (keyof AmenitiesMap)[],
    onlyWithImages: boolean = false,
    viewportZoom?: number,
  ): Promise<{ hits: any[]; found: number }> {
    const latLongPairList: string[] = [
      // northeast
      north,
      east,

      // southeast
      south,
      east,

      // southwest
      south,
      west,

      // northwest
      north,
      west,
    ].map((num) => SearchService._formatGeoFilterCoordinate(num));

    // Reuse filter logic
    return this._executeSearch(
      `location:(${latLongPairList.join(", ")})`,
      num_spots,
      types,
      accesses,
      amenities_true,
      amenities_false,
      onlyWithImages,
      viewportZoom,
    );
  }

  /**
   * Lightweight points for the presence dots: only the fields a dot needs,
   * best-rated first. Zoomed out, the points are grouped by indexed map tile
   * so each square of 16–32 screen pixels yields its best Spot. Without that,
   * the cap filled up with the Spots of a few dense cities and whole regions
   * with Spots showed no dot at all.
   */
  public async searchSpotPresenceInRawBounds(
    north: number,
    south: number,
    east: number,
    west: number,
    maxSpots: number,
    mapZoom?: number,
  ): Promise<SpotPreviewData[]> {
    const polygon = [north, east, south, east, south, west, north, west]
      .map((num) => SearchService._formatGeoFilterCoordinate(num))
      .join(", ");
    const MAX_PER_PAGE = 250;
    const perPage = Math.min(MAX_PER_PAGE, Math.max(1, maxSpots));
    const groupZoom = getSpotPresenceGroupTileZoom(mapZoom);
    const grouping =
      groupZoom === undefined
        ? {}
        : {
            group_by: `tile_coordinates.z${groupZoom}.x,tile_coordinates.z${groupZoom}.y`,
            group_limit: 1,
          };
    const previews: SpotPreviewData[] = [];
    for (let page = 1; previews.length < maxSpots; page++) {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_SPOTS)
        .documents()
        .search(
          {
            q: "*",
            filter_by: `location:(${polygon})`,
            sort_by: this.SPOT_SORT_BY_RATING,
            include_fields: "id,name,slug,location",
            per_page: perPage,
            page,
            ...grouping,
          },
          {},
        );
      const hits = SearchService._flattenTypesenseHits(result);
      previews.push(...hits.map((hit) => this.getSpotPreviewFromHit(hit)));
      // A grouped result counts groups at the top level, one hit per group.
      const found =
        groupZoom === undefined
          ? SearchService._readFound(result) || 0
          : SearchService._readTopLevelFound(result);
      if (hits.length < perPage || page * perPage >= found) break;
    }
    return previews.slice(0, maxSpots);
  }

  private async _executeSearch(
    viewportFilter: string | undefined,
    num_spots: number,
    types?: SpotTypes[],
    accesses?: SpotAccess[],
    amenities_true?: (keyof AmenitiesMap)[],
    amenities_false?: (keyof AmenitiesMap)[],
    onlyWithImages: boolean = false,
    viewportZoom?: number,
  ) {
    const filters: string[] = [];
    if (types?.length) filters.push(`type:=[${types.join(", ")}]`);
    if (accesses?.length) filters.push(`access:=[${accesses.join(", ")}]`);
    if (amenities_true?.length)
      filters.push(`amenities_true:=[${amenities_true.join(", ")}]`);
    if (amenities_false?.length)
      filters.push(`amenities_false:=[${amenities_false.join(", ")}]`);
    if (onlyWithImages) {
      // Use strict server-side filtering on the new faceted fields.
      // Note: We intentionally exclude 'image_url' as it is not in the Typesense schema/index.
      filters.push(
        "(thumbnail_small_url:!=null || thumbnail_medium_url:!=null)",
      );
    }

    const filterByString = SearchService._joinFilters([
      viewportFilter,
      filters.length > 0 ? `(${filters.join(" || ")})` : undefined,
    ]);

    const MAX_PER_PAGE = 250;
    const perPage = Math.min(MAX_PER_PAGE, Math.max(1, num_spots));
    // Sample from the next finer indexed tile level so lower-rated geographic
    // pockets are represented instead of competing with an entire viewport tile.
    const viewportGroupZoom =
      typeof viewportZoom === "number" && Number.isFinite(viewportZoom)
        ? Math.max(2, Math.min(16, Math.floor(viewportZoom))) & ~1
        : undefined;
    const groupBy = SearchService._tileGroupFieldsForZoom(viewportZoom, 2);
    const groupingParams = groupBy
      ? {
          group_by: groupBy,
          group_limit:
            viewportGroupZoom !== undefined && viewportGroupZoom < 16
              ? this.SPOT_OVERVIEW_GROUP_LIMIT
              : this.SPOT_GROUP_LIMIT,
        }
      : {};

    const searchParams: {
      q: string;
      sort_by: string;
      filter_by?: string;
    } = {
      q: "*",
      sort_by: this.SPOT_SORT_BY_RATING,
    };
    if (filterByString) {
      searchParams.filter_by = filterByString;
    }

    // Fetch first page to learn total found and to return early when small
    const firstPage = await this.client
      .collections(this.TYPESENSE_COLLECTION_SPOTS)
      .documents()
      .search(
        {
          ...searchParams,
          per_page: perPage,
          page: 1,
          ...groupingParams,
        },
        {},
      );

    let allHits: any[] = groupBy
      ? SearchService._flattenTypesenseHitsRoundRobin(firstPage)
      : SearchService._flattenTypesenseHits(firstPage);

    const found = SearchService._readFound(firstPage) || allHits.length;
    const pageFound = SearchService._readTopLevelFound(firstPage) || found;

    // Tile sampling is useful in crowded viewports, but must not hide Spots
    // when every matching document fits within the requested preview budget.
    const matchingDocuments =
      (firstPage as { found_docs?: number }).found_docs ?? found;
    if (
      groupBy &&
      matchingDocuments <= perPage &&
      allHits.length < matchingDocuments
    ) {
      const completePage = await this.client
        .collections(this.TYPESENSE_COLLECTION_SPOTS)
        .documents()
        .search({ ...searchParams, per_page: perPage, page: 1 }, {});
      return {
        hits: this.sortHitsByPriorityThenMedia(
          SearchService._flattenTypesenseHits(completePage),
        ).slice(0, num_spots),
        found: SearchService._readFound(completePage),
      };
    }

    // If we already satisfied the requested number (after filtering)
    if (allHits.length >= num_spots || pageFound <= perPage) {
      if (!groupBy) {
        allHits = this.sortHitsByPriorityThenMedia(allHits);
      }
      return {
        hits: allHits.slice(0, num_spots),
        found: found,
      };
    }

    const remainingToFetch = Math.min(num_spots, pageFound) - allHits.length;
    const remainingPages = Math.ceil(remainingToFetch / perPage);

    // Build requests for remaining pages (pages 2..)
    const pageRequests: Promise<any>[] = [];
    for (let i = 2; i <= 1 + remainingPages; i++) {
      pageRequests.push(
        this.client
          .collections(this.TYPESENSE_COLLECTION_SPOTS)
          .documents()
          .search(
            {
              ...searchParams,
              per_page: perPage,
              page: i,
              ...groupingParams,
            },
            {},
          ),
      );
    }

    const settled = await Promise.allSettled(pageRequests);
    for (const res of settled) {
      if (res.status === "fulfilled" && res.value) {
        allHits.push(
          ...(groupBy
            ? SearchService._flattenTypesenseHitsRoundRobin(res.value)
            : SearchService._flattenTypesenseHits(res.value)),
        );
      }
    }
    if (!groupBy) {
      allHits = this.sortHitsByPriorityThenMedia(allHits);
    }

    // Build a merged result object similar to Typesense response shape
    const mergedResult = { ...(firstPage as any) } as any;
    mergedResult.hits = allHits.slice(0, num_spots);
    mergedResult.found = found;

    return mergedResult;
  }

  public async searchSpotsInBounds(
    bounds: google.maps.LatLngBounds,
    num_spots: number = 10,
    types?: SpotTypes[],
    accesses?: SpotAccess[],
    amenities_true?: (keyof AmenitiesMap)[],
    amenities_false?: (keyof AmenitiesMap)[],
    viewportZoom?: number,
  ): Promise<{ hits: any[]; found: number }> {
    const viewportFilter = SearchService._spotViewportFilter(
      SearchService._boundsToLiteral(bounds),
    );

    return this._executeSearch(
      viewportFilter,
      num_spots,
      types,
      accesses,
      amenities_true,
      amenities_false,
      false,
      viewportZoom,
    );
  }

  /**
   * Returns the highest-ranked spot previews around a location using the same
   * rating and shared spot-priority ordering as an ungrouped map search.
   */
  public async searchTopSpotPreviewsNearLocation(
    location: google.maps.LatLngLiteral,
    radiusKm = 25,
    maxResults = 4,
    filterMode = SpotFilterMode.None,
  ): Promise<SpotPreviewData[]> {
    const screenshotFixture = readScreenshotTrainPageFixture();
    if (screenshotFixture) {
      return screenshotFixture.spots.slice(0, Math.min(20, Math.max(1, maxResults)));
    }

    const lat = location.lat.toFixed(6);
    const lng = location.lng.toFixed(6);
    const safeRadiusKm = Math.min(20_000, Math.max(0.1, radiusKm));
    const safeMaxResults = Math.min(20, Math.max(1, maxResults));
    const filterBy = `location:(${lat}, ${lng}, ${safeRadiusKm.toFixed(3)} km)`;
    const config = SPOT_FILTER_CONFIGS.get(filterMode);
    if (filterMode !== SpotFilterMode.None && !config) return [];
    const result = await this._executeSearch(
      filterBy,
      safeMaxResults,
      config?.types,
      config?.accesses,
      config?.amenities_true,
      config?.amenities_false,
    );

    return (result.hits as unknown[]).map((hit) =>
      this.getSpotPreviewFromHit(hit),
    );
  }

  /**
   * Search for spots near a location using geo-radius filtering.
   * This is optimized for check-in proximity detection.
   *
   * Uses OR logic: finds spots where EITHER:
   * - location is within radius, OR
   * - bounds_center is within (radius + bounds_radius_m)
   *
   * This ensures spots with large polygons are found even if user is
   * far from the center point but close to the polygon edge.
   *
   * @param location User's current location
   * @param radiusMeters Search radius in meters (default 100m)
   * @param maxResults Maximum number of results (default 20)
   */
  public async searchSpotsNearLocation(
    location: google.maps.LatLngLiteral,
    radiusMeters: number = 100,
    maxResults: number = 20,
  ): Promise<{ hits: any[]; found: number }> {
    const lat = location.lat.toFixed(6);
    const lng = location.lng.toFixed(6);
    // Convert meters to km for Typesense (which uses km for geo-radius)
    const radiusKm = (radiusMeters / 1000).toFixed(3);

    // Search with a larger radius to catch spots with bounds
    // We'll use 500m as max bounds radius assumption to avoid missing large spots
    const extendedRadiusKm = ((radiusMeters + 500) / 1000).toFixed(3);

    // Filter: location within radius OR bounds_center within extended radius
    // This catches spots where user might be near the polygon edge
    const filterBy = `location:(${lat}, ${lng}, ${extendedRadiusKm} km)`;

    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_SPOTS)
        .documents()
        .search(
          {
            q: "*",
            filter_by: filterBy,
            sort_by: `location(${lat}, ${lng}):asc`, // Sort by distance
            per_page: maxResults,
            page: 1,
          },
          {},
        );

      const hits = ((result as any).hits || []).map((hit: any) => {
        // Attach preview for convenience
        hit.preview = this.getSpotPreviewFromHit(hit);
        return hit;
      });

      return {
        hits,
        found: (result as any).found || hits.length,
      };
    } catch (error) {
      console.error("[SearchService] searchSpotsNearLocation failed:", error);
      return { hits: [], found: 0 };
    }
  }

  public async searchSpotsAndPlaces(query: string) {
    const spotsRequest = this.client
      .collections(this.TYPESENSE_COLLECTION_SPOTS)
      .documents()
      .search({ q: query, ...this.spotSearchParameters }, {});

    const communitiesRequest = this.client
      .collections(this.TYPESENSE_COLLECTION_COMMUNITIES)
      .documents()
      .search({ q: query, ...this.communitySearchParameters }, {});

    const placesRequest = this._mapsService.autocompletePlaceSearch(query, [
      "geocode",
    ]);

    const allResults = await Promise.allSettled([
      spotsRequest,
      communitiesRequest,
      placesRequest,
    ]);

    if (allResults[0].status === "rejected") {
      console.error("typesense spots error:", allResults[0].reason);
    }
    if (allResults[1].status === "rejected") {
      console.error("typesense communities error:", allResults[1].reason);
    }
    if (allResults[2].status === "rejected") {
      console.error(
        "google maps places autocomplete API error:",
        allResults[2].reason,
      );
    }

    const spotsResult =
      allResults[0].status === "fulfilled" ? allResults[0].value : null;
    if (spotsResult && Array.isArray((spotsResult as any).hits)) {
      const orderedHits = this.sortHitsByPriorityThenMedia(
        (spotsResult as any).hits,
      );
      (spotsResult as any).hits = orderedHits.map((hit: any) => {
        hit.preview = this.getSpotPreviewFromHit(hit);
        return hit;
      });
    }

    const communitiesResult =
      allResults[1].status === "fulfilled" ? allResults[1].value : null;
    let communities: CommunitySearchPreview[] = [];
    if (communitiesResult && Array.isArray((communitiesResult as any).hits)) {
      communities = (communitiesResult as any).hits.map((hit: any) =>
        this.getCommunityPreviewFromHit(hit),
      );
    }

    return {
      communities,
      spots: spotsResult,
      places: allResults[2].status === "fulfilled" ? allResults[2].value : null,
    };
  }

  /**
   * Map a Typesense `events_v1` hit to a lightweight preview suitable for
   * search rendering. Keeps just the fields the UI needs — full event data
   * is fetched from Firestore when the user actually opens the event.
   */
  public getEventPreviewFromHit(hit: any): EventSearchPreview {
    const doc = hit?.document ?? hit;
    const sponsor = doc?.sponsor ?? {};
    const externalSource = doc?.external_source ?? {};
    const timing = SearchService._readEventTiming(doc?.timing);

    const location =
      SearchService._readGeopoint(doc?.location_raw) ??
      SearchService._readGeopoint(doc?.location);
    const center = SearchService._readGeopoint(doc?.bounds_center);
    const boundsRadius = SearchService._readFloat(doc?.bounds_radius_m);
    const promoCenter = SearchService._readGeopoint(doc?.promo_region_center);
    const promoRadius =
      SearchService._readFloat(doc?.promo_radius_m) ??
      SearchService._readFloat(doc?.promo_region_radius_m);
    const spotIds = Array.isArray(doc?.spot_ids) ? doc.spot_ids : [];
    const venueSpotCount =
      SearchService._readInt(doc?.venue_spot_count) ?? spotIds.length;

    return {
      id: String(doc?.id ?? ""),
      slug:
        typeof doc?.slug === "string" && doc.slug.length > 0
          ? doc.slug
          : undefined,
      name: typeof doc?.name === "string" ? doc.name : "",
      description:
        typeof doc?.description === "string" ? doc.description : undefined,
      venueString:
        typeof doc?.venue_string === "string" ? doc.venue_string : undefined,
      localityString:
        typeof doc?.locality_string === "string" ? doc.locality_string : "",
      placeNames: SearchService._readPlaceNames(doc?.place_names),
      bannerSrc:
        typeof doc?.banner_src === "string"
          ? this._assetUrls.resolveBundledAssetUrl(doc.banner_src)
          : undefined,
      bannerFit:
        doc?.banner_fit === "cover" || doc?.banner_fit === "contain"
          ? doc.banner_fit
          : undefined,
      bannerAccentColor:
        typeof doc?.banner_accent_color === "string"
          ? doc.banner_accent_color
          : undefined,
      logoSrc:
        typeof doc?.logo_src === "string"
          ? this._assetUrls.resolveBundledAssetUrl(doc.logo_src)
          : undefined,
      logoFit:
        doc?.logo_fit === "cover" || doc?.logo_fit === "contain"
          ? doc.logo_fit
          : undefined,
      logoBackgroundColor:
        typeof doc?.logo_background_color === "string"
          ? doc.logo_background_color
          : undefined,
      sponsorName: typeof sponsor?.name === "string" ? sponsor.name : undefined,
      sponsorLogoSrc:
        typeof sponsor?.logo_src === "string"
          ? this._assetUrls.resolveBundledAssetUrl(sponsor.logo_src)
          : undefined,
      sponsorLogoFit:
        sponsor?.logo_fit === "cover" || sponsor?.logo_fit === "contain"
          ? sponsor.logo_fit
          : undefined,
      sponsorLogoBackgroundColor:
        typeof sponsor?.logo_background_color === "string"
          ? sponsor.logo_background_color
          : undefined,
      isSponsored: doc?.is_promoted === true || doc?.is_sponsored === true,
      hasOrganization:
        doc?.has_organization === true ||
        doc?.organizer?.type === "organization",
      ...this._readEventOrganizer(doc),
      hasVenueSpot: doc?.has_venue_spot === true || venueSpotCount > 0,
      venueSpotCount,
      startSeconds: SearchService._readInt(doc?.start_seconds),
      endSeconds: SearchService._readInt(doc?.end_seconds),
      activeUntilSeconds: SearchService._readInt(doc?.active_until_seconds),
      timing,
      timeZone: SearchService._readTimeZone(doc?.time_zone),
      lifecycleStatus:
        doc?.lifecycle_status === "cancelled" ? "cancelled" : "planned",
      promoStartsAtSeconds: SearchService._readInt(
        doc?.promo_starts_at_seconds,
      ),
      location,
      boundsCenter: center,
      boundsRadiusM: boundsRadius,
      promoRegionCenter: promoCenter,
      promoRegionRadiusM: promoRadius,
      externalProvider:
        typeof externalSource?.provider === "string"
          ? externalSource.provider
          : undefined,
      externalSourceUrl:
        typeof externalSource?.url === "string"
          ? externalSource.url
          : undefined,
      url: typeof doc?.url === "string" ? doc.url : undefined,
      eventLinks: readEventLinks(doc?.event_links),
      livestreamLive: doc?.livestream_live === true,
      ticketOptions: readEventTicketOptions(doc?.ticket_options),
      isFree: doc?.is_free === true,
      spotIds,
      communityKeys: Array.isArray(doc?.community_keys)
        ? doc.community_keys
        : [],
      seriesIds: Array.isArray(doc?.series_ids) ? doc.series_ids : [],
      eventCategories: Array.isArray(doc?.event_categories)
        ? doc.event_categories
        : [],
      listingTier:
        doc?.listing_tier === "community" ? "community" : "formal",
      countryCode:
        typeof doc?.country_code === "string" ? doc.country_code : undefined,
      regionKeys: Array.isArray(doc?.region_keys)
        ? doc.region_keys.filter(SearchService._isEventRegionKey)
        : [],
      communityBroadcast:
        doc?.community_broadcast === "on_publish" ? "on_publish" : "none",
      kind:
        doc?.kind === "session" ||
        doc?.kind === "class" ||
        doc?.kind === "competition" ||
        doc?.kind === "workshop" ||
        doc?.kind === "festival" ||
        doc?.kind === "other"
          ? doc.kind
          : undefined,
      rsvpCounts: SearchService._readRsvpCounts(doc),
      seriesRoles: Array.isArray(doc?.series_roles) ? doc.series_roles : [],
      qualifiesToKeys: Array.isArray(doc?.qualifies_to_keys)
        ? doc.qualifies_to_keys
        : [],
      requiredQualifierKeys: Array.isArray(doc?.required_qualifier_keys)
        ? doc.required_qualifier_keys
        : [],
      textMatch: readTextMatch(hit),
    };
  }

  /**
   * Read the flat organizer fields of an `events_v1` hit. A document that
   * has not been reindexed yet has no `organizer_kind`; it falls back to the
   * nested `organizer`, `organizer_user` and `organizer_name` fields when the
   * hit still carries them, and otherwise yields no organizer.
   */
  private _readEventOrganizer(
    doc: Record<string, unknown> | undefined,
  ): EventOrganizerPreviewFields {
    const fields: EventOrganizerSearchFields = isEventOrganizerKind(
      doc?.["organizer_kind"],
    )
      ? (doc as EventOrganizerSearchFields)
      : deriveEventOrganizerSearchFields({
          organizer: isRecord(doc?.["organizer"])
            ? (doc["organizer"] as unknown as PkEventSchema["organizer"])
            : undefined,
          organizer_user: isRecord(doc?.["organizer_user"])
            ? (doc["organizer_user"] as unknown as UserReferenceSchema)
            : undefined,
          organizer_name: readString(doc?.["organizer_name"]),
        });
    return eventOrganizerPreviewFields(fields, (url) =>
      this._assetUrls.resolveBundledAssetUrl(url),
    );
  }

  /**
   * Construct a (partial) `Event` model from a Typesense hit. Suitable for
   * the map-island, which only reads name, status, promo-region geometry,
   * and badge logo. The synthesized `bounds` is an approximation derived
   * from `bounds_center` + `bounds_radius_m`; the real bounds load via the
   * event detail flow when the user opens the event.
   */
  public getEventFromHit(hit: any): PkEvent | null {
    const preview = this.getEventPreviewFromHit(hit);
    if (!preview.id || preview.startSeconds === undefined) {
      return null;
    }

    const startSeconds = preview.startSeconds;
    const endSeconds = preview.endSeconds ?? preview.startSeconds;
    const boundsRadiusM = preview.boundsRadiusM ?? 0;
    const boundsCenter = preview.boundsCenter ?? preview.location;
    const markerLocation = preview.location;

    // Approximate bbox from center + radius. ~111km per degree of latitude;
    // longitude shrinks with cos(lat). Only used for "focus map on event"
    // fallbacks — the resolver loads the real bounds when the page mounts.
    const synthesizedBounds = boundsCenter
      ? SearchService._bboxFromCenterRadius(boundsCenter, boundsRadiusM)
      : undefined;

    const promoRegionCenter = markerLocation ?? preview.promoRegionCenter;
    const promoRegion =
      promoRegionCenter && preview.promoRegionRadiusM
        ? {
            center: {
              lat: promoRegionCenter[0],
              lng: promoRegionCenter[1],
            },
            radius_m: preview.promoRegionRadiusM,
          }
        : undefined;

    const schema: any = {
      name: preview.name,
      description: preview.description,
      slug: preview.slug,
      banner_src: preview.bannerSrc,
      banner_fit: preview.bannerFit,
      banner_accent_color: preview.bannerAccentColor,
      logo_src: preview.logoSrc,
      logo_fit: preview.logoFit,
      logo_background_color: preview.logoBackgroundColor,
      venue_string: preview.venueString ?? "",
      locality_string: preview.localityString,
      place_names: preview.placeNames,
      start: { seconds: startSeconds, nanoseconds: 0 },
      end: { seconds: endSeconds, nanoseconds: 0 },
      time_zone: preview.timeZone,
      timing: preview.timing,
      lifecycle_status: preview.lifecycleStatus,
      promo_starts_at:
        preview.promoStartsAtSeconds !== undefined
          ? { seconds: preview.promoStartsAtSeconds, nanoseconds: 0 }
          : undefined,
      url: preview.url,
      event_links: preview.eventLinks,
      livestream_live: preview.livestreamLive,
      ticket_options: preview.ticketOptions,
      is_free: preview.isFree,
      spot_ids: preview.spotIds,
      community_keys: preview.communityKeys,
      series_ids: preview.seriesIds,
      event_categories: preview.eventCategories,
      listing_tier: preview.listingTier,
      country_code: preview.countryCode,
      region_keys: preview.regionKeys,
      community_broadcast: preview.communityBroadcast,
      rsvp_counts: preview.rsvpCounts,
      series_roles: preview.seriesRoles,
      qualifies_to_keys: preview.qualifiesToKeys,
      required_qualifier_keys: preview.requiredQualifierKeys,
      location_raw: markerLocation
        ? {
            lat: markerLocation[0],
            lng: markerLocation[1],
          }
        : undefined,
      bounds: synthesizedBounds,
      promo_region: promoRegion,
      sponsor:
        preview.sponsorName ||
        preview.sponsorLogoSrc ||
        preview.sponsorLogoBackgroundColor
          ? {
              name: preview.sponsorName ?? "",
              logo_src: preview.sponsorLogoSrc,
              logo_fit: preview.sponsorLogoFit,
              logo_background_color: preview.sponsorLogoBackgroundColor,
            }
          : undefined,
      is_promoted: preview.isSponsored,
      is_sponsored: preview.isSponsored,
      has_organization: preview.hasOrganization,
      ...SearchService._organizerSchemaFromPreview(preview),
      has_venue_spot: preview.hasVenueSpot,
      venue_spot_count: preview.venueSpotCount,
      external_source: preview.externalProvider
        ? {
            provider: preview.externalProvider,
            url: preview.externalSourceUrl ?? "",
          }
        : undefined,
      published: true,
    };

    try {
      return new PkEvent(preview.id as any, schema, this._locale);
    } catch (err) {
      console.warn("[SearchService] failed to build Event from hit:", err);
      return null;
    }
  }

  /**
   * Text search across `events_v1`. Text relevance decides first; among
   * equally relevant Events, running and upcoming ones come before past
   * editions so a "Swiss Jam" query surfaces the coming year first.
   */
  public async searchEvents(
    query: string,
    limit = this.eventSearchParameters.per_page,
  ): Promise<EventSearchPreview[]> {
    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_EVENTS)
        .documents()
        .search({ q: query, ...this.eventSearchParameters, per_page: limit }, {});

      const hits = (result as any)?.hits ?? [];
      const previews: EventSearchPreview[] = hits
        .map((hit: any) => this.getEventPreviewFromHit(hit))
        .filter((p: EventSearchPreview) => p.id);
      const nowSeconds = Date.now() / 1000;
      return reorderWithinTiers(
        previews,
        (preview) => textMatchTier(preview.textMatch),
        (a, b) => compareEventsByTiming(a, b, nowSeconds),
      );
    } catch (error) {
      console.error("typesense events error:", error);
      return [];
    }
  }

  /**
   * Public event discovery query used by both the event list and calendar.
   * All filters execute in Typesense; Firestore is not part of this data path.
   */
  public async searchEventDiscovery(
    options: EventDiscoverySearchOptions = {},
  ): Promise<EventDiscoverySearchResult> {
    const page = Math.max(1, Math.trunc(options.page ?? 1));
    const perPage = Math.max(1, Math.min(250, Math.trunc(options.perPage ?? 24)));
    const query = options.query?.trim() || "*";
    const areaKeys = SearchService._uniqueFilterValues(options.areaKeys);
    const categories = SearchService._uniqueFilterValues(options.categories);
    const regionKeys = SearchService._uniqueFilterValues(options.regionKeys);
    const seriesIds = SearchService._uniqueFilterValues(options.seriesIds);
    const countryCodes = parseEventCountryCodes(options.countryCodes ?? []);
    const sortDirection =
      options.sort === "past" ? "desc" : "asc";
    const screenshotFixture = readScreenshotTrainPageFixture();
    if (screenshotFixture) {
      const items = (
        areaKeys.length > 0
          ? screenshotFixture.communityEvents
          : screenshotFixture.nearbyEvents
      ).slice(0, perPage);
      return {
        items,
        found: items.length,
        page,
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
    }
    const filters = SearchService._joinFilters([
      "published:=true",
      options.startsBeforeSeconds === undefined
        ? undefined
        : `start_seconds:<=${Math.trunc(options.startsBeforeSeconds)}`,
      options.endsAfterSeconds === undefined
        ? undefined
        : `end_seconds:>=${Math.trunc(options.endsAfterSeconds)}`,
      options.endsBeforeSeconds === undefined
        ? undefined
        : `end_seconds:<${Math.trunc(options.endsBeforeSeconds)}`,
      SearchService._arrayFilter("community_keys", areaKeys),
      SearchService._arrayFilter("event_categories", categories),
      SearchService._arrayFilter("series_ids", seriesIds),
      options.listingTiers?.length
        ? SearchService._arrayFilter("listing_tier", options.listingTiers)
        : undefined,
      SearchService._arrayFilter("region_keys", regionKeys),
      eventCountryTypesenseFilter(countryCodes),
    ]);
    const chronologicalSort = `start_seconds:${sortDirection}`;

    const search = (legacySchema: boolean) =>
      this.client
        .collections<TypesenseEventDocument>(this.TYPESENSE_COLLECTION_EVENTS)
        .documents()
        .search(
          {
            q: query,
            query_by: "name,slug,locality_string,localized_search_names,venue_string,description",
            query_by_weights: "6,5,4,4,3,1",
            filter_by: legacySchema
              ? SearchService._joinFilters([
                  "published:=true",
                  options.startsBeforeSeconds === undefined
                    ? undefined
                    : `start_seconds:<=${Math.trunc(options.startsBeforeSeconds)}`,
                  options.endsAfterSeconds === undefined
                    ? undefined
                    : `end_seconds:>=${Math.trunc(options.endsAfterSeconds)}`,
                  options.endsBeforeSeconds === undefined
                    ? undefined
                    : `end_seconds:<${Math.trunc(options.endsBeforeSeconds)}`,
                  SearchService._arrayFilter("community_keys", areaKeys),
                  SearchService._arrayFilter("event_categories", categories),
                  SearchService._arrayFilter("series_ids", seriesIds),
                  // The legacy schema lacks `country_code`; every event still has its country key.
                  SearchService._arrayFilter(
                    "community_keys",
                    countryCodes.map(eventCountryCommunityKey),
                  ),
                ])
              : filters,
            sort_by: chronologicalSort,
            facet_by: legacySchema
              ? "event_categories,series_ids,community_keys"
              : "event_categories,series_ids,community_keys,listing_tier,region_keys,country_code",
            max_facet_values: 100,
            per_page: perPage,
            page,
            highlight_fields: "none",
          },
          { abortSignal: options.abortSignal },
        );

    try {
      let legacySchema = false;
      let response;
      try {
        response = await search(false);
      } catch (error) {
        if (!SearchService._isMissingEventDiscoveryFacet(error)) throw error;
        console.warn(
          "Typesense event schema is awaiting event discovery facets; using legacy formal-event fallback.",
        );
        legacySchema = true;
        response = await search(true);
      }

      const previews = (response.hits ?? []).map((hit) =>
        this.getEventPreviewFromHit(hit),
      );
      // Until the new Typesense fields are deployed, the old schema can only
      // truthfully answer the Worldwide/Event view. Do not silently show an
      // unfiltered result set for a Community or region-specific request.
      const legacyQueryNeedsNewFields =
        !!options.regionKeys?.length ||
        (!!options.listingTiers?.length &&
          !options.listingTiers.includes("formal"));
      const compatiblePreviews =
        legacySchema && legacyQueryNeedsNewFields ? [] : previews;
      const invalidItems = compatiblePreviews.filter(
        (preview) =>
          !preview.id ||
          preview.startSeconds === undefined ||
          preview.endSeconds === undefined ||
          (preview.timing?.mode !== "date_only" && !preview.timeZone),
      );
      const items = compatiblePreviews
        .filter(
          (
            preview,
          ): preview is EventSearchPreview & {
            startSeconds: number;
            endSeconds: number;
            timeZone?: string;
          } =>
            !!preview.id &&
            preview.startSeconds !== undefined &&
            preview.endSeconds !== undefined &&
            (preview.timing?.mode === "date_only" || !!preview.timeZone),
        )
        .map((preview) => ({
          ...preview,
          lifecycleStatus: preview.lifecycleStatus ?? "planned",
          rsvpCounts:
            preview.rsvpCounts ?? SearchService._emptyRsvpCounts(),
        }) satisfies EventDiscoveryItem);

      return {
        items,
        found: legacySchema ? items.length : (response.found ?? items.length),
        page: response.page ?? page,
        facets: SearchService._readEventDiscoveryFacets(
          response.facet_counts,
        ),
        invalidItems,
        invalidItemCount: invalidItems.length,
      };
    } catch (error) {
      if (options.abortSignal?.aborted) throw error;
      console.error("typesense event discovery error:", error);
      throw error;
    }
  }

  public async searchAllEventDiscovery(
    options: Omit<EventDiscoverySearchOptions, "page" | "perPage">,
  ): Promise<EventDiscoverySearchResult> {
    const first = await this.searchEventDiscovery({
      ...options,
      page: 1,
      perPage: 250,
    });
    if (first.items.length + first.invalidItems.length >= first.found) {
      return first;
    }

    const items = [...first.items];
    const invalidItems = [...first.invalidItems];
    const pages = Math.ceil(first.found / 250);
    for (let page = 2; page <= pages; page += 1) {
      const result = await this.searchEventDiscovery({
        ...options,
        page,
        perPage: 250,
      });
      items.push(...result.items);
      invalidItems.push(...result.invalidItems);
    }
    return {
      ...first,
      items,
      invalidItems,
      invalidItemCount: invalidItems.length,
    };
  }

  /**
   * Audit every published event projection for fields required by discovery.
   * This deliberately ignores the active discovery query, filters, and date
   * window so the admin repair surface cannot hide an invalid event.
   */
  public async searchInvalidEventDiscovery(options: {
    abortSignal?: AbortSignal;
  } = {}): Promise<EventSearchPreview[]> {
    const result = await this.searchAllEventDiscovery({
      query: "*",
      sort: "calendar",
      abortSignal: options.abortSignal,
    });
    return result.invalidItems;
  }

  public async getEventPreviewsByIds(
    ids: readonly string[],
  ): Promise<EventSearchPreview[]> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return [];

    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_EVENTS)
        .documents()
        .search(
          {
            q: "*",
            query_by: "name",
            filter_by: SearchService._joinFilters([
              "published:!=false",
              `id:=[${uniqueIds.map(SearchService._quoteFilterValue).join(",")}]`,
            ]),
            sort_by: "start_seconds:asc",
            per_page: Math.min(uniqueIds.length, 250),
            page: 1,
            highlight_fields: "none",
          },
          {},
        );

      const order = new Map(uniqueIds.map((id, index) => [id, index]));
      return ((result as any)?.hits ?? [])
        .map((hit: any) => this.getEventPreviewFromHit(hit))
        .filter((preview: EventSearchPreview) => preview.id)
        .sort(
          (left: EventSearchPreview, right: EventSearchPreview) =>
            (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(right.id) ?? Number.MAX_SAFE_INTEGER),
        );
    } catch (error) {
      console.error("typesense events-by-id error:", error);
      return [];
    }
  }

  public async getEventsBySeries(
    seriesId: string,
    options: { includePast?: boolean; limit?: number } = {},
  ): Promise<EventSearchPreview[]> {
    const trimmedSeriesId = seriesId.trim();
    if (!trimmedSeriesId) return [];

    const nowSeconds = Math.floor(Date.now() / 1000);
    const limit = Math.max(1, Math.min(250, options.limit ?? 50));

    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_EVENTS)
        .documents()
        .search(
          {
            q: "*",
            query_by: "name",
            filter_by: SearchService._joinFilters([
              "published:!=false",
              `series_ids:=[${SearchService._quoteFilterValue(trimmedSeriesId)}]`,
              options.includePast ? undefined : `end_seconds:>=${nowSeconds}`,
            ]),
            sort_by: "start_seconds:asc",
            per_page: limit,
            page: 1,
            highlight_fields: "none",
          },
          {},
        );

      return ((result as any)?.hits ?? [])
        .map((hit: any) => this.getEventPreviewFromHit(hit))
        .filter((preview: EventSearchPreview) => preview.id);
    } catch (error) {
      console.error("typesense events-by-series error:", error);
      return [];
    }
  }

  public async getEventCardsByIds(ids: readonly string[]): Promise<PkEvent[]> {
    const uniqueIds = [...new Set(ids.filter(Boolean))];
    if (uniqueIds.length === 0) return [];

    try {
      const result = await this.client
        .collections(this.TYPESENSE_COLLECTION_EVENTS)
        .documents()
        .search(
          {
            q: "*",
            query_by: "name",
            filter_by: SearchService._joinFilters([
              "published:!=false",
              `id:=[${uniqueIds.map(SearchService._quoteFilterValue).join(",")}]`,
            ]),
            sort_by: "start_seconds:asc",
            per_page: Math.min(uniqueIds.length, 250),
            page: 1,
            highlight_fields: "none",
          },
          {},
        );

      const order = new Map(uniqueIds.map((id, index) => [id, index]));
      return ((result as any)?.hits ?? [])
        .map((hit: any) => this.getEventFromHit(hit))
        .filter((event: PkEvent | null): event is PkEvent => event !== null)
        .sort(
          (left: PkEvent, right: PkEvent) =>
            (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
            (order.get(right.id) ?? Number.MAX_SAFE_INTEGER),
        );
    } catch (error) {
      console.error("typesense event-cards-by-id error:", error);
      return [];
    }
  }

  /**
   * Load lightweight event candidates for the map island using Typesense's
   * geo-radius filter around the current viewport. Final relevance is still
   * checked on the client against the event's promo region.
   */
  public async searchEventsInBounds(
    bounds: google.maps.LatLngBounds,
    num: number = 30,
  ): Promise<PkEvent[]> {
    try {
      const result = await this.searchMapObjectsInBounds(bounds, {
        eventLimit: num,
        communityLimit: 1,
      });
      return result.events;
    } catch (error) {
      console.error("typesense events-in-bounds error:", error);
      return [];
    }
  }

  public async searchMapObjectsInBounds(
    bounds: google.maps.LatLngBounds,
    options: {
      eventLimit?: number;
      communityLimit?: number;
      includeCountryCommunities?: boolean;
      viewportZoom?: number;
      /** The map centre; adds the nearest Spot's country to the result. */
      nearestSpotTo?: google.maps.LatLngLiteral;
    } = {},
  ): Promise<MapViewportSearchResult> {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const bbox = SearchService._boundsToLiteral(bounds);
    const spotFilterBy = SearchService._spotViewportFilter(bbox);
    const promoFilterBy = SearchService._boundsOverlapFilter(
      "promo_bounds",
      bbox,
    );
    const communityFilterBy = SearchService._boundsOverlapFilter(
      "visibility_bounds",
      bbox,
    );
    const eventLimit = Math.max(1, Math.min(250, options.eventLimit ?? 30));
    // Event collections are small, and Typesense polygon filters have proven
    // brittle for Firestore-synced event geopoints. Fetch upcoming candidates
    // broadly, then apply the viewport geometry locally.
    const eventFetchLimit = 250;
    const communityLimit = Math.max(
      1,
      Math.min(250, options.communityLimit ?? 80),
    );
    const communityGroupBy = SearchService._tileGroupFieldsForZoom(
      options.viewportZoom,
    );
    const communityGroupingParams = communityGroupBy
      ? {
          group_by: communityGroupBy,
          group_limit: this.MAP_GROUP_LIMIT,
        }
      : {};
    const eventIncludeFields = [
      "id",
      "name",
      "slug",
      "venue_string",
      "locality_string",
      "place_names",
      "banner_src",
      "banner_fit",
      "banner_accent_color",
      "logo_src",
      "logo_fit",
      "logo_background_color",
      "sponsor.name",
      "sponsor.logo_src",
      "sponsor.logo_fit",
      "sponsor.logo_background_color",
      "is_promoted",
      "is_sponsored",
      "has_organization",
      "organizer_kind",
      "organizer_display_name",
      "organizer_organization_id",
      "organizer_organization_slug",
      "organizer_logo_url",
      "organizer_logo_background_color",
      "organizer_user_id",
      "organizer_user_avatar_url",
      "has_venue_spot",
      "venue_spot_count",
      "start_seconds",
      "end_seconds",
      // Without timing and time zone, map Events cannot tell date-only Events
      // from exact ones, so cards showed day boundaries as times.
      "active_until_seconds",
      "timing",
      "time_zone",
      "lifecycle_status",
      "listing_tier",
      "rsvp_counts",
      "promo_starts_at_seconds",
      "location",
      "location_raw",
      "bounds_center",
      "bounds_radius_m",
      "promo_radius_m",
      "promo_region_center",
      "promo_region_radius_m",
      "url",
      "event_links",
      "livestream_live",
      "ticket_options",
      "is_free",
      "spot_ids",
      "community_keys",
      "series_ids",
      "event_categories",
      "external_source.provider",
      "external_source.url",
    ].join(",");

    const communityIncludeFields = [
      "place_localization.names",
      "place_localization.region.names",
      "place_name_overrides",
      "communityKey",
      "scope",
      "displayName",
      "preferredSlug",
      "canonicalPath",
      "geography.countryCode",
      "geography.countryName",
      "geography.regionName",
      "geography.localityName",
      "counts.totalSpots",
      "bounds_center",
      "bounds_radius_m",
      "border.box",
      "border.query",
    ].join(",");
    const communitySearches = [
      {
        collection: this.TYPESENSE_COLLECTION_COMMUNITIES,
        q: "*",
        filter_by: SearchService._joinFilters([
          "published:!=false",
          "scope:=[locality]",
          communityFilterBy,
        ]),
        sort_by: "counts.totalSpots:desc",
        per_page: communityLimit,
        page: 1,
        include_fields: communityIncludeFields,
        highlight_fields: "none",
        ...communityGroupingParams,
      },
      ...(options.includeCountryCommunities
        ? [
            {
              collection: this.TYPESENSE_COLLECTION_COMMUNITIES,
              q: "*",
              filter_by: SearchService._joinFilters([
                "published:!=false",
                "scope:=[country]",
                communityFilterBy,
              ]),
              sort_by: "counts.totalSpots:desc",
              // All of them: a view of Europe alone has more than 20.
              per_page: 250,
              page: 1,
              include_fields: communityIncludeFields,
              highlight_fields: "none",
            },
          ]
        : []),
    ];
    const centre = options.nearestSpotTo;
    // One Spot, two fields: the nearest Spot tells which country the map centre
    // is in, even where the view itself has no Spots or communities.
    const nearestSpotSearches = centre
      ? [
          {
            collection: this.TYPESENSE_COLLECTION_SPOTS,
            q: "*",
            filter_by: `location:(${centre.lat.toFixed(5)}, ${centre.lng.toFixed(5)}, 500 km)`,
            sort_by: `location(${centre.lat.toFixed(5)}, ${centre.lng.toFixed(5)}):asc`,
            per_page: 1,
            page: 1,
            include_fields: "location,address.country.code",
            highlight_fields: "none",
          },
        ]
      : [];

    const response = await this.client.multiSearch.perform(
      {
        searches: [
          {
            collection: this.TYPESENSE_COLLECTION_SPOTS,
            q: "*",
            ...(spotFilterBy ? { filter_by: spotFilterBy } : {}),
            sort_by: this.SPOT_SORT_BY_RATING,
            per_page: 1,
            page: 1,
            include_fields: "id",
            highlight_fields: "none",
          },
          {
            collection: this.TYPESENSE_COLLECTION_EVENTS,
            q: "*",
            filter_by: SearchService._joinFilters([
              "published:!=false",
              `end_seconds:>=${nowSeconds}`,
            ]),
            sort_by: "start_seconds:asc",
            per_page: eventFetchLimit,
            page: 1,
            include_fields: eventIncludeFields,
            highlight_fields: "none",
          },
          {
            collection: this.TYPESENSE_COLLECTION_EVENTS,
            q: "*",
            filter_by: SearchService._joinFilters([
              "published:!=false",
              `end_seconds:>=${nowSeconds}`,
              "promo_radius_m:>0",
              promoFilterBy,
            ]),
            sort_by: "start_seconds:asc",
            per_page: eventLimit,
            page: 1,
            include_fields: eventIncludeFields,
            highlight_fields: "none",
          },
          ...communitySearches,
          ...nearestSpotSearches,
        ],
      } as any,
      {},
      {},
    );

    const results = ((response as any)?.results ?? []) as any[];
    const spotsResult = results[0] ?? {};
    const eventsResult = results[1] ?? {};
    const promoEventsResult = results[2] ?? {};
    const communitiesResult = results[3] ?? {};
    const countryCommunitiesResult = options.includeCountryCommunities ? results[4] ?? {} : {};
    const nearestSpot = centre
      ? SearchService._readCountryEvidence(results[3 + communitySearches.length])
      : undefined;
    const eventCandidates = ((eventsResult.hits ?? []) as any[])
      .map((hit) => this.getEventFromHit(hit))
      .filter((event): event is PkEvent => !!event);
    const events = (
      bbox.coversWorld
        ? eventCandidates
        : eventCandidates.filter((event) =>
            SearchService._eventIntersectsViewport(event, bbox),
          )
    ).slice(0, eventLimit);
    const promoEvents = ((promoEventsResult.hits ?? []) as any[])
      .map((hit) => this.getEventFromHit(hit))
      .filter((event): event is PkEvent => !!event);
    const communities = [
      ...SearchService._flattenTypesenseHits(communitiesResult),
      ...SearchService._flattenTypesenseHits(countryCommunitiesResult),
    ].map((hit) => this.getCommunityPreviewFromHit(hit));

    return {
      counts: {
        spots: SearchService._readFound(spotsResult),
        events: bbox.coversWorld
          ? SearchService._readFound(eventsResult)
          : events.length,
        communities:
          SearchService._readFound(communitiesResult) +
          SearchService._readFound(countryCommunitiesResult),
      },
      events,
      promoEvents,
      communities,
      ...(nearestSpot ? { nearestSpot } : {}),
    };
  }

  private static _readCountryEvidence(result: unknown): MapViewportSearchResult["nearestSpot"] {
    const document = (result as { hits?: { document?: unknown }[] } | undefined)?.hits?.[0]?.document as
      | { location?: unknown; address?: { country?: { code?: unknown } } }
      | undefined;
    const countryCode = document?.address?.country?.code;
    const location = Array.isArray(document?.location) ? document.location : undefined;
    if (typeof countryCode !== "string" || !countryCode || !location) return undefined;
    const [lat, lng] = location;
    return typeof lat === "number" && typeof lng === "number" ? { countryCode, lat, lng } : undefined;
  }

  private static _readFound(result: unknown): number {
    const groupedHits = (result as { grouped_hits?: unknown } | null)
      ?.grouped_hits;
    if (Array.isArray(groupedHits)) {
      const groupedFound = groupedHits.reduce(
        (total, group) => {
          const found = (group as { found?: unknown } | null)?.found;
          if (typeof found !== "number" || !Number.isFinite(found)) {
            return total;
          }

          return { sawFound: true, count: total.count + found };
        },
        { sawFound: false, count: 0 },
      );

      if (groupedFound.sawFound) {
        return groupedFound.count;
      }
    }

    const found = SearchService._readTopLevelFound(result);
    return found;
  }

  private static _readTopLevelFound(result: unknown): number {
    const found = (result as { found?: unknown } | null)?.found;
    return typeof found === "number" && Number.isFinite(found) ? found : 0;
  }

  private static _joinFilters(
    filters: Array<string | undefined>,
  ): string | undefined {
    const activeFilters = filters.filter(
      (filter): filter is string => typeof filter === "string" && !!filter,
    );
    return activeFilters.length > 0 ? activeFilters.join(" && ") : undefined;
  }

  private static _quoteFilterValue(value: string): string {
    return `\`${value.replace(/[`\\]/g, "\\$&")}\``;
  }

  private static _uniqueFilterValues(
    values: readonly string[] | undefined,
  ): string[] {
    return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
  }

  private static _arrayFilter(
    field: string,
    values: readonly string[],
  ): string | undefined {
    return values.length === 0
      ? undefined
      : `${field}:=[${values
          .map(SearchService._quoteFilterValue)
          .join(",")}]`;
  }

  private static _formatGeoFilterCoordinate(value: number): string {
    return Number.isFinite(value) ? value.toFixed(6) : String(value);
  }

  private static _boundsToLiteral(bounds: google.maps.LatLngBounds): {
    north: number;
    south: number;
    east: number;
    west: number;
    crossesAntimeridian: boolean;
    coversWorld: boolean;
  } {
    const north = bounds.getNorthEast().lat();
    const south = bounds.getSouthWest().lat();
    const rawEast = bounds.getNorthEast().lng();
    const rawWest = bounds.getSouthWest().lng();
    const east = SearchService._normalizeLongitude(rawEast);
    const west = SearchService._normalizeLongitude(rawWest);
    const crossesAntimeridian = west > east;
    const longitudeSpan = crossesAntimeridian ? east + 360 - west : east - west;
    const rawLongitudeSpan = Math.abs(rawEast - rawWest);
    const wrapsFullWorld =
      Math.abs(rawEast - rawWest) < 1e-9 && Math.abs(north - south) > 1e-9;

    return {
      north,
      south,
      east,
      west,
      crossesAntimeridian,
      coversWorld:
        wrapsFullWorld || rawLongitudeSpan >= 340 || longitudeSpan >= 340,
    };
  }

  private static _normalizeLongitude(lng: number): number {
    const normalized = ((((lng + 180) % 360) + 360) % 360) - 180;
    return normalized === -180 && lng > 0 ? 180 : normalized;
  }

  private static _spotViewportFilter(bbox: {
    north: number;
    south: number;
    east: number;
    west: number;
    coversWorld: boolean;
    crossesAntimeridian: boolean;
  }): string | undefined {
    return SearchService._geoViewportFilter("location", bbox);
  }

  private static _geoViewportFilter(
    field: string,
    bbox: {
      north: number;
      south: number;
      east: number;
      west: number;
      coversWorld: boolean;
      crossesAntimeridian: boolean;
    },
  ): string | undefined {
    if (bbox.coversWorld) {
      return undefined;
    }

    const intervals = SearchService._viewportLongitudeIntervals(bbox);
    const filters = intervals.map(([west, east]) =>
      SearchService._geoRectangleFilter(
        field,
        bbox.north,
        bbox.south,
        west,
        east,
      ),
    );

    return filters.length === 1 ? filters[0] : `(${filters.join(" || ")})`;
  }

  private static _viewportLongitudeIntervals(bbox: {
    east: number;
    west: number;
    crossesAntimeridian: boolean;
  }): Array<[number, number]> {
    if (bbox.crossesAntimeridian) {
      return [
        ...SearchService._splitWideLongitudeInterval(bbox.west, 180),
        ...SearchService._splitWideLongitudeInterval(-180, bbox.east),
      ];
    }

    const longitudeSpan = bbox.east - bbox.west;
    if (longitudeSpan > 180 && bbox.west < 0 && bbox.east > 0) {
      return [
        [bbox.west, 0],
        [0, bbox.east],
      ];
    }

    return [[bbox.west, bbox.east]];
  }

  private static _splitWideLongitudeInterval(
    west: number,
    east: number,
  ): Array<[number, number]> {
    const longitudeSpan = east - west;
    if (longitudeSpan <= 180) {
      return [[west, east]];
    }

    const intervalCount = Math.ceil(longitudeSpan / 180);
    const intervalWidth = longitudeSpan / intervalCount;

    return Array.from({ length: intervalCount }, (_, index) => [
      west + intervalWidth * index,
      index === intervalCount - 1 ? east : west + intervalWidth * (index + 1),
    ]);
  }

  private static _geoRectangleFilter(
    field: string,
    north: number,
    south: number,
    west: number,
    east: number,
  ): string {
    const latLongPairList = [
      north,
      east,
      south,
      east,
      south,
      west,
      north,
      west,
    ].map((num) => (Math.round(num * 1000) / 1000).toString());

    return `${field}:(${latLongPairList.join(", ")})`;
  }

  private static _eventIntersectsViewport(
    event: PkEvent,
    bbox: {
      north: number;
      south: number;
      east: number;
      west: number;
      coversWorld: boolean;
      crossesAntimeridian: boolean;
    },
  ): boolean {
    if (bbox.coversWorld) return true;
    if (
      event.location &&
      SearchService._pointInViewport(event.location, bbox)
    ) {
      return true;
    }
    if (!event.bounds) return false;

    return SearchService._boundsIntersectViewport(event.bounds, bbox);
  }

  private static _pointInViewport(
    point: { lat: number; lng: number },
    bbox: {
      north: number;
      south: number;
      east: number;
      west: number;
      crossesAntimeridian: boolean;
    },
  ): boolean {
    if (
      !Number.isFinite(point.lat) ||
      !Number.isFinite(point.lng) ||
      point.lat < bbox.south ||
      point.lat > bbox.north
    ) {
      return false;
    }

    if (bbox.crossesAntimeridian) {
      return point.lng >= bbox.west || point.lng <= bbox.east;
    }

    return point.lng >= bbox.west && point.lng <= bbox.east;
  }

  private static _boundsIntersectViewport(
    bounds: { north: number; south: number; east: number; west: number },
    bbox: {
      north: number;
      south: number;
      east: number;
      west: number;
      crossesAntimeridian: boolean;
    },
  ): boolean {
    if (bounds.south > bbox.north || bounds.north < bbox.south) return false;

    const viewportIntervals = bbox.crossesAntimeridian
      ? [
          [bbox.west, 180],
          [-180, bbox.east],
        ]
      : [[bbox.west, bbox.east]];
    const boundsCrossAntimeridian = bounds.west > bounds.east;
    const boundsIntervals = boundsCrossAntimeridian
      ? [
          [bounds.west, 180],
          [-180, bounds.east],
        ]
      : [[bounds.west, bounds.east]];

    return boundsIntervals.some(([boundsWest, boundsEast]) =>
      viewportIntervals.some(
        ([viewportWest, viewportEast]) =>
          boundsWest <= viewportEast && boundsEast >= viewportWest,
      ),
    );
  }

  private static _boundsOverlapFilter(
    fieldPrefix: string,
    bbox: {
      north: number;
      south: number;
      east: number;
      west: number;
      coversWorld: boolean;
      crossesAntimeridian: boolean;
    },
  ): string | undefined {
    if (bbox.coversWorld) {
      return undefined;
    }

    const latFilter = [
      `${fieldPrefix}_north:>=${bbox.south}`,
      `${fieldPrefix}_south:<=${bbox.north}`,
    ].join(" && ");

    if (bbox.crossesAntimeridian) {
      return [
        latFilter,
        `(${fieldPrefix}_east:>=${bbox.west} || ${fieldPrefix}_west:<=${bbox.east})`,
      ].join(" && ");
    }

    return [
      latFilter,
      `${fieldPrefix}_east:>=${bbox.west}`,
      `${fieldPrefix}_west:<=${bbox.east}`,
    ].join(" && ");
  }

  // --- Typesense field readers (defensive: hits may come back with either
  // nested `geography.x` objects or dotted top-level keys depending on the
  // Firebase Extension version, hence the dual-path lookups elsewhere) ---

  /** Server-copied town names; Typesense returns them as a nested object. */
  private static _readPlaceNames(value: unknown): PlaceLabelNames | undefined {
    if (!value || typeof value !== "object") return undefined;
    const names = value as Partial<PlaceLabelNames>;
    const strings = (input: unknown) =>
      input && typeof input === "object"
        ? Object.fromEntries(Object.entries(input).filter(([, name]) => typeof name === "string" && name))
        : {};
    const locality = strings(names.locality) as Record<string, string>;
    if (typeof names.key !== "string" || !Object.keys(locality).length) return undefined;
    const region = strings(names.region) as Record<string, string>;
    return { key: names.key, locality, ...(Object.keys(region).length ? { region } : {}) };
  }

  private static _readGeopoint(value: unknown): [number, number] | undefined {
    if (Array.isArray(value) && value.length >= 2) {
      const lat = Number(value[0]);
      const lng = Number(value[1]);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return [lat, lng];
    }
    if (value && typeof value === "object") {
      const point = value as {
        lat?: unknown;
        lng?: unknown;
        latitude?: unknown;
        longitude?: unknown;
        _latitude?: unknown;
        _longitude?: unknown;
      };
      const lat = Number(point.lat ?? point.latitude ?? point._latitude);
      const lng = Number(point.lng ?? point.longitude ?? point._longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng)) return [lat, lng];
    }
    return undefined;
  }

  private static _readLatLngLiteral(
    value: unknown,
  ): { lat: number; lng: number } | undefined {
    const point = SearchService._readGeopoint(value);
    return point ? { lat: point[0], lng: point[1] } : undefined;
  }

  private static _readLatLngList(
    value: unknown,
  ): { lat: number; lng: number }[] | undefined {
    if (!Array.isArray(value)) return undefined;

    const points = value
      .map((point) => SearchService._readLatLngLiteral(point))
      .filter((point): point is { lat: number; lng: number } => !!point);

    return points.length > 0 ? points : undefined;
  }

  private static _readFloat(value: unknown): number | undefined {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? n : undefined;
  }

  private static _readInt(value: unknown): number | undefined {
    const n = typeof value === "number" ? value : Number(value);
    return Number.isFinite(n) ? Math.trunc(n) : undefined;
  }

  // Building an Intl.DateTimeFormat per hit cost tens of ms per map pan on
  // Android; the answer per zone never changes.
  private static readonly _timeZoneValidity = new Map<string, boolean>();

  private static _readTimeZone(value: unknown): string | undefined {
    if (typeof value !== "string" || value.length === 0) return undefined;
    let valid = SearchService._timeZoneValidity.get(value);
    if (valid === undefined) {
      try {
        // The constructor throws a RangeError for an unknown zone.
        new Intl.DateTimeFormat("en", { timeZone: value });
        valid = true;
      } catch {
        valid = false;
      }
      SearchService._timeZoneValidity.set(value, valid);
    }
    return valid ? value : undefined;
  }

  private static _readEventTiming(value: unknown): EventTimingSchema | undefined {
    if (!value || typeof value !== "object") return undefined;
    const timing = value as Record<string, unknown>;
    if (
      typeof timing["start_date"] !== "string" ||
      (timing["mode"] !== "date_only" &&
        timing["mode"] !== "exact" &&
        timing["mode"] !== "open_end")
    ) {
      return undefined;
    }
    return {
      start_date: timing["start_date"],
      end_date:
        typeof timing["end_date"] === "string"
          ? timing["end_date"]
          : undefined,
      start_time:
        typeof timing["start_time"] === "string"
          ? timing["start_time"]
          : undefined,
      end_time:
        typeof timing["end_time"] === "string"
          ? timing["end_time"]
          : undefined,
      mode: timing["mode"],
    };
  }

  /**
   * Rebuild the event-document organizer fields from a preview so the
   * `Event` model built from a hit resolves `organizerName` as usual.
   */
  private static _organizerSchemaFromPreview(
    preview: EventSearchPreview,
  ): Pick<PkEventSchema, "organizer" | "organizer_user" | "organizer_name"> {
    switch (preview.organizerKind) {
      case "organization":
        return preview.organizerOrganizationId
          ? {
              organizer: {
                type: "organization",
                organization: {
                  id: preview.organizerOrganizationId,
                  name: preview.organizerName ?? "",
                  slug:
                    preview.organizerSlug ?? preview.organizerOrganizationId,
                  logo_url: preview.organizerLogoSrc,
                  logo_background_color: preview.organizerLogoBackgroundColor,
                },
              },
            }
          : {};
      case "user":
        return preview.organizerUserId
          ? {
              organizer_user: {
                uid: preview.organizerUserId,
                display_name: preview.organizerName,
                profile_picture: preview.organizerAvatarSrc,
              },
            }
          : {};
      case "name":
        return preview.organizerName
          ? { organizer_name: preview.organizerName }
          : {};
      default:
        return {};
    }
  }

  private static _emptyRsvpCounts(): EventRSVPCountsSchema {
    return { going: 0, interested: 0, notgoing: 0, total: 0 };
  }

  private static _readEventDiscoveryFacets(
    facets:
      | Array<{
          field_name: string;
          counts: Array<{ value: string; count: number }>;
        }>
      | undefined,
  ): EventDiscoveryFacets {
    const values = (field: string): EventDiscoveryFacetValue[] =>
      facets
        ?.find((facet) => facet.field_name === field)
        ?.counts.map(({ value, count }) => ({ value, count })) ?? [];
    return {
      categories: values("event_categories"),
      series: values("series_ids"),
      communities: values("community_keys"),
      listingTiers: values("listing_tier"),
      regions: values("region_keys"),
      countries: mergeEventCountryFacets(
        values("community_keys"),
        values("country_code"),
      ),
    };
  }

  private static _isEventRegionKey(value: unknown): value is EventRegionKey {
    return (
      value === "africa" ||
      value === "asia" ||
      value === "europe" ||
      value === "north-america" ||
      value === "south-america" ||
      value === "oceania"
    );
  }

  private static _isMissingEventDiscoveryFacet(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error);
    return (
      (message.includes("Could not find a facet field") ||
        message.includes("Could not find a filter field")) &&
      ["listing_tier", "region_keys", "country_code"].some(
        (field) => message.includes(field),
      )
    );
  }

  private static _readRsvpCounts(
    doc: Record<string, unknown> | undefined,
  ): EventRSVPCountsSchema | undefined {
    if (!doc) return undefined;
    const nested =
      doc["rsvp_counts"] && typeof doc["rsvp_counts"] === "object"
        ? (doc["rsvp_counts"] as Record<string, unknown>)
        : {};
    const going = SearchService._readInt(
      nested["going"] ?? doc["rsvp_counts.going"],
    );
    const interested = SearchService._readInt(
      nested["interested"] ?? doc["rsvp_counts.interested"],
    );
    const notgoing = SearchService._readInt(
      nested["notgoing"] ?? doc["rsvp_counts.notgoing"],
    );
    const total = SearchService._readInt(
      nested["total"] ?? doc["rsvp_counts.total"],
    );
    if (
      going === undefined &&
      interested === undefined &&
      notgoing === undefined &&
      total === undefined
    ) {
      return undefined;
    }

    return {
      going: going ?? 0,
      interested: interested ?? 0,
      notgoing: notgoing ?? 0,
      total: total ?? (going ?? 0) + (interested ?? 0) + (notgoing ?? 0),
    };
  }

  private static _bboxFromCenterRadius(
    center: [number, number],
    radiusM: number,
  ): { north: number; south: number; east: number; west: number } {
    const radius = Math.max(0, radiusM);
    const dLat = radius / 111000;
    const cosLat = Math.cos((center[0] * Math.PI) / 180) || 1e-6;
    const dLng = radius / (111000 * cosLat);
    return {
      north: center[0] + dLat,
      south: center[0] - dLat,
      east: center[1] + dLng,
      west: center[1] - dLng,
    };
  }

  public async searchSpotsOnly(query: string) {
    let searchParams = { q: query, ...this.spotSearchParameters };

    const typesenseSpotSearchResults = await this.client
      .collections(this.TYPESENSE_COLLECTION_SPOTS)
      .documents()
      .search(searchParams, {});

    const hits = this.sortHitsByPriorityThenMedia(
      (typesenseSpotSearchResults as any).hits || [],
    );

    // Attach preview
    const spotsWithPreview = hits.map((hit: any) => {
      hit.preview = this.getSpotPreviewFromHit(hit);
      return hit;
    });

    return {
      communities: [] as CommunitySearchPreview[],
      spots: {
        hits: spotsWithPreview,
        found: (typesenseSpotSearchResults as any).found,
      },
      places: null,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function readBorderBox(value: unknown): CommunityBorderSchema["box"] | undefined {
  const { north, south, east, west } = (value ?? {}) as Record<string, unknown>;
  return [north, south, east, west].every((side) => Number.isFinite(side))
    ? ({ north, south, east, west } as CommunityBorderSchema["box"])
    : undefined;
}

function readCommunityBorder(value: unknown): CommunityBorderSchema | undefined {
  const { box, rings, sources, query } = (value ?? {}) as Record<string, unknown>;
  const bounds = readBorderBox(box);
  if (!bounds || !Array.isArray(rings) || !Array.isArray(sources)) return undefined;
  return {
    box: bounds,
    rings: rings.filter((ring): ring is string => typeof ring === "string"),
    sources: sources as BorderSource[],
    query: readString(query) ?? "",
  };
}

function readEventLinkKind(value: unknown): EventLinkKind {
  return (
    value === "website" ||
    value === "tickets" ||
    value === "schedule" ||
    value === "results" ||
    value === "livestream" ||
    value === "other"
  )
    ? value
    : "other";
}

function readEventLinks(value: unknown): EventLinkSchema[] {
  if (!Array.isArray(value)) return [];
  return value.reduce<EventLinkSchema[]>((links, item) => {
    if (!isRecord(item)) return links;
    const label = readString(item["label"]);
    const url = readString(item["url"]);
    if (!label || !url) return links;
    links.push({
      label,
      url,
      kind: readEventLinkKind(item["kind"]),
      primary: item["primary"] === true || undefined,
      provider: readString(item["provider"]),
    });
    return links;
  }, []);
}

function readTicketAvailability(
  value: unknown,
): EventTicketAvailability | undefined {
  return (
    value === "available" ||
    value === "coming_soon" ||
    value === "sold_out" ||
    value === "waitlist" ||
    value === "ended"
  )
    ? value
    : undefined;
}

function readTicketBadge(value: unknown): EventTicketBadge | undefined {
  return (
    value === "early_bird" ||
    value === "discount" ||
    value === "regular" ||
    value === "late" ||
    value === "member"
  )
    ? value
    : undefined;
}

function readTicketPrice(
  value: unknown,
): EventTicketOptionSchema["price"] | undefined {
  if (!isRecord(value)) return undefined;
  const currency = readString(value["currency"]);
  if (!currency) return undefined;

  if (typeof value["amount"] === "number" && Number.isFinite(value["amount"])) {
    return {
      amount: value["amount"],
      currency,
    };
  }

  if (
    typeof value["min_amount"] === "number" &&
    Number.isFinite(value["min_amount"]) &&
    typeof value["max_amount"] === "number" &&
    Number.isFinite(value["max_amount"])
  ) {
    return {
      min_amount: value["min_amount"],
      max_amount: value["max_amount"],
      currency,
    };
  }

  return undefined;
}

function readFixedTicketPrice(
  value: unknown,
): EventTicketOptionSchema["original_price"] | undefined {
  const price = readTicketPrice(value);
  return price && "amount" in price ? price : undefined;
}

function readEventTicketOptions(value: unknown): EventTicketOptionSchema[] {
  if (!Array.isArray(value)) return [];
  return value.reduce<EventTicketOptionSchema[]>((tickets, item, index) => {
    if (!isRecord(item)) return tickets;
    const label = readString(item["label"]);
    if (!label) return tickets;
    tickets.push({
      id: readString(item["id"]) ?? `ticket-${index + 1}`,
      label,
      description: readString(item["description"]),
      url: readString(item["url"]),
      price: readTicketPrice(item["price"]),
      original_price: readFixedTicketPrice(item["original_price"]),
      availability: readTicketAvailability(item["availability"]),
      badge: readTicketBadge(item["badge"]),
    });
    return tickets;
  }, []);
}

export interface CommunitySearchPreview {
  id: string;
  communityKey: string;
  slug: string;
  displayName: string;
  scope?: "country" | "region" | "locality";
  countryCode?: string;
  countryName?: string;
  regionName?: string;
  localityName?: string;
  totalSpots: number;
  imageUrl?: string;
  canonicalPath?: string;
  mergedCommunityKeys?: string[];
  boundsCenter?: [number, number];
  boundsRadiusM?: number;
  /** What the map shows when the community opens. Missing where no border is known. */
  borderBox?: CommunityBorderSchema["box"];
  /** Loads the exact border, before the page with the towns is there. */
  borderQuery?: string;
  /** Present on search hits only; used to compare relevance across sections. */
  textMatch?: SearchTextMatch;
}

export interface MapViewportObjectCounts {
  spots: number;
  events: number;
  communities: number;
}

export interface MapViewportSearchResult {
  counts: MapViewportObjectCounts;
  events: PkEvent[];
  promoEvents: PkEvent[];
  communities: CommunitySearchPreview[];
  /** The Spot nearest to the requested map centre, for country selection. */
  nearestSpot?: { countryCode: string; lat: number; lng: number };
}

export interface EventSearchPreview {
  id: string;
  slug?: string;
  name: string;
  description?: string;
  venueString?: string;
  localityString?: string;
  /** Localized town names, for display only. */
  placeNames?: PlaceLabelNames;
  bannerSrc?: string;
  bannerFit?: "cover" | "contain";
  bannerAccentColor?: string;
  logoSrc?: string;
  logoFit?: "cover" | "contain";
  logoBackgroundColor?: string;
  sponsorName?: string;
  sponsorLogoSrc?: string;
  sponsorLogoFit?: "cover" | "contain";
  sponsorLogoBackgroundColor?: string;
  isSponsored: boolean;
  /** Not published yet. Only loaded events can be drafts, search hits never are. */
  isDraft?: boolean;
  /** Legacy flag; true for an organization organizer. */
  hasOrganization: boolean;
  /**
   * Who hosts the event. Undefined when the event names no organizer; a
   * community-tier event without one reads as organized by the community.
   */
  organizerKind?: EventOrganizerKind;
  /** Organization name, community member name, or plain organizer name. */
  organizerName?: string;
  organizerOrganizationId?: string;
  /** Organization slug, for linking to the organization page. */
  organizerSlug?: string;
  organizerLogoSrc?: string;
  organizerLogoBackgroundColor?: string;
  /** Community organizer's user id, for linking to the profile. */
  organizerUserId?: string;
  organizerAvatarSrc?: string;
  hasVenueSpot: boolean;
  venueSpotCount: number;
  /** Unix seconds; undefined only if the indexer hasn't run yet. */
  startSeconds?: number;
  endSeconds?: number;
  activeUntilSeconds?: number;
  timing?: EventTimingSchema;
  timeZone?: string;
  lifecycleStatus?: EventLifecycleStatus;
  promoStartsAtSeconds?: number;
  location?: [number, number];
  boundsCenter?: [number, number];
  boundsRadiusM?: number;
  promoRegionCenter?: [number, number];
  promoRegionRadiusM?: number;
  externalProvider?: string;
  externalSourceUrl?: string;
  url?: string;
  eventLinks: EventLinkSchema[];
  livestreamLive?: boolean;
  ticketOptions: EventTicketOptionSchema[];
  /** Marked as free to attend. Otherwise the price may be unknown. */
  isFree?: boolean;
  spotIds: string[];
  communityKeys: string[];
  seriesIds: string[];
  eventCategories: string[];
  listingTier: EventListingTier;
  countryCode?: string;
  regionKeys: EventRegionKey[];
  communityBroadcast: EventCommunityBroadcastMode;
  kind?: EventKind;
  rsvpCounts?: EventRSVPCountsSchema;
  seriesRoles: string[];
  qualifiesToKeys: string[];
  requiredQualifierKeys: string[];
  /** Present on search hits only; used to compare relevance across sections. */
  textMatch?: SearchTextMatch;
}

type TypesenseEventDocument = Record<string, unknown> & {
  id: string;
  name: string;
  start_seconds: number;
  end_seconds: number;
  time_zone?: string;
  published: boolean;
};

export type EventDiscoverySort = "upcoming" | "past" | "calendar";

export interface EventDiscoverySearchOptions {
  query?: string;
  startsBeforeSeconds?: number;
  endsAfterSeconds?: number;
  endsBeforeSeconds?: number;
  areaKeys?: readonly string[];
  categories?: readonly EventCategory[];
  listingTiers?: readonly EventListingTier[];
  regionKeys?: readonly EventRegionKey[];
  /** ISO 3166-1 alpha-2 codes; matches `country_code` or the `country:xx` key. */
  countryCodes?: readonly string[];
  seriesIds?: readonly string[];
  sort?: EventDiscoverySort;
  page?: number;
  perPage?: number;
  abortSignal?: AbortSignal;
}

export interface EventDiscoveryFacetValue {
  value: string;
  count: number;
}

export interface EventDiscoveryFacets {
  categories: EventDiscoveryFacetValue[];
  series: EventDiscoveryFacetValue[];
  communities: EventDiscoveryFacetValue[];
  listingTiers: EventDiscoveryFacetValue[];
  regions: EventDiscoveryFacetValue[];
  /** Uppercase ISO codes merged from `country_code` and `country:xx` keys. */
  countries: EventDiscoveryFacetValue[];
}

export interface EventDiscoveryItem extends EventSearchPreview {
  startSeconds: number;
  endSeconds: number;
  timeZone?: string;
  lifecycleStatus: EventLifecycleStatus;
  rsvpCounts: EventRSVPCountsSchema;
}

export interface EventDiscoverySearchResult {
  items: EventDiscoveryItem[];
  found: number;
  page: number;
  facets: EventDiscoveryFacets;
  invalidItems: EventSearchPreview[];
  invalidItemCount: number;
}

interface ScreenshotTrainPageFixture {
  nearbyEvents: EventDiscoveryItem[];
  communityEvents: EventDiscoveryItem[];
  spots: SpotPreviewData[];
  communities: CommunitySearchPreview[];
}

function readScreenshotTrainPageFixture(): ScreenshotTrainPageFixture | null {
  const fixture = (
    globalThis as typeof globalThis & {
      __PKSPOT_SCREENSHOT_TRAIN_PAGE__?: ScreenshotTrainPageFixture;
    }
  ).__PKSPOT_SCREENSHOT_TRAIN_PAGE__;
  return fixture ?? null;
}
