import { communityPlaceFingerprint, currentPlaceLocalization } from "../../src/scripts/CommunityPlaceNames";
import * as admin from "firebase-admin";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";
import type {
  CommunityMergeActionResponse,
  CommunityMergeAdminStateSchema,
  CommunityMergeLocalityOptionSchema,
  CommunityRegionOverrideActionResponse,
  CommunityRegionOverrideAdminSchema,
  CommunityRegionOverrideLocalitySchema,
  GetCommunityMergeAdminStateRequest,
  MergeUnpublishedLocalityRequest,
  RemoveCommunityRegionOverrideRequest,
  SetCommunityRegionOverrideRequest,
  UnmergeUnpublishedLocalityRequest,
} from "../../src/db/schemas/CommunityMergeAdminSchema";
import {
  COMMUNITY_REBUILD_STATE_PATH,
  type CommunityRebuildStateSchema,
} from "../../src/db/schemas/CommunityMergeAdminSchema";
import { CommunityPageSchema } from "../../src/db/schemas/CommunityPageSchema";
import {
  CommunityChildSummarySchema,
  CommunityEventPreviewSchema,
  CommunityNearbySchema,
  CommunityPickCategory,
  CommunityPickSectionSchema,
  CommunityPlacesSchema,
  CommunityPrivateInfoSchema,
} from "../../src/db/schemas/CommunityPageSchema";
import { CommunitySlugSchema } from "../../src/db/schemas/CommunitySlugSchema";
import { CommunityMergeSchema } from "../../src/db/schemas/CommunityMergeSchema";
import { EventSchema } from "../../src/db/schemas/EventSchema";
import {
  EVENT_CARD_PREVIEW_FIELDS,
  buildEventCardPreview,
} from "../../src/db/schemas/EventCardPreview";
import { EVENT_DISCOVERY_COLLECTION } from "../../src/db/schemas/EventDiscoverySchema";
import { SpotPreviewData } from "../../src/db/schemas/SpotPreviewData";
import { getSpotPriority } from "../../src/db/schemas/SpotPriority";
import {
  COMMUNITY_DEFAULT_IMAGE_PATH,
  COMMUNITY_PAGE_MIN_SPOTS,
  CommunityCandidate,
  buildCommunityBreadcrumbs,
  buildCommunityLandingPath,
  buildCommunityPageDescription,
  buildCommunityPageTitle,
  buildCommunitySlugCandidates,
  getSpotCommunityCandidates,
  normalizeCommunitySlug,
} from "../../src/scripts/CommunityHelpers";
import {
  computeCommunityBounds,
  computeCommunityTowns,
  getDistanceMeters,
  getSpotPoint,
} from "../../src/scripts/CommunityBoundsHelpers";
import type { CommunityRegionOverrideSchema } from "../../src/db/schemas/CommunityRegionOverrideSchema";
import {
  COMMUNITY_REGION_OVERRIDE_MAX_RADIUS_KM,
  COMMUNITY_REGION_OVERRIDE_MIN_RADIUS_KM,
  communityGeographyMatchesRegionOverride,
  getRegionOverrideDistanceKm,
  isValidRegionOverrideRadiusKm,
  pickRegionOverrideForLocality,
} from "../../src/scripts/CommunityRegionOverrideHelpers";
import { computeTileCoordinates } from "../../src/scripts/TileCoordinateHelpers";
import { buildSpotDirectory } from "../../src/scripts/CommunityDirectoryHelpers";
import { getDisplayLocalityName } from "../../src/scripts/AddressHelpers";
import { communityBorderQuery } from "../../src/db/utils/community-border";
import {
  communityBorderSecrets,
  isEmulatorEnvironment,
  loadCommunityBorder,
} from "./communityBorder";
import { isDrySpotCandidate } from "../../src/scripts/SpotLandingHelpers";
import {
  getSpotCountryDisplayName,
  getSpotLocalityString,
  getSpotName,
  getSpotPreviewImage,
  SpotSchema,
} from "./spotHelpers";
import {
  buildPublicImportProvenance,
  publicImportProvenanceEqual,
  spotLinksToImport,
} from "./importProvenanceProjection";

const COMMUNITY_PAGES_COLLECTION = "community_pages";
const COMMUNITY_SLUGS_COLLECTION = "community_slugs";
const IMPORT_PROVENANCE_TRANSACTION_SIZE = 200;
const COMMUNITY_MERGES_COLLECTION = "community_merges";
const COMMUNITY_REGION_OVERRIDES_COLLECTION = "community_region_overrides";
const MAINTENANCE_COLLECTION = "maintenance";
const SPOTS_COLLECTION = "spots";
const MANUAL_REBUILD_DOC = `${MAINTENANCE_COLLECTION}/run-rebuild-community-pages`;
/** Each document starts the queued rebuild; the runner deletes it. */
const COMMUNITY_REBUILD_REQUESTS_COLLECTION = "community_rebuild_requests";
/** Longer than the runner's 540 s timeout, so a live run keeps its lease. */
const COMMUNITY_REBUILD_LEASE_MS = 10 * 60 * 1000;
/**
 * A runner starts another full rebuild (about 2 minutes) only within this
 * time. After it, it queues a fresh run instead of nearing its timeout.
 */
const COMMUNITY_REBUILD_LOOP_BUDGET_MS = 4 * 60 * 1000;
/**
 * Failed deliveries of a request are retried until this age. That outlasts an
 * abandoned lease, and a rebuild that always fails does not repeat for a day.
 */
const COMMUNITY_REBUILD_RETRY_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_LOCALE = "en";
const MAX_SPOTS_PER_LEGACY_SECTION = 10;
const MAX_STANDOUT_COMMUNITY_PICKS = 4;
const MAX_CATEGORY_COMMUNITY_PICKS = 2;
const MAX_FALLBACK_COMMUNITY_PICKS = 4;
/** Purpose-built Spots for apps up to 1.3.3. Newer ones show `places` instead. */
const MAX_LEGACY_PARKOUR_PICKS = 4;
/** Every Spot is in the Spot directory, so these only limit the cards. */
const MAX_COMMUNITY_GYMS = 12;
const MAX_COMMUNITY_PARKS = 6;
const MAX_COMMUNITY_INDOOR_PLACES = 6;
/** A country shows all its towns. The limit only protects the document size. */
const MAX_CHILD_COMMUNITIES = 200;
const MAX_NEARBY_COMMUNITIES = 6;
const NEARBY_COMMUNITY_RADIUS_M = 50_000;
const SPOT_DIRECTORY_COLLECTION = "spot_directory";
const IMPORT_FIELDS_POLL_MS = isEmulatorEnvironment ? 1_000 : 5_000;
/** Without a newly finished Spot for this long, the others are not waited for. */
const IMPORT_FIELDS_PATIENCE_MS = isEmulatorEnvironment ? 10_000 : 60_000;
/** Leaves the rest of the Function's 9 minutes to the rebuild. */
const IMPORT_FIELDS_MAX_WAIT_MS = 5 * 60_000;
const MAX_COMMUNITY_EVENT_PREVIEWS = 2;
const COMMUNITY_EVENT_LOOKAHEAD_MONTHS = 6;
const COMMUNITY_MERGE_CALLABLE_OPTIONS = {
  cors: true,
  invoker: "public" as const,
  timeoutSeconds: 540,
};
// Merging, unmerging and saving an override read the Spots of every locality
// they move, then queue the rebuild of all community pages.
const COMMUNITY_REBUILDING_CALLABLE_OPTIONS = {
  ...COMMUNITY_MERGE_CALLABLE_OPTIONS,
  memory: "1GiB" as const,
};
const warnedInvalidCommunityMergeChains = new Set<string>();
type CommunityInfoCards = NonNullable<CommunityPageSchema["infoCards"]>;
const privateCommunityInfoDoc = (
  db: admin.firestore.Firestore,
  communityKey: string
) =>
  db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .doc(communityKey)
    .collection("private_info")
    .doc("link_cards");
const hasSignedInOnlyCommunityCta = (
  card: CommunityInfoCards[number]
): boolean =>
  card.cta?.target === "url" &&
  (card.ctaVisibility === "signed-in" ||
    (card.ctaVisibility !== "public" && card.category === "chat"));
const publicCommunityInfoCard = (
  card: CommunityInfoCards[number]
): CommunityInfoCards[number] => {
  if (!hasSignedInOnlyCommunityCta(card)) {
    return card;
  }

  const { cta: _cta, ...publicCard } = card;
  return {
    ...publicCard,
    ctaVisibility: "signed-in",
  };
};
const getPublicCommunityInfoCards = (
  cards: CommunityPageSchema["infoCards"] = []
): CommunityInfoCards =>
  cards.map(publicCommunityInfoCard);
// An RSVP alone does not rewrite the community pages. Their counts follow with
// the next other change.
const COMMUNITY_EVENT_PREVIEW_SOURCE_FIELDS = [
  "community_keys",
  "published",
  ...EVENT_CARD_PREVIEW_FIELDS.filter((field) => field !== "rsvp_counts"),
];
const SPOT_COMMUNITY_PAGE_SOURCE_FIELDS = [
  "name",
  "location",
  "location_raw",
  "type",
  "access",
  "address",
  "media",
  "is_iconic",
  "hide_streetview",
  "rating",
  "num_reviews",
  "amenities",
  "bounds",
  "bounds_raw",
  "landing",
] as const;
const INDOOR_SPOT_TYPES = new Set(["trampoline park", "gymnastics gym"]);

type CommunitySlugDoc = CommunitySlugSchema & { id: string };
type CommunityMergeDoc = CommunityMergeSchema & { id: string };
type ImportRebuildStatus = "COMPLETED" | "PARTIAL";
type ImportRebuildDoc = {
  status?: ImportRebuildStatus | string;
  chunk_count_total?: number;
  chunk_count_processed?: number;
  chunk_count_failed?: number;
};

const VALID_INFO_CARD_MERGE_MODES = new Set(["move", "copy", "skip"]);

const isSpotRuntimeDoc = (docId: string): boolean =>
  docId !== "typesense" && !docId.startsWith("run-");

const isTimestampValue = (
  value:
    | admin.firestore.Timestamp
    | { seconds: number; nanoseconds: number }
    | undefined
    | null
): value is admin.firestore.Timestamp | { seconds: number; nanoseconds: number } => {
  if (!value) {
    return false;
  }

  if (value instanceof Timestamp) {
    return true;
  }

  const adminTimestampCtor = (admin.firestore as unknown as {
    Timestamp?: typeof Timestamp;
  }).Timestamp;

  if (
    typeof adminTimestampCtor === "function" &&
    value instanceof adminTimestampCtor
  ) {
    return true;
  }

  return typeof (value as { seconds?: unknown }).seconds === "number";
};

const removeUndefinedValues = <T>(value: T): T => {
  // Sentinels such as FieldValue.serverTimestamp() must reach Firestore as
  // they are; copying their fields stored merged_at and applied_at as {}.
  if (value instanceof FieldValue) return value;

  if (Array.isArray(value)) {
    return value
      .map((entry) => removeUndefinedValues(entry))
      .filter((entry) => entry !== undefined) as T;
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .map(([entryKey, entryValue]) => [
        entryKey,
        removeUndefinedValues(entryValue),
      ]);

    return Object.fromEntries(entries) as T;
  }

  return value;
};

const normalizeComparableValue = (value: unknown): unknown => {
  if (value instanceof Timestamp) {
    return {
      seconds: value.seconds,
      nanoseconds: value.nanoseconds,
    };
  }

  if (
    value &&
    typeof value === "object" &&
    typeof (value as { toMillis?: unknown }).toMillis === "function" &&
    typeof (value as { seconds?: unknown }).seconds === "number"
  ) {
    return {
      seconds: (value as { seconds: number }).seconds,
      nanoseconds:
        (value as { nanoseconds?: number }).nanoseconds ??
        (value as { _nanoseconds?: number })._nanoseconds ??
        0,
    };
  }

  if (
    value &&
    typeof value === "object" &&
    typeof (value as { latitude?: unknown }).latitude === "number" &&
    typeof (value as { longitude?: unknown }).longitude === "number"
  ) {
    return {
      latitude: (value as { latitude: number }).latitude,
      longitude: (value as { longitude: number }).longitude,
    };
  }

  if (Array.isArray(value)) {
    return value.map((entry) => normalizeComparableValue(entry));
  }

  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entryValue]) => [
        key,
        normalizeComparableValue(entryValue),
      ]);
    return Object.fromEntries(entries);
  }

  return value;
};

const areValuesEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(normalizeComparableValue(left)) ===
  JSON.stringify(normalizeComparableValue(right));

/**
 * Pages are written field by field, so only the fields the new page
 * carries can change. Every page write starts four triggers (page patch,
 * Typesense, share card, place names), and a full rebuild touches every page,
 * so a page whose fields are the same apart from `generatedAt` is left alone.
 */
const shouldWriteCommunityPage = (
  existingPage: CommunityPageSchema | undefined,
  nextPage: CommunityPageSchema
): boolean => {
  if (!existingPage) return true;
  const existing = existingPage as unknown as Record<string, unknown>;
  return Object.entries(nextPage).some(
    ([field, value]) =>
      field !== "generatedAt" && !areValuesEqual(existing[field], value)
  );
};

const didAnyFieldChange = <T extends Record<string, unknown>>(
  beforeData: T | null,
  afterData: T | null,
  fieldNames: readonly string[]
): boolean => {
  if (!beforeData || !afterData) return true;
  return fieldNames.some(
    (fieldName) => !areValuesEqual(beforeData[fieldName], afterData[fieldName])
  );
};

/**
 * The Spot as it was before it got its town number. The backfill gives every
 * older Spot its number together with the new names, and asks for one rebuild of
 * all pages at the end. A rebuild per Spot would read all Spots of its country
 * each time. A new Spot has no address before, and a moved one another position,
 * so those still rebuild their pages.
 */
const withoutFirstTownNumber = (
  beforeData: SpotSchema | null,
  afterData: SpotSchema | null
): SpotSchema | null => {
  if (
    !afterData?.address?.geonames_id ||
    !beforeData?.address?.country ||
    beforeData.address.geonames_id ||
    !areValuesEqual(beforeData.location, afterData.location) ||
    !areValuesEqual(beforeData.location_raw, afterData.location_raw)
  ) {
    return afterData;
  }
  return { ...afterData, address: beforeData.address, landing: beforeData.landing };
};

const isDeferredCommunityRebuildSpotWrite = (
  beforeData: SpotSchema | null,
  afterData: SpotSchema | null
): boolean =>
  beforeData?.community_rebuild_deferred === true ||
  afterData?.community_rebuild_deferred === true;

const isImportRebuildStatus = (
  status: unknown
): status is ImportRebuildStatus =>
  status === "COMPLETED" || status === "PARTIAL";

const isTerminalImportRebuild = (
  importData: ImportRebuildDoc | null
): importData is ImportRebuildDoc & { status: ImportRebuildStatus } => {
  if (!importData || !isImportRebuildStatus(importData.status)) {
    return false;
  }
  if (importData.status === "COMPLETED") {
    return true;
  }

  const total = importData.chunk_count_total ?? 0;
  return (
    total > 0 &&
    (importData.chunk_count_processed ?? 0) +
      (importData.chunk_count_failed ?? 0) >=
      total
  );
};

const toMillis = (
  value:
    | admin.firestore.Timestamp
    | { seconds: number; nanoseconds: number }
    | undefined
    | null
): number => {
  if (!value) {
    return 0;
  }

  if (isTimestampValue(value) && "toMillis" in value && typeof value.toMillis === "function") {
    return value.toMillis();
  }

  if (typeof value.seconds === "number") {
    return value.seconds * 1000 + Math.floor((value.nanoseconds ?? 0) / 1_000_000);
  }

  return 0;
};

const compareSpotsForCommunity = (left: SpotSchema, right: SpotSchema): number => {
  const leftRating = left.rating ?? 0;
  const rightRating = right.rating ?? 0;
  if (rightRating !== leftRating) {
    return rightRating - leftRating;
  }

  const leftReviews = left.num_reviews ?? 0;
  const rightReviews = right.num_reviews ?? 0;
  if (rightReviews !== leftReviews) {
    return rightReviews - leftReviews;
  }

  return getSpotName(left, DEFAULT_LOCALE).localeCompare(
    getSpotName(right, DEFAULT_LOCALE)
  );
};

const getSpotAnchor = (spot: SpotSchema): { lat: number; lng: number } | null => {
  if (
    spot.location_raw &&
    Number.isFinite(spot.location_raw.lat) &&
    Number.isFinite(spot.location_raw.lng)
  ) {
    return { lat: spot.location_raw.lat, lng: spot.location_raw.lng };
  }

  const location = spot.location as
    | {
        latitude?: number;
        longitude?: number;
        _latitude?: number;
        _longitude?: number;
      }
    | undefined;
  const lat = location?.latitude ?? location?._latitude;
  const lng = location?.longitude ?? location?._longitude;
  return typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
    ? { lat, lng }
    : null;
};

