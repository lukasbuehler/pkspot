import { normalizeRecentActivityMin30d, type RecentActivityMin30d } from "../schemas/CheckInActivitySchema";
import type { EntityPlaceNames } from "../../scripts/EntityPlaceNames";
import type { PlaceLabelNames } from "../../scripts/LocalizedPlaceLabels";
import { LocaleMap, MediaType, LocaleCode } from "./Interfaces";
import { AmenitiesMap } from "../schemas/Amenities";
import { makeAmenitiesArray, makeSmartAmenitiesArray } from "./Amenities";
import { MapHelpers } from "../../scripts/MapHelpers";
import { GeoPoint } from "firebase/firestore";
import { SpotAddressSchema, SpotId, SpotSchema } from "../schemas/SpotSchema";
import {
  SpotTypes,
  SpotAccess,
  parseSpotAccess,
  parseSpotType,
} from "../schemas/SpotTypeAndAccess";
import { computed, Signal, signal, WritableSignal } from "@angular/core";
import { SpotReviewSchema } from "../schemas/SpotReviewSchema";
import {
  getBestLocale,
  makeLocaleMapFromObject,
} from "../../scripts/LanguageHelpers";
import { SpotPreviewData } from "../schemas/SpotPreviewData";
import {
  StorageMedia,
  StorageImage,
  ExternalImage,
  Media,
  StorageVideo,
  ExternalVideo,
  AnyMedia,
} from "./Media";
import { parseSpotSourcePosts, type SpotSourcePost } from "../schemas/SpotSourcePost";
import {
  makeAnyMediaFromMediaSchema,
  parseFirestoreGeoPoint,
} from "../../scripts/Helpers";
import {
  localizedSpotAddress,
  getDisplayCountryName,
  getDisplayFormattedAddress,
  getDisplayLocalityString,
} from "../../scripts/AddressHelpers";
import { MapsApiService } from "../../app/services/maps-api.service";
import { SpotChallengePreview } from "./SpotChallenge";
import {
  ChallengeLabel,
  ChallengeParticipantType,
} from "../schemas/SpotChallengeLabels";
import { Event as PkEvent } from "./Event";
import { EventId, EventSchema } from "../schemas/EventSchema";
import { websiteUrl } from "../utils/website-url";

/**
 * A spot is a location of interest to the Parkour and Freerunning community.
 * It has information like a name, location, description, media, and more metadata.
 * A LocalSpot is like a Spot, but only exists locally on the client and not
 * in the Firestore database, hence it does not have an id.
 */
export class LocalSpot {
  readonly creationSubmissionId: string;
  names: WritableSignal<LocaleMap>;
  readonly name: Signal<string>;

  location: WritableSignal<google.maps.LatLngLiteral>;
  locationString: Signal<string>;

  tileCoordinates: SpotSchema["tile_coordinates"];
  descriptions: WritableSignal<LocaleMap | undefined>;
  description: Signal<string>;
  descriptionLocale: WritableSignal<LocaleCode>;
  numDescriptions: Signal<number>;

  // Media stuff
  userMedia: WritableSignal<AnyMedia[]>;
  private _streetview: WritableSignal<ExternalImage | undefined>; // signal that is computed from location
  readonly media: Signal<AnyMedia[]>;
  readonly hasMedia: Signal<boolean>;
  readonly previewImageSrc: Signal<string>;
  upcomingEvents: WritableSignal<PkEvent[]>;

  isEligableForHighlights: Signal<boolean> = computed(() => {
    return this.userMedia().length > 0 && this.hasRating();
  });
  isIconic: boolean = false;
  isReported: boolean = false;
  reportReason: SpotSchema["report_reason"];
  publicNotice: SpotSchema["public_notice"];
  reportCount: number = 0;
  stewardship: SpotSchema["stewardship"];
  management: SpotSchema["management"];
  /** @deprecated Use stewardship or management. */
  verification: SpotSchema["verification"];
  recent_activity_min_30d: RecentActivityMin30d | null = null;
  rating: number = 0; // from 0-5, where 0 means no rating. Default is 0, 1-5 set by cloud function.
  numReviews: number; // integer

