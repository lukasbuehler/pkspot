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

/**
 * Loads the joined border of the towns in a community from our own geo Worker.
 * Where that has no address, communities keep their circle.
 */
@Injectable({ providedIn: "root" })
export class CommunityOutlineService {
  private readonly _enabled = !!GEO_URL && isPlatformBrowser(inject(PLATFORM_ID));
  private readonly _hasConsent = inject(ConsentService).hasConsent;
  private readonly _loaded = new Map<string, Promise<CommunityOutline | null>>();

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
  load(query: string): Promise<CommunityOutline | null> {
    let outline = this._loaded.get(query);
    if (!outline) {
      outline = this._fetch(query).catch((error: unknown) => {
        console.warn("The community border could not be loaded", error);
        // Try again the next time the community opens.
        this._loaded.delete(query);
        return null;
      });
      if (this._loaded.size >= 50) this._loaded.clear();
      this._loaded.set(query, outline);
    }
    return outline;
  }

  private async _fetch(query: string): Promise<CommunityOutline | null> {
    const response = await fetch(`${GEO_URL}/v1/outline?${query}`, {
      signal: AbortSignal.timeout(10_000),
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
