import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  Injector,
  signal,
  PLATFORM_ID,
} from "@angular/core";
import type { ConfirmCheckInResponse } from "../../db/schemas/CheckInActivitySchema";
import { isPlatformBrowser } from "@angular/common";
import { GeolocationService } from "./geolocation.service";
import { SearchService } from "./search.service";
import { Spot } from "../../db/models/Spot";
import { SpotId } from "../../db/schemas/SpotSchema";
import { SpotPreviewData } from "../../db/schemas/SpotPreviewData";
import { environment } from "../../environments/environment.default";
import { SessionRecordsService } from "./firebase/firestore/session-records.service";
import { LocationAccessService } from "./location-access.service";

@Injectable({
  providedIn: "root",
})
export class CheckInService {
  readonly isEnabled = environment.features.checkIns;
  private _platformId = inject(PLATFORM_ID);
  private _injector = inject(Injector);
  private _geolocationService?: GeolocationService;
  private _searchService?: SearchService;
  private readonly _locationAccess = inject(LocationAccessService);

  // Configuration
  private readonly PROXIMITY_THRESHOLD_METERS = 50;
  private readonly COOLDOWN_DURATION_MS = 1000 * 60 * 60 * 4; // 4 hours
  private readonly STORAGE_KEY_COOLDOWN = "pkspot_checkin_cooldowns";

  // Throttling for Typesense queries (massive cost savings)
  private readonly MIN_QUERY_INTERVAL_MS = 5000; // 5 seconds between queries
  private _lastQueryTime = 0;
  private _isQuerying = false;
  private _trailingCheck: ReturnType<typeof setTimeout> | null = null;

  // State
  public currentProximitySpot = signal<SpotPreviewData | null>(null);
  public showGlobalChip = signal<boolean>(this.isEnabled);

  // Track selected spot to allow checking in to it if in range, overriding closest
  public selectedSpot = signal<Spot | null>(null);

  // Cooldowns map: spotId -> timestamp (ms)
  private _cooldowns = signal<Record<string, number>>({});

  constructor() {
    if (!this.isEnabled) return;

    this._loadCooldowns();

    // Effect to monitor location changes and selected spot changes
    effect(() => {
      const locationState = this._getGeolocationService().currentLocation();
      this.selectedSpot(); // depend on selected spot

      if (this._locationAccess.enabled() && locationState?.location) {
        this._checkProximity(locationState.location, locationState.accuracy);
      } else {
        this.currentProximitySpot.set(null);
      }
    });

    void this._locationAccess.startWatchingIfEnabled();
    inject(DestroyRef).onDestroy(() => {
      if (this._trailingCheck) clearTimeout(this._trailingCheck);
    });
  }

  private _getGeolocationService(): GeolocationService {
    if (!this._geolocationService) {
      this._geolocationService = this._injector.get(GeolocationService);
    }
    return this._geolocationService;
  }

  private _getSearchService(): SearchService {
    if (!this._searchService) {
      this._searchService = this._injector.get(SearchService);
    }
    return this._searchService;
  }

  private _loadCooldowns() {
    if (!isPlatformBrowser(this._platformId)) return;
    try {
      const stored = localStorage.getItem(this.STORAGE_KEY_COOLDOWN);
      if (stored) {
        const parsed = JSON.parse(stored);
        // Clean up expired cooldowns
        const now = Date.now();
        const active: Record<string, number> = {};
        Object.keys(parsed).forEach((key) => {
          if (now - parsed[key] < this.COOLDOWN_DURATION_MS) {
            active[key] = parsed[key];
          }
        });
        this._cooldowns.set(active);
        this._saveCooldowns(active);
      }
    } catch (e) {
      console.warn("Failed to load check-in cooldowns", e);
    }
  }

  private _saveCooldowns(cooldowns: Record<string, number>) {
    if (!isPlatformBrowser(this._platformId)) return;
    try {
      localStorage.setItem(
        this.STORAGE_KEY_COOLDOWN,
        JSON.stringify(cooldowns),
      );
    } catch (e) {
      console.warn("Failed to save check-in cooldowns", e);
    }
  }

  public dismissSpot(spotId: string) {
    if (!this.isEnabled) return;

    const current = this._cooldowns();
    const updated = { ...current, [spotId]: Date.now() };
    this._cooldowns.set(updated);
    this._saveCooldowns(updated);

    // If the dismissed spot is the current one, clear it
    if (this.currentProximitySpot()?.id === spotId) {
      this.currentProximitySpot.set(null);
    }
  }

  private readonly ACCURACY_THRESHOLD_METERS = 50;