  /**
   * Returns true if the spot has a rating (rating > 0).
   * Treats 0 as no rating (null/undefined equivalent).
   */
  hasRating(): boolean {
    return this.rating > 0;
  }
  ratingHistogram: WritableSignal<{
    "1": number;
    "2": number;
    "3": number;
    "4": number;
    "5": number;
  }>;
  normalizedRatingHistogram: Signal<{
    "1": number;
    "2": number;
    "3": number;
    "4": number;
    "5": number;
  }>;
  readonly highlightedReviews?: SpotReviewSchema[];

  // 0-3 challenges
  topChallenges = signal<SpotChallengePreview[]>([]);
  numChallenges = signal<number>(0); // integer

  address: WritableSignal<SpotAddressSchema | null>;
  readonly placeNames = signal<EntityPlaceNames | undefined>(undefined);
  /** Names the server copied onto the Spot; usable before `placeNames` loads. */
  readonly storedPlaceNames = signal<PlaceLabelNames | undefined>(undefined);
  readonly localizedAddress = computed(() => {
    const stored = this.storedPlaceNames();
    return localizedSpotAddress(
      this.address(),
      this.placeNames() ?? (stored ? { names: stored.locality, region: stored.region ? { names: stored.region } : undefined } : undefined),
      this.locale,
    );
  });
  formattedAddress: Signal<string>;
  localityString: Signal<string>;

  hideStreetview: boolean;

  googlePlaceId: WritableSignal<string | undefined>;
  private readonly _storedWebsite: WritableSignal<string | undefined>;
  /** The Spot's own website as a link that is safe to open. */
  readonly websiteUrl: Signal<string | null>;

  type: WritableSignal<SpotTypes>;
  access: WritableSignal<SpotAccess>;

  source = signal<string | undefined>(undefined);
  private _publicImportProvenance: WritableSignal<
    SpotSchema["public_import_provenance"]
  >;
  readonly publicImportProvenance: Signal<
    SpotSchema["public_import_provenance"]
  >;
  private _sourcePostsRaw: WritableSignal<SpotSchema["source_posts"]>;
  /** Validated display entries; see parseSpotSourcePosts. */
  readonly sourcePosts: Signal<SpotSourcePost[]>;

  amenities: WritableSignal<AmenitiesMap>;
  amenitiesArray: Signal<{ name?: string; icon?: string }[]>;
  smartAmenitiesArray: Signal<
    {
      name?: string;
      icon?: string;
      priority?: "high" | "medium" | "low";
      isNegative?: boolean;
    }[]
  >;
  importantAmenitiesArray = computed(() => {
    return this.smartAmenitiesArray().filter(
      (amenity) => amenity.priority === "high"
    );
  });

  paths: WritableSignal<google.maps.LatLngLiteral[][] | undefined>;

