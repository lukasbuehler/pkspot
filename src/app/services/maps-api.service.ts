import { Capacitor, registerPlugin } from "@capacitor/core";
import { readStreetViewPanorama, streetViewCamera, StreetViewPanorama } from "../../scripts/StreetViewHelpers";
import {
  Injectable,
  signal,
  Signal,
  WritableSignal,
  inject,
} from "@angular/core";
import { HttpClient } from "@angular/common/http";
import { environment } from "../../environments/environment.default";
import { CURRENT_TERMS_VERSION } from "./consent-version";
import {
  Observable,
  BehaviorSubject,
  catchError,
  map,
  of,
  take,
  firstValueFrom,
  filter,
  timeout,
} from "rxjs";
import { ExternalImage } from "../../db/models/Media";
import { ConsentAwareService } from "./consent-aware.service";
import {
  isFiniteLatLngLiteral,
  reportInvalidMapCoordinate,
} from "../shared/map-coordinate-utils";
import { FirebaseAppCheckService } from "./firebase/app-check.service";
import { AppSettingsService, type MapsAppPreference } from "./app-settings.service";

const MapsLauncher = registerPlugin<{
  open(options: { lat: number; lng: number; directions: boolean }): Promise<void>;
}>("MapsLauncher");

interface LocationAndZoom {
  location: google.maps.LatLngLiteral;
  zoom: number;
}

type AutocompleteRequestWithOrigin = google.maps.places.AutocompleteRequest & {
  origin?: google.maps.LatLngLiteral;
};

type AutocompletePredictionWithPlacePrediction =
  google.maps.places.AutocompletePrediction & {
    getPlacePrediction: () => google.maps.places.PlacePrediction;
  };

type StreetViewMetadataStatus = "OK" | "ZERO_RESULTS" | "UNKNOWN";

import { AnalyticsService } from "./analytics.service";

export type GooglePlaceFieldSet = "location" | "card";

const GOOGLE_PLACE_FIELDS: Record<GooglePlaceFieldSet, readonly string[]> = {
  // These fields stay within Place Details Essentials.
  location: ["location", "types", "viewport"],
  // The Spot card's Google place preview stays within Place Details Pro:
  // displayName, businessStatus and googleMapsURI are Pro, the rest cheaper.
  // Never add rating, userRatingCount, regularOpeningHours or websiteURI:
  // any one of them bills every card view as Enterprise. The card links to
  // Google Maps, which shows hours, reviews and the website for free.
  card: [
    "displayName",
    "location",
    "photos",
    "businessStatus",
    "googleMapsURI",
    "types",
    "viewport",
  ],
};

// Google ends an autocomplete session a few minutes after it starts; start a
// new one before that so a late pick is not billed as an expired session.
const AUTOCOMPLETE_SESSION_MAX_MS = 3 * 60 * 1000;

export function getGooglePlaceFields(
  fieldSet: GooglePlaceFieldSet,
): readonly string[] {
  return GOOGLE_PLACE_FIELDS[fieldSet];
}

const EARLY_MAPS_SCRIPT_ID = "pkspot-early-maps-api";

/**
 * The host of the styled raster tiles. The map asks for its first tiles only
 * once the app has started and Google has answered a viewport request, and a
 * new connection then costs three more round trips before the first byte.
 */
const MAP_TILE_ORIGIN = "https://mapsresources-pa.googleapis.com";

function getGoogleMapsApiUrl(): string {
  const mapIdParam = environment.mapId ? `&map_ids=${environment.mapId}` : "";
  return (
    `https://maps.googleapis.com/maps/api/js?key=${environment.keys.firebaseConfig.apiKey}` +
    // Place search is loaded on demand so it cannot delay the first map.
    `&libraries=marker&v=weekly${mapIdParam}&loading=async&callback=mapsCallback`
  );
}

/**
 * Source of an inline script that starts the Maps download while the HTML is
 * parsed, so the map does not also wait for the app bundle to request it. Only
 * the browser knows whether this visitor has consented, so the check lives in
 * the script. reCAPTCHA stays out: it is three times larger, slowed hydration
 * more than it sped up tiles, and returning visitors reuse a stored token.
 *
 * It also opens the connection to the tile host, behind the same consent
 * check, so the first tiles do not wait for it. Frames never preload: they
 * ask first (embed-consent.ts).
 */
