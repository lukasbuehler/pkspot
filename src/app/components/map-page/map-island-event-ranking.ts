import { Event as PkEvent } from "../../../db/models/Event";
import type { EventBoundsSchema } from "../../../db/schemas/EventSchema";

export interface MapIslandEventRank {
  event: PkEvent;
  distanceToPromoCenterM: number;
  promoRadiusM: number;
  /**
   * 0 means the viewport is at the promo center; 1 means it is on the edge.
   * This keeps a 10 km offset inside a 20 km local promo from looking the
   * same as a 10 km offset inside a 500 km regional campaign.
   */
  normalizedCenterDistance: number;
}

/*
 * Event marker priority shares the Spot scale (Spots: 0–999, see
 * getSpotPriority), so the map can compare the two when markers overlap:
 *
 *   priority = base + organization + venue + active promotion + timeliness
 *
 * Timeliness is a logistic curve over the days until the start:
 *
 *   timeliness(d) = 800 / (1 + e^((d - 21) / 7))
 *
 *   days until start    8 weeks   30   21   14    7   start   live
 *   timeliness               5   173  400  585  705    762   →800
 *   priority (no boosts)   255   423  650  835  955   1012   →1050
 *
 * An event far away competes like an average Spot: one in 8 months loses to
 * a well-rated Spot (a 4.7 is at least 470). From about two weeks out it
 * beats almost every Spot, and from its start (base 250 + 762) it is above
 * the Spot maximum of 999, whatever its other fields.
 */
const EVENT_MARKER_PRIORITY_BASE = 250;
const EVENT_TIMELINESS_MAX_BOOST = 800;
const EVENT_TIMELINESS_MIDPOINT_DAYS = 21;
const EVENT_TIMELINESS_SCALE_DAYS = 7;
// An active (paid) promotion lifts an event above most Spots in its region
// weeks before the timeliness curve would.
const EVENT_PROMO_ACTIVE_BOOST = 400;
const EVENT_ORGANIZATION_BOOST = 35;
const EVENT_VENUE_BOOST = 50;
// Below the "required" marker priority (10 000).
const EVENT_MARKER_PRIORITY_CLAMP = 1999;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** Rises smoothly from 0 to 800 as the start nears; past the start ≈ 800. */
export function getEventTimelinessBoost(daysUntilStart: number): number {
  return (
    EVENT_TIMELINESS_MAX_BOOST /
    (1 +
      Math.exp(
        (daysUntilStart - EVENT_TIMELINESS_MIDPOINT_DAYS) /
          EVENT_TIMELINESS_SCALE_DAYS,
      ))
  );
}

export function getMapEventMarkerPriority(
  event: PkEvent,
  now: Date = new Date(),
): number {
  const daysUntilStart = (event.start.getTime() - now.getTime()) / ONE_DAY_MS;
  const score =
    EVENT_MARKER_PRIORITY_BASE +
    getEventTimelinessBoost(daysUntilStart) +
    (event.isPromotable(now) ? EVENT_PROMO_ACTIVE_BOOST : 0) +
    (event.hasOrganization ? EVENT_ORGANIZATION_BOOST : 0) +
    (event.hasVenueSpot ? EVENT_VENUE_BOOST : 0);

  return Math.max(
    0,
    Math.min(EVENT_MARKER_PRIORITY_CLAMP, Math.round(score)),
  );
}

export function rankMapPanelEvents(
  events: readonly PkEvent[],
  now: Date = new Date(),
): PkEvent[] {
  return [...events].sort((left, right) => {
    const statusDelta =
      getMapIslandStatusRank(left, now) - getMapIslandStatusRank(right, now);
    if (statusDelta !== 0) return statusDelta;

    const priorityDelta =
      getMapEventMarkerPriority(right, now) -
      getMapEventMarkerPriority(left, now);
    if (priorityDelta !== 0) return priorityDelta;

    const startDelta = left.start.getTime() - right.start.getTime();
    if (startDelta !== 0) return startDelta;

    return left.id.localeCompare(right.id);
  });
}

function getMapIslandStatusRank(event: PkEvent, now: Date): number {
  if (event.isLive(now)) return 0;
  if (event.isUpcoming(now)) return 1;
  return 2;
}

function viewportCenter(viewport: EventBoundsSchema): {
  lat: number;
  lng: number;
} {
  return {
    lat: (viewport.north + viewport.south) / 2,
    lng: (viewport.east + viewport.west) / 2,
  };
}

function rankMapIslandEvents(
  events: readonly PkEvent[],
  rankPoint: { lat: number; lng: number },
  isEligible: (event: PkEvent) => boolean,
  now: Date,
): MapIslandEventRank[] {
  return events
    .filter((event) => event.isPromotable(now) && isEligible(event))
    .map((event) => {
      const distanceToPromoCenterM =
        event.distanceFromPromoCenterMeters(rankPoint);
      const promoRadiusM = event.promoRadiusMeters();

      return {
        event,
        distanceToPromoCenterM,
        promoRadiusM,
        normalizedCenterDistance:
          promoRadiusM > 0
            ? distanceToPromoCenterM / promoRadiusM
            : Number.POSITIVE_INFINITY,
      };
    })
    .sort((left, right) => {
      const statusDelta =
        getMapIslandStatusRank(left.event, now) -
        getMapIslandStatusRank(right.event, now);
      if (statusDelta !== 0) return statusDelta;

      const startDelta =
        left.event.start.getTime() - right.event.start.getTime();
      if (startDelta !== 0) return startDelta;

      const normalizedDelta =
        left.normalizedCenterDistance - right.normalizedCenterDistance;
      if (normalizedDelta !== 0) return normalizedDelta;

      const radiusDelta = left.promoRadiusM - right.promoRadiusM;
      if (radiusDelta !== 0) return radiusDelta;

      return left.event.id.localeCompare(right.event.id);
    });
}

/**
 * Explain and rank active event promos for one map point.
 *
 * The map island intentionally uses a small lexicographic rule instead of a
 * hidden weighted score:
 * 1. The promo must be active and contain the viewport center.
 * 2. Prefer live events, then the event that starts sooner.
 * 3. Prefer the event whose viewport center sits deepest inside its promo
 *    region (`distance / radius`, lower is better).
 * 4. If equally central, prefer the smaller promo region (more specific).
 * 5. If still tied, prefer the stable event id.
 *
 * Returning the full rank rows keeps the decision inspectable in tests and
 * future debugging instead of collapsing the result straight to one event.
 */
export function rankMapIslandEventsForPoint(
  events: readonly PkEvent[],
  point: { lat: number; lng: number },
  now: Date = new Date(),
): MapIslandEventRank[] {
  return rankMapIslandEvents(
    events,
    point,
    (event) => event.containsPromoPoint(point),
    now,
  );
}

/**
 * Explain and rank active event promos for a visible map viewport.
 *
 * Eligibility uses viewport intersection so a promoted event remains surfaced
 * when its pin/region is visible near the edge of a zoomed-out map. Ranking
 * still measures from the viewport center to keep overlapping promos stable.
 */
export function rankMapIslandEventsForViewport(
  events: readonly PkEvent[],
  viewport: EventBoundsSchema,
  now: Date = new Date(),
): MapIslandEventRank[] {
  return rankMapIslandEvents(
    events,
    viewportCenter(viewport),
    (event) => event.intersectsViewport(viewport),
    now,
  );
}