  constructor(
    data: SpotSchema,
    readonly locale: LocaleCode,
    creationSubmissionId?: string,
  ) {
    this.creationSubmissionId =
      creationSubmissionId ?? LocalSpot._newCreationSubmissionId();
    this.names = signal(makeLocaleMapFromObject(data.name || {}));
    this.name = computed(() => {
      const namesMap = this.names();
      const nameLocale = getBestLocale(Object.keys(namesMap), this.locale);
      return namesMap[nameLocale]?.text ?? $localize`Unnamed Spot`;
    });

    if (
      data.location_raw &&
      typeof data.location_raw.lat === "number" &&
      typeof data.location_raw.lng === "number"
    ) {
      this.location = signal({
        lat: data.location_raw.lat,
        lng: data.location_raw.lng,
      });
    } else if (
      data.location &&
      typeof data.location.latitude === "number" &&
      typeof data.location.longitude === "number"
    ) {
      this.location = signal({
        lat: data.location.latitude,
        lng: data.location.longitude,
      });
    } else {
      // Fallback or error if no location? For now defaulting to 0,0 or throwing might be too aggressive if valid data is missing.
      console.warn(
        "Spot initialized without valid location or location_raw",
        data
      );
      this.location = signal({ lat: 0, lng: 0 });
    }
    this.tileCoordinates = data.tile_coordinates;
    this.upcomingEvents = signal(
      LocalSpot.makeUpcomingEvents(data.upcoming_events, this.locale)
    );

    this.locationString = computed(() => {
      return MapHelpers.getHumanReadableCoordinates(this.location());
    });

    this.source = signal<string | undefined>(data.source ?? undefined);
    this._publicImportProvenance = signal(data.public_import_provenance);
    this.publicImportProvenance = this._publicImportProvenance.asReadonly();
    this._sourcePostsRaw = signal(data.source_posts);
    this.sourcePosts = computed(() =>
      parseSpotSourcePosts(this._sourcePostsRaw())
    );

    this.descriptions = signal(
      data.description ? makeLocaleMapFromObject(data.description) : undefined
    );
    const descriptionLocales: LocaleCode[] = Object.keys(
      this.descriptions() ?? {}
    ) as LocaleCode[];

    const descLocale =
      descriptionLocales.length > 0
        ? getBestLocale(descriptionLocales, this.locale)
        : this.locale;
    this.descriptionLocale = signal<LocaleCode>(descLocale);

    this.description = computed(() => {
      const descLocale = this.descriptionLocale();
      const descriptionsObj = this.descriptions();
      if (descriptionsObj && Object.keys(descriptionsObj).length > 0) {
        if (typeof descriptionsObj[descLocale] === "string") {
          return descriptionsObj[descLocale];
        } else {
          return descriptionsObj[descLocale]?.text || "";
        }
      }
      return "";
    });
    this.numDescriptions = computed(() => {
      return Object.keys(this.descriptions() ?? {}).length;
    });

    const userMediaArr: AnyMedia[] | undefined = data.media
      ? data.media.map((mediaSchema) =>
          makeAnyMediaFromMediaSchema(mediaSchema)
        )
      : undefined;

    this.userMedia = signal(userMediaArr ?? []);

    // initilize media signal with streetview
    this.hideStreetview = data.hide_streetview ?? false;
    this._streetview = signal<ExternalImage | undefined>(undefined);

    this.media = computed(() => {
      const userMedia = this.userMedia().filter((m) => !m.isReported);
      const streetview = this._streetview();

      if (streetview) {
        return [...userMedia, streetview];
      }
      return userMedia;
    });

    this.hasMedia = computed(() => {
      const media = this.media();
      return media.length > 0;
    });

    // Note: Streetview loading is now instance-method only and requires
    // dependency injection.
    // if (!data.hide_streetview && !this.hasMedia()) {
    //   MapsApiService.loadStreetviewForLocation(this.location()).then(
    //     (streetview) => {
    //       this._streetview.set(streetview);
    //     }
    //   );
    // }

    this.previewImageSrc = computed(() => {
      if (!this.hasMedia()) return "";

      const imageMedia = this.media().filter(
        (media) => media.type === MediaType.Image
      );

      if (imageMedia.length > 0) {
        if (imageMedia[0] instanceof StorageMedia) {
          return imageMedia[0].getPreviewImageSrc();
        } else {
          if (imageMedia[0] instanceof ExternalImage) {
            return imageMedia[0].src;
          }
        }
      }
      return "";
    });

    const legacyReportState = data as SpotSchema & {
      isReported?: boolean;
      reportReason?: SpotSchema["report_reason"];
    };
    this.isIconic = data.is_iconic ?? false;
    this.isReported =
      data.is_reported === true || legacyReportState.isReported === true;
    this.reportReason = data.report_reason ?? legacyReportState.reportReason;
    this.publicNotice = data.public_notice;
    this.reportCount = data.report_count ?? 0;
    this.stewardship = data.stewardship;
    this.management = data.management;
    this.verification = data.verification;
    this.recent_activity_min_30d = normalizeRecentActivityMin30d(data.recent_activity_min_30d);
    this.storedPlaceNames.set(data.place_names);
    this.rating = data.rating ?? 0;
    this.numReviews = data.num_reviews ?? 0;
    this.ratingHistogram = signal(
      data.rating_histogram ?? {
        1: 0,
        2: 0,
        3: 0,
        4: 0,
        5: 0,
      }
    );

    this.normalizedRatingHistogram = computed(() => {
      const hist = this.ratingHistogram();
      // get the maximum number of reviews for a single rating
      let maxNumReviews = 0;
      for (const key of Object.keys(hist) as unknown as (keyof typeof hist)[]) {
        if (hist[key] > maxNumReviews) {
          maxNumReviews = hist[key];
        }
      }

      if (maxNumReviews === 0) {
        return hist;
      }

      // divide every histogram value by the max
      let normalizedHistogram = {
        1: hist[1] / maxNumReviews,
        2: hist[2] / maxNumReviews,
        3: hist[3] / maxNumReviews,
        4: hist[4] / maxNumReviews,
        5: hist[5] / maxNumReviews,
      };

      return normalizedHistogram;
    });

    this.highlightedReviews = data.highlighted_reviews;

    this.topChallenges = signal(
      data.top_challenges?.map((data) => {
        const bestLocaleForChallenge = getBestLocale(
          Object.keys(data.name),
          this.locale
        );
        const name = data.name[bestLocaleForChallenge]!.text;
        const media: AnyMedia = makeAnyMediaFromMediaSchema(data.media);
        const newData: SpotChallengePreview = {
          name: signal(name),
          id: data.id,
          media: signal(media),
        };
        if (data.location) {
          const parsedLocation = parseFirestoreGeoPoint(data.location);
          if (parsedLocation) {
            newData.location = {
              lat: parsedLocation.latitude,
              lng: parsedLocation.longitude,
            };
          } else {
            newData.location = this.location();
          }
        } else {
          newData.location = this.location();
        }
        if (data.label as ChallengeLabel)
          newData.label = data.label as ChallengeLabel;
        if (data.participant_type as ChallengeParticipantType)
          newData.participantType =
            data.participant_type as ChallengeParticipantType;

        return newData;
      }) ?? []
    );
    this.numChallenges = signal(data.num_challenges ?? 0);

    this.address = signal(data.address ?? null);
    this.formattedAddress = computed(
      () => getDisplayFormattedAddress(this.localizedAddress()) ?? ""
    );
    this.localityString = computed(() => getDisplayLocalityString(this.localizedAddress()));

    // set google place id
    if (data.external_references?.google_maps_place_id) {
      this.googlePlaceId = signal(
        data.external_references.google_maps_place_id
      );
    } else {
      this.googlePlaceId = signal(undefined);
    }
    this._storedWebsite = signal(data.external_references?.website_url);
    this.websiteUrl = computed(() => websiteUrl(this._storedWebsite()));

    // Coerce raw strings from DB to known enums with fallback to Other
    this.type = signal(parseSpotType(data.type ?? null));
    this.access = signal(parseSpotAccess(data.access ?? null));

    // Set the default amenities if they don't exist
    if (!data.amenities) data.amenities = {};
    // With nullable booleans, we don't force defaults - let them remain null/undefined for unknown state
    this.amenities = signal(data.amenities);
    this.amenitiesArray = computed(() => {
      const amenities = this.amenities();
      return makeAmenitiesArray(amenities, this.access());
    });

    // Add smart amenities array that considers context and conflicts
    this.smartAmenitiesArray = computed(() => {
      const amenities = this.amenities();
      return makeSmartAmenitiesArray(amenities, this.type(), this.access());
    });

    // Use bounds_raw as fallback for mobile (Capacitor can't deserialize GeoPoints)
    const boundsData = data.bounds ?? data.bounds_raw ?? [];
    this.paths = signal(this._makePathsFromBounds(boundsData));
  }