  private async _checkProximity(
    location: google.maps.LatLngLiteral,
    accuracy: number = 0,
  ) {
    // 0. Accuracy Filter
    if (accuracy > this.ACCURACY_THRESHOLD_METERS) {
      this.currentProximitySpot.set(null);
      return;
    }
    const now = Date.now();

    // Throttle queries to save costs (Typesense is cheap but not free). A
    // throttled change still gets one trailing check: the last position before
    // someone stops at a Spot, or a Spot selected right after a query, would
    // otherwise never be checked because no further change arrives.
    const timeSinceLastQuery = now - this._lastQueryTime;
    if (this._isQuerying || timeSinceLastQuery < this.MIN_QUERY_INTERVAL_MS) {
      const remaining = this.MIN_QUERY_INTERVAL_MS - timeSinceLastQuery;
      this._scheduleTrailingCheck(remaining > 0 ? remaining : this.MIN_QUERY_INTERVAL_MS);
      return;
    }

    this._isQuerying = true;
    this._lastQueryTime = now;

    // Use Typesense geo-radius search (single fast query vs 9 Firestore tile queries)
    // Search within 500m to catch spots with large bounds
    this._getSearchService()
      .searchSpotsNearLocation(location, 500, 50)
      .then((result) => {
        this._isQuerying = false;
        // Permission and position can change while the query is in flight.
        const current = this._getGeolocationService().currentLocation();
        if (!this._locationAccess.enabled() || !current ||
            current.accuracy > this.ACCURACY_THRESHOLD_METERS) {
          this.currentProximitySpot.set(null);
          return;
        }
        this._findClosestSpotFromHits(current.location, result.hits);
      })
      .catch(() => {
        this._isQuerying = false;
        console.error("Check-in proximity search failed.");
      });
  }

  private _scheduleTrailingCheck(delayMs: number): void {
    if (this._trailingCheck) return; // It reads the latest location when it runs.
    this._trailingCheck = setTimeout(() => {
      this._trailingCheck = null;
      const current = this._getGeolocationService().currentLocation();
      if (this._locationAccess.enabled() && current?.location) {
        void this._checkProximity(current.location, current.accuracy);
      }
    }, delayMs);
  }

  private _findClosestSpot(
    currentLocation: google.maps.LatLngLiteral,
    spots: SpotPreviewData[],
  ) {
    // Filter out spots that are in cooldown
    const cooldowns = this._cooldowns();
    const now = Date.now();
    const activeSpots = spots.filter((spot) => {
      const lastDismissed = cooldowns[spot.id];
      if (lastDismissed && now - lastDismissed < this.COOLDOWN_DURATION_MS) {
        return false;
      }
      return true;
    });

    // Find closest spot
    let closestSpot: SpotPreviewData | null = null;
    let minDistance = Infinity;

    // Also check if selected spot is in range
    let selectedSpotInRange: SpotPreviewData | null = null;
    const selected = this.selectedSpot();

    for (const spot of activeSpots) {
      // Calculate effective distance - considering both center and bounds
      const distance = this._getEffectiveDistance(currentLocation, spot);

      if (distance <= this.PROXIMITY_THRESHOLD_METERS) {
        if (distance < minDistance) {
          minDistance = distance;
          closestSpot = spot;
        }

        if (selected && spot.id === selected.id) {
          selectedSpotInRange = spot;
        }
      }
    }

    // Prioritize selected spot if in range
    const targetSpot = selectedSpotInRange || closestSpot;

    // Update signal
    // Only update if changed to avoid signal churn
    if (this.currentProximitySpot()?.id !== targetSpot?.id) {
      this.currentProximitySpot.set(targetSpot);
    }
  }

  /**
   * Find closest spot from Typesense hits data.
   * Converts hits to Spot objects for compatibility with existing proximity logic.
   */
  private _findClosestSpotFromHits(
    currentLocation: google.maps.LatLngLiteral,
    hits: unknown[],
  ) {
    // Convert hits to SpotPreviewData objects
    const spots: SpotPreviewData[] = hits
      .map((hit) => this._getSearchService().getSpotPreviewFromHit(hit))
      .filter((spot): spot is SpotPreviewData => !!spot);

    // Use existing logic
    this._findClosestSpot(currentLocation, spots);
  }