const getDistanceToCenter = (
  spot: SpotSchema,
  center: { lat: number; lng: number } | null
): number => {
  const anchor = getSpotAnchor(spot);
  return anchor && center ? getDistanceMeters(center, anchor) : Number.POSITIVE_INFINITY;
};

const buildVisibilityBounds = (
  center: { lat: number; lng: number },
  radiusM: number
): Pick<
  CommunityPageSchema,
  | "visibility_bounds_north"
  | "visibility_bounds_south"
  | "visibility_bounds_east"
  | "visibility_bounds_west"
> => {
  const radius = Math.max(0, radiusM);
  const dLat = radius / 111000;
  const cosLat = Math.cos((center.lat * Math.PI) / 180) || 1e-6;
  const dLng = radius / (111000 * cosLat);
  return {
    visibility_bounds_north: center.lat + dLat,
    visibility_bounds_south: center.lat - dLat,
    visibility_bounds_east: center.lng + dLng,
    visibility_bounds_west: center.lng - dLng,
  };
};

const getRatingValue = (spot: SpotSchema): number => spot.rating ?? 0;

const getReviewCount = (spot: SpotSchema): number => spot.num_reviews ?? 0;

const compareSpotsForCommunityPicks = (
  left: SpotSchema,
  right: SpotSchema,
  center: { lat: number; lng: number } | null
): number => {
  const priorityDifference =
    getSpotPriority({
      rating: right.rating,
      access: right.access,
      isIconic: right.is_iconic,
      isReported: right.is_reported,
      hasMedia: hasSpotImage(right),
    }) -
    getSpotPriority({
      rating: left.rating,
      access: left.access,
      isIconic: left.is_iconic,
      isReported: left.is_reported,
      hasMedia: hasSpotImage(left),
    });
  if (priorityDifference !== 0) {
    return priorityDifference;
  }

  const leftRating = getRatingValue(left);
  const rightRating = getRatingValue(right);
  const leftReviews = getReviewCount(left);
  const rightReviews = getReviewCount(right);
  if (rightReviews !== leftReviews) {
    return rightReviews - leftReviews;
  }

  if (leftRating <= 0 && rightRating <= 0 && center) {
    const distanceDifference =
      getDistanceToCenter(left, center) - getDistanceToCenter(right, center);
    if (distanceDifference !== 0) {
      return distanceDifference;
    }
  }

  return getSpotName(left, DEFAULT_LOCALE).localeCompare(
    getSpotName(right, DEFAULT_LOCALE)
  );
};

const hasSpotImage = (spot: SpotSchema): boolean =>
  getSpotPreviewImage(spot).trim().length > 0;

const getSpotType = (spot: SpotSchema): string =>
  String(spot.type ?? "")
    .trim()
    .toLowerCase();

type PlaceKind = keyof CommunityPlacesSchema;

const getPlaceKind = (spot: SpotSchema): PlaceKind | null => {
  const type = getSpotType(spot);
  if (type === "parkour gym") return "gyms";
  if (type === "parkour park") return "parks";
  return INDOOR_SPOT_TYPES.has(type) || spot.amenities?.indoor === true
    ? "indoor"
    : null;
};

const hasNightTrainingSignal = (spot: SpotSchema): boolean =>
  spot.amenities?.lighting === true;

const hasSummerWaterSignal = (spot: SpotSchema): boolean =>
  spot.amenities?.water_feature === true || getSpotType(spot) === "water";

/** The Spots of a community that have a section of their own. */
const buildCommunityPlaces = (
  spots: Array<{ id: string; data: SpotSchema }>,
  center: { lat: number; lng: number } | null
): CommunityPlacesSchema => {
  const pick = (kind: PlaceKind, limit: number): SpotPreviewData[] =>
    spots
      .filter((spot) => getPlaceKind(spot.data) === kind)
      .sort((left, right) =>
        compareSpotsForCommunityPicks(left.data, right.data, center)
      )
      .slice(0, limit)
      .map((spot) => buildSpotPreview(spot.id, spot.data))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name, "en") ||
          left.id.localeCompare(right.id)
      );

  return {
    gyms: pick("gyms", MAX_COMMUNITY_GYMS),
    parks: pick("parks", MAX_COMMUNITY_PARKS),
    indoor: pick("indoor", MAX_COMMUNITY_INDOOR_PLACES),
  };
};

const buildCommunityPickSections = (
  spots: Array<{ id: string; data: SpotSchema }>,
  center: { lat: number; lng: number } | null,
  places: CommunityPlacesSchema
): CommunityPickSectionSchema[] => {
  // A Spot shows once on the page, in the section that says most about it.
  const pickedSpotIds = new Set<string>(
    [...places.gyms, ...places.parks, ...places.indoor].map((spot) => spot.id)
  );
  const sortCandidates = (candidates: Array<{ id: string; data: SpotSchema }>) =>
    [...candidates].sort((left, right) =>
      compareSpotsForCommunityPicks(left.data, right.data, center)
    );
  const takeSection = (
    category: CommunityPickCategory,
    title: string,
    candidates: Array<{ id: string; data: SpotSchema }>,
    maxSpots: number
  ): CommunityPickSectionSchema | null => {
    const selected = sortCandidates(candidates)
      .filter((spot) => !pickedSpotIds.has(spot.id))
      .slice(0, maxSpots);

    for (const spot of selected) {
      pickedSpotIds.add(spot.id);
    }

    return selected.length > 0
      ? {
          category,
          title,
          spots: selected.map((spot) => buildSpotPreview(spot.id, spot.data)),
        }
      : null;
  };

  // Older apps do not know `places`, and they always had gymnastics gyms in here.
  const legacyParkourSpots = [
    ...places.gyms,
    ...places.parks,
    ...places.indoor.filter((spot) => spot.type === "gymnastics gym"),
  ].slice(0, MAX_LEGACY_PARKOUR_PICKS);

  const sections = [
    takeSection(
      "standout",
      "Standout Spots",
      spots.filter((spot) => getRatingValue(spot.data) > 0),
      MAX_STANDOUT_COMMUNITY_PICKS
    ),
    takeSection(
      "dry",
      "Rainy Day Spots",
      spots.filter(
        (spot) =>
          spot.data.landing?.isDry === true || isDrySpotCandidate(spot.data)
      ),
      MAX_CATEGORY_COMMUNITY_PICKS
    ),
    takeSection(
      "night",
      "After Dark Spots",
      spots.filter((spot) => hasNightTrainingSignal(spot.data)),
      MAX_CATEGORY_COMMUNITY_PICKS
    ),
    takeSection(
      "summer",
      "Summer Spots",
      spots.filter((spot) => hasSummerWaterSignal(spot.data)),
      MAX_CATEGORY_COMMUNITY_PICKS
    ),
  ].filter(
    (section): section is CommunityPickSectionSchema => section !== null
  );

  if (sections.length === 0) {
    const fallback = takeSection(
      "fallback",
      "Community Spots",
      spots,
      MAX_FALLBACK_COMMUNITY_PICKS
    );
    if (fallback) sections.push(fallback);
  }

  if (legacyParkourSpots.length > 0) {
    sections.splice(sections[0]?.category === "standout" ? 1 : 0, 0, {
      category: "parkour",
      title: "Built for Parkour",
      spots: legacyParkourSpots,
    });
  }
  return sections;
};

const buildSpotPreview = (
  spotId: string,
  spot: SpotSchema
): SpotPreviewData =>
  removeUndefinedValues({
    id: spotId as SpotPreviewData["id"],
    slug: spot.slug,
    name: getSpotName(spot, DEFAULT_LOCALE),
    location: spot.location,
    location_raw: spot.location_raw,
    type: spot.type,
    access: spot.access,
    locality: getSpotLocalityString(spot),
    localityNames: spot.place_names?.locality,
    countryCode: spot.address?.country?.code,
    countryName: getSpotCountryDisplayName(spot),
    imageSrc: getSpotPreviewImage(spot),
    isIconic: spot.is_iconic ?? false,
    isReported: spot.is_reported,
    hideStreetview: spot.hide_streetview,
    rating: spot.rating,
    numReviews: spot.num_reviews,
    num_reviews: spot.num_reviews,
    amenities: spot.amenities,
    bounds: spot.bounds,
    bounds_raw: spot.bounds_raw,
  }) as SpotPreviewData;

const uniqueNonEmptyStrings = (values: Iterable<unknown>): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const normalized = String(value ?? "").trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
};

const humanizeSlug = (slug: string): string =>
  slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

const buildCommunityCandidateFromPage = (
  page: CommunityPageSchema
): CommunityCandidate => ({
  communityKey: page.communityKey,
  scope: page.scope,
  displayName: page.displayName,
  geography: page.geography,
});

const buildCommunityCandidateFromMergeTarget = (
  merge: CommunityMergeSchema
): CommunityCandidate => ({
  communityKey: merge.target_community_key,
  scope: merge.target_scope,
  displayName: merge.target_display_name,
  geography: merge.target_geography,
});

const buildCommunityCandidateFromMergeSource = (
  merge: CommunityMergeSchema
): CommunityCandidate => ({
  communityKey: merge.source_community_key,
  scope: merge.source_scope,
  displayName: merge.source_display_name,
  geography: merge.source_geography,
});

const getActiveCommunityMerges = async (
  db: admin.firestore.Firestore
): Promise<Map<string, CommunityMergeDoc>> => {
  const snapshot = await db
    .collection(COMMUNITY_MERGES_COLLECTION)
    .where("status", "==", "active")
    .get();

  return new Map(
    snapshot.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() as CommunityMergeSchema) }))
      .filter(
        (merge): merge is CommunityMergeDoc =>
          !!merge.source_community_key &&
          !!merge.target_community_key &&
          merge.source_community_key === merge.id
      )
      .map((merge) => [merge.source_community_key, merge])
  );
};

const resolveCommunityCandidate = (
  candidate: CommunityCandidate,
  activeMerges: Map<string, CommunityMergeDoc>
): CommunityCandidate => {
  const seen = new Set<string>([candidate.communityKey]);
  let current = candidate;

  for (let depth = 0; depth < 20; depth += 1) {
    const merge = activeMerges.get(current.communityKey);
    if (!merge) {
      return current;
    }

    if (seen.has(merge.target_community_key)) {
      const warningKey = `cycle:${candidate.communityKey}:${merge.target_community_key}`;
      if (!warnedInvalidCommunityMergeChains.has(warningKey)) {
        warnedInvalidCommunityMergeChains.add(warningKey);
        console.warn("Ignoring cyclic active community merge chain", {
          source_community_key: candidate.communityKey,
          target_community_key: merge.target_community_key,
        });
      }
      return candidate;
    }

    seen.add(merge.target_community_key);
    current = buildCommunityCandidateFromMergeTarget(merge);
  }

  const warningKey = `depth:${candidate.communityKey}`;
  if (!warnedInvalidCommunityMergeChains.has(warningKey)) {
    warnedInvalidCommunityMergeChains.add(warningKey);
    console.warn("Ignoring too-deep active community merge chain", {
      source_community_key: candidate.communityKey,
    });
  }
  return candidate;
};

const getMergesResolvedToCommunity = (
  activeMerges: Map<string, CommunityMergeDoc>,
  target_community_key: string
): CommunityMergeDoc[] =>
  [...activeMerges.values()].filter(
    (merge) =>
      merge.source_community_key !== target_community_key &&
      resolveCommunityCandidate(
        buildCommunityCandidateFromMergeSource(merge),
        activeMerges
      ).communityKey === target_community_key
  );

const getMergedCommunityKeysForTarget = (
  activeMerges: Map<string, CommunityMergeDoc>,
  target_community_key: string
): string[] =>
  getMergesResolvedToCommunity(activeMerges, target_community_key)
    .map((merge) => merge.source_community_key)
    .sort();

const getSearchAliasesForTarget = (
  activeMerges: Map<string, CommunityMergeDoc>,
  target_community_key: string
): string[] =>
  uniqueNonEmptyStrings(
    getMergesResolvedToCommunity(activeMerges, target_community_key).flatMap(
      (merge) => [
        merge.source_display_name,
        merge.source_geography.localityName,
        merge.source_geography.localityLocalName,
        merge.source_geography.regionName && merge.source_display_name
          ? `${merge.source_display_name}, ${merge.source_geography.regionName}`
          : "",
        ...(merge.source_slugs ?? []),
        ...(merge.source_slugs ?? []).map(humanizeSlug),
        ...(merge.source_search_aliases ?? []),
      ]
    )
  );

const getRedirectedSlugsForTarget = (
  activeMerges: Map<string, CommunityMergeDoc>,
  target_community_key: string
): string[] =>
  uniqueNonEmptyStrings(
    getMergesResolvedToCommunity(activeMerges, target_community_key).flatMap(
      (merge) => merge.source_slugs ?? []
    )
  ).sort();

const buildCommunityChildSummary = (
  pageId: string,
  page: CommunityPageSchema
): CommunityChildSummarySchema =>
  removeUndefinedValues({
    communityKey: page.communityKey || pageId,
    scope: page.scope,
    displayName: page.displayName,
    place_localization: currentPlaceLocalization(page),
    place_name_overrides: page.place_name_overrides,
    preferredSlug: page.preferredSlug,
    canonicalPath:
      page.canonicalPath || buildCommunityLandingPath(page.preferredSlug),
    totalSpotCount: page.counts?.totalSpots ?? 0,
    dryCount: page.counts?.dry ?? 0,
    geography: {
      countryCode: page.geography?.countryCode,
      countryName: page.geography?.countryName,
      regionName: page.geography?.regionName,
    },
  }) as CommunityChildSummarySchema;

const CHILD_SUMMARY_SOURCE_FIELDS = [
  "communityKey",
  "scope",
  "displayName",
  "geography",
  "place_localization",
  "place_name_overrides",
  "preferredSlug",
  "canonicalPath",
  "counts",
  "published",
];

const getEmbeddedChildCommunities = async (
  db: admin.firestore.Firestore,
  parentCommunityKey: string
): Promise<CommunityChildSummarySchema[]> => {
  const snapshot = await db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .where("relationships.parentKeys", "array-contains", parentCommunityKey)
    .select(...CHILD_SUMMARY_SOURCE_FIELDS)
    .get();

  return snapshot.docs
    .map((doc) => ({
      id: doc.id,
      data: doc.data() as CommunityPageSchema,
    }))
    .filter(({ data }) => data.published !== false)
    .map(({ id, data }) => buildCommunityChildSummary(id, data))
    .sort((left, right) => {
      if (right.totalSpotCount !== left.totalSpotCount) {
        return right.totalSpotCount - left.totalSpotCount;
      }
      return left.displayName.localeCompare(right.displayName);
    })
    .slice(0, MAX_CHILD_COMMUNITIES);
};

const buildCommunityEventPreview = (
  eventId: string,
  event: EventSchema
): CommunityEventPreviewSchema | null => {
  if (!isTimestampValue(event.start) || !isTimestampValue(event.end)) {
    return null;
  }

  return removeUndefinedValues(buildEventCardPreview(eventId, event));
};

const getCommunityEventPreviews = async (
  db: admin.firestore.Firestore,
  communityKey: string,
  now: admin.firestore.Timestamp = Timestamp.now()
): Promise<CommunityEventPreviewSchema[]> => {
  const cutoff = new Date(now.toMillis());
  cutoff.setMonth(cutoff.getMonth() + COMMUNITY_EVENT_LOOKAHEAD_MONTHS);
  const cutoffMillis = cutoff.getTime();

  const snapshot = await db
    .collection(EVENT_DISCOVERY_COLLECTION)
    .where("community_keys", "array-contains", communityKey)
    .get();

  return snapshot.docs
    .map((doc) => ({
      id: doc.id,
      data: doc.data() as EventSchema,
    }))
    .filter(({ data }) => data.published !== false)
    .filter(({ data }) => {
      const endMillis = toMillis(data.end);
      const startMillis = toMillis(data.start);
      return (
        endMillis >= now.toMillis() &&
        startMillis > 0 &&
        startMillis <= cutoffMillis
      );
    })
    .sort((left, right) => toMillis(left.data.start) - toMillis(right.data.start))
    .slice(0, MAX_COMMUNITY_EVENT_PREVIEWS)
    .map(({ id, data }) => buildCommunityEventPreview(id, data))
    .filter((preview): preview is CommunityEventPreviewSchema => preview !== null);
};