  /**
   * Apply new server data to this LocalSpot by updating signals in place.
   * This allows live updates (snapshots) without replacing object references.
   */
  public applyFromSchema(data: SpotSchema): void {
    // Names and descriptions
    this.names.set(makeLocaleMapFromObject(data.name));
    this.upcomingEvents.set(
      LocalSpot.makeUpcomingEvents(data.upcoming_events, this.locale)
    );

    let newLocation: { lat: number; lng: number };
    if (
      data.location_raw &&
      typeof data.location_raw.lat === "number" &&
      typeof data.location_raw.lng === "number"
    ) {
      newLocation = {
        lat: data.location_raw.lat,
        lng: data.location_raw.lng,
      };
    } else if (
      data.location &&
      typeof data.location.latitude === "number" &&
      typeof data.location.longitude === "number"
    ) {
      newLocation = {
        lat: data.location.latitude,
        lng: data.location.longitude,
      };
    } else {
      console.warn("Spot applyFromSchema invalid location update", data);
      newLocation = this.location(); // Keep old location if invalid
    }

    this.location.set(newLocation);
    this.tileCoordinates =
      data.tile_coordinates ?? MapHelpers.getTileCoordinates(newLocation);

    const descMap = data.description
      ? makeLocaleMapFromObject(data.description)
      : undefined;
    this.descriptions.set(descMap);

    // Keep current description locale if still present; otherwise fallback
    const descriptionLocales: LocaleCode[] = Object.keys(descMap ?? {}) as any;
    if (
      descriptionLocales.length > 0 &&
      !descriptionLocales.includes(this.descriptionLocale())
    ) {
      const descLocale = getBestLocale(descriptionLocales, this.locale);
      this.descriptionLocale.set(descLocale);
    }

    // Media
    const userMediaArr: AnyMedia[] | undefined = data.media
      ? data.media.map((m) => makeAnyMediaFromMediaSchema(m))
      : undefined;
    this.userMedia.set(userMediaArr ?? []);

    // Settings and computed fields
    this.hideStreetview = data.hide_streetview ?? false;
    this.source.set(data.source ?? undefined);
    this._publicImportProvenance.set(data.public_import_provenance);
    this._sourcePostsRaw.set(data.source_posts);
    // Do not mutate _streetview here; it is derived separately

    const legacyReportState = data as SpotSchema & {
      isReported?: boolean;
      reportReason?: SpotSchema["report_reason"];
    };
    this.isIconic = data.is_iconic ?? false;
    this.isReported =
      data.is_reported === true || legacyReportState.isReported === true;
    this.reportReason = data.report_reason ?? legacyReportState.reportReason;
    this.publicNotice = data.public_notice;
    this.reportCount = data.report_count ?? 0;
    this.stewardship = data.stewardship;
    this.management = data.management;
    this.verification = data.verification;
    this.recent_activity_min_30d = normalizeRecentActivityMin30d(data.recent_activity_min_30d);
    this.storedPlaceNames.set(data.place_names);
    this.rating = data.rating ?? 0;
    this.numReviews = data.num_reviews ?? 0;
    this.ratingHistogram.set(
      data.rating_histogram ?? { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }
    );

    // Highlighted reviews and top challenges
    (this as any).highlightedReviews = data.highlighted_reviews;
    this.topChallenges.set(
      data.top_challenges?.map((d) => {
        const best = getBestLocale(Object.keys(d.name), this.locale);
        const name = d.name[best]!.text;
        const media: AnyMedia = makeAnyMediaFromMediaSchema(d.media);
        const newData: SpotChallengePreview = {
          name: signal(name),
          id: d.id,
          media: signal(media),
        };
        if (d.location) {
          const parsedLocation = parseFirestoreGeoPoint(d.location);
          if (parsedLocation) {
            newData.location = {
              lat: parsedLocation.latitude,
              lng: parsedLocation.longitude,
            };
          } else {
            newData.location = newLocation;
          }
        } else {
          newData.location = newLocation;
        }
        if (d.label as ChallengeLabel)
          newData.label = d.label as ChallengeLabel;
        if (d.participant_type as ChallengeParticipantType)
          newData.participantType =
            d.participant_type as ChallengeParticipantType;
        return newData;
      }) ?? []
    );
    this.numChallenges.set(data.num_challenges ?? 0);

    this.address.set(data.address ?? null);

    // External references
    if (data.external_references?.google_maps_place_id) {
      this.googlePlaceId.set(data.external_references.google_maps_place_id);
    } else {
      this.googlePlaceId.set(undefined);
    }
    this._storedWebsite.set(data.external_references?.website_url);

    // Type & access (with robust parsing)
    this.type.set(parseSpotType(data.type ?? null));
    this.access.set(parseSpotAccess(data.access ?? null));

    // Amenities
    if (!data.amenities) data.amenities = {};
    this.amenities.set(data.amenities);

    // Bounds - use bounds_raw as fallback for mobile
    const boundsData = data.bounds ?? data.bounds_raw ?? [];
    this.paths.set(this._makePathsFromBounds(boundsData));
  }

