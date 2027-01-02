import { isPlatformBrowser } from "@angular/common";
import { inject, Injectable, PLATFORM_ID, signal } from "@angular/core";
import type {
  BorderSource,
  CommunityBorderSchema,
} from "../../db/schemas/CommunityPageSchema";
import {
  communityBorderQuery,
  decodeRing,
} from "../../db/utils/community-border";
import { boundsAroundCircle } from "../shared/map-embed";
import { ConsentService } from "./consent.service";
import { GEO_URL } from "./geo-worker";
import { SearchService } from "./search.service";

export type { BorderSource };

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
 * What the map shows when a community opens: its border. Where the border of a
 * town reaches far beyond the Spots, only the part around them, so they do not
 * end up as one dot. Without a border, the circle around the Spots.
 */
export function communityViewBounds(
  community: {
    scope?: string;
    center: google.maps.LatLngLiteral;
    radiusM: number;
  },
  box: google.maps.LatLngBoundsLiteral | null,
): google.maps.LatLngBoundsLiteral {
  const { center, radiusM } = community;
  const circle = boundsAroundCircle(center, radiusM);
  if (!box) return circle;
  if (community.scope === "country") return box;
  const around = boundsAroundCircle(center, radiusM * MAX_WIDTHS_OF_CIRCLE);
  const view = {
    north: Math.min(box.north, around.north),
    south: Math.max(box.south, around.south),
    east: Math.min(box.east, around.east),
    west: Math.max(box.west, around.west),
  };
  return view.north > view.south && view.east > view.west ? view : circle;
}

interface InFlightOutline {
  promise: Promise<CommunityOutline | null>;
  controller: AbortController;
  waiters: number;
}

/**
 * The borders of communities, from two places. Our own geo Worker has the exact
 * border of a country or of the joined towns of a community, for the one that is
 * open. Every community also carries a coarse copy, for the overview and until
 * the exact one has loaded. Without an address of the Worker, communities keep
 * their circle.
 */
@Injectable({ providedIn: "root" })
export class CommunityOutlineService {
  private readonly _enabled = !!GEO_URL && isPlatformBrowser(inject(PLATFORM_ID));
  private readonly _hasConsent = inject(ConsentService).hasConsent;
  private readonly _resolved = new Map<string, CommunityOutline | null>();
  private readonly _inFlight = new Map<string, InFlightOutline>();

  private readonly _search = inject(SearchService);
  private readonly _coarse = signal<
    ReadonlyMap<string, CommunityOutline | null>
  >(new Map());
  private readonly _coarseRequested = new Set<string>();
  private readonly _decoded = new WeakMap<
    CommunityBorderSchema,
    CommunityOutline
  >();

  /**
   * Whether borders can be shown at all. Not until the visitor agrees: framed
   * pages and the page behind the welcome dialog contact nobody before that.
   */
  available(): boolean {
    return this._enabled && this._hasConsent();
  }

  /**
   * What to load for the exact border of a community. Null without a border to
   * load. Previews have no towns, but the query that their border came from.
   */
  query(
    community: Parameters<typeof communityBorderQuery>[0] & {
      borderQuery?: string;
    },
  ): string | null {
    if (!this.available()) return null;
    return communityBorderQuery(community) ?? community.borderQuery ?? null;
  }

  /** The coarse border that a community page carries. */
  decode(border: CommunityBorderSchema): CommunityOutline {
    const known = this._decoded.get(border);
    if (known) return known;
    const outline = {
      bounds: border.box,
      paths: border.rings.map(decodeRing),
      sources: border.sources,
    };
    this._decoded.set(border, outline);
    return outline;
  }

  /** Undefined until `loadCoarse` has an answer, null when there is no border. */
  coarse(communityKey: string): CommunityOutline | null | undefined {
    return this._coarse().get(communityKey);
  }

  /** Loads the coarse borders of many communities, each of them once. */
  async loadCoarse(communityKeys: readonly string[]): Promise<void> {
    if (!this.available()) return;
    const missing = communityKeys.filter(
      (key) => !this._coarseRequested.has(key),
    );
    if (!missing.length) return;
    missing.forEach((key) => this._coarseRequested.add(key));
    const borders = await this._search
      .getCommunityBorders(missing)
      .catch((error: unknown) => {
        console.warn("The community borders could not be loaded", error);
        // Circles for now. The next look at these communities asks again.
        missing.forEach((key) => this._coarseRequested.delete(key));
        return new Map<string, CommunityBorderSchema>();
      });
    this._coarse.update((known) => {
      const next = new Map(known);
      for (const key of missing) {
        const border = borders.get(key);
        next.set(key, border ? this.decode(border) : null);
      }
      return next;
    });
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