const isSpotPartOfCommunity = (
  spot: SpotSchema,
  candidate: CommunityCandidate,
  activeMerges: Map<string, CommunityMergeDoc> = new Map()
): boolean => {
  const spotCandidates = getSpotCommunityCandidates(spot);
  return spotCandidates.some((spotCandidate) => {
    const resolvedCandidate = resolveCommunityCandidate(
      spotCandidate,
      activeMerges
    );
    return resolvedCandidate.communityKey === candidate.communityKey;
  });
};

const getSourceMaxUpdatedAt = (
  spots: SpotSchema[]
): admin.firestore.Timestamp | null => {
  const latestMillis = spots.reduce((maxMillis, spot) => {
    const updatedMillis = Math.max(
      toMillis(spot.time_updated),
      toMillis(spot.time_created as admin.firestore.Timestamp | undefined)
    );
    return Math.max(maxMillis, updatedMillis);
  }, 0);

  return latestMillis > 0
    ? Timestamp.fromMillis(latestMillis)
    : null;
};

const getExistingCommunitySlugs = async (
  db: admin.firestore.Firestore,
  communityKey: string
): Promise<CommunitySlugDoc[]> => {
  const snapshot = await db
    .collection(COMMUNITY_SLUGS_COLLECTION)
    .where("communityKey", "==", communityKey)
    .get();

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...(doc.data() as CommunitySlugSchema),
  }));
};

const getConflictingCountryCode = async (
  db: admin.firestore.Firestore,
  candidateSlug: string,
  communityKey: string
): Promise<string | null> => {
  const conflictingSlug = await db
    .collection(COMMUNITY_SLUGS_COLLECTION)
    .doc(candidateSlug)
    .get();

  if (!conflictingSlug.exists) {
    return null;
  }

  const conflictingData = conflictingSlug.data() as CommunitySlugSchema | undefined;
  if (!conflictingData || conflictingData.communityKey === communityKey) {
    return null;
  }

  const conflictingPage = await db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .doc(conflictingData.communityKey)
    .get();

  return (
    (conflictingPage.data() as CommunityPageSchema | undefined)?.geography
      ?.countryCode ?? null
  );
};

const choosePreferredSlug = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate,
  existingSlugs: CommunitySlugDoc[],
  existingPage?: CommunityPageSchema | null
): Promise<string> => {
  const existingPreferredSlug =
    existingSlugs.find((slug) => slug.isPreferred)?.id ||
    existingPage?.preferredSlug;

  if (existingPreferredSlug) {
    return existingPreferredSlug;
  }

  const baseCandidate =
    buildCommunitySlugCandidates(candidate)[0] || `community-${Date.now()}`;
  const conflictingCountryCode = await getConflictingCountryCode(
    db,
    baseCandidate,
    candidate.communityKey
  );

  for (const slug of buildCommunitySlugCandidates(candidate, conflictingCountryCode)) {
    const existingSlugDoc = await db
      .collection(COMMUNITY_SLUGS_COLLECTION)
      .doc(slug)
      .get();

    if (!existingSlugDoc.exists) {
      return slug;
    }

    const existingData = existingSlugDoc.data() as CommunitySlugSchema | undefined;
    if (existingData?.communityKey === candidate.communityKey) {
      return slug;
    }
  }

  return `${baseCandidate}-${Date.now()}`;
};

const syncCommunitySlugs = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate,
  communityKey: string,
  preferredSlug: string,
  existingSlugs: CommunitySlugDoc[]
): Promise<string[]> => {
  const batch = db.batch();
  let batchSize = 0;
  const desiredSlugs = new Set<string>([
    preferredSlug,
    ...buildCommunitySlugCandidates(candidate),
    ...existingSlugs.map((slug) => slug.id),
  ]);
  const createdAtBySlug = new Map(
    existingSlugs.map((slug) => [slug.id, slug.createdAt ?? null])
  );
  const syncedSlugs = new Set<string>();

  for (const slug of desiredSlugs) {
    const slugRef = db.collection(COMMUNITY_SLUGS_COLLECTION).doc(slug);
    const existingSlugSnapshot = await slugRef.get();
    const existingSlugData = existingSlugSnapshot.data() as
      | CommunitySlugSchema
      | undefined;

    if (existingSlugData && existingSlugData.communityKey !== communityKey) {
      continue;
    }

    const isPreferred = slug === preferredSlug;
    if (
      existingSlugData?.communityKey === communityKey &&
      existingSlugData.isPreferred === isPreferred &&
      existingSlugData.createdAt
    ) {
      syncedSlugs.add(slug);
      continue;
    }

    batch.set(
      slugRef,
      {
        communityKey,
        isPreferred,
        createdAt:
          createdAtBySlug.get(slug) ?? FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    batchSize += 1;
    syncedSlugs.add(slug);
  }

  if (batchSize > 0) {
    await batch.commit();
  }

  return [...syncedSlugs].sort((left, right) => {
    if (left === preferredSlug) {
      return -1;
    }
    if (right === preferredSlug) {
      return 1;
    }
    return left.localeCompare(right);
  });
};

const getCountryPagePath = async (
  db: admin.firestore.Firestore,
  countryKey: string,
  countryFallbackSlug: string | undefined
): Promise<string | null> => {
  const existingSlugs = await getExistingCommunitySlugs(db, countryKey);
  const preferredSlug = existingSlugs.find((slug) => slug.isPreferred)?.id;

  if (preferredSlug) {
    return buildCommunityLandingPath(preferredSlug);
  }

  if (countryFallbackSlug) {
    return buildCommunityLandingPath(countryFallbackSlug);
  }

  return null;
};

const buildCommunityPageDoc = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate,
  spots: Array<{ id: string; data: SpotSchema }>,
  activeMerges: Map<string, CommunityMergeDoc> = new Map()
): Promise<CommunityPageSchema | null> => {
  const existingPageSnapshot = await db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .doc(candidate.communityKey)
    .get();
  const existingPage = existingPageSnapshot.exists
    ? ((existingPageSnapshot.data() as CommunityPageSchema) ?? null)
    : null;
  const existingSlugs = await getExistingCommunitySlugs(
    db,
    candidate.communityKey
  );

  // A community is only public once it has enough spots to be useful. Keep
  // dormant pages and their aliases intact below the threshold so authored
  // knowledge can return if the community grows again.
  if (spots.length < COMMUNITY_PAGE_MIN_SPOTS) {
    return null;
  }

  const recoveredPrivateInfo = !existingPage
    ? ((await privateCommunityInfoDoc(db, candidate.communityKey).get()).data() as
        | CommunityPrivateInfoSchema
        | undefined)
    : undefined;
  const existingInfoCards =
    existingPage?.infoCards ?? recoveredPrivateInfo?.infoCards ?? [];
  const preferredSlug = await choosePreferredSlug(
    db,
    candidate,
    existingSlugs,
    existingPage
  );
  const allSlugs = await syncCommunitySlugs(
    db,
    candidate,
    candidate.communityKey,
    preferredSlug,
    existingSlugs
  );

  const sortedSpots = [...spots].sort((left, right) =>
    compareSpotsForCommunity(left.data, right.data)
  );
  const ratedSpots = sortedSpots.filter((spot) => (spot.data.rating ?? 0) > 0);
  const drySpots = sortedSpots.filter((spot) =>
    spot.data.landing?.isDry === true || isDrySpotCandidate(spot.data)
  );
  const canonicalPath = buildCommunityLandingPath(preferredSlug);
  // Always a list, so that no town of an earlier rebuild stays behind.
  const towns =
    candidate.scope === "locality" ? computeCommunityTowns(spots.map((spot) => spot.data)) : undefined;
  const border = await loadCommunityBorder(
    communityBorderQuery({
      scope: candidate.scope,
      countryCode: candidate.geography.countryCode,
      towns,
    }),
    existingPage?.border
  );
  const countryPagePath =
    candidate.scope === "locality"
      ? await getCountryPagePath(
          db,
          `country:${candidate.geography.countryCode?.toLowerCase()}`,
          candidate.geography.countrySlug
        )
      : null;

  const sourceSpots = spots.map((spot) => spot.data);
  const sourceMaxUpdatedAt = getSourceMaxUpdatedAt(sourceSpots);
  const communityBounds = computeCommunityBounds(sourceSpots, {
    // Locality circles are the user-facing map footprint, so include every
    // member spot. Countries keep the conservative radius to avoid one
    // territory/outlier stretching the circle across a continent.
    radiusPercentile: candidate.scope === "locality" ? 1 : 0.8,
  });
  const communityCenter = communityBounds
    ? {
        lat: communityBounds.bounds_center[0],
        lng: communityBounds.bounds_center[1],
      }
    : null;
  const visibilityBounds =
    communityBounds && communityCenter
      ? buildVisibilityBounds(communityCenter, communityBounds.bounds_radius_m)
      : null;
  const places = buildCommunityPlaces(spots, communityCenter);
  const communityPicks = buildCommunityPickSections(
    spots,
    communityCenter,
    places
  );
  const image = existingPage?.image?.url
    ? existingPage.image
    : {
        type: "default" as const,
        url: COMMUNITY_DEFAULT_IMAGE_PATH,
      };
  const childCommunities =
    candidate.scope === "country"
      ? await getEmbeddedChildCommunities(db, candidate.communityKey)
      : [];
  const eventPreviews = await getCommunityEventPreviews(db, candidate.communityKey);
  const merged_community_keys = getMergedCommunityKeysForTarget(
    activeMerges,
    candidate.communityKey
  );
  const search_aliases = getSearchAliasesForTarget(
    activeMerges,
    candidate.communityKey
  );
  const redirected_from_slugs = getRedirectedSlugsForTarget(
    activeMerges,
    candidate.communityKey
  );

  // The names in other languages belong to the town's number. They stay when only
  // the spelling of the town or its region changes.
  const localization = existingPage ? currentPlaceLocalization(existingPage) : undefined;
  const fingerprint = communityPlaceFingerprint(candidate);
  const place_localization =
    localization &&
    localization.fingerprint !== fingerprint &&
    towns?.some((town) => town.geonames_id === localization.geonamesId)
      ? { ...localization, fingerprint }
      : undefined;

  return removeUndefinedValues({
    communityKey: candidate.communityKey,
    scope: candidate.scope,
    displayName: candidate.displayName,
    place_localization,
    preferredSlug,
    allSlugs,
    canonicalPath,
    title: buildCommunityPageTitle(
      candidate.scope,
      candidate.displayName,
      candidate.geography
    ),
    description: buildCommunityPageDescription(
      candidate.scope,
      candidate.displayName,
      candidate.geography,
      sourceSpots.length,
      drySpots.length
    ),
    geography: candidate.geography,
    breadcrumbs: buildCommunityBreadcrumbs(
      {
        scope: candidate.scope,
        displayName: candidate.displayName,
        canonicalPath,
        geography: candidate.geography,
      },
      countryPagePath
    ),
    relationships: {
      parentKeys:
        candidate.scope === "locality" && candidate.geography.countryCode
          ? [`country:${candidate.geography.countryCode.toLowerCase()}`]
          : existingPage?.relationships?.parentKeys ?? [],
      childKeys: existingPage?.relationships?.childKeys ?? [],
      relatedKeys: existingPage?.relationships?.relatedKeys ?? [],
    },
    counts: {
      totalSpots: sourceSpots.length,
      topRated: ratedSpots.length,
      dry: drySpots.length,
      gyms: spots.filter((spot) => getPlaceKind(spot.data) === "gyms").length,
      parks: spots.filter((spot) => getPlaceKind(spot.data) === "parks").length,
    },
    spots: sortedSpots
      .slice(0, MAX_SPOTS_PER_LEGACY_SECTION)
      .map((spot) => buildSpotPreview(spot.id, spot.data)),
    communityPicks,
    places,
    topRatedSpots: ratedSpots
      .slice(0, MAX_SPOTS_PER_LEGACY_SECTION)
      .map((spot) => buildSpotPreview(spot.id, spot.data)),
    drySpots: drySpots
      .slice(0, MAX_SPOTS_PER_LEGACY_SECTION)
      .map((spot) => buildSpotPreview(spot.id, spot.data)),
    links: existingPage?.links ?? {},
    infoCards: getPublicCommunityInfoCards(existingInfoCards),
    resources: existingPage?.resources ?? [],
    organisations: existingPage?.organisations ?? [],
    athletes: existingPage?.athletes ?? [],
    events: existingPage?.events ?? [],
    childCommunities,
    eventPreviews,
    image,
    published: true,
    merged_community_keys:
      merged_community_keys.length > 0 ? merged_community_keys : undefined,
    search_aliases: search_aliases.length > 0 ? search_aliases : undefined,
    redirected_from_slugs:
      redirected_from_slugs.length > 0 ? redirected_from_slugs : undefined,
    generatedAt: Timestamp.now(),
    sourceMaxUpdatedAt: sourceMaxUpdatedAt ?? undefined,
    bounds_center: communityBounds?.bounds_center,
    bounds_radius_m: communityBounds?.bounds_radius_m,
    towns,
    border,
    tile_coordinates: communityBounds?.bounds_center
      ? computeTileCoordinates(
          communityBounds.bounds_center[0],
          communityBounds.bounds_center[1],
        )
      : undefined,
    visibility_bounds_north: visibilityBounds?.visibility_bounds_north,
    visibility_bounds_south: visibilityBounds?.visibility_bounds_south,
    visibility_bounds_east: visibilityBounds?.visibility_bounds_east,
    visibility_bounds_west: visibilityBounds?.visibility_bounds_west,
    google_maps_place_id: existingPage?.google_maps_place_id,
  }) as CommunityPageSchema;
};

/** Writes only the pages of the list that changed, and removes the ones it no longer has. */
const syncSpotDirectory = async (
  pageRef: admin.firestore.DocumentReference,
  scope: CommunityCandidate["scope"],
  spots: Array<{ id: string; data: SpotSchema }>
): Promise<void> => {
  const directoryRef = pageRef.collection(SPOT_DIRECTORY_COLLECTION);
  const stored = new Map(
    (await directoryRef.get()).docs.map((doc) => [doc.id, doc.data()])
  );
  const pages = buildSpotDirectory(
    spots.map(({ id, data }) => ({
      id,
      slug: data.slug,
      name: getSpotName(data, DEFAULT_LOCALE),
      type: data.type,
      rating: data.rating || undefined,
      locality:
        scope === "locality" ? undefined : getDisplayLocalityName(data.address),
    }))
  );

  const batch = pageRef.firestore.batch();
  let writes = 0;
  for (const page of pages) {
    const id = String(page.page);
    if (!areValuesEqual(stored.get(id), page)) {
      batch.set(directoryRef.doc(id), removeUndefinedValues(page));
      writes += 1;
    }
    stored.delete(id);
  }
  for (const id of stored.keys()) {
    batch.delete(directoryRef.doc(id));
    writes += 1;
  }
  if (writes > 0) await batch.commit();
};

const deactivateCommunityPage = async (
  pageRef: admin.firestore.DocumentReference
): Promise<void> => {
  const snapshot = await pageRef.get();
  if (!snapshot.exists) {
    return;
  }

  const page = snapshot.data() as CommunityPageSchema;
  if (
    page.published === false &&
    page.counts?.totalSpots === 0 &&
    (page.spots?.length ?? 0) === 0 &&
    (page.communityPicks?.length ?? 0) === 0 &&
    (page.topRatedSpots?.length ?? 0) === 0 &&
    (page.drySpots?.length ?? 0) === 0
  ) {
    return;
  }

  await syncSpotDirectory(pageRef, page.scope, []);
  await pageRef.set(
    {
      published: false,
      counts: { totalSpots: 0, topRated: 0, dry: 0, gyms: 0, parks: 0 },
      spots: [],
      communityPicks: [],
      places: FieldValue.delete(),
      nearby_communities: FieldValue.delete(),
      topRatedSpots: [],
      drySpots: [],
      generatedAt: Timestamp.now(),
      sourceMaxUpdatedAt: FieldValue.delete(),
    },
    { merge: true }
  );
};

const fetchSpotsForCommunity = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate,
  activeMerges: Map<string, CommunityMergeDoc> = new Map()
): Promise<Array<{ id: string; data: SpotSchema }>> => {
  if (!candidate.geography.countryCode) {
    return [];
  }

  const countrySpots = await db
    .collection(SPOTS_COLLECTION)
    .where("landing.countryCode", "==", candidate.geography.countryCode)
    .get();

  return countrySpots.docs
    .filter((doc) => isSpotRuntimeDoc(doc.id))
    .map((doc) => ({ id: doc.id, data: doc.data() as SpotSchema }))
    .filter((spot) => isSpotPartOfCommunity(spot.data, candidate, activeMerges));
};

const writeOrDeactivateCommunityPage = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate
): Promise<void> => {
  const activeMerges = await getActiveCommunityMerges(db);
  const resolvedCandidate = resolveCommunityCandidate(candidate, activeMerges);
  const spots = await fetchSpotsForCommunity(
    db,
    resolvedCandidate,
    activeMerges
  );
  await writeOrDeactivateCommunityPageFromSpots(
    db,
    resolvedCandidate,
    spots,
    activeMerges
  );
};