  /**
   * Returns the spot's data in the format of the SpotSchema interface.
   * @returns SpotSchema
   */
  public data(): SpotSchema {
    const location = this.location();
    // getData() keeps the credit fields (attribution, source page, credit
    // line). Dropping them here made every photo edit erase the credits.
    const mediaSchema: SpotSchema["media"] = this.userMedia().map((mediaObj) =>
      mediaObj.getData()
    );

    const data: SpotSchema = {
      name: this.names(),
      location: new GeoPoint(location.lat, location.lng),
      location_raw: { lat: location.lat, lng: location.lng },
      tile_coordinates: MapHelpers.getTileCoordinates(location),
      description: this.descriptions(),
      media: mediaSchema,
      is_iconic: this.isIconic,
      is_reported: this.isReported || undefined,
      report_reason: this.reportReason,
      report_count: this.reportCount || undefined,
      stewardship: this.stewardship,
      management: this.management,
      verification: this.verification,
      recent_activity_min_30d: this.recent_activity_min_30d,
      rating: this.rating || undefined, // 0 will be removed (0 means no rating)
      num_reviews: this.numReviews,
      rating_histogram: this.ratingHistogram(),
      highlighted_reviews: this.highlightedReviews,
      address: this.address() ?? null,
      type: this.type(),
      access: this.access(),
      amenities: this.amenities(),
      external_references: this._externalReferences(),
      bounds: this._makeBoundsFromPaths(this.paths() ?? []),
      hide_streetview: this.hideStreetview,
      public_import_provenance: this.publicImportProvenance(),
      source_posts: this._sourcePostsRaw(),
    };

    // delete all the fields from the object that are undefined
    for (const key of Object.keys(data) as (keyof SpotSchema)[]) {
      if (data[key] === undefined) {
        delete data[key];
      }
    }

    return data;
  }