export function getEarlyMapStartScript(): string {
  return (
    `try{if(window.self===window.top&&localStorage.getItem("acceptedVersion")===${JSON.stringify(CURRENT_TERMS_VERSION)}){` +
    `window.mapsCallback=function(){window.pkspotMapsReady=true};` +
    `var s=document.createElement("script");s.id=${JSON.stringify(EARLY_MAPS_SCRIPT_ID)};` +
    `s.src=${JSON.stringify(getGoogleMapsApiUrl())};s.async=true;s.onerror=function(){s.remove()};` +
    `document.head.appendChild(s);` +
    `var l=document.createElement("link");l.rel="preconnect";l.href=${JSON.stringify(MAP_TILE_ORIGIN)};` +
    `document.head.appendChild(l)}}catch(e){}`
  );
}

export function attachGoogleMapsAppCheck(
  settings: Pick<google.maps.Settings, "fetchAppCheckToken">,
  getToken: () => Promise<string>,
): void {
  settings.fetchAppCheckToken = async () => ({
    token: await getToken(),
  });
}

@Injectable({
  providedIn: "root",
})
export class MapsApiService extends ConsentAwareService {
  private _analytics = inject(AnalyticsService);
  private _appSettings = inject(AppSettingsService);
  private _appCheck = inject(FirebaseAppCheckService);
  private _resolveFirstTiles!: () => void;
  /** Settles when a map has drawn its first tiles. */
  readonly firstTilesLoaded = new Promise<void>((resolve) => {
    this._resolveFirstTiles = resolve;
  });
  private _isApiLoaded: WritableSignal<boolean> = signal(false);
  public isApiLoaded: Signal<boolean> = this._isApiLoaded;

  private _isLoading$: BehaviorSubject<boolean> = new BehaviorSubject<boolean>(
    false,
  );
  public isLoading$: Observable<boolean> = this._isLoading$;

  private _loadingProgress$: BehaviorSubject<number> =
    new BehaviorSubject<number>(0);
  public loadingProgress$: Observable<number> = this._loadingProgress$;

  /**
   * Cache for street view URLs.
   * Maps spotId -> street view URL or null (if error/not available).
   * Keep this in-memory only to avoid persistent Street View content caching.
   */
  private streetViewCache = new Map<string, string | null>();
  /**
   * Session cache for Street View metadata availability.
   * Maps spot/location cache key -> whether a panorama is available.
   */
  private streetViewMetadataCache = new Map<string, boolean>();
  // Session-only metadata: use the same panorama for distance, bearing and image.
  private streetViewPanoramas = new Map<string, StreetViewPanorama>();
  /**
   * Dedupes concurrent metadata checks for the same location.
   */
  private streetViewMetadataInFlight = new Map<string, Promise<boolean>>();
  private readonly localityNames = new Map<string, Promise<string | null>>();

  // Autocomplete session: requests that share a token and end in a Place
  // Details request for one of their predictions are billed as one session,
  // not per keystroke. The token rotates after that request, or after a
  // pause, because Google ends a session after a few minutes.
  private _autocompleteSessionToken: google.maps.places.AutocompleteSessionToken | null = null;
  private _autocompleteSessionStartedAt = 0;
  private readonly _autocompleteSessionPredictions = new Map<
    string,
    google.maps.places.PlacePrediction
  >();

  /** City/town label only, never a street address. Cache for this app session. */
  getLocalityName(location: google.maps.LatLngLiteral): Promise<string | null> {
    if (!this.hasConsent() || !isFiniteLatLngLiteral(location)) return Promise.resolve(null);
    const key = `${location.lat},${location.lng}`;
    const cached = this.localityNames.get(key);
    if (cached) return cached;
    const lookup = (async () => {
      try {
        this.loadGoogleMapsApi();
        if (!this.isApiLoaded()) {
          await firstValueFrom(this.isLoading$.pipe(filter(loading => !loading), take(1), timeout(10_000)));
        }
        if (!this.isApiLoaded()) return null;
        const { Geocoder } = await google.maps.importLibrary("geocoding") as google.maps.GeocodingLibrary;
        const { results } = await new Geocoder().geocode({ location });
        const components = results.flatMap(result => result.address_components);
        for (const type of ["locality", "postal_town", "administrative_area_level_2"]) {
          const name = components.find(component => component.types.includes(type))?.long_name;
          if (name) return name;
        }
        return null;
      } catch {
        // An optional label must not block training recommendations.
        this.localityNames.delete(key);
        return null;
      }
    })();
    if (this.localityNames.size >= 50) this.localityNames.clear();
    this.localityNames.set(key, lookup);
    return lookup;
  }

