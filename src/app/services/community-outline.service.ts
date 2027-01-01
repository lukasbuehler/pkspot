import { isPlatformBrowser } from "@angular/common";
import { inject, Injectable, PLATFORM_ID } from "@angular/core";
import type { CommunityTownSchema } from "../../db/schemas/CommunityPageSchema";
import { boundsAroundCircle } from "../shared/map-embed";
import { ConsentService } from "./consent.service";
import { GEO_URL } from "./geo-worker";

/** Where a border comes from. The map has to credit it. */
export type BorderSource = "osm" | "os" | "census" | "abs";

export interface CommunityOutline {
  bounds: google.maps.LatLngBoundsLiteral;
  /** Rings of one polygon. Holes run the other way round. */
  paths: google.maps.LatLngLiteral[][];
  sources: BorderSource[];
}

/** The answer of `GET /v1/outline`, see geo/src/outline.ts. */
interface OutlineResponse {
  outline: {
    box: google.maps.LatLngBoundsLiteral;
    paths: number[][];
    sources: BorderSource[];
  } | null;
}

/** The map shows at most this many times the width of the area with Spots. */
const MAX_WIDTHS_OF_CIRCLE = 3;

/**
 * What the map shows when a community opens: its border. Where that reaches far
 * beyond the Spots, only the part around them, so they do not end up as one dot.
 */
export function communityViewBounds(
  center: google.maps.LatLngLiteral,
  radiusM: number,
  outline: CommunityOutline | null,
): google.maps.LatLngBoundsLiteral {
  const circle = boundsAroundCircle(center, radiusM);
  if (!outline) return circle;
  const around = boundsAroundCircle(center, radiusM * MAX_WIDTHS_OF_CIRCLE);
  const view = {
    north: Math.min(outline.bounds.north, around.north),
    south: Math.max(outline.bounds.south, around.south),
    east: Math.min(outline.bounds.east, around.east),
    west: Math.max(outline.bounds.west, around.west),
  };
  return view.north > view.south && view.east > view.west ? view : circle;
}

interface InFlightOutline {
  promise: Promise<CommunityOutline | null>;
  controller: AbortController;
  waiters: number;
}

/**
 * Loads the joined border of the towns in a community from our own geo Worker.
 * Where that has no address, communities keep their circle.
 */
@Injectable({ providedIn: "root" })
export class CommunityOutlineService {
  private readonly _enabled = !!GEO_URL && isPlatformBrowser(inject(PLATFORM_ID));
  private readonly _hasConsent = inject(ConsentService).hasConsent;
  private readonly _resolved = new Map<string, CommunityOutline | null>();
  private readonly _inFlight = new Map<string, InFlightOutline>();

  /**
   * The same towns always give the same text, so it also works as a key. Null
   * without a border to load, and until the visitor agrees: framed pages and the
   * page behind the welcome dialog contact nobody before that.
   */
  query(towns: readonly CommunityTownSchema[] | undefined): string | null {
    if (!this._enabled || !this._hasConsent() || !towns?.length) return null;
    return towns
      .map(({ geonames_id, near }) => `town=${geonames_id},${near[0]},${near[1]}`)
      .sort()
      .join("&");
  }

  /** Null when there is no border or it cannot be loaded; then the circle stays. */
  load(
    query: string,
    abortSignal?: AbortSignal,
  ): Promise<CommunityOutline | null> {
    if (abortSignal?.aborted) return Promise.resolve(null);
    if (this._resolved.has(query)) {
      return Promise.resolve(this._resolved.get(query) ?? null);
    }

    let entry = this._inFlight.get(query);
    if (!entry) {
      const controller = new AbortController();
      const created: InFlightOutline = {
        controller,
        waiters: 0,
        promise: Promise.resolve(null),
      };
      created.promise = this._fetch(query, controller.signal)
        .then((outline) => {
          if (this._resolved.size >= 50) this._resolved.clear();
          this._resolved.set(query, outline);
          return outline;
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) {
            console.warn("The community border could not be loaded", error);
          }
          return null;
        })
        .finally(() => {
          if (this._inFlight.get(query) === created) {
            this._inFlight.delete(query);
          }
        });
      this._inFlight.set(query, created);
      entry = created;
    }

    entry.waiters++;
    if (!abortSignal) return entry.promise;

    const activeEntry = entry;
    return new Promise<CommunityOutline | null>((resolve) => {
      const onAbort = () => {
        activeEntry.waiters--;
        if (activeEntry.waiters <= 0) {
          activeEntry.controller.abort();
          if (this._inFlight.get(query) === activeEntry) {
            this._inFlight.delete(query);
          }
        }
        resolve(null);
      };
      abortSignal.addEventListener("abort", onAbort, { once: true });
      activeEntry.promise.then((outline) => {
        abortSignal.removeEventListener("abort", onAbort);
        if (!abortSignal.aborted) resolve(outline);
      });
    });
  }

  private async _fetch(
    query: string,
    abortSignal: AbortSignal,
  ): Promise<CommunityOutline | null> {
    const response = await fetch(`${GEO_URL}/v1/outline?${query}`, {
      signal: AbortSignal.any([abortSignal, AbortSignal.timeout(10_000)]),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { outline } = (await response.json()) as OutlineResponse;
    return (
      outline && {
        bounds: outline.box,
        sources: outline.sources,
        paths: outline.paths.map((ring) =>
          ring.flatMap((lat, i) => (i % 2 ? [] : [{ lat, lng: ring[i + 1] }])),
        ),
      }
    );
  }
}
