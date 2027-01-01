import {
  Injectable,
  PLATFORM_ID,
  afterNextRender,
  computed,
  inject,
  signal,
} from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { GeolocationService } from "./geolocation.service";
import { LocationAccessService } from "./location-access.service";
import { TownLookupService } from "./town-lookup.service";
import { TrainingAreaService } from "./training-area.service";

/** People rarely change the country, so it is not looked up on every visit. */
const LOOK_UP_AGAIN_AFTER_MS = 12 * 60 * 60 * 1_000;

/**
 * The country a person is in, to show what is close to them first. Known only
 * when they switched device location on or chose a training area: this never
 * asks for a permission and never guesses.
 */
@Injectable({ providedIn: "root" })
export class HomeCountryService {
  private readonly _locationAccess = inject(LocationAccessService);
  private readonly _geolocation = inject(GeolocationService);
  private readonly _townLookup = inject(TownLookupService);
  private readonly _trainingArea = inject(TrainingAreaService);
  private readonly _isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  /** The server does not know the country, so the first render does without it. */
  private readonly _rendered = signal(false);
  private _lookingUp = false;

  /** Uppercase ISO code, or null. */
  readonly countryCode = computed(() =>
    this._rendered()
      ? (this._locationAccess.lastCountry()?.code ??
        this._trainingArea.countryCode())
      : null,
  );

  constructor() {
    afterNextRender(() => this._rendered.set(true));
  }

  /**
   * Pages that use the country call this on every visit: location access can be
   * switched on meanwhile, and the app can stay open for days.
   */
  async refresh(): Promise<void> {
    if (this._lookingUp) return;
    this._lookingUp = true;
    try {
      await this._lookUp();
    } finally {
      this._lookingUp = false;
    }
  }

  private async _lookUp(): Promise<void> {
    const last = this._locationAccess.lastCountry();
    if (
      !this._isBrowser ||
      !this._locationAccess.enabled() ||
      (last && Date.now() - last.atMs < LOOK_UP_AGAIN_AFTER_MS)
    ) {
      return;
    }
    // One position is enough here; only the map and the training page follow
    // the device.
    const position =
      this._geolocation.currentLocation() ??
      ((await this._geolocation.checkPermissions())
        ? await this._geolocation.getCurrentPosition()
        : null);
    if (!position || !this._locationAccess.enabled()) return;
    // About 100 m, as on the training page: no more precise than needed.
    const town = await this._townLookup.getTown({
      lat: Number(position.location.lat.toFixed(3)),
      lng: Number(position.location.lng.toFixed(3)),
    });
    if (town?.countryCode) this._locationAccess.rememberCountry(town.countryCode);
  }
}
