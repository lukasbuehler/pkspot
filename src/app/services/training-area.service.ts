import { Injectable, PLATFORM_ID, computed, inject, signal } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { getDistanceMeters } from "../../scripts/CommunityBoundsHelpers";
import { MapsApiService } from "./maps-api.service";
import { type CommunitySearchPreview, SearchService } from "./search.service";
import { TownLookupService } from "./town-lookup.service";

/** Where someone wants to train, when that is not where their device is. */
export interface TrainingArea {
  displayName: string;
  boundsCenter?: [number, number];
  /** Missing for a single place, which is searched around like a position. */
  boundsRadiusM?: number;
  countryCode?: string;
  communityKey?: string;
  /** Set for a place from Google's search instead of one of our communities. */
  googlePlaceId?: string;
}

/**
 * What stays on the device. Google allows to keep the ID of a place, but
 * neither its name nor its position, so those are looked up again.
 */
type StoredTrainingArea =
  | (TrainingArea & { communityKey: string })
  | { googlePlaceId: string; countryCode?: string };

/** Google's outline of an address or a quarter is too small to find Spots in. */
const SMALLEST_PLACE_RADIUS_M = 25_000;

/** The chosen training area. It stays chosen on this device until it is changed. */
@Injectable({ providedIn: "root" })
export class TrainingAreaService {
  private static readonly STORAGE_KEY = "pkspot_training_area";

  private readonly _search = inject(SearchService);
  private readonly _maps = inject(MapsApiService);
  private readonly _townLookup = inject(TownLookupService);
  private readonly _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  /** What this tab last read or wrote, to notice a choice in another tab. */
  private _storedText: string | null = null;
  /** Counts what the person chose, so a slow answer never replaces a later choice. */
  private _choices = 0;
  private readonly _stored = signal<StoredTrainingArea | null>(this._read());
  private readonly _area = signal<TrainingArea | null>(
    toArea(this._stored()),
  );

  readonly area = this._area.asReadonly();
  /** Uppercase ISO code of the chosen area, also before a place is looked up. */
  readonly countryCode = computed(() => this._stored()?.countryCode ?? null);
  /** A place is chosen, but its name and position are not here yet. */
  readonly needsLookUp = computed(() => !!this._stored() && !this._area());

  chooseCommunity(community: CommunitySearchPreview): void {
    this._choices++;
    this._setCommunity(community);
  }

  /** False when Google does not answer; the area is unchanged then. */
  async chooseGooglePlace(placeId: string, name: string): Promise<boolean> {
    const choice = ++this._choices;
    const area = await this._lookUpPlace(placeId, name);
    if (!area) return false;
    // Something else was chosen in the meantime.
    if (this._choices !== choice) return true;
    this._area.set(area);
    this._store({ googlePlaceId: placeId });
    void this._addCountry(area);
    return true;
  }

  clear(): void {
    this._choices++;
    this._area.set(null);
    this._store(null);
  }

  /** Brings a choice from an earlier visit up to date. */
  async resume(): Promise<void> {
    const stored = this._stored();
    if (!stored) return;
    if ("communityKey" in stored) {
      const [community] = await this._search
        .getCommunityPreviewsByKeys([stored.communityKey])
        .catch(() => []);
      // Its name depends on the language, and its borders can change.
      if (community?.boundsCenter && this._isCurrent(stored)) {
        this._setCommunity(community);
      }
      return;
    }
    if (this._area()) return;
    const area = await this._lookUpPlace(stored.googlePlaceId);
    if (!area || this._stored() !== stored) return;
    this._area.set(area);
    // The last visit can have ended before the country was found.
    if (!stored.countryCode) void this._addCountry(area);
  }

  private _setCommunity(community: CommunitySearchPreview): void {
    const area = fromCommunity(community);
    this._area.set(area);
    this._store(area);
  }

