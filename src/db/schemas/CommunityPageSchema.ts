import type { Timestamp } from "firebase/firestore";
import type { LocaleMap } from "../models/Interfaces";
import { EventCardPreviewSchema } from "./EventSchema";
import { SpotPreviewData } from "./SpotPreviewData";

export type CommunityScope = "country" | "region" | "locality";

/** First-level administrative region resolved through the town's provider hierarchy. */
export interface CommunityRegionLocalization {
  geonamesId: number;
  countryCode: string;
  names: Record<string, string>;
}

/** Server-owned enrichment; never changes keys, slugs, or geographic identity. */
export interface CommunityPlaceLocalization {
  source: "geonames";
  geonamesId: number;
  /** Public town centroid supplied by GeoNames, never an entity location. */
  center?: [number, number];
  names: Record<string, string>;
  /** Version 2 includes an administrative-region lookup, even when none exists. */
  version?: 2;
  region?: CommunityRegionLocalization;
  fingerprint: string;
  updatedAtMs: number;
}

/** A town whose border belongs to the area of a community. */
export interface CommunityTownSchema {
  geonames_id: number;
  /** `[lat, lng]`, accurate to about 10 km. Only tells the geo Worker where to look for the border. */
  near: [number, number];
}

export interface CommunityGeographySchema {
  countryCode?: string;
  countryName?: string;
  countryLocalName?: string;
  countrySlug?: string;
  regionCode?: string;
  regionName?: string;
  regionLocalName?: string;
  regionSlug?: string;
  localityName?: string;
  localityLocalName?: string;
  localitySlug?: string;
}

export interface CommunityBreadcrumbSchema {
  name: string;
  path: string;
}

export interface CommunityRelationshipsSchema {
  parentKeys: string[];
  childKeys: string[];
  relatedKeys: string[];
}

export interface CommunityLinksSchema {
  whatsapp?: string | null;
  telegram?: string | null;
  instagram?: string | null;
  discord?: string | null;
}

export interface CommunityListItemSchema {
  name: string;
  url?: string | null;
}

export type CommunityInfoCardCategory =
  | "jams"
  | "chat"
  | "classes"
  | "safety"
  | "spots"
  | "events"
  | "other";

export type CommunityInfoCardDisclosure =
  | "none"
  | "classes"
  | "paid-partnership"
  | "shop";

export type CommunityLocalizedTextSchema = LocaleMap | Record<string, string>;

export type CommunityInfoCardCta =
  | {
      label: CommunityLocalizedTextSchema;
      target: "spot";
      spotId: string;
    }
  | {
      label: CommunityLocalizedTextSchema;
      target: "event";
      eventId: string;
    }
  | {
      label: CommunityLocalizedTextSchema;
      target: "url";
      url: string;
    };

export interface CommunityInfoCardSchema {
  id: string;
  title: CommunityLocalizedTextSchema;
  body?: CommunityLocalizedTextSchema;
  icon?: string;
  category?: CommunityInfoCardCategory;
  cta?: CommunityInfoCardCta;
  ctaVisibility?: "public" | "signed-in";
  commercialDisclosure?: CommunityInfoCardDisclosure;
  priority?: number;
  visibility?: "public" | "hidden";
  origin_community_key?: string;
}

export interface CommunityPrivateInfoSchema {
  infoCards?: CommunityInfoCardSchema[];
}

export type CommunityMergeInfoCardMode = "move" | "copy" | "skip";
export type CommunityMergeStatus = "pending" | "active" | "failed";

export interface CommunityMergeIntoSchema {
  target_community_key: string;
  info_cards?: CommunityMergeInfoCardMode;
  status?: CommunityMergeStatus;
  requested_at?: Timestamp | { seconds: number; nanoseconds: number };
  applied_at?: Timestamp | { seconds: number; nanoseconds: number };
  error?: string;
}

export interface CommunityChildSummarySchema {
  communityKey: string;
  scope: CommunityScope;
  displayName: string;
  place_localization?: CommunityPlaceLocalization;
  /** Reviewed overrides are separate so automatic enrichment never replaces them. */
  place_name_overrides?: Record<string, string>;
  place_phrase_overrides?: Record<string, string>;
  preferredSlug: string;
  canonicalPath: string;
  totalSpotCount: number;
  dryCount: number;
  /** Names for the line below the title. Missing on pages from before 1.3.4. */
  geography?: Pick<CommunityGeographySchema, "countryCode" | "countryName" | "regionName">;
}

export interface CommunityNearbySchema extends CommunityChildSummarySchema {
  /** Between the centres of both communities. */
  distance_km: number;
}

/**
 * Places that were built for training or are indoors, from A to Z. The order
 * is neutral on purpose: nobody can pay for a better place.
 */
export interface CommunityPlacesSchema {
  /** Only Spots of the type "parkour gym". */
  gyms: SpotPreviewData[];
  parks: SpotPreviewData[];
  /** Trampoline parks, gymnastics gyms and every other Spot with a roof and walls. */
  indoor: SpotPreviewData[];
}

/** One line in the list of all Spots of a community. */
export interface CommunityDirectorySpotSchema {
  id: string;
  slug?: string;
  name: string;
  type?: string;
  rating?: number;
  /** The town, only in the list of a country. */
  locality?: string;
}

