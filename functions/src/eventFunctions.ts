import { FieldValue, GeoPoint, Timestamp } from "firebase-admin/firestore";
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import * as admin from "firebase-admin";

import {
  EventCardPreviewSchema,
  EventBoundsSchema,
  EventPromoRegionSchema,
  EventSchema,
} from "../../src/db/schemas/EventSchema";
import {
  deriveEventCountryCode,
  eventRegionsForCountry,
  normalizeEventCountryCode,
} from "../../src/db/schemas/EventGeography";
import {
  countryCodeFromCommunityKeys,
  deriveEventCommunityKeys,
  type EventCommunityArea,
} from "../../src/db/schemas/EventCommunities";
import { getSpotCommunityCandidates } from "../../src/scripts/CommunityHelpers";
import { EVENT_DISCOVERY_COLLECTION } from "../../src/db/schemas/EventDiscoverySchema";
import {
  EVENT_ORGANIZER_SEARCH_FIELD_NAMES,
  deriveEventOrganizerSearchFields,
} from "../../src/db/schemas/EventOrganizerSearchFields";
import { normalizeEventModel } from "../../src/db/schemas/EventNormalization";
import {
  eventCompatibilityWindow,
  isIanaTimeZone,
  legacyExactTiming,
} from "../../src/db/utils/event-timing";
import { SpotSchema } from "../../src/db/schemas/SpotSchema";
import {
  EventRSVPCountsSchema,
  EventRSVPSchema,
} from "../../src/db/schemas/EventRSVPSchema";
import { eventTimeZoneAt } from "./event-time-zone";
import {
  makeOrganizationReference,
  organizationReferenceMatches,
} from "./organizationVerificationHelpers";

const MAINTENANCE_COLLECTION = "maintenance";
const RUN_BACKFILL_EVENT_TYPESENSE_DOC = `${MAINTENANCE_COLLECTION}/run-backfill-event-typesense-fields`;
const RUN_BACKFILL_SPOT_UPCOMING_EVENTS_DOC = `${MAINTENANCE_COLLECTION}/run-backfill-spot-upcoming-events`;
const SPOTS_COLLECTION = "spots";
const MAX_SPOT_UPCOMING_EVENT_PREVIEWS = 2;
const EVENT_SPOT_PREVIEW_SOURCE_FIELDS = [
  "published",
  "spot_ids",
  "name",
  "slug",
  "description",
  "description_i18n",
  "banner_src",
  "banner_fit",
  "banner_accent_color",
  "logo_src",
  "logo_fit",
  "logo_background_color",
  "venue_string",
  "locality_string",
  "start",
  "end",
  "url",
  "location",
  "location_raw",
  "bounds",
  "sponsor",
  "is_promoted",
  "is_sponsored",
  "external_source",
  "event_categories",
  "series_ids",
  "rsvp_counts",
] as const;
const TYPESENSE_HELPER_FIELDS = [
  "start_seconds",
  "end_seconds",
  "active_until_seconds",
  "promo_starts_at_seconds",
  "bounds_center",
  "bounds_radius_m",
  "promo_radius_m",
  "promo_bounds_north",
  "promo_bounds_south",
  "promo_bounds_east",
  "promo_bounds_west",
  "promo_region_center",
  "promo_region_radius_m",
  "has_organization",
  ...EVENT_ORGANIZER_SEARCH_FIELD_NAMES,
  "has_venue_spot",
  "venue_spot_count",
  "series_roles",
  "qualifies_to_keys",
  "required_qualifier_keys",
  "time_zone",
] as const;
const SERVER_DERIVED_EVENT_FIELDS = [
  ...TYPESENSE_HELPER_FIELDS,
  "bounds",
  "description",
  "resolved_community_keys",
  "country_code_inferred",
] as const;
/** Community areas and merges change rarely; event writes share one read. */
const COMMUNITY_CONTEXT_TTL_MS = 10 * 60 * 1000;

/**
 * Skip non-runtime docs that share the events collection space (the
 * Firestore→Typesense Firebase Extension uses a `typesense/` settings doc;
 * maintenance sentinels use `run-…` ids). Keeps backfill + write triggers
 * from acting on those.
 */
const isEventRuntimeDoc = (docId: string): boolean =>
  docId !== "typesense" && !docId.startsWith("run-");

const isSpotRuntimeDoc = (docId: string): boolean =>
  docId !== "typesense" && !docId.startsWith("run-");

const isGeoPointValue = (value: unknown): value is GeoPoint => {
  if (isActualGeoPointValue(value)) return true;

  return Boolean(
    value &&
      typeof value === "object" &&
      typeof (value as { latitude?: unknown }).latitude === "number" &&
      typeof (value as { longitude?: unknown }).longitude === "number"
  );
};

const isActualGeoPointValue = (value: unknown): value is GeoPoint => {
  if (value instanceof GeoPoint) return true;

  const adminGeoPointCtor = (
    admin.firestore as unknown as { GeoPoint?: typeof GeoPoint }
  ).GeoPoint;
  return Boolean(
    typeof adminGeoPointCtor === "function" &&
    value instanceof adminGeoPointCtor
  );
};

const _removeUndefinedValues = <T>(value: T): T => {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, v]) => v !== undefined
    );
    return Object.fromEntries(entries) as T;
  }
  return value;
};

const _normalizeComparableValue = (value: unknown): unknown => {
  if (isGeoPointValue(value)) {
    return { latitude: value.latitude, longitude: value.longitude };
  }
  if (Array.isArray(value)) {
    return value.map((entry) => _normalizeComparableValue(entry));
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, _normalizeComparableValue(v)]);
    return Object.fromEntries(entries);
  }
  return value;
};