  private _externalReferences(): SpotSchema["external_references"] {
    const placeId = this.googlePlaceId();
    const website = this._storedWebsite();
    if (!placeId && !website) return undefined;
    return {
      ...(placeId ? { google_maps_place_id: placeId } : {}),
      ...(website ? { website_url: website } : {}),
    };
  }

  public setName(newName: string | undefined, locale: LocaleCode) {
    if (!newName) {
      return;
    }

    this.names.update((names) => {
      names[locale] = {
        text: newName,
        provider: "user",
        timestamp: new Date(),
      };
      return names;
    });
  }

  public setDescription(newDescription: string, locale: LocaleCode) {
    let descriptions = this.descriptions() ?? {};
    if (!descriptions) {
      descriptions = {};
    }
    descriptions[locale] = {
      text: newDescription,
      provider: "user",
      timestamp: new Date(),
    };

    this.descriptions.set(descriptions);
  }

  readonly hasBounds = computed(() => {
    const paths = this.paths();
    return !!(paths && paths.length > 0 && paths[0].length > 0);
  });

  public getMediaByIndex(index: number): Media {
    return this.media()[index];
  }

  public addMedia(
    src: string,
    type: MediaType,
    uid: string,
    isFromStorage: boolean,
    isProcessing: boolean = false
  ) {
    let media: AnyMedia | undefined;
    if (isFromStorage) {
      if (type === MediaType.Image) {
        media = new StorageImage(src, uid, undefined, "user", isProcessing);
      } else if (type === MediaType.Video) {
        media = new StorageVideo(src, uid, undefined, "user");
      } else {
        console.error("Unknown media type for storage media: ", type);
        return;
      }
    } else {
      if (type === MediaType.Image) {
        media = new ExternalImage(src, uid, undefined, "user");
      } else if (type === MediaType.Video) {
        media = new ExternalVideo(src, uid, undefined, "user");
      } else {
        console.error("Unknown media type for external media: ", type);
        return;
      }
    }

    this.userMedia.update((userMedia) => {
      return [...userMedia, media];
    });
  }

  /**
   * Attempts to load a Street View image for this spot using the provided
   * MapsApiService. If a streetview image is found it will be appended to
   * the spot's media via the internal `_streetview` signal.
   */
  public async loadStreetview(mapsApiService: MapsApiService): Promise<void> {
    if (!mapsApiService.isStreetViewDetailEnabled()) return;

    if (this.hideStreetview) return;

    // If the spot already has user media or a streetview, skip loading
    if (this.hasMedia()) return;

    try {
      const spotId = this instanceof Spot ? this.id : undefined;
      const sv = await mapsApiService.loadStreetviewForLocation(
        this.location(),
        spotId
      );
      if (sv) {
        this._streetview.set(sv);
      }
    } catch (err) {
      console.warn("Failed to load streetview for spot", err);
    }
  }

  public removeStreetView() {
    this._streetview.set(undefined);
  }

  public clone(): LocalSpot {
    const dataCopy: SpotSchema = JSON.parse(JSON.stringify(this.data()));
    return new LocalSpot(dataCopy, this.locale, this.creationSubmissionId);
  }