/** Returns whether the community has a public page. */
const writeOrDeactivateCommunityPageFromSpots = async (
  db: admin.firestore.Firestore,
  candidate: CommunityCandidate,
  spots: Array<{ id: string; data: SpotSchema }>,
  activeMerges: Map<string, CommunityMergeDoc>
): Promise<boolean> => {
  const pageDoc = await buildCommunityPageDoc(
    db,
    candidate,
    spots,
    activeMerges
  );
  const pageRef = db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .doc(candidate.communityKey);

  if (!pageDoc) {
    await deactivateCommunityPage(pageRef);
    return false;
  }

  // First the list, so that a page never goes public without it.
  await syncSpotDirectory(pageRef, candidate.scope, spots);
  const existingPage = (await pageRef.get()).data() as
    | CommunityPageSchema
    | undefined;
  if (shouldWriteCommunityPage(existingPage, pageDoc)) {
    // Replaces each field as a whole. A plain merge would keep an old region code
    // in `geography`, and the names in other languages would no longer fit the page.
    await pageRef.set(pageDoc, { mergeFields: Object.keys(pageDoc) });
  }
  return true;
};

const getCountryCommunityKey = (
  candidate: CommunityCandidate
): string | null => {
  const countryCode = candidate.geography.countryCode?.toLowerCase();
  return countryCode ? `country:${countryCode}` : null;
};

const refreshCountryChildCommunities = async (
  db: admin.firestore.Firestore,
  countryCommunityKeys: Iterable<string>
): Promise<void> => {
  for (const countryCommunityKey of countryCommunityKeys) {
    const pageRef = db
      .collection(COMMUNITY_PAGES_COLLECTION)
      .doc(countryCommunityKey);
    const pageSnapshot = await pageRef.get();

    // Do not create placeholder country documents for below-threshold
    // communities. A later rebuild must not mistake one for an established
    // public community.
    if (!pageSnapshot.exists || pageSnapshot.data()?.published === false) {
      continue;
    }

    const childCommunities = await getEmbeddedChildCommunities(
      db,
      countryCommunityKey
    );
    if (
      areValuesEqual(
        pageSnapshot.data()?.childCommunities ?? [],
        childCommunities,
      )
    ) {
      continue;
    }
    await pageRef.set({ childCommunities }, { merge: true });
  }
};

/**
 * Updates the towns around every town. Runs over all of them, because a new
 * page, a removed one or a new count also belongs on the pages around it.
 */
const refreshNearbyCommunities = async (
  db: admin.firestore.Firestore
): Promise<void> => {
  const snapshot = await db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .where("scope", "==", "locality")
    .where("published", "==", true)
    .select(...CHILD_SUMMARY_SOURCE_FIELDS, "bounds_center", "nearby_communities")
    .get();
  const towns = snapshot.docs.flatMap((doc) => {
    const page = doc.data() as CommunityPageSchema;
    const [lat, lng] = page.bounds_center ?? [];
    return typeof lat === "number" && typeof lng === "number"
      ? [
          {
            ref: doc.ref,
            stored: page.nearby_communities ?? [],
            center: { lat, lng },
            summary: buildCommunityChildSummary(doc.id, page),
          },
        ]
      : [];
  });

  for (const town of towns) {
    const nearby_communities: CommunityNearbySchema[] = towns
      .filter((other) => other !== town)
      .map((other) => ({
        ...other.summary,
        meters: getDistanceMeters(town.center, other.center),
      }))
      .filter(({ meters }) => meters <= NEARBY_COMMUNITY_RADIUS_M)
      .sort(
        (left, right) =>
          left.meters - right.meters ||
          left.communityKey.localeCompare(right.communityKey)
      )
      .slice(0, MAX_NEARBY_COMMUNITIES)
      .map(({ meters, ...summary }) => ({
        ...summary,
        distance_km: Math.max(1, Math.round(meters / 1000)),
      }));
    if (!areValuesEqual(town.stored, nearby_communities)) {
      await town.ref.set({ nearby_communities }, { merge: true });
    }
  }
};

const refreshCommunityEventPreviews = async (
  db: admin.firestore.Firestore,
  communityKeys: Iterable<string>
): Promise<void> => {
  for (const communityKey of communityKeys) {
    const eventPreviews = await getCommunityEventPreviews(db, communityKey);
    const pageRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(communityKey);
    const current = (await pageRef.get()).data() as
      | CommunityPageSchema
      | undefined;
    if (areValuesEqual(current?.eventPreviews ?? [], eventPreviews)) {
      continue;
    }
    await pageRef.set({ eventPreviews }, { merge: true });
  }
};

const collectGeneratedCommunities = (
  spots: Array<{ id: string; data: SpotSchema }>,
  activeMerges: Map<string, CommunityMergeDoc> = new Map()
): Map<string, { candidate: CommunityCandidate; spots: Array<{ id: string; data: SpotSchema }> }> => {
  const communities = new Map<
    string,
    { candidate: CommunityCandidate; spots: Array<{ id: string; data: SpotSchema }> }
  >();

  for (const spot of spots) {
    for (const rawCandidate of getSpotCommunityCandidates(spot.data)) {
      const candidate = resolveCommunityCandidate(rawCandidate, activeMerges);
      const existing = communities.get(candidate.communityKey);
      if (existing) {
        existing.spots.push(spot);
        continue;
      }

      communities.set(candidate.communityKey, {
        candidate,
        spots: [spot],
      });
    }
  }

  return communities;
};

const fetchImportedSpotDocs = async (
  db: admin.firestore.Firestore,
  importId: string
): Promise<FirebaseFirestore.QueryDocumentSnapshot[]> => {
  // The Functions importer writes both fields; scripted imports so far only
  // wrote `source`. Matching only `import_id` left their Spots without pages.
  const importedDocs = new Map<
    string,
    FirebaseFirestore.QueryDocumentSnapshot
  >();
  for (const field of ["import_id", "source"] as const) {
    const snapshot = await db
      .collection(SPOTS_COLLECTION)
      .where(field, "==", importId)
      .get();
    for (const doc of snapshot.docs) importedDocs.set(doc.id, doc);
  }
  return [...importedDocs.values()].filter((doc) => isSpotRuntimeDoc(doc.id));
};

const withoutLanding = async (
  refs: FirebaseFirestore.DocumentReference[]
): Promise<FirebaseFirestore.DocumentReference[]> => {
  if (refs.length === 0) return [];
  const snapshots = await refs[0]!.firestore.getAll(...refs, {
    fieldMask: ["landing"],
  });
  return snapshots
    .filter((doc) => doc.exists && !doc.data()?.landing)
    .map((doc) => doc.ref);
};

/**
 * An import is complete before the triggers of its Spots are: they look up the
 * address and then write `landing`, which decides the community of a Spot.
 * Waits while they make progress. A Spot without an address never gets one.
 */
const waitForImportedSpotFields = async (
  spotDocs: FirebaseFirestore.QueryDocumentSnapshot[]
): Promise<void> => {
  let pending = spotDocs
    .filter((doc) => !doc.data().landing)
    .map((doc) => doc.ref);
  const latest = Date.now() + IMPORT_FIELDS_MAX_WAIT_MS;
  let patientUntil = Date.now() + IMPORT_FIELDS_PATIENCE_MS;
  while (pending.length > 0 && Date.now() < Math.min(patientUntil, latest)) {
    await new Promise((resolve) => setTimeout(resolve, IMPORT_FIELDS_POLL_MS));
    const left = await withoutLanding(pending);
    if (left.length < pending.length) {
      patientUntil = Date.now() + IMPORT_FIELDS_PATIENCE_MS;
    }
    pending = left;
  }
};

const rebuildCommunityPagesForImportedSpots = async (
  db: admin.firestore.Firestore,
  importId: string
): Promise<number> => {
  await waitForImportedSpotFields(await fetchImportedSpotDocs(db, importId));

  // Before the Spots are read: a Spot whose `landing` arrives later than this
  // rebuilds its community itself. While it is deferred, nothing would.
  const importedDocs = await fetchImportedSpotDocs(db, importId);
  for (let offset = 0; offset < importedDocs.length; offset += 450) {
    const batch = db.batch();
    for (const { ref } of importedDocs.slice(offset, offset + 450)) {
      batch.update(ref, { community_rebuild_deferred: FieldValue.delete() });
    }
    await batch.commit();
  }

  const spotDocs = await fetchImportedSpotDocs(db, importId);
  const communityCount = await rebuildCommunityPagesOfSpots(db, spotDocs);

  // A Spot that got its `landing` during the rebuild may find its own, newer
  // page replaced by this older reading.
  const pending = spotDocs.filter((doc) => !doc.data().landing);
  const left = await withoutLanding(pending.map((doc) => doc.ref));
  if (left.length < pending.length) {
    await requestCommunityRebuild(db, "late_import_spots");
  }
  return communityCount;
};

const rebuildCommunityPagesOfSpots = async (
  db: admin.firestore.Firestore,
  spotDocs: FirebaseFirestore.QueryDocumentSnapshot[]
): Promise<number> => {
  const importedSpots = spotDocs.map((doc) => ({
    id: doc.id,
    data: doc.data() as SpotSchema,
  }));
  const importCountryCodes = [
    ...new Set(
      importedSpots
        .flatMap(({ data }) => getSpotCommunityCandidates(data))
        .map((candidate) => candidate.geography.countryCode ?? "")
        .filter(Boolean)
    ),
  ];
  await reconcileCommunityRegionOverrides(db, {
    countryCodes: importCountryCodes,
    addOnly: true,
  });
  const activeMerges = await getActiveCommunityMerges(db);
  const communities = collectGeneratedCommunities(importedSpots, activeMerges);

  const spotsByCountryCode = new Map<
    string,
    Array<{ id: string; data: SpotSchema }>
  >();
  for (const { candidate } of communities.values()) {
    const countryCode = candidate.geography.countryCode;
    if (!countryCode || spotsByCountryCode.has(countryCode)) {
      continue;
    }

    const snapshot = await db
      .collection(SPOTS_COLLECTION)
      .where("landing.countryCode", "==", countryCode)
      .get();
    spotsByCountryCode.set(
      countryCode,
      snapshot.docs
        .filter((doc) => isSpotRuntimeDoc(doc.id))
        .map((doc) => ({ id: doc.id, data: doc.data() as SpotSchema }))
    );
  }

  for (const { candidate } of communities.values()) {
    const resolvedCandidate = resolveCommunityCandidate(candidate, activeMerges);
    const countrySpots =
      spotsByCountryCode.get(resolvedCandidate.geography.countryCode ?? "") ?? [];
    const spots = countrySpots.filter((spot) =>
      isSpotPartOfCommunity(spot.data, resolvedCandidate, activeMerges)
    );
    await writeOrDeactivateCommunityPageFromSpots(
      db,
      resolvedCandidate,
      spots,
      activeMerges
    );
  }

  const impactedCountryKeys = new Set<string>();
  for (const { candidate } of communities.values()) {
    const countryCommunityKey = getCountryCommunityKey(candidate);
    if (countryCommunityKey) {
      impactedCountryKeys.add(countryCommunityKey);
    }
  }
  await refreshCountryChildCommunities(db, impactedCountryKeys);
  await refreshNearbyCommunities(db);

  return communities.size;
};

export const rebuildCommunityPagesForSpotWrite = async (
  db: admin.firestore.Firestore,
  spotId: string,
  beforeData: SpotSchema | null,
  afterData: SpotSchema | null
): Promise<void> => {
  if (
    !isSpotRuntimeDoc(spotId) ||
    isDeferredCommunityRebuildSpotWrite(beforeData, afterData) ||
    !didAnyFieldChange(
      beforeData as unknown as Record<string, unknown> | null,
      withoutFirstTownNumber(beforeData, afterData) as unknown as Record<
        string,
        unknown
      > | null,
      SPOT_COMMUNITY_PAGE_SOURCE_FIELDS
    )
  ) {
    return;
  }

  try {
    await ensureRegionOverrideMergeForSpot(db, afterData);
  } catch (error) {
    // The spot still lands in its address locality; the next override save
    // or manual rebuild absorbs it.
    console.warn("Failed to apply community region override for spot", {
      spotId,
      message: error instanceof Error ? error.message : String(error),
    });
  }

  const impactedCandidates = new Map<string, CommunityCandidate>();
  for (const spotData of [beforeData, afterData]) {
    if (!spotData) continue;
    for (const candidate of getSpotCommunityCandidates(spotData)) {
      impactedCandidates.set(candidate.communityKey, candidate);
    }
  }

  for (const candidate of impactedCandidates.values()) {
    await writeOrDeactivateCommunityPage(db, candidate);
  }

  const impactedCountryKeys = new Set<string>();
  for (const candidate of impactedCandidates.values()) {
    const countryCommunityKey = getCountryCommunityKey(candidate);
    if (countryCommunityKey) {
      impactedCountryKeys.add(countryCommunityKey);
    }
  }
  await refreshCountryChildCommunities(db, impactedCountryKeys);
  await refreshNearbyCommunities(db);
};

export const syncPublicImportProvenanceForImport = async (
  db: admin.firestore.Firestore,
  importId: string,
  beforeData: unknown,
  afterData: unknown,
): Promise<number> => {
  const previous = buildPublicImportProvenance(beforeData);
  const next = buildPublicImportProvenance(afterData);
  if (publicImportProvenanceEqual(previous, next)) return 0;

  const linkedSpots = new Map<string, FirebaseFirestore.QueryDocumentSnapshot>();
  for (const field of ["import_id", "source"] as const) {
    const snapshot = await db
      .collection(SPOTS_COLLECTION)
      .where(field, "==", importId)
      .select()
      .get();
    for (const spot of snapshot.docs) linkedSpots.set(spot.id, spot);
  }

  let updated = 0;
  const linkedSpotRefs = [...linkedSpots.values()].map((spot) => spot.ref);
  for (
    let offset = 0;
    offset < linkedSpotRefs.length;
    offset += IMPORT_PROVENANCE_TRANSACTION_SIZE
  ) {
    const spotRefs = linkedSpotRefs.slice(
      offset,
      offset + IMPORT_PROVENANCE_TRANSACTION_SIZE,
    );
    updated += await db.runTransaction(async (transaction) => {
      const importRef = db.collection("imports").doc(importId);
      const importSnapshot = await transaction.get(importRef);
      const spotSnapshots = await Promise.all(
        spotRefs.map((spotRef) => transaction.get(spotRef)),
      );
      const currentProjection = buildPublicImportProvenance(
        importSnapshot.data(),
      );
      let transactionUpdates = 0;

      for (const spot of spotSnapshots) {
        const spotData = spot.data();
        if (
          !spot.exists ||
          !spotLinksToImport(spotData, importId) ||
          publicImportProvenanceEqual(
            spotData?.["public_import_provenance"],
            currentProjection,
          )
        ) {
          continue;
        }
        transaction.update(spot.ref, {
          public_import_provenance: currentProjection,
        });
        transactionUpdates += 1;
      }
      return transactionUpdates;
    });
  }
  return updated;
};

