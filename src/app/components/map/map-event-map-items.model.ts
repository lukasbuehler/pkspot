import { Event as PkEvent } from "../../../db/models/Event";
import { MapPointMarker } from "../maps/map-overlays";
import { MapObjectMode } from "./map-object-mode.model";
import { getMapEventMarkerPriority } from "../map-page/map-island-event-ranking";
import {
  eventCategoryIcon,
  eventImageDisplaySrc,
} from "../event-display/event-display.helpers";

const eventMarkerBackgroundFallback = "var(--mat-sys-primary-container)";

export interface EventMapMarker extends MapPointMarker {
  previewEvent?: PkEvent;
  /** The event is open in the map's panel: its pin is larger and on top. */
  selected?: boolean;
}

/** Width and height of an event's pin in pixels, unless its marker says so. */
export const EVENT_PIN_SIZE = 36;
const SELECTED_EVENT_PIN_SIZE = 52;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Large while an event runs and in the two weeks before it, small when it is
 * more than two months away. By date alone: promotion decides which pin wins
 * a place on the map (see getMapEventMarkerPriority), not how big it is.
 */
export function eventPinSize(event: PkEvent, now: Date): number {
  const daysUntilStart = (event.start.getTime() - now.getTime()) / ONE_DAY_MS;
  if (daysUntilStart <= 14) return 44;
  return daysUntilStart <= 61 ? EVENT_PIN_SIZE : 28;
}

export interface VisibleEventMarkerParams {
  visibleEvents: readonly PkEvent[];
  /** Keeps its pin whatever is filtered, also once it lies out of view. */
  selectedEvent: PkEvent | null;
  mode: MapObjectMode;
  now: Date;
  /**
   * Keys of the open community (including communities merged into it). When
   * set, only events listed under one of them, or inside `communityArea`,
   * get pins.
   */
  communityKeys?: readonly string[] | null;
  /**
   * The open community's area. Events are not always tagged with every
   * community they lie in, so an event inside the drawn community circle keeps
   * its pin even without a matching key.
   */
  communityArea?: { center: { lat: number; lng: number }; radiusM: number } | null;
}

function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const toRad = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * The event's first type, like on its card and the filter chips above the map.
 * A calendar says more on a map than the card's tag when there is no type.
 */
function eventPinIcon(event: PkEvent): string {
  const category = event.eventCategories[0] ?? "other";
  return category === "other" ? "event" : eventCategoryIcon(category);
}

export function buildVisibleEventMarkers({
  visibleEvents,
  selectedEvent,
  mode,
  now,
  communityKeys,
  communityArea,
}: VisibleEventMarkerParams): EventMapMarker[] {
  const selectedEventId = selectedEvent?.id ?? null;
  const community = communityKeys?.length ? new Set(communityKeys) : null;

  const showsEvents = mode === "all" || mode === "events";

  const events = showsEvents
    ? visibleEvents.filter((event) => event.id !== selectedEventId)
    : [];
  if (selectedEvent) events.push(selectedEvent);

  return events
    .filter((event) => {
      if (event.id === selectedEventId) return Boolean(event.location);
      if (event.isPast(now)) return false;
      if (
        community &&
        !event.communityKeys.some((key) => community.has(key)) &&
        !(
          communityArea &&
          event.location &&
          distanceMeters(event.location, communityArea.center) <= communityArea.radiusM
        )
      ) {
        return false;
      }
      return Boolean(event.location);
    })
    .flatMap((event): EventMapMarker[] => {
      const location = event.location;
      if (!location) return [];
      const routeId = event.slug ?? event.id;
      const status = event.status(now);
      const selected = event.id === selectedEventId;
      const description = [event.venueString, event.localityLabel]
        .filter(Boolean)
        .join(", ");
      return [
        {
          id: `event:${routeId}`,
          name: event.name,
          description,
          location,
          icons: [eventPinIcon(event)],
          imageSrc: eventImageDisplaySrc(event.effectiveBadgeLogoSrc()),
          imageFit: event.effectiveBadgeLogoFit(),
          imageBackgroundColor:
            event.effectiveBadgeLogoBackgroundColor() ??
            eventMarkerBackgroundFallback,
          color: status === "live" ? "secondary" : "primary",
          type: "event",
          size: selected ? SELECTED_EVENT_PIN_SIZE : eventPinSize(event, now),
          forceFullMarker: true,
          priority: selected ? "required" : getMapEventMarkerPriority(event, now),
          previewEvent: event,
          selected,
        },
      ];
    });
}
