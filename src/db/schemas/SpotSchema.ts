import type { PlaceLabelNames } from "../../scripts/LocalizedPlaceLabels";
import type { RecentActivityMin30d } from "./CheckInActivitySchema";
import type { GeoPoint, Timestamp } from "firebase/firestore";
import { LocaleMap } from "../models/Interfaces";
import { SpotReviewSchema } from "./SpotReviewSchema";
import { AmenitiesMap } from "./Amenities";
import { MediaSchema } from "../schemas/Media";
import { ChallengePreviewSchema } from "./SpotChallengeSchema";
import { SpotReportReason } from "./SpotReportSchema";
import { SpotLandingSchema } from "./SpotLandingSchema";
import { OrganizationReferenceSchema } from "./OrganizationSchema";
import type { EventCardPreviewSchema } from "./EventSchema";
import { PublicSpotNotice } from "./SpotPublicNotice";
import type { PublicImportProvenance } from "./PublicImportProvenance";
import type { SpotSourcePostSchema } from "./SpotSourcePost";

export type SpotId = string & { __brand: "SpotId" };
export type SpotSlug = string & { __brand: "SpotSlug" };

export interface SpotStewardshipSchema {
  status: "active";
  organization_id: string;
  organization: OrganizationReferenceSchema;
  stewarded_by_user_id: string;
  stewarded_at: Timestamp;
}

export interface SpotStewardshipStateSchema {
  organization_ids: string[];
  organizations: Record<string, SpotStewardshipSchema>;
}

export interface SpotManagementSchema {
  status: "managed";
  organization_id: string;
  organization: OrganizationReferenceSchema;
  managed_by_user_id: string;
  managed_at: Timestamp;
  lock_edits: true;
}

/** Server-owned routing policy for edits proposed on this Spot. */
export interface SpotEditPolicySchema {
  /** External changes are resolved by the community vote instead of organization review. */
  community_voting?: true;
}

/** @deprecated Use stewardship for public verification or management for exclusive control. */
export interface SpotVerificationSchema {
  status: "verified";
  organization_id: string;
  organization: OrganizationReferenceSchema;
  verified_by_user_id: string;
  verified_at: Timestamp;
  lock_edits: true;
}

export interface SpotAddressSchema {
  sublocality?: string;
  sublocalityLocal?: string;
  locality?: string;
  localityLocal?: string;
  /** Number of the town at GeoNames. Set by the server together with the locality. */
  geonames_id?: number;
  region?: {
    code?: string;
    name: string;
    localName?: string;
  };
  country?: {
    code: string; // alpha 2
    name: string;
    localName?: string;
  };
  formatted?: string;
  formattedLocal?: string;
}

export interface SpotSchema {
  name: LocaleMap | Record<string, string>;

  location?: GeoPoint;
  location_raw?: { lat: number; lng: number };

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

  isMiniSpot?: boolean;
  description?: LocaleMap | Record<string, string>;
  media?: MediaSchema[];

  top_challenges?: ChallengePreviewSchema[]; // 0-3 challenges
  num_challenges?: number; // integer
  /** Server-owned preview of the next public live/upcoming events at this spot. */
  upcoming_events?: EventCardPreviewSchema[];

  is_iconic?: boolean;
  edit_policy?: SpotEditPolicySchema;
  stewardship?: SpotStewardshipStateSchema;
  management?: SpotManagementSchema;
  /** @deprecated Use stewardship or management. Kept for old clients during migration. */
  verification?: SpotVerificationSchema;
  /** Server-owned distinct-account activity band over the last 30 days. Null clears expired activity. */
  recent_activity_min_30d?: RecentActivityMin30d | null;
  /** Server-owned `place_names` key for this location; changes when the town does. */
  place_key?: string;
  /** Server-owned localized town and region names for cards and SSR. */
  place_names?: PlaceLabelNames;
  /** Server-owned original and localized place names that search matches. */
  localized_search_names?: string[];
  rating?: number; // from 0-5, where 0 means no rating. Default is 0, 1-5 set by cloud function.
  num_reviews?: number; // integer
  rating_histogram?: {
    1: number;
    2: number;
    3: number;
    4: number;
    5: number;
  };
  highlighted_reviews?: SpotReviewSchema[]; // max 3 reviews

  address: SpotAddressSchema | null;

  external_references?: {
    google_maps_place_id?: string;
    website_url?: string;
  };

  type?: string;
  access?: string;
  amenities?: AmenitiesMap;

  bounds?: GeoPoint[];
  bounds_raw?: { lat: number; lng: number }[]; // Raw coords for mobile (Capacitor can't handle GeoPoints)

  time_created?: Timestamp;
  /**
   * When the Spot's content last changed: set by the server when an edit is
   * applied and by imports, never by ratings, activity or other background
   * writes.
   */
  time_updated?: { seconds: number; nanoseconds: number };

  is_reported?: boolean;
  report_reason?: SpotReportReason | string;
  report_count?: number;
  latest_report_at?: Timestamp | { seconds: number; nanoseconds: number };
  public_notice?: PublicSpotNotice & {
    published_at?: Timestamp | { seconds: number; nanoseconds: number };
  };
  duplicate_check?: {
    status: "clear" | "possible_duplicate";
    radius_m: number;
    checked_at?: Timestamp | { seconds: number; nanoseconds: number };
    candidates?: {
      spot_id: string;
      distance_m: number;
      name?: string;
    }[];
  };

  // Preffered slug
  slug?: string;

  landing?: SpotLandingSchema | null;

  hide_streetview?: boolean;

  source?: string;
  import_id?: string;
  /**
   * `undefined` means a legacy imported Spot has not been projected yet,
   * `null` means it was evaluated and has no public attribution, and an object
   * contains the public-only import attribution.
   */
  public_import_provenance?: PublicImportProvenance | null;
  /** Admin-written links to social media posts about this Spot. */
  source_posts?: SpotSourcePostSchema[];
  community_rebuild_deferred?: boolean;

  // Typesense helper fields
  amenities_true?: string[];
  amenities_false?: string[];
  thumbnail_small_url?: string;
  thumbnail_medium_url?: string;
  name_search?: string[];
  description_search?: string[];
  // Bounds helper fields for geo-radius proximity queries
  bounds_center?: [number, number]; // [lat, lng] centroid of bounds polygon
  bounds_radius_m?: number; // max distance from center to any vertex + buffer
}