export const rebuildCommunityPagesOnImportWrite = onDocumentWritten(
  // Waits for the Spots of the import, then reads all Spots of its countries.
  {
    document: "imports/{importId}",
    timeoutSeconds: 540,
    memory: "1GiB",
    secrets: communityBorderSecrets,
  },
  async (event) => {
    const importId = String(event.params.importId ?? "").trim();
    if (!importId) {
      return null;
    }

    const beforeData = event.data?.before?.exists
      ? ((event.data.before.data() as ImportRebuildDoc) ?? null)
      : null;
    const afterData = event.data?.after?.exists
      ? ((event.data.after.data() as ImportRebuildDoc) ?? null)
      : null;

    const db = admin.firestore();
    await syncPublicImportProvenanceForImport(
      db,
      importId,
      beforeData,
      afterData,
    );

    const completedAfterPartial =
      beforeData?.status === "PARTIAL" && afterData?.status === "COMPLETED";
    if (
      !isTerminalImportRebuild(afterData) ||
      (isTerminalImportRebuild(beforeData) && !completedAfterPartial)
    ) {
      return null;
    }

    const generatedCount = await rebuildCommunityPagesForImportedSpots(
      db,
      importId
    );
    await db
      .collection(MAINTENANCE_COLLECTION)
      .doc(`last-import-community-rebuild-${importId}`)
      .set(
        {
          import_id: importId,
          import_status: afterData.status,
          generated_count: generatedCount,
          completed_at: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

    return null;
  }
);

export const rebuildCommunityEventPreviewsOnEventWrite = onDocumentWritten(
  { document: `${EVENT_DISCOVERY_COLLECTION}/{eventId}` },
  async (event) => {
    const db = admin.firestore();
    const impactedCommunityKeys = new Set<string>();
    const beforeData = event.data?.before?.exists
      ? ((event.data.before.data() as EventSchema) ?? null)
      : null;
    const afterData = event.data?.after?.exists
      ? ((event.data.after.data() as EventSchema) ?? null)
      : null;

    if (
      !didAnyFieldChange(
        beforeData as unknown as Record<string, unknown> | null,
        afterData as unknown as Record<string, unknown> | null,
        COMMUNITY_EVENT_PREVIEW_SOURCE_FIELDS
      )
    ) {
      return null;
    }

    for (const key of beforeData?.community_keys ?? []) {
      impactedCommunityKeys.add(key);
    }
    for (const key of afterData?.community_keys ?? []) {
      impactedCommunityKeys.add(key);
    }

    await refreshCommunityEventPreviews(db, impactedCommunityKeys);
    return null;
  }
);

interface OverlapWarning {
  keyA: string;
  keyB: string;
  nameA: string;
  nameB: string;
  distanceKm: number;
  reason: string;
  category: "likely_duplicate" | "nearby_related" | "needs_review";
  severity: "high" | "medium" | "low";
  spotsOverlapCount: number;
  totalSpotsA: number;
  totalSpotsB: number;
}

const RELATED_PLACE_TERMS = new Set([
  "central",
  "east",
  "north",
  "old",
  "port",
  "south",
  "west",
]);

const getSlugParts = (slug: string): string[] =>
  slug.split("-").filter(Boolean);

const isRelatedPlaceName = (slugA: string, slugB: string): boolean => {
  const partsA = getSlugParts(slugA);
  const partsB = getSlugParts(slugB);
  if (!partsA.length || !partsB.length) {
    return false;
  }

  const shorter = partsA.length <= partsB.length ? partsA : partsB;
  const longer = partsA.length > partsB.length ? partsA : partsB;
  const extraParts = longer.filter((part) => !shorter.includes(part));

  return extraParts.some((part) => RELATED_PLACE_TERMS.has(part));
};

const classifyOverlapWarning = (
  isIdenticalName: boolean,
  isSubstringName: boolean,
  hasSharedSpots: boolean,
  spotsOverlapCount: number,
  slugA: string,
  slugB: string
): Pick<OverlapWarning, "category" | "severity"> => {
  if (hasSharedSpots || isIdenticalName) {
    return {
      category: "likely_duplicate",
      severity: spotsOverlapCount > 0 ? "high" : "medium",
    };
  }

  if (isSubstringName && isRelatedPlaceName(slugA, slugB)) {
    return { category: "nearby_related", severity: "low" };
  }

  return { category: "needs_review", severity: "medium" };
};

const detectOverlappingCommunities = (
  communities: Map<
    string,
    { candidate: CommunityCandidate; spots: Array<{ id: string; data: SpotSchema }> }
  >
): OverlapWarning[] => {
  const localities = [...communities.values()].filter(
    (c) => c.candidate.scope === "locality"
  );
  const warnings: OverlapWarning[] = [];

  for (let i = 0; i < localities.length; i++) {
    const cA = localities[i];
    const boundsA = computeCommunityBounds(cA.spots.map((s) => s.data));
    if (!boundsA) continue;

    const centerA = { lat: boundsA.bounds_center[0], lng: boundsA.bounds_center[1] };
    const nameA = cA.candidate.displayName || "";
    const slugA = cA.candidate.geography.localitySlug || "";
    const spotIdsA = new Set(cA.spots.map((s) => s.id));

    for (let j = i + 1; j < localities.length; j++) {
      const cB = localities[j];

      // Must be same country
      if (cA.candidate.geography.countryCode !== cB.candidate.geography.countryCode) {
        continue;
      }

      const boundsB = computeCommunityBounds(cB.spots.map((s) => s.data));
      if (!boundsB) continue;

      const centerB = { lat: boundsB.bounds_center[0], lng: boundsB.bounds_center[1] };
      const distanceMeters = getDistanceMeters(centerA, centerB);

      // We only flag communities that are physically close to each other (e.g., within 20 km)
      if (distanceMeters > 20000) {
        continue;
      }

      const nameB = cB.candidate.displayName || "";
      const slugB = cB.candidate.geography.localitySlug || "";

      // Check for overlap indicators:
      // 1. Identical or substring display names
      const normA = nameA.toLowerCase().trim();
      const normB = nameB.toLowerCase().trim();
      const isIdenticalName = normA === normB;
      const isSubstringName =
        !!slugA && !!slugB && (slugA.includes(slugB) || slugB.includes(slugA));

      // 2. Shared spots
      const sharedSpots = cB.spots.filter((s) => spotIdsA.has(s.id));
      const hasSharedSpots = sharedSpots.length > 0;

      if (isIdenticalName || isSubstringName || hasSharedSpots) {
        let reason = "";
        if (isIdenticalName) {
          reason = "Identical display name";
        } else if (isSubstringName) {
          reason = `Similar display names ("${nameA}" vs "${nameB}")`;
        } else {
          reason = "Shared spots";
        }
        const classification = classifyOverlapWarning(
          isIdenticalName,
          isSubstringName,
          hasSharedSpots,
          sharedSpots.length,
          slugA,
          slugB
        );

        warnings.push({
          keyA: cA.candidate.communityKey,
          keyB: cB.candidate.communityKey,
          nameA,
          nameB,
          distanceKm: Math.round((distanceMeters / 1000) * 10) / 10,
          reason,
          ...classification,
          spotsOverlapCount: sharedSpots.length,
          totalSpotsA: cA.spots.length,
          totalSpotsB: cB.spots.length,
        });
      }
    }
  }

  return warnings;
};

const getInfoCardMergeMode = (value: unknown): "move" | "copy" | "skip" =>
  typeof value === "string" && VALID_INFO_CARD_MERGE_MODES.has(value)
    ? (value as "move" | "copy" | "skip")
    : "move";

const getMergeTargetCommunityKey = (
  page: CommunityPageSchema | null | undefined
): string | null => {
  const target = page?.merge_into?.target_community_key;
  return typeof target === "string" && target.trim() ? target.trim() : null;
};

const shouldPatchCommunityMerge = (
  beforePage: CommunityPageSchema | null,
  afterPage: CommunityPageSchema | null
): boolean => {
  const target_community_key = getMergeTargetCommunityKey(afterPage);
  if (!afterPage || !target_community_key) {
    return false;
  }

  if (afterPage.merge_into?.status === "active") {
    return false;
  }

  return (
    beforePage?.merge_into?.target_community_key !== target_community_key ||
    beforePage?.merge_into?.info_cards !== afterPage.merge_into?.info_cards ||
    afterPage.merge_into?.status === "pending" ||
    !afterPage.merge_into?.status
  );
};

const failCommunityMergeRequest = async (
  sourceRef: admin.firestore.DocumentReference,
  page: CommunityPageSchema,
  error: string
): Promise<void> => {
  await sourceRef.set(
    {
      merge_into: {
        ...(page.merge_into ?? {}),
        status: "failed",
        error,
      },
    },
    { merge: true }
  );
};

const assertNoCommunityMergeCycle = async (
  db: admin.firestore.Firestore,
  source_community_key: string,
  target_community_key: string
): Promise<void> => {
  const seen = new Set<string>([source_community_key]);
  let cursor: string | null = target_community_key;

  for (let depth = 0; cursor && depth < 20; depth += 1) {
    if (seen.has(cursor)) {
      throw new Error("Community merge would create a cycle.");
    }

    seen.add(cursor);
    const merge = (
      await db.collection(COMMUNITY_MERGES_COLLECTION).doc(cursor).get()
    ).data() as CommunityMergeSchema | undefined;
    cursor =
      merge?.status === "active" && merge.target_community_key
        ? merge.target_community_key
        : null;
  }

  if (cursor) {
    throw new Error("Community merge chain is too deep.");
  }
};

const getSourceCommunitySlugs = async (
  db: admin.firestore.Firestore,
  source_community_key: string,
  sourceCandidate: CommunityCandidate
): Promise<string[]> => {
  const existingSlugs = await getExistingCommunitySlugs(db, source_community_key);
  return uniqueNonEmptyStrings([
    ...existingSlugs.map((slug) => slug.id),
    ...buildCommunitySlugCandidates(sourceCandidate),
  ]);
};

const mergeInfoCardsForCommunity = (
  targetCards: CommunityPageSchema["infoCards"] = [],
  sourceCards: CommunityPageSchema["infoCards"] = [],
  source_community_key: string,
  sourceSlug: string
): CommunityPageSchema["infoCards"] => {
  const publicTargetCards = getPublicCommunityInfoCards(targetCards);
  const publicSourceCards = getPublicCommunityInfoCards(sourceCards);
  const usedIds = new Set(publicTargetCards.map((card) => card.id));
  const mergedCards = [...publicTargetCards];

  for (const card of publicSourceCards) {
    const baseId = normalizeCommunitySlug(`${sourceSlug}-${card.id}`) || card.id;
    let nextId = baseId;
    let suffix = 2;
    while (usedIds.has(nextId)) {
      nextId = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(nextId);
    mergedCards.push({
      ...card,
      id: nextId,
      origin_community_key: card.origin_community_key ?? source_community_key,
    });
  }

  return mergedCards;
};

const applyCommunityMergePatch = async (
  db: admin.firestore.Firestore,
  source_community_key: string,
  sourcePage: CommunityPageSchema,
  target_community_key: string,
  options: {
    sourceOrigin?: CommunityMergeSchema["source_origin"];
    mergedBy?: string;
    sourcePlaceholderCreated?: boolean;
    /** Overrides the mode requested on the source page's `merge_into`. */
    infoCardMode?: "move" | "copy" | "skip";
  } = {}
): Promise<void> => {
  if (source_community_key !== sourcePage.communityKey) {
    throw new Error("Community page key does not match document id.");
  }

  if (source_community_key === target_community_key) {
    throw new Error("A community cannot be merged into itself.");
  }

  const sourceRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(source_community_key);
  const targetRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(target_community_key);
  const sourcePrivateRef = privateCommunityInfoDoc(db, source_community_key);
  const targetPrivateRef = privateCommunityInfoDoc(db, target_community_key);
  const targetSnapshot = await targetRef.get();
  const [sourcePrivateSnapshot, targetPrivateSnapshot] = await Promise.all([
    sourcePrivateRef.get(),
    targetPrivateRef.get(),
  ]);
  const targetPage = targetSnapshot.data() as CommunityPageSchema | undefined;
  const sourcePrivateInfo =
    sourcePrivateSnapshot.data() as CommunityPrivateInfoSchema | undefined;
  const targetPrivateInfo =
    targetPrivateSnapshot.data() as CommunityPrivateInfoSchema | undefined;

  if (!targetPage) {
    throw new Error("Target community does not exist.");
  }

  if (targetPage.published === false || targetPage.redirect_to_community_key) {
    throw new Error("Target community is not an active community page.");
  }

  if (sourcePage.scope !== "locality" || targetPage.scope !== "locality") {
    throw new Error("Only locality communities can be merged right now.");
  }

  if (
    sourcePage.geography.countryCode &&
    targetPage.geography.countryCode &&
    sourcePage.geography.countryCode !== targetPage.geography.countryCode
  ) {
    throw new Error("Communities can only be merged within the same country.");
  }

  await assertNoCommunityMergeCycle(
    db,
    source_community_key,
    target_community_key
  );

  const infoCardMode =
    options.infoCardMode ??
    getInfoCardMergeMode(sourcePage.merge_into?.info_cards);
  const sourceCandidate = buildCommunityCandidateFromPage(sourcePage);
  const source_slugs = await getSourceCommunitySlugs(
    db,
    source_community_key,
    sourceCandidate
  );
  const source_search_aliases = uniqueNonEmptyStrings([
    sourcePage.displayName,
    sourcePage.geography.localityName,
    sourcePage.geography.localityLocalName,
    sourcePage.geography.regionName && sourcePage.displayName
      ? `${sourcePage.displayName}, ${sourcePage.geography.regionName}`
      : "",
    ...source_slugs,
    ...source_slugs.map(humanizeSlug),
  ]);
  const targetSearchAliases = uniqueNonEmptyStrings([
    ...(targetPage.search_aliases ?? []),
    ...source_search_aliases,
  ]);
  const targetMergedCommunityKeys = uniqueNonEmptyStrings([
    ...(targetPage.merged_community_keys ?? []),
    source_community_key,
  ]).sort();
  const targetRedirectedFromSlugs = uniqueNonEmptyStrings([
    ...(targetPage.redirected_from_slugs ?? []),
    ...source_slugs,
  ]).sort();
  const sourceSlug = source_slugs[0] ?? normalizeCommunitySlug(sourcePage.displayName);
  const sourcePrivateCards = sourcePrivateInfo?.infoCards ?? [];
  const targetPrivateCards = targetPrivateInfo?.infoCards ?? [];
  const nextTargetInfoCards =
    infoCardMode === "copy" || infoCardMode === "move"
      ? mergeInfoCardsForCommunity(
          targetPage.infoCards ?? [],
          sourcePage.infoCards ?? [],
          source_community_key,
          sourceSlug
        )
      : getPublicCommunityInfoCards(targetPage.infoCards);
  const nextTargetPrivateCards =
    infoCardMode === "copy" || infoCardMode === "move"
      ? mergeInfoCardsForCommunity(
          targetPrivateCards,
          sourcePrivateCards,
          source_community_key,
          sourceSlug
        )
      : targetPrivateCards;

  const batch = db.batch();
  const mergeRef = db
    .collection(COMMUNITY_MERGES_COLLECTION)
    .doc(source_community_key);

  batch.set(
    mergeRef,
    removeUndefinedValues({
      source_community_key,
      target_community_key,
      status: "active",
      source_scope: sourcePage.scope,
      target_scope: targetPage.scope,
      source_display_name: sourcePage.displayName,
      target_display_name: targetPage.displayName,
      source_geography: sourcePage.geography,
      target_geography: targetPage.geography,
      source_slugs,
      source_search_aliases,
      info_cards: infoCardMode,
      source_origin: options.sourceOrigin,
      source_placeholder_created: options.sourcePlaceholderCreated || undefined,
      merged_at: FieldValue.serverTimestamp(),
      merged_by: options.mergedBy,
    }) as CommunityMergeSchema
  );

  batch.set(
    targetRef,
    removeUndefinedValues({
      merged_community_keys: targetMergedCommunityKeys,
      search_aliases: targetSearchAliases,
      redirected_from_slugs: targetRedirectedFromSlugs,
      infoCards: nextTargetInfoCards,
    }),
    { merge: true }
  );
  batch.set(
    targetPrivateRef,
    {
      infoCards: nextTargetPrivateCards,
    },
    { merge: true }
  );

  batch.set(
    sourceRef,
    removeUndefinedValues({
      ...sourcePage,
      published: false,
      redirect_to_community_key: target_community_key,
      redirect_to_path: targetPage.canonicalPath,
      infoCards:
        infoCardMode === "move"
          ? []
          : getPublicCommunityInfoCards(sourcePage.infoCards),
      merge_into: {
        target_community_key,
        info_cards: infoCardMode,
        status: "active",
        applied_at: FieldValue.serverTimestamp(),
      },
    }),
    { merge: true }
  );
  batch.set(
    sourcePrivateRef,
    {
      infoCards: infoCardMode === "move" ? [] : sourcePrivateCards,
    },
    { merge: true }
  );

  for (const slug of source_slugs) {
    const slugRef = db.collection(COMMUNITY_SLUGS_COLLECTION).doc(slug);
    batch.set(
      slugRef,
      {
        communityKey: target_community_key,
        isPreferred: false,
        alias_for_community_key: source_community_key,
        createdAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  await batch.commit();
};

const rebuildAllCommunityPagesForDb = async (
  db: admin.firestore.Firestore
): Promise<{ generatedCount: number; warnings: OverlapWarning[] }> => {
  const spotsSnapshot = await db.collection(SPOTS_COLLECTION).get();
  const spots = spotsSnapshot.docs
    .filter((doc) => isSpotRuntimeDoc(doc.id))
    .map((doc) => ({
      id: doc.id,
      data: doc.data() as SpotSchema,
    }));
  const activeMerges = await getActiveCommunityMerges(db);
  const communities = collectGeneratedCommunities(spots, activeMerges);
  const existingPages = await db.collection(COMMUNITY_PAGES_COLLECTION).get();
  // Every generated page, written or already current. Pages missing from this
  // set are deactivated or redirected below.
  const writtenKeys = new Set<string>();
  const writtenCountryKeys = new Set<string>();

  for (const { candidate, spots: candidateSpots } of communities.values()) {
    const published = await writeOrDeactivateCommunityPageFromSpots(
      db,
      candidate,
      candidateSpots,
      activeMerges
    );
    if (!published) continue;

    writtenKeys.add(candidate.communityKey);
    if (candidate.scope === "country") {
      writtenCountryKeys.add(candidate.communityKey);
    }
  }

  for (const page of existingPages.docs) {
    if (page.id.startsWith("run-")) {
      continue;
    }
    if (!writtenKeys.has(page.id)) {
      const activeMerge = activeMerges.get(page.id);
      if (activeMerge) {
        const redirect = {
          published: false,
          redirect_to_community_key: activeMerge.target_community_key,
          redirect_to_path: buildCommunityLandingPath(
            buildCommunitySlugCandidates(
              buildCommunityCandidateFromMergeTarget(activeMerge)
            )[0] || activeMerge.target_display_name
          ),
        };
        const current = page.data() as CommunityPageSchema;
        // Already redirected to the same place: rewriting would only move
        // `applied_at` and start the page triggers again.
        const alreadyApplied =
          current.published === redirect.published &&
          current.redirect_to_community_key ===
            redirect.redirect_to_community_key &&
          current.redirect_to_path === redirect.redirect_to_path &&
          current.merge_into?.status === "active" &&
          current.merge_into?.target_community_key ===
            activeMerge.target_community_key &&
          areValuesEqual(current.merge_into?.info_cards, activeMerge.info_cards);
        await syncSpotDirectory(page.ref, current.scope, []);
        if (!alreadyApplied) {
          await page.ref.set(
            {
              ...redirect,
              merge_into: {
                target_community_key: activeMerge.target_community_key,
                info_cards: activeMerge.info_cards,
                status: "active",
                applied_at: FieldValue.serverTimestamp(),
              },
            },
            { merge: true }
          );
        }
        continue;
      }
      await deactivateCommunityPage(page.ref);
    }
  }

  await refreshCountryChildCommunities(db, writtenCountryKeys);
  await refreshNearbyCommunities(db);

  const warnings = detectOverlappingCommunities(communities);
  if (warnings.length > 0) {
    console.warn(
      `[rebuildAllCommunityPages] Detected ${warnings.length} overlapping/duplicate communities:`,
      JSON.stringify(warnings, null, 2)
    );
    await db
      .collection(MAINTENANCE_COLLECTION)
      .doc("community-warnings")
      .set({
        warnings,
        updatedAt: FieldValue.serverTimestamp(),
      });
  } else {
    await db
      .collection(MAINTENANCE_COLLECTION)
      .doc("community-warnings")
      .delete()
      .catch(() => undefined);
  }

  return { generatedCount: writtenKeys.size, warnings };
};

export const patchCommunityPageOnWrite = onDocumentWritten(
  // A merge ends with a full rebuild, which loads the Spot inventory like the
  // manual rebuild. At the default 256 MiB and 60 s it ran out of memory after
  // the merge itself was applied, so the target page never got the Spots.
  {
    document: "community_pages/{communityKey}",
    timeoutSeconds: 540,
    memory: "1GiB",
    secrets: communityBorderSecrets,
  },
  async (event) => {
    const source_community_key = String(event.params.communityKey ?? "");
    if (!source_community_key || source_community_key.startsWith("run-")) {
      return null;
    }

    const beforePage = event.data?.before?.exists
      ? ((event.data.before.data() as CommunityPageSchema) ?? null)
      : null;
    const afterPage = event.data?.after?.exists
      ? ((event.data.after.data() as CommunityPageSchema) ?? null)
      : null;

    if (!shouldPatchCommunityMerge(beforePage, afterPage)) {
      return null;
    }

    const db = admin.firestore();
    const sourceRef = db
      .collection(COMMUNITY_PAGES_COLLECTION)
      .doc(source_community_key);
    const target_community_key = getMergeTargetCommunityKey(afterPage);

    try {
      await applyCommunityMergePatch(
        db,
        source_community_key,
        afterPage!,
        target_community_key!
      );
      const result = await rebuildAllCommunityPagesForDb(db);
      await db
        .collection(MAINTENANCE_COLLECTION)
        .doc("last-community-merge")
        .set(
          {
            source_community_key,
            target_community_key,
            status: "DONE",
            generated_count: result.generatedCount,
            warnings: result.warnings.length > 0 ? result.warnings : null,
            completed_at: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown community merge error";
      console.warn("Failed to patch community merge", {
        source_community_key,
        target_community_key,
        message,
      });
      await failCommunityMergeRequest(sourceRef, afterPage!, message);
    }

    return null;
  }
);

/**
 * Queues a rebuild of every community page and returns its sequence number.
 * Admin actions save their change, call this and answer at once; the rebuild
 * takes about two minutes. Requests made during a run are covered by one more
 * run, so pages never miss a change and two rebuilds never overlap.
 */
const requestCommunityRebuild = async (
  db: admin.firestore.Firestore,
  reason: string,
  targetCommunityKey?: string
): Promise<number> => {
  const stateRef = db.doc(COMMUNITY_REBUILD_STATE_PATH);
  const seq = await db.runTransaction(async (transaction) => {
    const state = (await transaction.get(stateRef)).data() as
      | CommunityRebuildStateSchema
      | undefined;
    const now = Date.now();
    const next = (state?.requested_seq ?? 0) + 1;
    const running =
      state?.status === "running" && (state.lease_until_raw_ms ?? 0) > now;
    transaction.set(
      stateRef,
      removeUndefinedValues({
        status: running ? "running" : "queued",
        requested_seq: next,
        requested_at_raw_ms: now,
        last_reason: reason,
        last_target_community_key: targetCommunityKey,
      }),
      { merge: true }
    );
    return next;
  });
  await db.collection(COMMUNITY_REBUILD_REQUESTS_COLLECTION).add({
    seq,
    reason,
    created_at: FieldValue.serverTimestamp(),
  });
  return seq;
};

/**
 * Takes the lease when a rebuild is due; returns the seq it will cover, or
 * null when every request is covered. Throws while another runner holds the
 * lease, so the delivery is retried: that runner normally covers the request,
 * but if it crashed, only a retry after its lease ends rebuilds the pages.
 */
const acquireCommunityRebuildLease = (
  db: admin.firestore.Firestore,
  owner: string
): Promise<number | null> => {
  const stateRef = db.doc(COMMUNITY_REBUILD_STATE_PATH);
  return db.runTransaction(async (transaction) => {
    const state = (await transaction.get(stateRef)).data() as
      | CommunityRebuildStateSchema
      | undefined;
    const now = Date.now();
    const requested = state?.requested_seq ?? 0;
    if ((state?.completed_seq ?? 0) >= requested) return null;
    if (
      state?.lease_owner &&
      state.lease_owner !== owner &&
      (state.lease_until_raw_ms ?? 0) > now
    ) {
      throw new Error("Another community rebuild is running; retrying later.");
    }
    transaction.set(
      stateRef,
      {
        status: "running",
        lease_owner: owner,
        lease_until_raw_ms: now + COMMUNITY_REBUILD_LEASE_MS,
        started_at_raw_ms: now,
        error: FieldValue.delete(),
      },
      { merge: true }
    );
    return requested;
  });
};

const runQueuedCommunityRebuilds = async (
  db: admin.firestore.Firestore,
  owner: string
): Promise<void> => {
  const stateRef = db.doc(COMMUNITY_REBUILD_STATE_PATH);
  const startedAt = Date.now();
  let seq = await acquireCommunityRebuildLease(db, owner);
  while (seq !== null) {
    const coveredSeq: number = seq;
    let result: { generatedCount: number; warnings: OverlapWarning[] };
    try {
      result = await rebuildAllCommunityPagesForDb(db);
    } catch (error) {
      await stateRef.set(
        {
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
          completed_at_raw_ms: Date.now(),
          lease_owner: FieldValue.delete(),
          lease_until_raw_ms: FieldValue.delete(),
        },
        { merge: true }
      );
      throw error;
    }
    const next = await db.runTransaction(async (transaction) => {
      const state = (await transaction.get(stateRef)).data() as
        | CommunityRebuildStateSchema
        | undefined;
      // Another runner took over after this lease ran out; it reports.
      if (state?.lease_owner !== owner) return { seq: null, requeue: false };
      const now = Date.now();
      const requested = state.requested_seq ?? coveredSeq;
      const done = {
        completed_seq: coveredSeq,
        generated_count: result.generatedCount,
        warning_count: result.warnings.length,
      };
      if (
        requested > coveredSeq &&
        now - startedAt < COMMUNITY_REBUILD_LOOP_BUDGET_MS
      ) {
        transaction.set(
          stateRef,
          {
            ...done,
            started_at_raw_ms: now,
            lease_until_raw_ms: now + COMMUNITY_REBUILD_LEASE_MS,
          },
          { merge: true }
        );
        return { seq: requested, requeue: false };
      }
      transaction.set(
        stateRef,
        {
          ...done,
          status: requested > coveredSeq ? "queued" : "done",
          completed_at_raw_ms: now,
          lease_owner: FieldValue.delete(),
          lease_until_raw_ms: FieldValue.delete(),
        },
        { merge: true }
      );
      return { seq: null, requeue: requested > coveredSeq };
    });
    if (next.requeue) {
      await db.collection(COMMUNITY_REBUILD_REQUESTS_COLLECTION).add({
        reason: "continuation",
        created_at: FieldValue.serverTimestamp(),
      });
    }
    seq = next.seq;
  }
};

export const runCommunityRebuildRequest = onDocumentCreated(
  // Full rebuilds load the Spot inventory; the default 256 MiB cannot hold it.
  {
    document: `${COMMUNITY_REBUILD_REQUESTS_COLLECTION}/{requestId}`,
    timeoutSeconds: 540,
    memory: "1GiB",
    retry: true,
    secrets: communityBorderSecrets,
  },
  async (event) => {
    const db = admin.firestore();
    try {
      const ageMs = Date.now() - Date.parse(event.time);
      if (ageMs > COMMUNITY_REBUILD_RETRY_WINDOW_MS) {
        console.error("Gave up on a community rebuild request", event.id);
        return;
      }
      await runQueuedCommunityRebuilds(db, event.id);
    } finally {
      // Retries redeliver the event and do not need the document.
      await event.data?.ref.delete().catch(() => undefined);
    }
  }
);

export const rebuildAllCommunityPages = onDocumentCreated(
  // Full rebuilds load the Spot inventory; the default 256 MiB cannot hold it.
  {
    document: MANUAL_REBUILD_DOC,
    timeoutSeconds: 540,
    memory: "1GiB",
    secrets: communityBorderSecrets,
  },
  async (event) => {
    const db = admin.firestore();
    const request = event.data;
    if (!request) return;

    await request.ref.set(
      { status: "RUNNING", started_at: FieldValue.serverTimestamp() },
      { merge: true }
    );

    try {
      // Heal region override merges first, for example after an override
      // document was edited by hand or a spot write could not apply one.
      await reconcileCommunityRegionOverrides(db);
      const result = await rebuildAllCommunityPagesForDb(db);

      await request.ref.set(
        {
          status: "DONE",
          generated_count: result.generatedCount,
          completed_at: FieldValue.serverTimestamp(),
          warnings: result.warnings.length > 0 ? result.warnings : null,
        },
        { merge: true }
      );
    } catch (error) {
      await request.ref.set(
        {
          status: "FAILED",
          failed_at: FieldValue.serverTimestamp(),
          error_type: error instanceof Error ? error.name : "UnknownError",
        },
        { merge: true }
      );
      throw error;
    }
  }
);

interface RawLocalityGroup {
  candidate: CommunityCandidate;
  spots: { id: string; data: SpotSchema }[];
}

const assertCommunityMergeAdmin = async (
  uid: string | undefined
): Promise<string> => {
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in to manage communities.");
  }
  const user = await admin.firestore().doc(`users/${uid}`).get();
  if (user.data()?.["is_admin"] !== true) {
    throw new HttpsError("permission-denied", "Administrator access is required.");
  }
  return uid;
};

const requiredCallableString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpsError("invalid-argument", `${field} is required.`);
  }
  return value.trim();
};

const getActiveLocalityMergeTarget = async (
  db: admin.firestore.Firestore,
  targetCommunityKey: string
): Promise<CommunityPageSchema> => {
  const snapshot = await db
    .collection(COMMUNITY_PAGES_COLLECTION)
    .doc(targetCommunityKey)
    .get();
  const page = snapshot.data() as CommunityPageSchema | undefined;
  if (
    !page ||
    page.published === false ||
    page.redirect_to_community_key ||
    page.scope !== "locality"
  ) {
    throw new HttpsError(
      "failed-precondition",
      "The target must be an active locality community."
    );
  }
  return page;
};

const getRawLocalityGroupsForCountry = async (
  db: admin.firestore.Firestore,
  countryCode: string
): Promise<Map<string, RawLocalityGroup>> => {
  // `landing` is derived server data and can be missing on older spots. Address
  // data is the source of truth for locality candidates, so include either
  // representation and deduplicate spots that match both queries.
  const [landingSnapshot, addressSnapshot] = await Promise.all([
    db
      .collection(SPOTS_COLLECTION)
      .where("landing.countryCode", "==", countryCode)
      .get(),
    db
      .collection(SPOTS_COLLECTION)
      .where("address.country.code", "==", countryCode)
      .get(),
  ]);
  const spotDocuments = new Map(
    [...landingSnapshot.docs, ...addressSnapshot.docs].map((doc) => [
      doc.id,
      doc,
    ])
  );
  const spots = [...spotDocuments.values()]
    .filter((doc) => isSpotRuntimeDoc(doc.id))
    .map((doc) => ({ id: doc.id, data: doc.data() as SpotSchema }));
  const groups = collectGeneratedCommunities(spots);
  return new Map(
    [...groups.entries()].filter(([, group]) => group.candidate.scope === "locality")
  );
};

const localityOption = (
  group: RawLocalityGroup,
  target: CommunityPageSchema
): CommunityMergeLocalityOptionSchema => {
  const sourceBounds = computeCommunityBounds(group.spots.map(({ data }) => data));
  const targetCenter = target.bounds_center;
  const distanceKm =
    sourceBounds?.bounds_center && targetCenter
      ? Math.round(
          (getDistanceMeters(
            {
              lat: sourceBounds.bounds_center[0],
              lng: sourceBounds.bounds_center[1],
            },
            { lat: targetCenter[0], lng: targetCenter[1] }
          ) /
            1000) *
            10
        ) / 10
      : undefined;
  return removeUndefinedValues({
    communityKey: group.candidate.communityKey,
    displayName: group.candidate.displayName,
    geography: group.candidate.geography,
    spotCount: group.spots.length,
    distanceKm,
  });
};

const buildUnpublishedLocalityPlaceholder = (
  group: RawLocalityGroup,
  target: CommunityPageSchema
): CommunityPageSchema => {
  const { candidate, spots } = group;
  const allSlugs = buildCommunitySlugCandidates(candidate);
  const preferredSlug = allSlugs[0] || normalizeCommunitySlug(candidate.displayName);
  const canonicalPath = buildCommunityLandingPath(preferredSlug);
  const dryCount = spots.filter(({ data }) => isDrySpotCandidate(data)).length;
  const topRatedCount = spots.filter(({ data }) => (data.rating ?? 0) > 0).length;
  const countryPagePath = target.breadcrumbs?.find(
    (breadcrumb) => breadcrumb.name === candidate.geography.countryName
  )?.path;
  const bounds = computeCommunityBounds(spots.map(({ data }) => data));

  // A region without a code leaves `undefined` behind, which Firestore refuses.
  const placeholder = removeUndefinedValues({
    communityKey: candidate.communityKey,
    scope: "locality" as const,
    displayName: candidate.displayName,
    preferredSlug,
    allSlugs,
    canonicalPath,
    title: buildCommunityPageTitle("locality", candidate.displayName, candidate.geography),
    description: buildCommunityPageDescription(
      "locality",
      candidate.displayName,
      candidate.geography,
      spots.length,
      dryCount
    ),
    geography: candidate.geography,
    breadcrumbs: buildCommunityBreadcrumbs(
      {
        scope: "locality",
        displayName: candidate.displayName,
        canonicalPath,
        geography: candidate.geography,
      },
      countryPagePath
    ),
    relationships: {
      parentKeys: candidate.geography.countryCode
        ? [`country:${candidate.geography.countryCode.toLowerCase()}`]
        : [],
      childKeys: [],
      relatedKeys: [],
    },
    counts: { totalSpots: spots.length, topRated: topRatedCount, dry: dryCount },
    spots: [],
    topRatedSpots: [],
    drySpots: [],
    links: {},
    infoCards: [],
    resources: [],
    organisations: [],
    athletes: [],
    events: [],
    image: { type: "default" as const, url: COMMUNITY_DEFAULT_IMAGE_PATH },
    published: false,
    bounds_center: bounds?.bounds_center,
    bounds_radius_m: bounds?.bounds_radius_m,
  });
  return { ...placeholder, generatedAt: Timestamp.now() };
};

// ---------------------------------------------------------------------------
// Region overrides
//
// Address localities are the default community unit, but some countries
// geocode a metro area into dozens of suburb localities. A region override on
// a locality community absorbs every locality of the same first-level region
// whose spots centre within a radius. Each absorbed locality becomes an
// ordinary active merge with `source_origin: "region_override"`, so slugs,
// redirects, search aliases, follows, notifications, and spot details keep
// using the existing merge machinery. Explicit merges and localities with
// their own published page are never changed by an override.
// ---------------------------------------------------------------------------

type CommunityRegionOverrideDoc = CommunityRegionOverrideSchema;

const isPoint = (value: unknown): value is { lat: number; lng: number } =>
  !!value &&
  typeof value === "object" &&
  Number.isFinite((value as { lat?: unknown }).lat) &&
  Number.isFinite((value as { lng?: unknown }).lng);

const getCommunityRegionOverrides = async (
  db: admin.firestore.Firestore,
  countryCode?: string
): Promise<CommunityRegionOverrideDoc[]> => {
  const collection = db.collection(COMMUNITY_REGION_OVERRIDES_COLLECTION);
  const snapshot = countryCode
    ? await collection.where("country_code", "==", countryCode.toUpperCase()).get()
    : await collection.get();
  return snapshot.docs
    .map((doc) => ({
      ...(doc.data() as CommunityRegionOverrideSchema),
      target_community_key: doc.id,
    }))
    .filter(
      (override) =>
        !!override.country_code &&
        isPoint(override.center) &&
        isValidRegionOverrideRadiusKm(override.radius_km)
    );
};

const getLocalityGroupCenter = (
  group: RawLocalityGroup | undefined
): { lat: number; lng: number } | null => {
  const bounds = group
    ? computeCommunityBounds(group.spots.map(({ data }) => data))
    : null;
  return bounds
    ? { lat: bounds.bounds_center[0], lng: bounds.bounds_center[1] }
    : null;
};

/**
 * The default override centre is the target locality's own spots, ignoring
 * merges, so already-merged suburbs do not pull the centre away from the city.
 */
const getDefaultRegionOverrideCenter = (
  target: CommunityPageSchema,
  targetGroup: RawLocalityGroup | undefined
): { lat: number; lng: number } | null => {
  const ownCenter = getLocalityGroupCenter(targetGroup);
  if (ownCenter) {
    return ownCenter;
  }
  const [lat, lng] = target.bounds_center ?? [];
  return isPoint({ lat, lng }) ? { lat: lat!, lng: lng! } : null;
};

const isActiveCommunityPage = (page: CommunityPageSchema | undefined): boolean =>
  !!page && page.published !== false && !page.redirect_to_community_key;

/**
 * Whether an override may own a locality's merge. Explicit merges stay with
 * the admin who made them, and published pages keep their own community.
 * A dormant page (unpublished, no redirect) may be absorbed and is restored
 * when the override releases it.
 */
const isRegionOverrideSourceEligible = (
  page: CommunityPageSchema | undefined,
  merge: CommunityMergeDoc | undefined
): boolean => {
  if (merge) {
    return merge.source_origin === "region_override";
  }
  return !page || (page.published === false && !page.redirect_to_community_key);
};

const getCommunityPagesByKey = async (
  db: admin.firestore.Firestore,
  communityKeys: string[]
): Promise<Map<string, CommunityPageSchema>> => {
  const pages = new Map<string, CommunityPageSchema>();
  for (let index = 0; index < communityKeys.length; index += 300) {
    const refs = communityKeys
      .slice(index, index + 300)
      .map((key) => db.collection(COMMUNITY_PAGES_COLLECTION).doc(key));
    if (refs.length === 0) continue;
    for (const snapshot of await db.getAll(...refs)) {
      if (snapshot.exists) {
        pages.set(snapshot.id, snapshot.data() as CommunityPageSchema);
      }
    }
  }
  return pages;
};

const planRegionOverrideMerges = (
  groups: Map<string, RawLocalityGroup>,
  pagesByKey: Map<string, CommunityPageSchema>,
  activeMerges: Map<string, CommunityMergeDoc>,
  overrides: CommunityRegionOverrideDoc[]
): Map<string, { group: RawLocalityGroup; override: CommunityRegionOverrideDoc }> => {
  const plan = new Map<
    string,
    { group: RawLocalityGroup; override: CommunityRegionOverrideDoc }
  >();
  if (overrides.length === 0) {
    return plan;
  }
  for (const [communityKey, group] of groups) {
    if (
      !isRegionOverrideSourceEligible(
        pagesByKey.get(communityKey),
        activeMerges.get(communityKey)
      )
    ) {
      continue;
    }
    const override = pickRegionOverrideForLocality(
      {
        communityKey,
        geography: group.candidate.geography,
        center: getLocalityGroupCenter(group),
      },
      overrides
    );
    if (override) {
      plan.set(communityKey, { group, override });
    }
  }
  return plan;
};

const createRegionOverrideMerge = async (
  db: admin.firestore.Firestore,
  group: RawLocalityGroup,
  target: CommunityPageSchema,
  mergedBy: string | undefined
): Promise<boolean> => {
  const sourceKey = group.candidate.communityKey;
  const sourceRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(sourceKey);
  let placeholderCreated = false;
  const sourcePage = await db.runTransaction(async (transaction) => {
    placeholderCreated = false;
    const snapshot = await transaction.get(sourceRef);
    if (snapshot.exists) {
      return snapshot.data() as CommunityPageSchema;
    }
    const placeholder = buildUnpublishedLocalityPlaceholder(group, target);
    transaction.create(sourceRef, placeholder);
    placeholderCreated = true;
    return placeholder;
  });

  // A concurrent rebuild may have published the page in the meantime.
  if (
    !placeholderCreated &&
    (sourcePage.published !== false || sourcePage.redirect_to_community_key)
  ) {
    return false;
  }

  try {
    await applyCommunityMergePatch(
      db,
      sourceKey,
      sourcePage,
      target.communityKey,
      {
        sourceOrigin: "region_override",
        mergedBy,
        sourcePlaceholderCreated: placeholderCreated,
        // Keep a dormant page's authored cards where they are, so releasing
        // the locality later restores it unchanged.
        infoCardMode: "skip",
      }
    );
  } catch (error) {
    if (placeholderCreated) {
      const mergeExists = (
        await db.collection(COMMUNITY_MERGES_COLLECTION).doc(sourceKey).get()
      ).exists;
      if (!mergeExists) {
        await sourceRef.delete().catch(() => undefined);
      }
    }
    throw error;
  }
  return true;
};

const removeRegionOverrideMerge = async (
  db: admin.firestore.Firestore,
  merge: CommunityMergeDoc
): Promise<void> => {
  const sourceKey = merge.source_community_key;
  const sourceRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(sourceKey);
  const [sourceSnapshot, ...slugSnapshots] = await Promise.all([
    sourceRef.get(),
    ...(merge.source_slugs ?? []).map((slug) =>
      db.collection(COMMUNITY_SLUGS_COLLECTION).doc(slug).get()
    ),
  ]);
  const sourcePage = sourceSnapshot.data() as CommunityPageSchema | undefined;
  const deletePlaceholder =
    merge.source_placeholder_created === true || !sourcePage;
  const batch = db.batch();
  batch.delete(db.collection(COMMUNITY_MERGES_COLLECTION).doc(sourceKey));

  if (deletePlaceholder) {
    batch.delete(sourceRef);
    batch.delete(privateCommunityInfoDoc(db, sourceKey));
  } else {
    batch.set(
      sourceRef,
      {
        published: false,
        redirect_to_community_key: FieldValue.delete(),
        redirect_to_path: FieldValue.delete(),
        merge_into: FieldValue.delete(),
      },
      { merge: true }
    );
  }

  for (const slugSnapshot of slugSnapshots) {
    const data = slugSnapshot.data() as CommunitySlugSchema | undefined;
    if (
      data?.alias_for_community_key !== sourceKey ||
      data.communityKey !== merge.target_community_key
    ) {
      continue;
    }
    if (deletePlaceholder) {
      batch.delete(slugSnapshot.ref);
    } else {
      batch.set(
        slugSnapshot.ref,
        {
          communityKey: sourceKey,
          isPreferred: slugSnapshot.id === sourcePage?.preferredSlug,
          alias_for_community_key: FieldValue.delete(),
        },
        { merge: true }
      );
    }
  }
  await batch.commit();
};

/** Rewrites the merge summary fields that a full page rebuild only adds to. */
const syncMergeSummariesOnTargets = async (
  db: admin.firestore.Firestore,
  targetKeys: Iterable<string>
): Promise<void> => {
  const keys = [...new Set(targetKeys)];
  if (keys.length === 0) return;
  const activeMerges = await getActiveCommunityMerges(db);
  const pagesByKey = await getCommunityPagesByKey(db, keys);
  const batch = db.batch();
  for (const key of keys) {
    if (!pagesByKey.has(key)) continue;
    const mergedKeys = getMergedCommunityKeysForTarget(activeMerges, key);
    const searchAliases = getSearchAliasesForTarget(activeMerges, key);
    const redirectedSlugs = getRedirectedSlugsForTarget(activeMerges, key);
    batch.set(
      db.collection(COMMUNITY_PAGES_COLLECTION).doc(key),
      {
        merged_community_keys:
          mergedKeys.length > 0 ? mergedKeys : FieldValue.delete(),
        search_aliases:
          searchAliases.length > 0 ? searchAliases : FieldValue.delete(),
        redirected_from_slugs:
          redirectedSlugs.length > 0 ? redirectedSlugs : FieldValue.delete(),
      },
      { merge: true }
    );
  }
  await batch.commit();
};

/**
 * Brings `region_override` merges in line with the saved overrides.
 *
 * `addOnly` is for spot and import writes: it absorbs new localities without
 * releasing any, because a released locality needs a full rebuild to get its
 * own page back. Admin changes run the full reconcile and then a rebuild.
 */
const reconcileCommunityRegionOverrides = async (
  db: admin.firestore.Firestore,
  options: { countryCodes?: string[]; addOnly?: boolean; mergedBy?: string } = {}
): Promise<{ added: string[]; removed: string[] }> => {
  const allOverrides = await getCommunityRegionOverrides(db);
  let activeMerges = await getActiveCommunityMerges(db);
  const regionMerges = [...activeMerges.values()].filter(
    (merge) => merge.source_origin === "region_override"
  );
  const countryOf = (value: string | undefined) => value?.toUpperCase() ?? "";
  const countryCodes = new Set(
    (options.countryCodes ?? [
      ...allOverrides.map((override) => override.country_code),
      ...regionMerges.map((merge) => merge.source_geography?.countryCode ?? ""),
    ])
      .map(countryOf)
      .filter(Boolean)
  );
  const added: string[] = [];
  const removed: string[] = [];
  const touchedTargets = new Set<string>();

  for (const countryCode of countryCodes) {
    const overrides = allOverrides.filter(
      (override) => countryOf(override.country_code) === countryCode
    );
    const countryRegionMerges = regionMerges.filter(
      (merge) => countryOf(merge.source_geography?.countryCode) === countryCode
    );
    if (overrides.length === 0 && countryRegionMerges.length === 0) {
      continue;
    }

    const targetPages = await getCommunityPagesByKey(
      db,
      overrides.map((override) => override.target_community_key)
    );
    // An override whose target is temporarily not an active locality page
    // neither absorbs nor releases anything until the target is back.
    const activeOverrides = overrides.filter((override) => {
      const page = targetPages.get(override.target_community_key);
      return isActiveCommunityPage(page) && page?.scope === "locality";
    });
    const pausedTargets = new Set(
      overrides
        .filter((override) => !activeOverrides.includes(override))
        .map((override) => override.target_community_key)
    );

    const groups =
      activeOverrides.length > 0
        ? await getRawLocalityGroupsForCountry(db, countryCode)
        : new Map<string, RawLocalityGroup>();
    const pagesByKey = await getCommunityPagesByKey(db, [...groups.keys()]);
    const plan = planRegionOverrideMerges(
      groups,
      pagesByKey,
      activeMerges,
      activeOverrides
    );

    if (!options.addOnly) {
      for (const merge of countryRegionMerges) {
        if (pausedTargets.has(merge.target_community_key)) continue;
        const desired = plan.get(merge.source_community_key);
        if (
          desired?.override.target_community_key === merge.target_community_key
        ) {
          continue;
        }
        await removeRegionOverrideMerge(db, merge);
        removed.push(merge.source_community_key);
        touchedTargets.add(merge.target_community_key);
      }
      if (removed.length > 0) {
        activeMerges = await getActiveCommunityMerges(db);
      }
    }

    for (const [sourceKey, { group, override }] of plan) {
      if (activeMerges.has(sourceKey)) continue;
      const target = targetPages.get(override.target_community_key)!;
      if (await createRegionOverrideMerge(db, group, target, options.mergedBy)) {
        added.push(sourceKey);
        touchedTargets.add(override.target_community_key);
      }
    }
  }

  if (!options.addOnly) {
    await syncMergeSummariesOnTargets(db, touchedTargets);
  }
  return { added, removed };
};

/**
 * Absorbs a written spot's new locality into a region override before its
 * community pages are rebuilt. The cheap checks come first so ordinary spot
 * writes only read the overrides of their own country.
 */
const ensureRegionOverrideMergeForSpot = async (
  db: admin.firestore.Firestore,
  spot: SpotSchema | null
): Promise<void> => {
  if (!spot) return;
  const locality = getSpotCommunityCandidates(spot).find(
    (candidate) => candidate.scope === "locality"
  );
  const countryCode = locality?.geography.countryCode;
  const point = getSpotPoint(spot);
  if (!locality || !countryCode || !point) return;

  const overrides = await getCommunityRegionOverrides(db, countryCode);
  if (
    !pickRegionOverrideForLocality(
      {
        communityKey: locality.communityKey,
        geography: locality.geography,
        center: point,
      },
      overrides
    )
  ) {
    return;
  }

  const [mergeSnapshot, pageSnapshot] = await Promise.all([
    db.collection(COMMUNITY_MERGES_COLLECTION).doc(locality.communityKey).get(),
    db.collection(COMMUNITY_PAGES_COLLECTION).doc(locality.communityKey).get(),
  ]);
  if (
    mergeSnapshot.exists ||
    !isRegionOverrideSourceEligible(
      pageSnapshot.data() as CommunityPageSchema | undefined,
      undefined
    )
  ) {
    return;
  }

  // The reconcile decides by the locality's spot centre, so a spot just
  // inside the radius cannot pull a locality that mostly lies outside it.
  await reconcileCommunityRegionOverrides(db, {
    countryCodes: [countryCode],
    addOnly: true,
  });
};

const buildRegionOverrideAdminState = async (
  db: admin.firestore.Firestore,
  target: CommunityPageSchema,
  groups: Map<string, RawLocalityGroup>,
  pagesByKey: Map<string, CommunityPageSchema>,
  activeMerges: Map<string, CommunityMergeDoc>
): Promise<CommunityRegionOverrideAdminSchema | null> => {
  const { geography } = target;
  const regionName =
    geography.regionLocalName || geography.regionName || geography.regionCode;
  if (!geography.countryCode || !regionName) {
    return null;
  }

  const saved = (
    await db
      .collection(COMMUNITY_REGION_OVERRIDES_COLLECTION)
      .doc(target.communityKey)
      .get()
  ).data() as CommunityRegionOverrideSchema | undefined;
  const scope = saved ?? buildRegionOverrideScope(target);
  const center = isPoint(saved?.center)
    ? saved.center
    : getDefaultRegionOverrideCenter(target, groups.get(target.communityKey));
  if (!scope || !center) {
    return null;
  }

  const localities: CommunityRegionOverrideLocalitySchema[] = [];
  for (const [communityKey, group] of groups) {
    if (
      communityKey === target.communityKey ||
      !communityGeographyMatchesRegionOverride(group.candidate.geography, scope)
    ) {
      continue;
    }
    const groupCenter = getLocalityGroupCenter(group);
    if (!groupCenter) continue;

    const merge = activeMerges.get(communityKey);
    const page = pagesByKey.get(communityKey);
    let status: CommunityRegionOverrideLocalitySchema["status"];
    if (isRegionOverrideSourceEligible(page, merge)) {
      status =
        merge && merge.target_community_key !== target.communityKey
          ? "other_community"
          : "available";
    } else if (merge) {
      status =
        resolveCommunityCandidate(group.candidate, activeMerges)
          .communityKey === target.communityKey
          ? "already_merged"
          : "other_community";
    } else {
      status = "has_page";
    }

    localities.push({
      communityKey,
      displayName: group.candidate.displayName,
      geography: group.candidate.geography,
      spotCount: group.spots.length,
      distanceKm:
        Math.round(getRegionOverrideDistanceKm({ center }, groupCenter) * 10) /
        10,
      status,
    });
  }
  localities.sort(
    (left, right) =>
      left.distanceKm - right.distanceKm ||
      left.displayName.localeCompare(right.displayName)
  );

  return {
    regionName,
    center,
    radiusKm: saved?.radius_km ?? null,
    circleRadiusKm:
      typeof target.bounds_radius_m === "number" && target.bounds_radius_m > 0 ?
        Math.round(target.bounds_radius_m / 100) / 10 :
        null,
    minRadiusKm: COMMUNITY_REGION_OVERRIDE_MIN_RADIUS_KM,
    maxRadiusKm: COMMUNITY_REGION_OVERRIDE_MAX_RADIUS_KM,
    localities,
  };
};

const buildRegionOverrideScope = (
  target: CommunityPageSchema
): Omit<CommunityRegionOverrideSchema, "center" | "radius_km"> | null => {
  const { geography } = target;
  if (
    !geography.countryCode ||
    !(geography.regionCode || geography.regionName || geography.regionSlug)
  ) {
    return null;
  }
  return removeUndefinedValues({
    target_community_key: target.communityKey,
    country_code: geography.countryCode.toUpperCase(),
    region_code: geography.regionCode,
    region_name: geography.regionName,
    region_slug: geography.regionSlug,
  });
};

const recordRegionOverrideRun = async (
  db: admin.firestore.Firestore,
  targetCommunityKey: string,
  result: { added: string[]; removed: string[] },
  rebuildSeq: number
): Promise<void> => {
  // Pages are rebuilt in the background; see COMMUNITY_REBUILD_STATE_PATH.
  await db.collection(MAINTENANCE_COLLECTION).doc("last-community-region-override").set(
    {
      target_community_key: targetCommunityKey,
      status: "REBUILD_QUEUED",
      added_locality_count: result.added.length,
      removed_locality_count: result.removed.length,
      rebuild_seq: rebuildSeq,
      generated_count: FieldValue.delete(),
      warnings: FieldValue.delete(),
      completed_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
};

const setCommunityRegionOverrideImpl = async (
  request: CallableRequest<SetCommunityRegionOverrideRequest>
): Promise<CommunityRegionOverrideActionResponse> => {
  const uid = await assertCommunityMergeAdmin(request.auth?.uid);
  const targetCommunityKey = requiredCallableString(
    request.data?.targetCommunityKey,
    "targetCommunityKey"
  );
  const radiusKm = request.data?.radiusKm;
  if (!isValidRegionOverrideRadiusKm(radiusKm)) {
    throw new HttpsError(
      "invalid-argument",
      `radiusKm must be between ${COMMUNITY_REGION_OVERRIDE_MIN_RADIUS_KM} and ${COMMUNITY_REGION_OVERRIDE_MAX_RADIUS_KM}.`
    );
  }

  const db = admin.firestore();
  const target = await getActiveLocalityMergeTarget(db, targetCommunityKey);
  const scope = buildRegionOverrideScope(target);
  if (!scope) {
    throw new HttpsError(
      "failed-precondition",
      "The target community has no country or region."
    );
  }
  const overrideRef = db
    .collection(COMMUNITY_REGION_OVERRIDES_COLLECTION)
    .doc(targetCommunityKey);
  const existing = (await overrideRef.get()).data() as
    | CommunityRegionOverrideSchema
    | undefined;
  const center = isPoint(existing?.center)
    ? existing.center
    : getDefaultRegionOverrideCenter(
        target,
        (await getRawLocalityGroupsForCountry(db, scope.country_code)).get(
          targetCommunityKey
        )
      );
  if (!center) {
    throw new HttpsError(
      "failed-precondition",
      "The target community has no spots to centre the radius on."
    );
  }

  await overrideRef.set(
    removeUndefinedValues({
      ...scope,
      center,
      radius_km: Math.round(radiusKm * 10) / 10,
      updated_at: FieldValue.serverTimestamp(),
      updated_by: uid,
    })
  );
  const result = await reconcileCommunityRegionOverrides(db, {
    countryCodes: [scope.country_code],
    mergedBy: uid,
  });
  const rebuildSeq = await requestCommunityRebuild(
    db,
    "region_override",
    targetCommunityKey
  );
  await recordRegionOverrideRun(db, targetCommunityKey, result, rebuildSeq);
  return {
    ok: true,
    addedLocalityCount: result.added.length,
    removedLocalityCount: result.removed.length,
    rebuildSeq,
  };
};

const removeCommunityRegionOverrideImpl = async (
  request: CallableRequest<RemoveCommunityRegionOverrideRequest>
): Promise<CommunityRegionOverrideActionResponse> => {
  await assertCommunityMergeAdmin(request.auth?.uid);
  const targetCommunityKey = requiredCallableString(
    request.data?.targetCommunityKey,
    "targetCommunityKey"
  );
  const db = admin.firestore();
  const overrideRef = db
    .collection(COMMUNITY_REGION_OVERRIDES_COLLECTION)
    .doc(targetCommunityKey);
  const existing = (await overrideRef.get()).data() as
    | CommunityRegionOverrideSchema
    | undefined;
  // A removal that failed after the delete leaves merges or pages behind. A
  // retry then finds no override, so it still reconciles (every country with
  // region merges, since the override's country is gone) and rebuilds.
  if (existing) {
    await overrideRef.delete();
  }
  const result = await reconcileCommunityRegionOverrides(db, {
    countryCodes: existing ? [existing.country_code] : undefined,
  });
  const rebuildSeq = await requestCommunityRebuild(
    db,
    "region_override_removed",
    targetCommunityKey
  );
  await recordRegionOverrideRun(db, targetCommunityKey, result, rebuildSeq);
  return {
    ok: true,
    addedLocalityCount: result.added.length,
    removedLocalityCount: result.removed.length,
    rebuildSeq,
  };
};

const getCommunityMergeAdminStateImpl = async (
  request: CallableRequest<GetCommunityMergeAdminStateRequest>
): Promise<CommunityMergeAdminStateSchema> => {
  await assertCommunityMergeAdmin(request.auth?.uid);
  const targetCommunityKey = requiredCallableString(
    request.data?.targetCommunityKey,
    "targetCommunityKey"
  );
  const db = admin.firestore();
  const target = await getActiveLocalityMergeTarget(db, targetCommunityKey);
  const countryCode = target.geography.countryCode;
  if (!countryCode) {
    throw new HttpsError("failed-precondition", "Target country is missing.");
  }

  const [groups, activeMerges] = await Promise.all([
    getRawLocalityGroupsForCountry(db, countryCode),
    getActiveCommunityMerges(db),
  ]);
  const groupEntries = [...groups.entries()];
  const pageSnapshots = groupEntries.length
    ? await db.getAll(
        ...groupEntries.map(([communityKey]) =>
          db.collection(COMMUNITY_PAGES_COLLECTION).doc(communityKey)
        )
      )
    : [];
  const existingPageKeys = new Set(
    pageSnapshots.filter((snapshot) => snapshot.exists).map((snapshot) => snapshot.id)
  );
  const pagesByKey = new Map(
    pageSnapshots
      .filter((snapshot) => snapshot.exists)
      .map((snapshot) => [snapshot.id, snapshot.data() as CommunityPageSchema])
  );
  const candidates = groupEntries
    .filter(
      ([communityKey]) =>
        communityKey !== targetCommunityKey &&
        !activeMerges.has(communityKey) &&
        !existingPageKeys.has(communityKey)
    )
    .map(([, group]) => localityOption(group, target))
    .sort(
      (left, right) =>
        (left.distanceKm ?? Number.MAX_SAFE_INTEGER) -
          (right.distanceKm ?? Number.MAX_SAFE_INTEGER) ||
        right.spotCount - left.spotCount ||
        left.displayName.localeCompare(right.displayName)
    );
  const mergedLocalities = [...activeMerges.values()]
    .filter(
      (merge) =>
        merge.target_community_key === targetCommunityKey &&
        merge.source_origin === "unpublished_locality"
    )
    .map((merge) => {
      const group = groups.get(merge.source_community_key);
      return group
        ? localityOption(group, target)
        : {
            communityKey: merge.source_community_key,
            displayName: merge.source_display_name,
            geography: merge.source_geography,
            spotCount: 0,
          };
    })
    .sort((left, right) => left.displayName.localeCompare(right.displayName));
  const regionOverride = await buildRegionOverrideAdminState(
    db,
    target,
    groups,
    pagesByKey,
    activeMerges
  );

  return { candidates, mergedLocalities, regionOverride };
};

const mergeUnpublishedLocalityImpl = async (
  request: CallableRequest<MergeUnpublishedLocalityRequest>
): Promise<CommunityMergeActionResponse> => {
  const uid = await assertCommunityMergeAdmin(request.auth?.uid);
  const sourceCommunityKey = requiredCallableString(
    request.data?.sourceCommunityKey,
    "sourceCommunityKey"
  );
  const targetCommunityKey = requiredCallableString(
    request.data?.targetCommunityKey,
    "targetCommunityKey"
  );
  if (sourceCommunityKey === targetCommunityKey) {
    throw new HttpsError("invalid-argument", "A community cannot be merged into itself.");
  }

  const db = admin.firestore();
  const target = await getActiveLocalityMergeTarget(db, targetCommunityKey);
  const existingMerge = (
    await db.collection(COMMUNITY_MERGES_COLLECTION).doc(sourceCommunityKey).get()
  ).data() as CommunityMergeSchema | undefined;
  if (existingMerge) {
    if (
      existingMerge.status === "active" &&
      existingMerge.target_community_key === targetCommunityKey &&
      existingMerge.source_origin === "unpublished_locality"
    ) {
      // A retry of a merge that saved: make sure its pages get rebuilt.
      return {
        ok: true,
        rebuildSeq: await requestCommunityRebuild(
          db,
          "locality_merge",
          targetCommunityKey
        ),
      };
    }
    throw new HttpsError("already-exists", "The source locality is already merged.");
  }

  const countryCode = target.geography.countryCode;
  if (!countryCode) {
    throw new HttpsError("failed-precondition", "Target country is missing.");
  }
  const groups = await getRawLocalityGroupsForCountry(db, countryCode);
  const sourceGroup = groups.get(sourceCommunityKey);
  if (!sourceGroup) {
    throw new HttpsError(
      "not-found",
      "The source locality has no spots in the target country."
    );
  }
  const placeholder = buildUnpublishedLocalityPlaceholder(sourceGroup, target);
  const sourceRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(sourceCommunityKey);
  const mergeRef = db.collection(COMMUNITY_MERGES_COLLECTION).doc(sourceCommunityKey);

  await db.runTransaction(async (transaction) => {
    const [sourceSnapshot, mergeSnapshot] = await Promise.all([
      transaction.get(sourceRef),
      transaction.get(mergeRef),
    ]);
    if (sourceSnapshot.exists) {
      throw new HttpsError(
        "failed-precondition",
        "The source locality already has a community page."
      );
    }
    if (mergeSnapshot.exists) {
      throw new HttpsError("already-exists", "The source locality is already merged.");
    }
    transaction.create(sourceRef, placeholder);
  });

  let rebuildSeq: number;
  try {
    await applyCommunityMergePatch(
      db,
      sourceCommunityKey,
      placeholder,
      targetCommunityKey,
      { sourceOrigin: "unpublished_locality", mergedBy: uid }
    );
    rebuildSeq = await requestCommunityRebuild(
      db,
      "locality_merge",
      targetCommunityKey
    );
    await db.collection(MAINTENANCE_COLLECTION).doc("last-community-merge").set(
      {
        source_community_key: sourceCommunityKey,
        target_community_key: targetCommunityKey,
        status: "REBUILD_QUEUED",
        rebuild_seq: rebuildSeq,
        generated_count: FieldValue.delete(),
        warnings: FieldValue.delete(),
        completed_at: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  } catch (error) {
    const createdMerge = await mergeRef.get();
    if (!createdMerge.exists) {
      await sourceRef.delete().catch(() => undefined);
    }
    throw error;
  }
  return { ok: true, rebuildSeq };
};

const unmergeUnpublishedLocalityImpl = async (
  request: CallableRequest<UnmergeUnpublishedLocalityRequest>
): Promise<CommunityMergeActionResponse> => {
  await assertCommunityMergeAdmin(request.auth?.uid);
  const sourceCommunityKey = requiredCallableString(
    request.data?.sourceCommunityKey,
    "sourceCommunityKey"
  );
  const targetCommunityKey = requiredCallableString(
    request.data?.targetCommunityKey,
    "targetCommunityKey"
  );
  const db = admin.firestore();
  await getActiveLocalityMergeTarget(db, targetCommunityKey);
  const mergeRef = db.collection(COMMUNITY_MERGES_COLLECTION).doc(sourceCommunityKey);
  const mergeSnapshot = await mergeRef.get();
  if (!mergeSnapshot.exists) {
    return { ok: true };
  }
  const merge = mergeSnapshot.data() as CommunityMergeSchema;
  if (
    merge.source_origin !== "unpublished_locality" ||
    merge.target_community_key !== targetCommunityKey
  ) {
    throw new HttpsError(
      "failed-precondition",
      "Only unpublished-locality merges can be undone here."
    );
  }
  const sourceRef = db.collection(COMMUNITY_PAGES_COLLECTION).doc(sourceCommunityKey);
  const sourcePage = (await sourceRef.get()).data() as CommunityPageSchema | undefined;
  if (
    !sourcePage ||
    sourcePage.published !== false ||
    sourcePage.redirect_to_community_key !== targetCommunityKey
  ) {
    throw new HttpsError(
      "failed-precondition",
      "The source placeholder no longer matches this merge."
    );
  }

  const remainingMerges = await getActiveCommunityMerges(db);
  remainingMerges.delete(sourceCommunityKey);
  const mergedKeys = getMergedCommunityKeysForTarget(remainingMerges, targetCommunityKey);
  const searchAliases = getSearchAliasesForTarget(remainingMerges, targetCommunityKey);
  const redirectedSlugs = getRedirectedSlugsForTarget(
    remainingMerges,
    targetCommunityKey
  );
  const slugSnapshots = await Promise.all(
    (merge.source_slugs ?? []).map((slug) =>
      db.collection(COMMUNITY_SLUGS_COLLECTION).doc(slug).get()
    )
  );
  const batch = db.batch();
  batch.delete(mergeRef);
  batch.delete(sourceRef);
  batch.delete(privateCommunityInfoDoc(db, sourceCommunityKey));
  for (const slugSnapshot of slugSnapshots) {
    const data = slugSnapshot.data() as CommunitySlugSchema | undefined;
    if (
      data?.alias_for_community_key === sourceCommunityKey &&
      data.communityKey === targetCommunityKey
    ) {
      batch.delete(slugSnapshot.ref);
    }
  }
  batch.set(
    db.collection(COMMUNITY_PAGES_COLLECTION).doc(targetCommunityKey),
    {
      merged_community_keys:
        mergedKeys.length > 0 ? mergedKeys : FieldValue.delete(),
      search_aliases:
        searchAliases.length > 0 ? searchAliases : FieldValue.delete(),
      redirected_from_slugs:
        redirectedSlugs.length > 0 ? redirectedSlugs : FieldValue.delete(),
    },
    { merge: true }
  );
  await batch.commit();
  const rebuildSeq = await requestCommunityRebuild(
    db,
    "locality_unmerge",
    targetCommunityKey
  );
  await db.collection(MAINTENANCE_COLLECTION).doc("last-community-unmerge").set(
    {
      source_community_key: sourceCommunityKey,
      target_community_key: targetCommunityKey,
      status: "REBUILD_QUEUED",
      rebuild_seq: rebuildSeq,
      generated_count: FieldValue.delete(),
      warnings: FieldValue.delete(),
      completed_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  return { ok: true, rebuildSeq };
};

export const getCommunityMergeAdminState = onCall(
  COMMUNITY_MERGE_CALLABLE_OPTIONS,
  getCommunityMergeAdminStateImpl
);

export const mergeUnpublishedLocality = onCall(
  COMMUNITY_REBUILDING_CALLABLE_OPTIONS,
  mergeUnpublishedLocalityImpl
);

export const setCommunityRegionOverride = onCall(
  COMMUNITY_REBUILDING_CALLABLE_OPTIONS,
  setCommunityRegionOverrideImpl
);

export const removeCommunityRegionOverride = onCall(
  COMMUNITY_REBUILDING_CALLABLE_OPTIONS,
  removeCommunityRegionOverrideImpl
);

export const unmergeUnpublishedLocality = onCall(
  COMMUNITY_REBUILDING_CALLABLE_OPTIONS,
  unmergeUnpublishedLocalityImpl
);
