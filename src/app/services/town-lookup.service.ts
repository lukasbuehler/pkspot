import { Injectable, LOCALE_ID, inject } from "@angular/core";
import { isFiniteLatLngLiteral } from "../shared/map-coordinate-utils";
import { ConsentAwareService } from "./consent-aware.service";
import { GEO_URL } from "./geo-worker";

/** The answer of `POST /v1/reverse`, see geo/src/reverse.ts. */
interface ReverseResponse {
  match: {
    town: { name: string | null; nameEn: string | null; countryCode?: string };
  } | null;
}

export interface FoundTown {
  /** In this language. Null where our data has no name for the place. */
  name: string | null;
  /** Uppercase ISO code. */
  countryCode: string | null;
}

/** All languages of the app use the Latin script. */
const LATIN_LETTERS_ONLY = /^[\p{Script=Latin}\P{Letter}]+$/u;

/** Names the town at a position with our own town borders, never with Google's geocoder. */
@Injectable({ providedIn: "root" })
export class TownLookupService extends ConsentAwareService {
  private readonly _english = inject(LOCALE_ID).startsWith("en");
  private readonly _resolved = new Map<string, FoundTown | null>();
  private readonly _inFlight = new Map<string, Promise<FoundTown | null>>();

  /** Only the name of `getTown`. */
  async getTownName(
    location: google.maps.LatLngLiteral,
    abortSignal?: AbortSignal,
  ): Promise<string | null> {
    return (await this.getTown(location, abortSignal))?.name ?? null;
  }

  /**
   * The town at a position, or null. Callers round the position before they
   * ask: it leaves the device. The answer is kept for this session.
   */
  getTown(
    location: google.maps.LatLngLiteral,
    abortSignal?: AbortSignal,
  ): Promise<FoundTown | null> {
    if (
      !GEO_URL ||
      !this.hasConsent() ||
      !isFiniteLatLngLiteral(location) ||
      abortSignal?.aborted
    ) {
      return Promise.resolve(null);
    }
    const key = `${location.lat},${location.lng}`;
    if (this._resolved.has(key)) {
      return Promise.resolve(this._resolved.get(key) ?? null);
    }
    if (abortSignal) {
      // Isolate caller cancellation so aborting one caller does not fail another.
      return this._fetch(location, abortSignal)
        .then((result) => {
          this._cacheResolved(key, result);
          return result;
        })
        .catch(() => null);
    }
    let town = this._inFlight.get(key);
    if (!town) {
      town = this._fetch(location)
        .then((result) => {
          this._cacheResolved(key, result);
          return result;
        })
        .catch(() => null)
        .finally(() => {
          this._inFlight.delete(key);
        });
      this._inFlight.set(key, town);
    }
    return town;
  }

  private _cacheResolved(key: string, value: FoundTown | null): void {
    if (this._resolved.size >= 50) this._resolved.clear();
    this._resolved.set(key, value);
  }

  private async _fetch(
    { lat, lng }: google.maps.LatLngLiteral,
    abortSignal?: AbortSignal,
  ): Promise<FoundTown | null> {
    const timeout = AbortSignal.timeout(10_000);
    const signal = abortSignal ? AbortSignal.any([abortSignal, timeout]) : timeout;
    const response = await fetch(`${GEO_URL}/v1/reverse`, {
      method: "POST",
      // The position belongs in the body: addresses end up in logs.
      body: JSON.stringify({ lat, lng }),
      signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { match } = (await response.json()) as ReverseResponse;
    if (!match) return null;
    const { name, nameEn, countryCode } = match.town;
    return {
      name:
        !this._english && name && LATIN_LETTERS_ONLY.test(name)
          ? name
          : (nameEn ?? name),
      countryCode: countryCode || null,
    };
  }
}