/**
 * Server-owned: `community_pages/{key}/spot_directory/{page}`. All Spots of the
 * community from A to Z, so that every one of them has a link to it.
 */
export interface CommunitySpotDirectorySchema {
  page: number;
  page_count: number;
  total: number;
  spots: CommunityDirectorySpotSchema[];
}

/** Where a border comes from. The map has to credit it. */
export type BorderSource = "osm" | "os" | "census" | "abs";

export interface CommunityBorderSchema {
  /** What the map shows of it. Leaves out parts far away, such as Réunion. */
  box: { north: number; south: number; east: number; west: number };
  /** Rings in the format of `encodeRing`. Holes run the other way round. */
  rings: string[];
  sources: BorderSource[];
  /** What the border was loaded for, see `communityBorderQuery`. */
  query: string;
}

export type CommunityEventPreviewSchema = EventCardPreviewSchema;

export interface CommunityImageSchema {
  type: "custom" | "default";
  url: string;
}

export type CommunityPickCategory =
  | "standout"
  | "parkour"
  | "dry"
  | "night"
  | "summer"
  | "fallback";

export interface CommunityPickSectionSchema {
  category: CommunityPickCategory;
  title: string;
  spots: SpotPreviewData[];
}

export interface CommunityPageSchema {
  communityKey: string;
  scope: CommunityScope;
  displayName: string;
  place_localization?: CommunityPlaceLocalization;
  /** Reviewed overrides are separate so automatic enrichment never replaces them. */
  place_name_overrides?: Record<string, string>;
  place_phrase_overrides?: Record<string, string>;
  preferredSlug: string;
  allSlugs: string[];
  canonicalPath: string;
  title: string;
  description: string;
  geography: CommunityGeographySchema;
  breadcrumbs: CommunityBreadcrumbSchema[];
  relationships: CommunityRelationshipsSchema;
  counts: {
    totalSpots: number;
    topRated: number;
    dry: number;
    /** Of the type "parkour gym". Missing on pages from before 1.3.4, like `parks`. */
    gyms?: number;
    parks?: number;
  };
  spots: SpotPreviewData[];
  communityPicks?: CommunityPickSectionSchema[];
  /** Spots in here are not in `communityPicks`, except in its section "parkour" for apps up to 1.3.3. */
  places?: CommunityPlacesSchema;
  topRatedSpots: SpotPreviewData[];
  drySpots: SpotPreviewData[];
  links: CommunityLinksSchema;
  infoCards?: CommunityInfoCardSchema[];
  resources: CommunityListItemSchema[];
  organisations: CommunityListItemSchema[];
  athletes: CommunityListItemSchema[];
  events: CommunityListItemSchema[];
  childCommunities?: CommunityChildSummarySchema[];
  /** Other towns around a town, the nearest first. */
  nearby_communities?: CommunityNearbySchema[];
  eventPreviews?: CommunityEventPreviewSchema[];
  image: CommunityImageSchema;
  published: boolean;
  /**
   * Admin-authored request to merge this generated community into another
   * community. A Cloud Function validates and expands it into durable merge
   * metadata, redirects, slug aliases, search aliases, and a rebuild.
   */
  merge_into?: CommunityMergeIntoSchema;
  merged_community_keys?: string[];
  search_aliases?: string[];
  /** Server-owned original, localized and overridden names that search matches. */
  localized_search_names?: string[];
  redirected_from_slugs?: string[];
  redirect_to_community_key?: string;
  redirect_to_path?: string;
  generatedAt?: Timestamp | { seconds: number; nanoseconds: number };
  sourceMaxUpdatedAt?: Timestamp | { seconds: number; nanoseconds: number };

  /**
   * Geographic center of the community (lat/lng). Used by the map-island to
   * surface the community when the visible viewport intersects its area.
   * Set together with `bounds_radius_m`. Optional — communities without
   * these fields don't auto-surface in the island (only on their explicit
   * `/map/communities/<slug>` route).
   *
   * Stored as `[lat, lng]` to match the spot Typesense convention so a
   * future communities Typesense collection can reuse the same geo-search
   * shape.
   */
  bounds_center?: [number, number];
  /** Radius in meters from `bounds_center` covering the community area. */
  bounds_radius_m?: number;
  /**
   * Server-owned: the towns that the community's Spots lie in, the one with the
   * most Spots first. A merged community has several. Empty until its Spots
   * have a `geonames_id`.
   */
  towns?: CommunityTownSchema[];
  /**
   * Server-owned copy of the border, coarse enough to draw many of them at
   * once. Null when there is none; missing until the page was rebuilt.
   */
  border?: CommunityBorderSchema | null;
  /** Web Mercator tile buckets derived from `bounds_center` for map search grouping. */
  tile_coordinates?: {
    z2: { x: number; y: number };
    z4: { x: number; y: number };
    z6: { x: number; y: number };
    z8: { x: number; y: number };
    z10: { x: number; y: number };
    z12: { x: number; y: number };
    z14: { x: number; y: number };
    z16: { x: number; y: number };
  };
  /** Derived bbox used by Typesense to find communities overlapping a viewport. */
  visibility_bounds_north?: number;
  visibility_bounds_south?: number;
  visibility_bounds_east?: number;
  visibility_bounds_west?: number;

  /** Was used to draw Google's own border of a country until 1.3.3. */
  google_maps_place_id?: string;
}