const _areValuesEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(_normalizeComparableValue(left)) ===
  JSON.stringify(_normalizeComparableValue(right));

const _hasOwn = (value: unknown, key: string): boolean =>
  Boolean(value && typeof value === "object" && key in value);

const _localizedDefaultText = (value: unknown): string | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const map = value as Record<string, unknown>;
  const textFor = (locale: string): string | undefined => {
    const entry = map[locale];
    const text =
      typeof entry === "string"
        ? entry
        : entry && typeof entry === "object"
        ? (entry as { text?: unknown }).text
        : undefined;
    return typeof text === "string" && text.trim().length > 0
      ? text
      : undefined;
  };

  return (
    textFor("en") ??
    Object.keys(map)
      .map((locale) => textFor(locale))
      .find((text): text is string => Boolean(text))
  );
};

const _didAnyFieldChange = <T extends Record<string, unknown>>(
  beforeData: T | null,
  afterData: T | null,
  fieldNames: readonly string[]
): boolean => {
  if (!beforeData || !afterData) return true;
  return fieldNames.some(
    (fieldName) => !_areValuesEqual(beforeData[fieldName], afterData[fieldName])
  );
};

const _toRadians = (deg: number): number => (deg * Math.PI) / 180;

const _haversineMeters = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number => {
  const R = 6371000;
  const dLat = _toRadians(b.lat - a.lat);
  const dLng = _toRadians(b.lng - a.lng);
  const φ1 = _toRadians(a.lat);
  const φ2 = _toRadians(b.lat);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(φ1) * Math.cos(φ2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const _bboxCenterAndRadius = (
  bounds: EventBoundsSchema
): { center: { lat: number; lng: number }; radiusM: number } => {
  const center = {
    lat: (bounds.north + bounds.south) / 2,
    lng: (bounds.east + bounds.west) / 2,
  };
  // Distance from the center to a corner — by symmetry all four corners
  // are equidistant. Round up so we never under-cover the box.
  const corner = { lat: bounds.north, lng: bounds.east };
  return { center, radiusM: Math.ceil(_haversineMeters(center, corner)) };
};

const _promoBoundsFromCenterRadius = (
  center: { lat: number; lng: number },
  radiusM: number
): Pick<
  EventSchema,
  | "promo_bounds_north"
  | "promo_bounds_south"
  | "promo_bounds_east"
  | "promo_bounds_west"
> => {
  const radius = Math.max(0, radiusM);
  const dLat = radius / 111000;
  const cosLat = Math.cos(_toRadians(center.lat)) || 1e-6;
  const dLng = radius / (111000 * cosLat);
  return {
    promo_bounds_north: center.lat + dLat,
    promo_bounds_south: center.lat - dLat,
    promo_bounds_east: center.lng + dLng,
    promo_bounds_west: center.lng - dLng,
  };
};

const _promoRegionCenterAndRadius = (
  region: EventPromoRegionSchema | undefined
): { center: { lat: number; lng: number }; radiusM: number } | null => {
  if (!region) return null;
  if (region.center && typeof region.radius_m === "number") {
    return { center: region.center, radiusM: region.radius_m };
  }
  if (region.bounds) {
    return _bboxCenterAndRadius(region.bounds);
  }
  return null;
};

const _promoRadiusMeters = (
  eventData: EventSchema,
  legacyPromo: { radiusM: number } | null
): number | undefined => {
  if (
    typeof eventData.promo_radius_m === "number" &&
    Number.isFinite(eventData.promo_radius_m)
  ) {
    return Math.max(0, eventData.promo_radius_m);
  }
  if (legacyPromo && Number.isFinite(legacyPromo.radiusM)) {
    return Math.max(0, legacyPromo.radiusM);
  }
  return undefined;
};

const _rawCoordinate = (
  value: EventSchema["location_raw"] | undefined
): { lat: number; lng: number } | undefined => {
  const lat = Number(value?.lat);
  const lng = Number(value?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  return { lat, lng };
};

const _geoPointCoordinate = (
  value: EventSchema["location"] | undefined
): { lat: number; lng: number } | undefined => {
  if (!isGeoPointValue(value)) return undefined;
  return { lat: value.latitude, lng: value.longitude };
};

const _plainCoordinate = (
  value: unknown
): { lat: number; lng: number } | undefined => {
  if (isGeoPointValue(value)) {
    return { lat: value.latitude, lng: value.longitude };
  }
  if (!value || typeof value !== "object") return undefined;
  const data = value as {
    lat?: unknown;
    lng?: unknown;
    latitude?: unknown;
    longitude?: unknown;
  };
  const lat = Number(data.lat ?? data.latitude);
  const lng = Number(data.lng ?? data.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  return { lat, lng };
};

const _boundsFromPoints = (
  points: Array<{ lat: number; lng: number }>
): EventBoundsSchema | undefined => {
  if (points.length === 0) return undefined;
  return points.reduce<EventBoundsSchema>(
    (bounds, point) => ({
      north: Math.max(bounds.north, point.lat),
      south: Math.min(bounds.south, point.lat),
      east: Math.max(bounds.east, point.lng),
      west: Math.min(bounds.west, point.lng),
    }),
    {
      north: Number.NEGATIVE_INFINITY,
      south: Number.POSITIVE_INFINITY,
      east: Number.NEGATIVE_INFINITY,
      west: Number.POSITIVE_INFINITY,
    }
  );
};

const _isLegacyOuterEventRing = (
  points: Array<{ lat: number; lng: number }>
): boolean => {
  const matches = (expected: Array<{ lat: number; lng: number }>) =>
    points.length === expected.length &&
    points.every(
      (point, index) =>
        point.lat === expected[index].lat && point.lng === expected[index].lng
    );
  return (
    matches([
      { lat: 0, lng: -90 },
      { lat: 0, lng: 90 },
      { lat: 90, lng: -90 },
      { lat: 90, lng: 90 },
    ]) ||
    matches([
      { lat: -85, lng: -180 },
      { lat: -85, lng: 180 },
      { lat: 85, lng: 180 },
      { lat: 85, lng: -180 },
    ])
  );
};

const _eventAreaPoints = (
  eventData: EventSchema
): Array<{ lat: number; lng: number }> => {
  return (eventData.area_polygon ?? []).flatMap((ring) => {
    if (ring.area_name?.toLowerCase() === "outer") return [];
    if (_isLegacyOuterEventRing(ring.points)) return [];
    return ring.points.filter(
      (point) =>
        Number.isFinite(point.lat) &&
        Number.isFinite(point.lng) &&
        Math.abs(point.lat) < 85
    );
  });
};

const _eventInlineSpotPoints = (
  eventData: EventSchema
): Array<{ lat: number; lng: number }> =>
  (eventData.inline_spots ?? []).flatMap((spot) => [
    ...((spot.bounds ?? []).map(_plainCoordinate).filter(Boolean) as Array<{
      lat: number;
      lng: number;
    }>),
    ...(_plainCoordinate(spot.location) ? [_plainCoordinate(spot.location)!] : []),
  ]);

const _eventCustomMarkerPoints = (
  eventData: EventSchema
): Array<{ lat: number; lng: number }> =>
  (eventData.custom_markers ?? [])
    .map((marker) => _plainCoordinate(marker.location))
    .filter(Boolean) as Array<{ lat: number; lng: number }>;

const _spotDocumentPoints = (
  data: FirebaseFirestore.DocumentData | undefined
): Array<{ lat: number; lng: number }> => {
  if (!data) return [];
  const rawBounds = Array.isArray(data["bounds_raw"])
    ? data["bounds_raw"]
    : Array.isArray(data["bounds"])
    ? data["bounds"]
    : [];
  const bounds = rawBounds
    .map(_plainCoordinate)
    .filter(Boolean) as Array<{ lat: number; lng: number }>;
  const location =
    _plainCoordinate(data["location_raw"]) ?? _plainCoordinate(data["location"]);
  return location ? [...bounds, location] : bounds;
};

/** Linked venue Spots, read once for the event's bounds and communities. */
const _loadEventSpots = async (
  eventData: EventSchema
): Promise<SpotSchema[]> => {
  const spotIds = [...new Set(eventData.spot_ids ?? [])].filter(
    (spotId): spotId is string => typeof spotId === "string" && spotId.length > 0
  );
  if (spotIds.length === 0) return [];

  const snapshots = await Promise.all(
    spotIds.map((spotId) => admin.firestore().collection("spots").doc(spotId).get())
  );
  return snapshots
    .map((snapshot) => snapshot.data() as SpotSchema | undefined)
    .filter((spot): spot is SpotSchema => !!spot);
};

interface EventCommunityContext {
  localityAreas: EventCommunityArea[];
  resolve: (communityKey: string) => string;
}

let communityContextCache:
  | { loadedAt: number; value: Promise<EventCommunityContext> }
  | undefined;

const _boundsCenter = (
  value: unknown
): { lat: number; lng: number } | undefined => {
  if (Array.isArray(value) && value.length === 2) {
    const [lat, lng] = value;
    return typeof lat === "number" && typeof lng === "number"
      ? { lat, lng }
      : undefined;
  }
  return _plainCoordinate(value);
};

/**
 * Published locality areas and active merges, cached per instance. A new or
 * merged community reaches existing events on their next write or with the
 * event Typesense backfill.
 */
const _loadCommunityContext = (): Promise<EventCommunityContext> => {
  const now = Date.now();
  if (communityContextCache && now - communityContextCache.loadedAt < COMMUNITY_CONTEXT_TTL_MS) {
    return communityContextCache.value;
  }
  const value = (async (): Promise<EventCommunityContext> => {
    const db = admin.firestore();
    const [pages, merges] = await Promise.all([
      db
        .collection("community_pages")
        .where("published", "==", true)
        .select("communityKey", "scope", "bounds_center", "bounds_radius_m")
        .get(),
      db
        .collection("community_merges")
        .where("status", "==", "active")
        .select("source_community_key", "target_community_key")
        .get(),
    ]);
    const localityAreas = pages.docs.flatMap((doc): EventCommunityArea[] => {
      const data = doc.data();
      const center = _boundsCenter(data["bounds_center"]);
      const radiusM = data["bounds_radius_m"];
      return data["scope"] === "locality" &&
        typeof data["communityKey"] === "string" &&
        center &&
        typeof radiusM === "number" &&
        radiusM > 0
        ? [{ communityKey: data["communityKey"], center, radiusM }]
        : [];
    });
    const targets = new Map<string, string>();
    for (const doc of merges.docs) {
      const source = doc.get("source_community_key");
      const target = doc.get("target_community_key");
      if (typeof source === "string" && typeof target === "string") {
        targets.set(source, target);
      }
    }
    const resolve = (communityKey: string): string => {
      const seen = new Set([communityKey]);
      let current = communityKey;
      for (let depth = 0; depth < 20; depth += 1) {
        const next = targets.get(current);
        // A cycle keeps the original key, like the community page builder.
        if (!next) return current;
        if (seen.has(next)) return communityKey;
        seen.add(next);
        current = next;
      }
      return communityKey;
    };
    return { localityAreas, resolve };
  })();
  communityContextCache = { loadedAt: now, value };
  value.catch(() => {
    if (communityContextCache?.value === value) communityContextCache = undefined;
  });
  return value;
};

const _venueSpotCount = (eventData: EventSchema): number => {
  const realSpotCount = new Set(
    (eventData.spot_ids ?? []).filter(
      (spotId): spotId is string =>
        typeof spotId === "string" && spotId.length > 0
    )
  ).size;
  return realSpotCount + (eventData.inline_spots ?? []).length;
};

const _deriveEventBounds = (
  eventData: EventSchema,
  spots: readonly SpotSchema[],
  ignoreEventLocation = false,
): EventBoundsSchema | undefined => {
  const areaPoints = _eventAreaPoints(eventData);
  if (areaPoints.length > 0) return _boundsFromPoints(areaPoints);

  const spotPoints = [
    ..._eventInlineSpotPoints(eventData),
    ...spots.flatMap((spot) =>
      _spotDocumentPoints(spot as unknown as FirebaseFirestore.DocumentData)
    ),
  ];
  if (spotPoints.length > 0) return _boundsFromPoints(spotPoints);

  const customMarkerPoints = _eventCustomMarkerPoints(eventData);
  if (customMarkerPoints.length > 0) {
    return _boundsFromPoints(customMarkerPoints);
  }

  const location = ignoreEventLocation
    ? undefined
    :
    _rawCoordinate(eventData.location_raw) ??
    _geoPointCoordinate(eventData.location);
  return location ? _boundsFromPoints([location]) : undefined;
};

const _withLocalizedDefault = <T extends Record<string, unknown>>(
  value: T,
  field: string,
  i18nField: string
): T => {
  if (!_hasOwn(value, i18nField)) return value;
  const localized = _localizedDefaultText(value[i18nField]);
  if (!localized) {
    const { [field]: _unused, ...rest } = value;
    return rest as T;
  }
  return { ...value, [field]: localized };
};

const _deriveSeriesMembershipTexts = (
  memberships: EventSchema["series_memberships"] | undefined
): EventSchema["series_memberships"] | undefined =>
  memberships?.map((membership) =>
    _withLocalizedDefault(
      membership as unknown as Record<string, unknown>,
      "qualification_hint",
      "qualification_hint_i18n"
    )
  ) as EventSchema["series_memberships"];

const _deriveProgramItemTexts = (
  item: NonNullable<EventSchema["program"]>["plans"][number]["items"][number]
): NonNullable<EventSchema["program"]>["plans"][number]["items"][number] => {
  let out = _withLocalizedDefault(
    _withLocalizedDefault(
      item as unknown as Record<string, unknown>,
      "title",
      "title_i18n"
    ),
    "description",
    "description_i18n"
  ) as unknown as typeof item;

  if (out.runtime_override) {
    out = {
      ...out,
      runtime_override: _withLocalizedDefault(
        out.runtime_override as unknown as Record<string, unknown>,
        "note",
        "note_i18n"
      ) as typeof out.runtime_override,
    };
  }
  if (out.participation) {
    out = {
      ...out,
      participation: _withLocalizedDefault(
        _withLocalizedDefault(
          out.participation as unknown as Record<string, unknown>,
          "note",
          "note_i18n"
        ),
        "qualification_hint",
        "qualification_hint_i18n"
      ) as typeof out.participation,
    };
  }
  const seriesMemberships = _deriveSeriesMembershipTexts(out.series_memberships);
  return seriesMemberships ? { ...out, series_memberships: seriesMemberships } : out;
};

const _deriveLocalizedLegacyFields = (
  eventData: EventSchema
): Partial<EventSchema> => {
  const out: Partial<EventSchema> = {};

  if (_hasOwn(eventData, "description_i18n")) {
    const description = _localizedDefaultText(eventData.description_i18n);
    out.description = description;
  } else if (eventData.description !== undefined) {
    out.description = eventData.description;
  }

  if (eventData.ticket_options) {
    out.ticket_options = eventData.ticket_options.map((ticket) =>
      _withLocalizedDefault(
        _withLocalizedDefault(
          ticket as unknown as Record<string, unknown>,
          "label",
          "label_i18n"
        ),
        "description",
        "description_i18n"
      )
    ) as unknown as EventSchema["ticket_options"];
  }

  const seriesMemberships = _deriveSeriesMembershipTexts(
    eventData.series_memberships
  );
  if (seriesMemberships) out.series_memberships = seriesMemberships;

  if (eventData.program) {
    out.program = {
      ...eventData.program,
      plans: eventData.program.plans.map((plan) => ({
        ...(_withLocalizedDefault(
          _withLocalizedDefault(
            plan as unknown as Record<string, unknown>,
            "label",
            "label_i18n"
          ),
          "condition_label",
          "condition_label_i18n"
        ) as unknown as typeof plan),
        items: plan.items.map(_deriveProgramItemTexts),
      })),
    };
  }

  return _removeUndefinedValues(out);
};

const _timestampSeconds = (value: unknown): number | undefined => {
  const timestamp = _timestampValue(value);
  return timestamp?.seconds;
};

const _timestampValue = (value: unknown): Timestamp | undefined => {
  if (!value) return undefined;
  if (value instanceof Timestamp) return value;
  if (value instanceof Date) return Timestamp.fromDate(value);
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? Timestamp.fromDate(date) : undefined;
  }
  if (
    typeof value === "object" &&
    (typeof (value as { seconds?: unknown }).seconds === "number" ||
      typeof (value as { _seconds?: unknown })._seconds === "number")
  ) {
    const timestampLike = value as {
      seconds?: number;
      nanoseconds?: number;
      _seconds?: number;
      _nanoseconds?: number;
    };
    return new Timestamp(
      timestampLike.seconds ?? timestampLike._seconds ?? 0,
      timestampLike.nanoseconds ?? timestampLike._nanoseconds ?? 0
    );
  }
  return undefined;
};

const _qualificationRefKey = (
  ref:
    | {
        event_id?: string;
        program_item_id?: string;
      }
    | undefined
): string | null => {
  if (!ref?.event_id) return null;
  return ref.program_item_id
    ? `${ref.event_id}#${ref.program_item_id}`
    : ref.event_id;
};

const _collectSeriesSearchFields = (
  eventData: EventSchema
): Pick<
  EventSchema,
  "series_roles" | "qualifies_to_keys" | "required_qualifier_keys"
> => {
  const memberships = [
    ...(eventData.series_memberships ?? []),
    ...(eventData.program?.plans ?? []).flatMap((plan) =>
      plan.items.flatMap((item) => item.series_memberships ?? [])
    ),
  ];

  const seriesRoles = new Set<string>();
  const qualifiesToKeys = new Set<string>();
  const requiredQualifierKeys = new Set<string>();

  for (const membership of memberships) {
    seriesRoles.add(`${membership.series_id}:${membership.role}`);

    for (const ref of membership.qualifies_to ?? []) {
      const key = _qualificationRefKey(ref);
      if (key) qualifiesToKeys.add(key);
    }

    for (const ref of membership.required_qualifiers ?? []) {
      const key = _qualificationRefKey(ref);
      if (key) requiredQualifierKeys.add(key);
    }

    for (const path of membership.qualification_paths ?? []) {
      for (const ref of path.requirements ?? []) {
        const key = _qualificationRefKey(ref);
        if (key) requiredQualifierKeys.add(key);
      }
    }
  }

  return {
    series_roles: [...seriesRoles].sort(),
    qualifies_to_keys: [...qualifiesToKeys].sort(),
    required_qualifier_keys: [...requiredQualifierKeys].sort(),
  };
};

/**
 * Compute the Typesense helper fields that need to live on the Firestore
 * event document so the Firestore→Typesense extension can sync them as-is.
 * Returns only the fields that have a defined value.
 */
const _addTypesenseFields = async (
  eventData: EventSchema,
  options: { locationRemoved?: boolean } = {},
): Promise<Partial<EventSchema>> => {
  const out: Partial<EventSchema> = {};
  const spots = await _loadEventSpots(eventData);
  const derivedBounds = _deriveEventBounds(
    eventData,
    spots,
    options.locationRemoved === true,
  );

  Object.assign(out, _deriveLocalizedLegacyFields(eventData));

  // Missing tier data is deliberately materialized as formal so a new
  // `listing_tier:=formal` Typesense filter keeps legacy events discoverable.
  out.listing_tier = eventData.listing_tier ?? "formal";

  out.promo_starts_at_seconds = _timestampSeconds(eventData.promo_starts_at);
  // Kept for older clients; newer cards read the organizer fields below.
  out.has_organization = eventData.organizer?.type === "organization";
  Object.assign(out, deriveEventOrganizerSearchFields(eventData));
  out.venue_spot_count = _venueSpotCount(eventData);
  out.has_venue_spot = out.venue_spot_count > 0;
  const isPromoted = eventData.is_promoted ?? eventData.is_sponsored;
  if (typeof isPromoted === "boolean") {
    out.is_promoted = isPromoted;
    out.is_sponsored = isPromoted;
  }
  Object.assign(out, _collectSeriesSearchFields(eventData));

  const start = _timestampValue(eventData.start);
  if (start) out.start = start as unknown as EventSchema["start"];
  const end = _timestampValue(eventData.end);
  if (end) out.end = end as unknown as EventSchema["end"];
  const promoStartsAt = _timestampValue(eventData.promo_starts_at);
  if (promoStartsAt) {
    out.promo_starts_at =
      promoStartsAt as unknown as EventSchema["promo_starts_at"];
  }

  const location =
    (options.locationRemoved
      ? undefined
      : _rawCoordinate(eventData.location_raw) ??
        _geoPointCoordinate(eventData.location)) ??
    (derivedBounds ? _bboxCenterAndRadius(derivedBounds).center : undefined);
  out.has_location = location !== undefined;

  // A country this trigger inferred earlier is not an organizer choice. Ignore
  // it, so moving the event to a Spot in another country moves its country.
  const storedCountryInferred = eventData.country_code_inferred === true;
  const pickedCountry = deriveEventCountryCode(
    storedCountryInferred ? undefined : eventData.country_code,
    eventData.community_keys,
  );
  try {
    const communities = await _loadCommunityContext();
    const deriveKeys = (countryCode: string | undefined) =>
      deriveEventCommunityKeys({
        communityKeys: eventData.community_keys,
        countryCode,
        spotCommunityKeys: spots.flatMap((spot) =>
          getSpotCommunityCandidates(spot).map(
            (candidate) => candidate.communityKey
          )
        ),
        location,
        localityAreas: communities.localityAreas,
        resolve: communities.resolve,
      });
    out.resolved_community_keys = deriveKeys(pickedCountry);
    // With no chosen country, derive again with the country the venue gives,
    // so its country community is added in this write. The inferred country
    // is not read back on the next write.
    const venueCountry = pickedCountry
      ? undefined
      : normalizeEventCountryCode(
          countryCodeFromCommunityKeys(out.resolved_community_keys)
        );
    if (venueCountry) out.resolved_community_keys = deriveKeys(venueCountry);
  } catch (error) {
    // Keep the last derived communities instead of deleting them.
    out.resolved_community_keys = eventData.resolved_community_keys;
    console.warn("Could not derive event communities", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  if (out.resolved_community_keys?.length === 0) {
    out.resolved_community_keys = undefined;
  }
  const country =
    pickedCountry ??
    normalizeEventCountryCode(
      countryCodeFromCommunityKeys(out.resolved_community_keys ?? [])
    );
  if (country) {
    // Materialize the country for events that only carry a `country:xx`
    // community key or a venue Spot, so the `country_code` facet counts every
    // event once. The field is platform-controlled; clients cannot write it.
    out.country_code = country;
    out.region_keys = eventRegionsForCountry(country);
    // Only a country from the venue is marked. Without the mark the field is
    // removed (it is server-derived), so an organizer's choice stays sticky.
    if (!pickedCountry) out.country_code_inferred = true;
  } else if (storedCountryInferred) {
    // The venue no longer gives a country, so drop the one inferred from it.
    out.country_code = FieldValue.delete() as unknown as string;
    out.region_keys = FieldValue.delete() as unknown as EventSchema["region_keys"];
  }
  const timeZone = location
    ? eventTimeZoneAt(location)
    : isIanaTimeZone(eventData.time_zone)
      ? eventData.time_zone
      : undefined;
  if (location) {
    out.location = new GeoPoint(
      location.lat,
      location.lng
    ) as unknown as EventSchema["location"];
    out.location_raw = location;
    out.time_zone = timeZone;
  } else if (timeZone) {
    out.time_zone = timeZone;
  }

  const legacyStart = _timestampValue(eventData.start);
  const legacyEnd = _timestampValue(eventData.end);
  const timing =
    eventData.timing ??
    (legacyStart && legacyEnd && timeZone
      ? legacyExactTiming(
          legacyStart.toDate(),
          legacyEnd.toDate(),
          timeZone
        )
      : undefined);
  const activeUntil = _timestampValue(eventData.active_until)?.toDate();
  if (timing) {
    try {
      const window = eventCompatibilityWindow(timing, timeZone, activeUntil);
      out.timing = timing;
      out.start = Timestamp.fromDate(
        window.start
      ) as unknown as EventSchema["start"];
      out.end = Timestamp.fromDate(window.end) as unknown as EventSchema["end"];
      out.start_seconds = Math.floor(window.start.getTime() / 1_000);
      out.end_seconds = Math.floor(window.end.getTime() / 1_000);
      if (timing.mode === "open_end" && activeUntil) {
        out.active_until = Timestamp.fromDate(
          activeUntil
        ) as unknown as EventSchema["active_until"];
        out.active_until_seconds = Math.floor(activeUntil.getTime() / 1_000);
      }
    } catch (error) {
      console.warn("Could not normalize event timing", {
        event: eventData.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (out.start_seconds === undefined) {
    out.start_seconds = _timestampSeconds(eventData.start);
  }
  if (out.end_seconds === undefined) {
    out.end_seconds = _timestampSeconds(eventData.end);
  }

  if (derivedBounds) {
    out.bounds = derivedBounds;
    const { center, radiusM } = _bboxCenterAndRadius(derivedBounds);
    // The Firestore→Typesense extension converts Firestore GeoPoints to
    // Typesense geopoint arrays.
    out.bounds_center = new GeoPoint(center.lat, center.lng) as unknown as [
      number,
      number,
    ];
    out.bounds_radius_m = radiusM;
  }

  const promo = _promoRegionCenterAndRadius(eventData.promo_region);
  if (promo) {
    out.promo_region_center = new GeoPoint(
      promo.center.lat,
      promo.center.lng
    ) as unknown as [number, number];
    out.promo_region_radius_m = promo.radiusM;
  }

  const promoRadiusM = _promoRadiusMeters(eventData, promo);
  if (promoRadiusM !== undefined) {
    out.promo_radius_m = promoRadiusM;
  }
  if (location && promoRadiusM !== undefined && promoRadiusM > 0) {
    Object.assign(out, _promoBoundsFromCenterRadius(location, promoRadiusM));
  }

  return _removeUndefinedValues(out);
};

/**
 * Events embed a snapshot of their organizer organization. Refresh it from
 * `organizations/{id}` so the event page, cards and search show the current
 * name and logo, even when an editor saves an older snapshot back. Returns an
 * `organizer` patch only when the snapshot is out of date; a missing
 * organization leaves the snapshot untouched.
 */
const _refreshedOrganizerPatch = async (
  eventData: EventSchema,
): Promise<Pick<EventSchema, "organizer">> => {
  if (eventData.organizer?.type !== "organization") return {};
  const organizationId = eventData.organizer.organization?.id;
  if (typeof organizationId !== "string" || organizationId.length === 0) {
    return {};
  }

  const organization = await admin
    .firestore()
    .doc(`organizations/${organizationId}`)
    .get();
  if (!organization.exists) return {};

  const reference = makeOrganizationReference(
    organizationId,
    organization.data() ?? {},
  );
  if (organizationReferenceMatches(eventData.organizer.organization, reference)) {
    return {};
  }
  return { organizer: { type: "organization", organization: reference } };
};

const _getChangedFields = (
  currentData: EventSchema,
  proposedData: Partial<EventSchema>
): Record<string, unknown> => {
  const runtimeGeoPointFields = new Set([
    "location",
    "bounds_center",
    "promo_region_center",
  ]);
  const proposed = _removeUndefinedValues(proposedData) as Record<
    string,
    unknown
  >;
  const changed = Object.entries(
    proposed
  ).filter(([key, proposedValue]) => {
    const currentValue = (currentData as unknown as Record<string, unknown>)[
      key
    ];
    if (
      runtimeGeoPointFields.has(key) &&
      isActualGeoPointValue(proposedValue) &&
      !isActualGeoPointValue(currentValue)
    ) {
      return true;
    }
    return !_areValuesEqual(currentValue, proposedValue);
  });
  const out = Object.fromEntries(changed) as Record<string, unknown>;

  const current = currentData as unknown as Record<string, unknown>;
  for (const field of SERVER_DERIVED_EVENT_FIELDS) {
    if (field in proposed) continue;
    if (current[field] !== undefined) {
      out[field] = FieldValue.delete();
    }
  }

  return out;
};

const _eventCardPreview = (
  eventId: string,
  eventData: EventSchema
): EventCardPreviewSchema | null => {
  if (!_timestampValue(eventData.start) || !_timestampValue(eventData.end)) {
    return null;
  }

  return _removeUndefinedValues({
    id: eventId,
    slug: eventData.slug,
    name: eventData.name,
    description: eventData.description,
    description_i18n: eventData.description_i18n,
    banner_src: eventData.banner_src,
    banner_fit: eventData.banner_fit,
    banner_accent_color: eventData.banner_accent_color,
    logo_src: eventData.logo_src,
    logo_fit: eventData.logo_fit,
    logo_background_color: eventData.logo_background_color,
    venue_string: eventData.venue_string,
    locality_string: eventData.locality_string,
    place_names: eventData.place_names,
    start: eventData.start,
    end: eventData.end,
    url: eventData.url,
    location: eventData.location,
    location_raw: eventData.location_raw,
    bounds: eventData.bounds,
    sponsor: eventData.sponsor,
    is_promoted: eventData.is_promoted ?? eventData.is_sponsored,
    is_sponsored: eventData.is_sponsored ?? eventData.is_promoted,
    external_source: eventData.external_source,
    event_categories: eventData.event_categories,
    series_ids: eventData.series_ids,
    rsvp_counts: eventData.rsvp_counts,
  }) as EventCardPreviewSchema;
};

const _spotIdsFromEvent = (eventData: EventSchema | null): string[] => [
  ...new Set(
    (eventData?.spot_ids ?? []).filter(
      (spotId): spotId is string =>
        typeof spotId === "string" && spotId.trim().length > 0
    )
  ),
];

const _upcomingEventPreviewsForSpot = async (
  db: admin.firestore.Firestore,
  spotId: string,
  now: Timestamp = Timestamp.now()
): Promise<EventCardPreviewSchema[]> => {
  const snapshot = await db
    .collection(EVENT_DISCOVERY_COLLECTION)
    .where("spot_ids", "array-contains", spotId)
    .get();

  return snapshot.docs
    .filter((doc) => isEventRuntimeDoc(doc.id))
    .map((doc) => ({ id: doc.id, data: doc.data() as EventSchema }))
    .filter(({ data }) => data.published !== false)
    .filter(({ data }) => {
      const start = _timestampValue(data.start);
      const end = _timestampValue(data.end);
      return Boolean(start && end && end.toMillis() >= now.toMillis());
    })
    .sort((left, right) => {
      const leftStart = _timestampValue(left.data.start)?.toMillis() ?? 0;
      const rightStart = _timestampValue(right.data.start)?.toMillis() ?? 0;
      return leftStart - rightStart;
    })
    .map(({ id, data }) => _eventCardPreview(id, data))
    .filter((preview): preview is EventCardPreviewSchema => Boolean(preview))
    .slice(0, MAX_SPOT_UPCOMING_EVENT_PREVIEWS);
};

const _syncSpotUpcomingEventPreviews = async (
  db: admin.firestore.Firestore,
  spotId: string
): Promise<void> => {
  const spotRef = db.collection(SPOTS_COLLECTION).doc(spotId);
  const spotSnapshot = await spotRef.get();
  if (!spotSnapshot.exists) return;

  const spotData = spotSnapshot.data() as SpotSchema | undefined;
  const previews = await _upcomingEventPreviewsForSpot(db, spotId);
  const currentValue = spotData?.upcoming_events ?? [];

  if (previews.length === 0 && spotData?.upcoming_events === undefined) {
    return;
  }
  if (previews.length > 0 && _areValuesEqual(currentValue, previews)) {
    return;
  }

  await spotRef.update({
    upcoming_events:
      previews.length > 0 ? previews : FieldValue.delete(),
  });
};

/**
 * Maintain the Typesense helper fields on every event write. The Firestore
 * → Typesense Firebase Extension then syncs the event document verbatim,
 * including these derived fields. Loop-safe: only writes back when at
 * least one derived field would change.
 */
export const updateEventFieldsOnWrite = onDocumentWritten(
  { document: "events/{eventId}" },
  async (event) => {
    if (!event.data?.after?.exists) return null;
    if (!isEventRuntimeDoc(String(event.params.eventId ?? ""))) return null;

    const afterData = event.data.after.data() as EventSchema | undefined;
    if (!afterData) return null;

    const beforeData = event.data.before.exists
      ? (event.data.before.data() as EventSchema)
      : undefined;
    const legacyPublicationChanged =
      beforeData?.published !== afterData.published &&
      beforeData?.publication_state === afterData.publication_state;
    const publicationCompatibility = legacyPublicationChanged
      ? {
          publication_state:
            afterData.published === false
              ? ("draft" as const)
              : ("published" as const),
        }
      : {};
    const normalizationInput = {
      ...afterData,
      ...publicationCompatibility,
    };
    const normalized = normalizeEventModel(normalizationInput);
    if (normalized.invalid.length > 0) {
      console.warn("Event has invalid normalized fields", {
        eventId: event.params.eventId,
        fields: normalized.invalid,
      });
    }
    const organizerPatch = await _refreshedOrganizerPatch({
      ...normalizationInput,
      ...normalized.patch,
    } as EventSchema);
    const normalizedData = {
      ...normalizationInput,
      ...normalized.patch,
      ...organizerPatch,
    } as EventSchema;
    const locationRemoved =
      beforeData?.location_raw !== undefined &&
      afterData.location_raw === undefined;
    const derived = await _addTypesenseFields(normalizedData, {
      locationRemoved,
    });
    const changed = {
      ...publicationCompatibility,
      ...normalized.patch,
      ...organizerPatch,
      ..._getChangedFields(afterData, derived),
    };
    if (Object.keys(changed).length === 0) return null;

    return event.data.after.ref.update(changed);
  }
);

/**
 * Keep each spot's small event preview list in sync with published events that
 * reference that spot. The trigger only reacts to fields used by the preview,
 * so Typesense helper-field writebacks from `updateEventFieldsOnWrite` do not
 * cause redundant spot writes.
 */
export const syncSpotUpcomingEventsOnEventWrite = onDocumentWritten(
  { document: `${EVENT_DISCOVERY_COLLECTION}/{eventId}` },
  async (event) => {
    if (!isEventRuntimeDoc(String(event.params.eventId ?? ""))) return null;

    const db = admin.firestore();
    const beforeData = event.data?.before?.exists
      ? ((event.data.before.data() as EventSchema) ?? null)
      : null;
    const afterData = event.data?.after?.exists
      ? ((event.data.after.data() as EventSchema) ?? null)
      : null;

    if (
      !_didAnyFieldChange(
        beforeData as unknown as Record<string, unknown> | null,
        afterData as unknown as Record<string, unknown> | null,
        EVENT_SPOT_PREVIEW_SOURCE_FIELDS
      )
    ) {
      return null;
    }

    const affectedSpotIds = new Set([
      ..._spotIdsFromEvent(beforeData),
      ..._spotIdsFromEvent(afterData),
    ]);

    await Promise.all(
      [...affectedSpotIds].map((spotId) =>
        _syncSpotUpcomingEventPreviews(db, spotId)
      )
    );

    return null;
  }
);

/**
 * Keep the public RSVP aggregate on the event while individual RSVP docs stay
 * in `/events/{eventId}/rsvps/{userId}` with privacy-focused rules.
 */
export const countEventRsvpsOnWrite = onDocumentWritten(
  { document: "events/{eventId}/rsvps/{userId}" },
  async (event) => {
    const eventId = String(event.params.eventId ?? "");
    if (!isEventRuntimeDoc(eventId)) return null;

    const snapshot = await admin
      .firestore()
      .collection("events")
      .doc(eventId)
      .collection("rsvps")
      .get();

    const counts: EventRSVPCountsSchema = {
      going: 0,
      interested: 0,
      notgoing: 0,
      total: 0,
    };

    for (const doc of snapshot.docs) {
      const rsvp = (doc.data() as EventRSVPSchema).rsvp;
      if (rsvp !== "going" && rsvp !== "interested" && rsvp !== "notgoing") {
        continue;
      }
      counts[rsvp] += 1;
      counts.total += 1;
    }

    return admin.firestore().collection("events").doc(eventId).update({
      rsvp_counts: counts,
    });
  }
);

/**
 * Backfill helper. Create a doc at
 * `maintenance/run-backfill-event-typesense-fields` (any contents) to
 * recompute the Typesense fields on every event in the database and refresh
 * stale organizer organization snapshots. The doc is deleted on completion so
 * a future create re-triggers the job.
 */
export const updateAllEventsWithTypesenseFields = onDocumentCreated(
  { document: RUN_BACKFILL_EVENT_TYPESENSE_DOC, timeoutSeconds: 540 },
  async (event) => {
    const events = await admin.firestore().collection("events").get();

    for (const doc of events.docs) {
      if (!isEventRuntimeDoc(doc.id)) continue;

      const storedData = doc.data() as EventSchema;
      const organizerPatch = await _refreshedOrganizerPatch(storedData);
      const eventData = { ...storedData, ...organizerPatch } as EventSchema;
      const derived = await _addTypesenseFields(eventData);
      const changed = {
        ...organizerPatch,
        ..._getChangedFields(storedData, derived),
      };

      if (Object.keys(changed).length > 0) {
        await doc.ref.update(changed);
      }
    }

    return event.data?.ref.delete();
  }
);

/**
 * Backfill helper. Create a doc at
 * `maintenance/run-backfill-spot-upcoming-events` (any contents) to refresh the
 * `upcoming_events` previews on spots referenced by runtime events. Limiting
 * the scan to linked spots avoids reading every Spot for a small event set. The
 * doc is deleted on completion so a future create re-triggers the job.
 */
export const backfillSpotUpcomingEvents = onDocumentCreated(
  { document: RUN_BACKFILL_SPOT_UPCOMING_EVENTS_DOC, timeoutSeconds: 540 },
  async (event) => {
    const db = admin.firestore();
    const events = await db.collection(EVENT_DISCOVERY_COLLECTION).get();
    const linkedSpotIds = new Set<string>();

    for (const eventDoc of events.docs) {
      if (!isEventRuntimeDoc(eventDoc.id)) continue;
      for (const spotId of _spotIdsFromEvent(eventDoc.data() as EventSchema)) {
        linkedSpotIds.add(spotId);
      }
    }

    for (const spotId of linkedSpotIds) {
      if (!isSpotRuntimeDoc(spotId)) continue;
      await _syncSpotUpcomingEventPreviews(db, spotId);
    }

    return event.data?.ref.delete();
  }
);