  private async _lookUpPlace(
    placeId: string,
    name?: string,
  ): Promise<TrainingArea | null> {
    try {
      if (!(await this._maps.ensureGoogleMapsApi())) return null;
      const place = await this._maps.getGooglePlaceById(
        placeId,
        name ? "location" : "named",
      );
      const center = place.location?.toJSON();
      const displayName = name ?? place.displayName;
      if (!center || !displayName) return null;
      const corner = place.viewport?.getNorthEast().toJSON();
      const radiusM = corner ? getDistanceMeters(center, corner) : 0;
      return {
        googlePlaceId: placeId,
        displayName,
        boundsCenter: [center.lat, center.lng],
        ...(radiusM > SMALLEST_PLACE_RADIUS_M ? { boundsRadiusM: radiusM } : {}),
      };
    } catch (error) {
      console.warn("[TrainingArea] place unavailable", error);
      return null;
    }
  }

  /** The country comes from our own borders, so it may be kept. */
  private async _addCountry(area: TrainingArea): Promise<void> {
    const [lat, lng] = area.boundsCenter!;
    // About 100 m: someone may have chosen their own address.
    const town = await this._townLookup.getTown({
      lat: Number(lat.toFixed(3)),
      lng: Number(lng.toFixed(3)),
    });
    if (
      !town?.countryCode ||
      this._area() !== area ||
      !this._isCurrent(this._stored())
    ) {
      return;
    }
    this._store({
      googlePlaceId: area.googlePlaceId!,
      countryCode: town.countryCode,
    });
  }

  /**
   * False when something else was chosen meanwhile, here or in another tab. An
   * update in the background must not bring the old choice back then.
   */
  private _isCurrent(stored: StoredTrainingArea | null): boolean {
    if (this._stored() !== stored) return false;
    try {
      return (
        localStorage.getItem(TrainingAreaService.STORAGE_KEY) === this._storedText
      );
    } catch {
      return true;
    }
  }

  private _store(value: StoredTrainingArea | null): void {
    this._stored.set(value);
    if (!this._isBrowser) return;
    try {
      const text = value && JSON.stringify(value);
      if (text) localStorage.setItem(TrainingAreaService.STORAGE_KEY, text);
      else localStorage.removeItem(TrainingAreaService.STORAGE_KEY);
      this._storedText = text;
    } catch {
      // Without storage the area lasts until the page is closed.
    }
  }

  private _read(): StoredTrainingArea | null {
    if (!this._isBrowser) return null;
    try {
      this._storedText = localStorage.getItem(TrainingAreaService.STORAGE_KEY);
      const value = JSON.parse(
        this._storedText ?? "null",
      ) as Partial<TrainingArea> | null;
      if (!value) return null;
      const countryCode =
        typeof value.countryCode === "string" ? value.countryCode : undefined;
      if (typeof value.googlePlaceId === "string") {
        return { googlePlaceId: value.googlePlaceId, countryCode };
      }
      const center = value.boundsCenter;
      if (
        typeof value.communityKey !== "string" ||
        typeof value.displayName !== "string" ||
        !Array.isArray(center) ||
        center.length !== 2 ||
        !center.every(Number.isFinite)
      ) {
        return null;
      }
      return {
        communityKey: value.communityKey,
        displayName: value.displayName,
        boundsCenter: center,
        boundsRadiusM: Number.isFinite(value.boundsRadiusM)
          ? value.boundsRadiusM
          : undefined,
        countryCode,
      };
    } catch {
      return null;
    }
  }
}

function fromCommunity(
  community: CommunitySearchPreview,
): TrainingArea & { communityKey: string } {
  return {
    communityKey: community.communityKey,
    displayName: community.displayName,
    boundsCenter: community.boundsCenter,
    boundsRadiusM: community.boundsRadiusM,
    countryCode: community.countryCode?.toUpperCase(),
  };
}

function toArea(stored: StoredTrainingArea | null): TrainingArea | null {
  return stored && "communityKey" in stored ? stored : null;
}
