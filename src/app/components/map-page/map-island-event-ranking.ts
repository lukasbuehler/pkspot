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
 * getSpotPriority), so the map can compare the two when markers overlap.
 *
 * Every event follows one logistic curve over the days until its start:
 *
 *   priority = 120 + 980 / (1 + e^((d - lead) / (lead / 3)))
 *
 * `lead` is how many days ahead an event matters: 14, +3 with an
 * organization, +3 with a venue Spot, +30 while its promotion is active
 * (phased in over the promotion's first week). These extras move the curve
 * earlier instead of adding points, so they also count for little far away
 * and fully close to the start. Because midpoint and width scale together,
 * every event reaches 120 + 980 × 0.953 = 1054 at its start, above the Spot
 * maximum of 999, and approaches 1100 while live.
 *
 *   days until start      8 mo  58  45  30  21   14    7  start
 *   bare (lead 14)         120 120 121 151 299  610  921  1054
 *   org + venue (20)       120 123 143 299 573  817  978  1054
 *   + active promo (50)    120 495 683 873 954  999 1031  1054
 *
 * An event 8 months away loses to almost every Spot; a promoted one climbs
 * from the start of its promotion.
 */
const EVENT_PRIORITY_FLOOR = 120;
const EVENT_PRIORITY_RANGE = 980;
const EVENT_BASE_LEAD_DAYS = 14;
const EVENT_ORGANIZATION_LEAD_DAYS = 3;
const EVENT_VENUE_LEAD_DAYS = 3;
const EVENT_PROMO_LEAD_DAYS = 30;
const EVENT_PROMO_PHASE_IN_DAYS = 7;
/** Midpoint divided by width; fixes the value at the start at 0.953. */
const EVENT_LEAD_TO_WIDTH = 3;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** Days ahead of its start at which an event is halfway up its curve. */
export function getEventLeadDays(event: PkEvent, now: Date = new Date()): number {
  let lead = EVENT_BASE_LEAD_DAYS;
  if (event.hasOrganization) lead += EVENT_ORGANIZATION_LEAD_DAYS;
  if (event.hasVenueSpot) lead += EVENT_VENUE_LEAD_DAYS;
  if (event.isPromotable(now)) {
    const promoStart = event.promoStartsAt ?? event.start;
    const daysPromoted = (now.getTime() - promoStart.getTime()) / ONE_DAY_MS;
    lead +=
      EVENT_PROMO_LEAD_DAYS *
      Math.min(1, Math.max(0, daysPromoted / EVENT_PROMO_PHASE_IN_DAYS));
  }
  return lead;
}

/** 0 far ahead, 0.953 at the start, towards 1 while the event runs. */
export function getEventTimeliness(
  daysUntilStart: number,
  leadDays: number,
): number {
  const width = leadDays / EVENT_LEAD_TO_WIDTH;
  return 1 / (1 + Math.exp((daysUntilStart - leadDays) / width));
}

export function getMapEventMarkerPriority(
  event: PkEvent,
  now: Date = new Date(),
): number {
  const daysUntilStart = (event.start.getTime() - now.getTime()) / ONE_DAY_MS;
  const timeliness = getEventTimeliness(
    daysUntilStart,
    getEventLeadDays(event, now),
  );
  return Math.round(EVENT_PRIORITY_FLOOR + EVENT_PRIORITY_RANGE * timeliness);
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