  private static _newCreationSubmissionId(): string {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}_${Math.random().toString(36).slice(2)}`;
  }

  private static makeUpcomingEvents(
    previews: SpotSchema["upcoming_events"] | undefined,
    locale: LocaleCode
  ): PkEvent[] {
    return (previews ?? [])
      .map((preview) => {
        const locationRaw = preview.location_raw ?? { lat: 0, lng: 0 };
        const eventData = {
          ...preview,
          venue_string: preview.venue_string ?? "",
          locality_string: preview.locality_string ?? "",
          location:
            preview.location ?? new GeoPoint(locationRaw.lat, locationRaw.lng),
          location_raw: locationRaw,
        } as EventSchema;
        return new PkEvent(preview.id as EventId, eventData, locale);
      })
      .filter((event) => !event.isPast());
  }

  private _makePathsFromBounds(
    bounds: GeoPoint[] | { lat: number; lng: number }[]
  ): Array<Array<google.maps.LatLngLiteral>> | undefined {
    if (!bounds || bounds.length === 0) {
      return undefined;
    }

    const paths = [
      bounds
        .map((point) => {
          // Handle multiple formats:
          // 1. GeoPoint with latitude/longitude
          // 2. GeoPoint with _latitude/_longitude (internal)
          // 3. Raw {lat, lng} object (from bounds_raw for mobile)
          let lat: number | undefined;
          let lng: number | undefined;

          if ("lat" in point && "lng" in point) {
            // Raw {lat, lng} format (from bounds_raw)
            lat = (point as any).lat;
            lng = (point as any).lng;
          } else {
            // GeoPoint format (latitude/longitude or _latitude/_longitude)
            lat = (point as any).latitude ?? (point as any)._latitude;
            lng = (point as any).longitude ?? (point as any)._longitude;
          }

          if (typeof lat !== "number" || typeof lng !== "number") {
            return null;
          }

          return {
            lat,
            lng,
          };
        })
        .filter((p): p is { lat: number; lng: number } => p !== null),
    ];
    return paths;
  }

  private _makeBoundsFromPaths(
    paths: Array<Array<google.maps.LatLngLiteral>>
  ): GeoPoint[] | undefined {
    if (!paths || paths.length === 0) return undefined;

    return paths[0].map((point) => {
      return new GeoPoint(point.lat, point.lng);
    });
  }
}

/**
 * A Spot is a LocalSpot with an id, since it is stored in the Firestore database.
 */
export class Spot extends LocalSpot {
  readonly id: SpotId;
  slug: string | null = null;

  constructor(_id: SpotId, _data: SpotSchema, locale: LocaleCode) {
    super(_data, locale);
    this.id = _id;

    if (_data.slug) {
      this.slug = _data.slug;
    }
  }

  /**
   * Apply new server data and update slug too.
   */
  public override applyFromSchema(data: SpotSchema): void {
    super.applyFromSchema(data);
    this.slug = data.slug ?? null;
  }

  public override clone(): Spot {
    const dataCopy = JSON.parse(JSON.stringify(this.data()));
    dataCopy.public_notice = this.publicNotice
      ? JSON.parse(JSON.stringify(this.publicNotice))
      : undefined;
    return new Spot(this.id, dataCopy, this.locale);
  }

  makePreviewData(): SpotPreviewData {
    return {
      name: this.name(),
      id: this.id,
      slug: this.slug ?? undefined,
      location: new GeoPoint(this.location().lat, this.location().lng),
      // Needed because Geopoints are funky on Capacitor
      location_raw: this.location(),
      type: this.type(),
      access: this.access(),
      locality: this.localityString(),
      countryCode: this.address()?.country?.code,
      countryName: getDisplayCountryName(this.address()),
      imageSrc: this.previewImageSrc(),
      isIconic: this.isIconic,
      isReported: this.isReported,
      reportReason: this.reportReason,
      hideStreetview: this.hideStreetview,
      recent_activity_min_30d: this.recent_activity_min_30d,
      rating: this.rating || undefined,
      amenities: this.amenities(),
      bounds: this.data().bounds,
    };
  }

  public override data(): SpotSchema {
    const data = super.data();

    if (this.slug) {
      data.slug = this.slug;
    }

    return data;
  }
}

/**
 * Converts the a local spot (without an id) to a spot with an id.
 * @param _id the id of the spot in the database
 * @returns A spot object
 */
export function convertLocalSpotToSpot(
  localSpot: LocalSpot,
  _id: SpotId
): Spot {
  return new Spot(_id, localSpot.data(), localSpot.locale);
}