  /**
   * Get the effective distance to a spot, considering both center location and bounds.
   * For spots with bounds, returns the minimum of:
   * - Distance to the center (location)
   * - Distance to the nearest edge of the bounds polygon
   */
  private _getEffectiveDistance(
    currentLocation: google.maps.LatLngLiteral,
    spot: SpotPreviewData,
  ): number {
    let spotLoc: google.maps.LatLngLiteral = { lat: 0, lng: 0 };

    if (spot.location) {
      spotLoc = {
        lat: spot.location.latitude,
        lng: spot.location.longitude,
      };
    } else if (spot.location_raw) {
      spotLoc = spot.location_raw;
    }

    const centerDistance = this._computeDistanceMeters(
      currentLocation,
      spotLoc,
    );

    // Native/search data can carry raw bounds without Firestore GeoPoints.
    const polygon = spot.bounds_raw?.length ? spot.bounds_raw :
      (spot.bounds ?? []).map(p => ({lat: p.latitude, lng: p.longitude}));

    if (polygon.length < 3) {
      return centerDistance;
    }

    // First check if user is inside the polygon
    if (this._isPointInPolygon(currentLocation, polygon)) {
      return 0; // User is inside the spot bounds
    }

    // Calculate minimum distance to any edge of the polygon
    const boundsDistance = this._distanceToPolygonEdge(
      currentLocation,
      polygon,
    );

    // Return the smaller of center distance and bounds distance
    return Math.min(centerDistance, boundsDistance);
  }

  /**
   * Check if a point is inside a polygon using ray casting algorithm
   */
  private _isPointInPolygon(
    point: google.maps.LatLngLiteral,
    polygon: google.maps.LatLngLiteral[],
  ): boolean {
    let inside = false;
    const n = polygon.length;

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = polygon[i].lng;
      const yi = polygon[i].lat;
      const xj = polygon[j].lng;
      const yj = polygon[j].lat;

      const intersect =
        yi > point.lat !== yj > point.lat &&
        point.lng < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi;

      if (intersect) {
        inside = !inside;
      }
    }

    return inside;
  }

  /**
   * Calculate minimum distance from a point to any edge of a polygon
   */
  private _distanceToPolygonEdge(
    point: google.maps.LatLngLiteral,
    polygon: google.maps.LatLngLiteral[],
  ): number {
    let minDistance = Infinity;
    const n = polygon.length;

    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const edgeDistance = this._distanceToLineSegment(
        point,
        polygon[i],
        polygon[j],
      );
      if (edgeDistance < minDistance) {
        minDistance = edgeDistance;
      }
    }

    return minDistance;
  }

  /**
   * Calculate distance from a point to a line segment (edge)
   */
  private _distanceToLineSegment(
    point: google.maps.LatLngLiteral,
    lineStart: google.maps.LatLngLiteral,
    lineEnd: google.maps.LatLngLiteral,
  ): number {
    // Convert to projected coordinates for distance calculation
    // Using simple approximation for short distances
    const px = point.lng;
    const py = point.lat;
    const x1 = lineStart.lng;
    const y1 = lineStart.lat;
    const x2 = lineEnd.lng;
    const y2 = lineEnd.lat;

    const dx = x2 - x1;
    const dy = y2 - y1;

    if (dx === 0 && dy === 0) {
      // Line segment is just a point
      return this._computeDistanceMeters(point, lineStart);
    }

    // Calculate projection parameter
    const t = Math.max(
      0,
      Math.min(1, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)),
    );

    // Find the closest point on the segment
    const closestPoint: google.maps.LatLngLiteral = {
      lng: x1 + t * dx,
      lat: y1 + t * dy,
    };

    return this._computeDistanceMeters(point, closestPoint);
  }

  /**
   * Haversine formula to compute distance in meters
   */
  private _computeDistanceMeters(
    p1: google.maps.LatLngLiteral,
    p2: google.maps.LatLngLiteral,
  ): number {
    const R = 6371e3; // metres
    const φ1 = (p1.lat * Math.PI) / 180;
    const φ2 = (p2.lat * Math.PI) / 180;
    const Δφ = ((p2.lat - p1.lat) * Math.PI) / 180;
    const Δλ = ((p2.lng - p1.lng) * Math.PI) / 180;

    const a =
      Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
      Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

    return R * c;
  }

  /** Read-only preflight for the participation choice; never requests location. */
  public canCheckIn(): boolean {
    return this.isEnabled && this._locationAccess.enabled() &&
      this._getGeolocationService().currentLocation() !== null;
  }

  public async checkIn(spotId: SpotId): Promise<ConfirmCheckInResponse | null> {
    if (!this.isEnabled) return null;
    const location = this._getGeolocationService().currentLocation();
    if (!this._locationAccess.enabled() || !location) {
      throw new Error("Current location is unavailable. Enable location and try again.");
    }
    const response = await this._injector.get(SessionRecordsService).confirmCheckIn({
      spotId,
      location: location.location,
      accuracyMeters: location.accuracy,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    });
    this.dismissSpot(spotId);
    return response;
  }
}