  constructor() {
    super();
  }

  markFirstTilesLoaded(): void {
    this._resolveFirstTiles();
  }

  private _getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    if (typeof error === "string") {
      return error;
    }

    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }

  loadGoogleMapsApi() {
    // Check for consent before loading using inherited method
    if (!this.hasConsent()) {
      console.warn("Cannot load Google Maps API: User consent required");
      return;
    }

    // Load the Google Maps API if it is not already loaded
    if (this.isApiLoaded()) return;
    if (this._isLoading$.value) return;

    if (typeof document === "undefined") return; // abort if not in browser (e.g. server-side rendering

    this._isLoading$.next(true);
    this._loadingProgress$.next(25); // Starting to load

    const mapsWindow = window as Window & {
      mapsCallback?: () => void;
      pkspotMapsReady?: boolean;
    };
    const earlyScript = document.getElementById(EARLY_MAPS_SCRIPT_ID);
    if (earlyScript) {
      this._loadingProgress$.next(50);
      // The early script removes itself on failure, so the next call starts a
      // fresh download once the loading state is reset here.
      earlyScript.addEventListener("error", () =>
        this._handleGoogleMapsScriptError(),
      );
      if (mapsWindow.pkspotMapsReady) {
        void this._finishGoogleMapsApiLoad();
      } else {
        mapsWindow.mapsCallback = () => void this._finishGoogleMapsApiLoad();
      }
      return;
    }

    const script = document.createElement("script");
    script.src = getGoogleMapsApiUrl();
    script.async = true;
    script.defer = true;

    // Add script load events for progress tracking
    script.onload = () => {
      this._loadingProgress$.next(75); // Script loaded, waiting for callback
    };

    script.onerror = () => this._handleGoogleMapsScriptError();

    document.body.appendChild(script);
    this._loadingProgress$.next(50); // Script added to DOM

    // add the callback function to the global scope
    (window as Window & { mapsCallback?: () => void }).mapsCallback = () => {
      void this._finishGoogleMapsApiLoad();
    };
  }

  private _handleGoogleMapsScriptError(): void {
    this._isLoading$.next(false);
    this._loadingProgress$.next(0);
    console.error("Failed to load Google Maps API");
  }

  private async _finishGoogleMapsApiLoad(): Promise<void> {
    try {
      await this._configureGoogleMapsAppCheck();
      this._loadingProgress$.next(100); // API fully loaded
      this._isApiLoaded.set(true);
    } catch (error) {
      this._loadingProgress$.next(0);
      console.error("Failed to configure Google Maps App Check", error);
    } finally {
      this._isLoading$.next(false);
    }
  }

  private async _configureGoogleMapsAppCheck(): Promise<void> {
    if (!environment.appCheck.enabled) {
      return;
    }

    const { Settings } = (await google.maps.importLibrary(
      "core",
    )) as google.maps.CoreLibrary;
    // Maps holds every tile request until `fetchAppCheckToken` resolves, so it
    // is set only once a token exists. Maps does not enforce App Check; before
    // enforcing it, the first requests must wait for the token again.
    void this._appCheck.firstCheckFinished.then(() => {
      if (this._appCheck.status().state !== "ready") return;
      attachGoogleMapsAppCheck(Settings.getInstance(), () =>
        this._appCheck.getTokenForRequest(),
      );
    });
  }

  storeLastLocationAndZoom(lastLocationAndZoom: LocationAndZoom) {
    if (typeof localStorage === "undefined") return;
    if (
      !isFiniteLatLngLiteral(lastLocationAndZoom.location) ||
      !Number.isFinite(lastLocationAndZoom.zoom)
    ) {
      reportInvalidMapCoordinate(
        "Ignoring invalid last map viewport",
        lastLocationAndZoom,
      );
      return;
    }

    localStorage.setItem(
      "lastLocationAndZoom",
      JSON.stringify(lastLocationAndZoom),
    );
  }

  loadLastLocationAndZoom(): Promise<LocationAndZoom | null> {
    if (typeof localStorage === "undefined") return Promise.resolve(null);

    let lastLocationAndZoom = localStorage.getItem("lastLocationAndZoom");
    if (!lastLocationAndZoom) return Promise.resolve(null);

    try {
      const parsed = JSON.parse(lastLocationAndZoom) as LocationAndZoom;
      if (
        !isFiniteLatLngLiteral(parsed?.location) ||
        !Number.isFinite(parsed?.zoom)
      ) {
        localStorage.removeItem("lastLocationAndZoom");
        reportInvalidMapCoordinate(
          "Removed invalid saved map viewport",
          parsed,
        );
        return Promise.resolve(null);
      }

      return Promise.resolve(parsed);
    } catch (error) {
      localStorage.removeItem("lastLocationAndZoom");
      console.warn("Removed unreadable saved map viewport", error);
      return Promise.resolve(null);
    }
  }

  storeMapStyle(mapStyle: "roadmap" | "satellite" | "hybrid" | "terrain") {
    if (typeof localStorage === "undefined") return;

    localStorage.setItem("mapStyle", mapStyle);
  }

  loadMapStyle(
    defaultStyle: "roadmap" | "satellite" | "hybrid" | "terrain",
  ): Promise<"roadmap" | "satellite" | "hybrid" | "terrain"> {
    if (typeof localStorage === "undefined")
      return Promise.resolve(defaultStyle);

    let mapStyle = localStorage.getItem("mapStyle");
    if (!mapStyle) return Promise.resolve(defaultStyle);

    return Promise.resolve(mapStyle as "roadmap" | "satellite");
  }

  /**
   * Shows a location in the user's maps app. `mapsType` forces a provider;
   * otherwise the "Maps app" setting decides (see MapsAppPreference).
   */
  async openLatLngInMaps(
    location: google.maps.LatLngLiteral,
    mapsType?: "google" | "apple",
  ) {
    await this._openInMaps(location, false, mapsType);
  }

  async openDirectionsInMaps(location: google.maps.LatLngLiteral) {
    await this._openInMaps(location, true);
  }

  private async _openInMaps(
    location: google.maps.LatLngLiteral,
    directions: boolean,
    forced?: Exclude<MapsAppPreference, "automatic">,
  ): Promise<void> {
    if (typeof window === "undefined") return; // abort if not in browser

    const preference = forced ?? this._appSettings.mapsApp();
    if (preference === "automatic") {
      // The iOS app hands off to the default navigation app (Apple Maps
      // through MapKit when none is set). Browsers and Android use Google
      // Maps, which opens its app when installed.
      if (
        Capacitor.getPlatform() === "ios" &&
        (await this.openInDefaultIosMaps(location, directions))
      ) {
        return;
      }
      this._openWebMaps(
        Capacitor.getPlatform() === "ios" ? "apple" : "google",
        location,
        directions,
      );
      return;
    }
    this._openWebMaps(preference, location, directions);
  }

  private async openInDefaultIosMaps(
    location: google.maps.LatLngLiteral,
    directions: boolean,
  ): Promise<boolean> {
    if (Capacitor.getPlatform() !== "ios") return false;
    try {
      // Native completion tells us whether the OS handled the navigation scheme.
      // Older binaries without this bridge keep the ordinary Apple Maps link.
      await MapsLauncher.open({ ...location, directions });
      this._analytics.trackEvent(directions ? "get_directions" : "open_maps", {
        platform: "system",
      });
      return true;
    } catch {
      return false;
    }
  }

  private _openWebMaps(
    provider: Exclude<MapsAppPreference, "automatic">,
    location: google.maps.LatLngLiteral,
    directions: boolean,
  ): void {
    const { lat, lng } = location;
    const url = directions
      ? {
          google: `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`,
          apple: `https://maps.apple.com/?daddr=${lat},${lng}`,
          osm: `https://www.openstreetmap.org/directions?to=${lat},${lng}`,
        }[provider]
      : {
          google: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`,
          apple: `https://maps.apple.com/?ll=${lat},${lng}&q=${lat},${lng}`,
          osm: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`,
        }[provider];
    const taggedUrl = this._analytics.addUtmToUrl(
      url,
      directions ? "directions" : "open_in_maps",
      "referral",
    );

    this._analytics.trackEvent(directions ? "get_directions" : "open_maps", {
      platform: provider,
      location,
      url: taggedUrl || url,
    });

    window.open(taggedUrl || url);
  }

  async autocompletePlaceSearch(
    input: string,
    types?: string[],
    biasRect?: google.maps.LatLngBoundsLiteral,
    origin?: google.maps.LatLngLiteral,
  ): Promise<google.maps.places.AutocompletePrediction[]> {
    if (!input || input.length === 0) return Promise.resolve([]);

    try {
      // Use consent-aware execution for Places API calls
      return await this.executeWithConsent(async () => {
        if (
          typeof google === "undefined" ||
          !google.maps?.importLibrary
        ) {
          return [];
        }

        const { AutocompleteSuggestion, AutocompleteSessionToken } =
          await google.maps.importLibrary("places") as google.maps.PlacesLibrary;

        // Use new AutocompleteSuggestion API instead of deprecated AutocompleteService
        const request: AutocompleteRequestWithOrigin = {
          input: input,
          language: "en",
          sessionToken: this._autocompleteSession(AutocompleteSessionToken),
        };

        // Add location bias if provided
        if (biasRect) {
          request.locationBias = biasRect;
        }
        if (origin) {
          // Include origin so Google can return distanceMeters in predictions.
          request.origin = origin;
        }

        // Note: The new API doesn't support type filtering in the same way.
        // We'll filter results client-side after fetching suggestions.

        const { suggestions } =
          await AutocompleteSuggestion.fetchAutocompleteSuggestions(
            request,
          );

        // Convert new suggestions format to legacy AutocompletePrediction format
        // for backward compatibility
        const predictions: google.maps.places.AutocompletePrediction[] =
          suggestions
            .filter((s) => s.placePrediction)
            .map((suggestion) => {
              const placePrediction = suggestion.placePrediction!;
              if (placePrediction.placeId) {
                this._autocompleteSessionPredictions.set(
                  placePrediction.placeId,
                  placePrediction,
                );
              }
              const fullText = placePrediction.text.text || "";
              // Split into main text (first comma-separated part) and secondary text (rest)
              const commaIndex = fullText.indexOf(",");
              const mainText =
                commaIndex >= 0 ? fullText.substring(0, commaIndex) : fullText;
              const secondaryText =
                commaIndex >= 0
                  ? fullText.substring(commaIndex + 1).trim()
                  : "";

              const prediction: AutocompletePredictionWithPlacePrediction = {
                place_id: placePrediction.placeId || "",
                description: fullText,
                structured_formatting: {
                  main_text: mainText,
                  secondary_text: secondaryText,
                  main_text_matched_substrings: [],
                },
                terms: [
                  {
                    offset: 0,
                    value: fullText,
                  },
                ],
                types: placePrediction.types || [],
                distance_meters: placePrediction.distanceMeters ?? undefined,
                matched_substrings: [],
                getPlacePrediction: () => placePrediction,
              };

              return prediction;
            });

        return predictions;
      });
    } catch (error) {
      console.warn(
        "Google Maps places autocomplete API unavailable:",
        this._getErrorMessage(error),
      );
      return [];
    }
  }

  private _autocompleteSession(
    TokenClass: typeof google.maps.places.AutocompleteSessionToken,
  ): google.maps.places.AutocompleteSessionToken {
    const now = Date.now();
    if (
      !this._autocompleteSessionToken ||
      now - this._autocompleteSessionStartedAt > AUTOCOMPLETE_SESSION_MAX_MS
    ) {
      this._endAutocompleteSession();
      this._autocompleteSessionToken = new TokenClass();
      this._autocompleteSessionStartedAt = now;
    }
    return this._autocompleteSessionToken;
  }

  private _endAutocompleteSession(): void {
    this._autocompleteSessionToken = null;
    this._autocompleteSessionPredictions.clear();
  }

  async getGooglePlaceById(
    placeId: string,
    fieldSet: GooglePlaceFieldSet = "location",
  ): Promise<google.maps.places.Place> {
    if (!this._isApiLoaded()) {
      return Promise.reject(new Error("Google Maps API is not loaded yet."));
    }
    if (!placeId || placeId.length === 0) {
      return Promise.reject(new Error("Invalid place ID."));
    }

    console.debug("Fetching Google Place by ID:", placeId);

    // Use consent-aware execution for Places API calls
    return this.executeWithConsent(async () => {
      const { Place } = await google.maps.importLibrary("places") as google.maps.PlacesLibrary;
      // A place picked from autocomplete ends the session: toPlace() carries
      // the session token, so the earlier keystrokes are not billed.
      const prediction = this._autocompleteSessionPredictions.get(placeId);
      const place = prediction
        ? prediction.toPlace()
        : new Place({
            id: placeId,
            requestedLanguage: "en",
          });
      if (prediction) this._endAutocompleteSession();

      await place.fetchFields({
        fields: getGooglePlaceFields(fieldSet),
      });

      return place;
    });
  }

  async getGooglePlaceByLocation(
    location: google.maps.LatLngLiteral,
    type: string = "point_of_interest",
    radius: number = 200,
  ): Promise<google.maps.places.Place | null> {
    throw new Error("Google Place lookup by location is not implemented.");
  }

  getPhotoURLOfGooglePlace(
    place: google.maps.places.Place,
    maxWidth: number = 200,
    maxHeight: number = 200,
  ): string | null {
    // Get photos from the Place object using the new API structure
    const photos = place.photos;
    if (!photos || photos.length === 0) return null;

    return photos[0].getURI({ maxWidth: maxWidth, maxHeight: maxHeight });
  }

  getStaticStreetViewImageForLocation(
    location: google.maps.LatLngLiteral,
    imageWidth: number = 400,
    imageHeight: number = 400,
    spotId?: string,
  ): string | null {
    if (!this.isStreetViewPreviewEnabled()) {
      return null;
    }

    // Only return URL if consent is granted
    if (!this.hasConsent()) {
      console.warn("Cannot generate Street View URL: User consent required");
      return null;
    }

    const metadataCacheKey = spotId
      ? this._getStreetViewMetadataCacheKey(spotId)
      : this._getStreetViewMetadataCacheKey(location);
    const cachedMetadataAvailability =
      this.streetViewMetadataCache.get(metadataCacheKey);

    // Preview images are only requested after metadata confirms a panorama.
    // This avoids paid image calls for spots that have no Street View.
    if (cachedMetadataAvailability === false) {
      return null;
    }
    if (cachedMetadataAvailability !== true) {
      void this.hasStreetViewPanoramaForLocation(location, spotId);
      return null;
    }

    if (spotId && this.streetViewCache.has(spotId)) {
      const cached = this.streetViewCache.get(spotId);
      // Return cached URL if not undefined
      if (cached !== undefined) {
        if (cached === null && cachedMetadataAvailability !== true) {
          return null;
        }
        if (cached === null) {
          // stale error marker while metadata says panorama exists -> recover
          this.streetViewCache.delete(spotId);
        } else {
          return cached;
        }
      }
    }

    const url = this._makeStreetViewImageUrl(location, imageWidth, imageHeight, metadataCacheKey);

    if (spotId) {
      //   console.debug(
      //     `Generatred Street View URL for spot ${spotId}, caching it.`
      //   );
      this.streetViewCache.set(spotId, url);
    }

    return url;
  }

  reportStreetViewError(spotId: string) {
    // console.log(`Marking Street View as unavailable for spot ${spotId}`);
    this.streetViewCache.set(spotId, null);
    this._setStreetViewMetadataAvailability(
      this._getStreetViewMetadataCacheKey(spotId),
      false,
    );
  }

  isStreetViewPreviewEnabled(): boolean {
    return environment.features.streetView.preview;
  }

  isStreetViewDetailEnabled(): boolean {
    return environment.features.streetView.detail;
  }

  getStreetViewPreviewMinZoom(): number {
    return environment.features.streetView.previewMinZoom;
  }

  isStreetViewPreviewAllowedAtZoom(zoom: number | null | undefined): boolean {
    return (
      typeof zoom === "number" && zoom >= this.getStreetViewPreviewMinZoom()
    );
  }

  private _getStreetViewMetadataCacheKey(
    spotIdOrLocation: string | google.maps.LatLngLiteral,
  ): string {
    if (typeof spotIdOrLocation === "string") {
      return `spot:${spotIdOrLocation}`;
    }

    const { lat, lng } = spotIdOrLocation;
    return `loc:${lat.toFixed(6)},${lng.toFixed(6)}`;
  }

  getCachedStreetViewPanoramaAvailability(
    location: google.maps.LatLngLiteral,
    spotId?: string,
  ): boolean | undefined {
    const cacheKey = spotId
      ? this._getStreetViewMetadataCacheKey(spotId)
      : this._getStreetViewMetadataCacheKey(location);
    return this.streetViewMetadataCache.get(cacheKey);
  }

  private _makeStreetViewMetadataUrl(
    location: google.maps.LatLngLiteral,
  ): string {
    return `https://maps.googleapis.com/maps/api/streetview/metadata?location=${location.lat},${location.lng}&source=outdoor&key=${environment.keys.firebaseConfig.apiKey}`;
  }

  private _makeStreetViewImageUrl(
    location: google.maps.LatLngLiteral,
    imageWidth: number,
    imageHeight: number,
    metadataCacheKey: string,
  ): string {
    const panorama = this.streetViewPanoramas.get(metadataCacheKey);
    const camera = panorama ? streetViewCamera(panorama, location) : { fov: 110, pitch: 0, heading: undefined };
    const params = new URLSearchParams({
      size: `${imageWidth}x${imageHeight}`, location: `${location.lat},${location.lng}`,
      fov: camera.fov.toFixed(2), pitch: String(camera.pitch),
      return_error_code: "true", source: "outdoor", key: environment.keys.firebaseConfig.apiKey,
    });
    if (panorama) params.set("pano", panorama.pano_id);
    if (camera.heading !== undefined) params.set("heading", camera.heading.toFixed(2));
    return `https://maps.googleapis.com/maps/api/streetview?${params}`;
  }

  async hasStreetViewPanoramaForLocation(
    location: google.maps.LatLngLiteral,
    spotId?: string,
  ): Promise<boolean> {
    if (!this._isAnyStreetViewEnabled()) {
      return false;
    }

    if (!this.hasConsent()) {
      return false;
    }

    const cacheKey = spotId
      ? this._getStreetViewMetadataCacheKey(spotId)
      : this._getStreetViewMetadataCacheKey(location);

    if (this.streetViewMetadataCache.has(cacheKey)) {
      return this.streetViewMetadataCache.get(cacheKey)!;
    }

    const inFlight = this.streetViewMetadataInFlight.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const request = this.executeWithConsent(async () => {
      const response = await fetch(this._makeStreetViewMetadataUrl(location));
      const data = (await response.json()) as { status?: string };

      const status: StreetViewMetadataStatus =
        data.status === "OK"
          ? "OK"
          : data.status === "ZERO_RESULTS"
            ? "ZERO_RESULTS"
            : "UNKNOWN";

      if (status === "OK") {
        const panorama = readStreetViewPanorama(data);
        if (panorama) this.streetViewPanoramas.set(cacheKey, panorama);
        this._setStreetViewMetadataAvailability(cacheKey, true);
        return true;
      }

      if (status === "ZERO_RESULTS") {
        this._setStreetViewMetadataAvailability(cacheKey, false);
        if (spotId) {
          this.reportStreetViewError(spotId);
        }
      }

      // UNKNOWN/REQUEST_DENIED etc: do not poison cache permanently.
      return false;
    })
      .catch((error) => {
        console.warn("Street View metadata check failed", error);
        return false;
      })
      .finally(() => {
        this.streetViewMetadataInFlight.delete(cacheKey);
      });

    this.streetViewMetadataInFlight.set(cacheKey, request);
    return request;
  }

  private _isAnyStreetViewEnabled(): boolean {
    return (
      this.isStreetViewPreviewEnabled() || this.isStreetViewDetailEnabled()
    );
  }

  private _setStreetViewMetadataAvailability(
    cacheKey: string,
    value: boolean,
  ): void {
    const currentValue = this.streetViewMetadataCache.get(cacheKey);
    if (currentValue === value && this.streetViewMetadataCache.has(cacheKey)) {
      return;
    }

    this.streetViewMetadataCache.set(cacheKey, value);
    if (!value) this.streetViewPanoramas.delete(cacheKey);
  }

  // Instance method instead of static to access consent checking
  async loadStreetviewForLocation(
    location: google.maps.LatLngLiteral,
    spotId?: string,
  ): Promise<ExternalImage | undefined> {
    if (!this.isStreetViewDetailEnabled()) {
      return undefined;
    }

    // Check persistent cache first if spotId is provided
    if (spotId && this.streetViewCache.has(spotId)) {
      if (this.streetViewCache.get(spotId) === null) {
        const cachedAvailability = this.getCachedStreetViewPanoramaAvailability(
          location,
          spotId,
        );
        if (cachedAvailability !== true) {
          return undefined;
        }
        this.streetViewCache.delete(spotId);
      }

      const cached = this.streetViewCache.get(spotId);
      if (cached) {
        return new ExternalImage(cached, "streetview");
      }
    }

    const hasPanorama = await this.hasStreetViewPanoramaForLocation(
      location,
      spotId,
    );

    if (!hasPanorama) {
      return undefined;
    }

    return new ExternalImage(
      this._makeStreetViewImageUrl(location, 400, 400, this._getStreetViewMetadataCacheKey(spotId ?? location)),
      "streetview",
    );
  }

  /**
   * Calculate appropriate zoom level based on place type.
   * Returns higher zoom (more zoomed in) for smaller/more specific places,
   * and lower zoom (more zoomed out) for larger/broader areas.
   */
  getZoomForPlaceType(place: google.maps.places.Place): number {
    const types = (place as any).types as string[] | undefined;
    if (!types || types.length === 0) return 16; // default zoom

    // Check for specific place types that should have more detailed zoom
    const detailedTypes = [
      "restaurant",
      "cafe",
      "bar",
      "store",
      "shopping_mall",
      "point_of_interest",
      "premise",
      "street_address",
      "locality",
    ];

    const isDetailedType = types.some((t) =>
      detailedTypes.some((dt) => t.includes(dt)),
    );

    // Broader place types
    const broaderTypes = [
      "administrative_area_level_1",
      "country",
      "postal_code",
    ];
    const isBroaderType = types.some((t) =>
      broaderTypes.some((bt) => t.includes(bt)),
    );

    if (isDetailedType) return 18; // High zoom for specific places
    if (isBroaderType) return 10; // Low zoom for countries/states
    return 15; // Medium zoom default
  }

  /**
   * Fetch nearby places sorted by distance from a given location.
   * Returns up to maxResults places (default 5).
   */
  async getNearbyPlacesByDistance(
    location: google.maps.LatLngLiteral,
    type?: string,
    maxResults: number = 5,
  ): Promise<google.maps.places.Place[]> {
    // Early return if API not loaded
    if (!this._isApiLoaded()) {
      console.warn("Google Maps API not loaded yet");
      return [];
    }

    return this.executeWithConsent(async () => {
      const { Place, SearchNearbyRankPreference } = await google.maps.importLibrary(
        "places",
      ) as google.maps.PlacesLibrary;
      const request: google.maps.places.SearchNearbyRequest = {
        fields: ["id", "displayName", "location", "businessStatus", "types"],
        locationRestriction: {
          center: location,
          radius: 1000,
        },
        maxResultCount: maxResults,
        rankPreference: SearchNearbyRankPreference.DISTANCE,
      };

      if (type) {
        request.includedPrimaryTypes = [type];
      }

      const { places } = await Place.searchNearby(request);
      return places.sort(
        (a, b) =>
          this._getDistanceFromPlaceMeters(location, a) -
          this._getDistanceFromPlaceMeters(location, b),
      );
    });
  }

  private _getDistanceFromPlaceMeters(
    from: google.maps.LatLngLiteral,
    place: google.maps.places.Place,
  ): number {
    const location = this._placeLocationToLiteral(place);
    if (!location) return Number.POSITIVE_INFINITY;

    const toRadians = (value: number) => (value * Math.PI) / 180;
    const earthRadiusMeters = 6_371_000;

    const dLat = toRadians(location.lat - from.lat);
    const dLng = toRadians(location.lng - from.lng);
    const fromLatRad = toRadians(from.lat);
    const toLatRad = toRadians(location.lat);

    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(fromLatRad) *
        Math.cos(toLatRad) *
        Math.sin(dLng / 2) *
        Math.sin(dLng / 2);

    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusMeters * c;
  }

  private _placeLocationToLiteral(
    place: google.maps.places.Place,
  ): google.maps.LatLngLiteral | null {
    const location = place.location;
    if (!location) return null;

    const lat = location.lat();
    const lng = location.lng();

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    return { lat, lng };
  }
}
