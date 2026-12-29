import { Injectable, LOCALE_ID, inject } from "@angular/core";
import { isFiniteLatLngLiteral } from "../shared/map-coordinate-utils";
import { ConsentAwareService } from "./consent-aware.service";
import { GEO_URL } from "./geo-worker";

/** The answer of `POST /v1/reverse`, see geo/src/reverse.ts. */
interface ReverseResponse {
  match: { town: { name: string | null; nameEn: string | null } } | null;
}

/** All languages of the app use the Latin script. */
const LATIN_LETTERS_ONLY = /^[\p{Script=Latin}\P{Letter}]+$/u;

/** Names the town at a position with our own town borders, never with Google's geocoder. */
@Injectable({ providedIn: "root" })
export class TownLookupService extends ConsentAwareService {
  private readonly _english = inject(LOCALE_ID).startsWith("en");
  private readonly _names = new Map<string, Promise<string | null>>();

  /**
   * The town's name in this language, or null. Callers round the position before
   * they ask: it leaves the device. The answer is kept for this session.
   */
  getTownName(location: google.maps.LatLngLiteral): Promise<string | null> {
    if (!GEO_URL || !this.hasConsent() || !isFiniteLatLngLiteral(location)) {
      return Promise.resolve(null);
    }
    const key = `${location.lat},${location.lng}`;
    let name = this._names.get(key);
    if (!name) {
      name = this._fetch(location).catch(() => {
        // An optional label must not block anything. Try again next time.
        this._names.delete(key);
        return null;
      });
      if (this._names.size >= 50) this._names.clear();
      this._names.set(key, name);
    }
    return name;
  }

  private async _fetch({ lat, lng }: google.maps.LatLngLiteral): Promise<string | null> {
    const response = await fetch(`${GEO_URL}/v1/reverse`, {
      method: "POST",
      // The position belongs in the body: addresses end up in logs.
      body: JSON.stringify({ lat, lng }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { match } = (await response.json()) as ReverseResponse;
    if (!match) return null;
    const { name, nameEn } = match.town;
    return !this._english && name && LATIN_LETTERS_ONLY.test(name)
      ? name
      : (nameEn ?? name);
  }
}
