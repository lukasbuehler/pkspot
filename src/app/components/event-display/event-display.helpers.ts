import { eventPlaceCopy } from "../../localization/entity-copy";
import { Event as PkEvent } from "../../../db/models/Event";
import {
  AnyMedia,
  ExternalImage,
  ExternalVideo,
  StorageImage,
  StorageVideo,
} from "../../../db/models/Media";
import { MediaType } from "../../../db/models/Interfaces";
import { MediaSchema } from "../../../db/schemas/Media";
import type { EventCategory } from "../../../db/schemas/EventSchema";
import { isFirstPartyStorageUrl } from "../../utils/first-party-media-url";
import { DateTimeFormatService } from "../../services/date-time-format.service";

export type EventStatus = "upcoming" | "live" | "past";
export type EventStatusLabelContext = "default" | "compact" | "mapIsland";

export function eventMediaFromSchema(media: MediaSchema): AnyMedia {
  if (media.isInStorage) {
    return media.type === MediaType.Video
      ? StorageVideo.fromSchema(media)
      : StorageImage.fromSchema(media);
  }

  return media.type === MediaType.Video
    ? new ExternalVideo(
        media.src,
        media.uid,
        media.attribution,
        media.origin,
        media.isReported,
        media.source_page_url,
        media.attribution_text,
      )
    : new ExternalImage(
        media.src,
        media.uid,
        media.attribution,
        media.origin,
        media.isReported,
        media.source_page_url,
        media.attribution_text,
      );
}

export function eventImageDisplaySrc(
  src: string | undefined,
): string | undefined {
  if (!src) return undefined;
  try {
    return new StorageImage(src).getSrc(800);
  } catch {
    return src;
  }
}

function eventImageMedia(src: string): StorageImage | ExternalImage {
  try {
    return new StorageImage(src);
  } catch {
    return new ExternalImage(src);
  }
}

export function eventHeroMedia(event: PkEvent): AnyMedia[] {
  const media = [
    ...(event.bannerSrc ? [eventImageMedia(event.bannerSrc)] : []),
    ...event.media.map(eventMediaFromSchema),
    ...event.inlineSpots
      .flatMap((spot) => spot.images ?? [])
      .map((src) => eventImageMedia(src)),
  ];
  const seen = new Set<string>();
  return media.filter((item) => {
    if (seen.has(item.baseSrc)) return false;
    seen.add(item.baseSrc);
    return true;
  });
}

export function isRemoteExternalMedia(
  media: AnyMedia,
): media is ExternalImage | ExternalVideo {
  if (
    !(media instanceof ExternalImage || media instanceof ExternalVideo) ||
    media.userId === "streetview" ||
    isFirstPartyStorageUrl(media.src)
  ) {
    return false;
  }

  try {
    const url = new URL(media.src);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * No venue is known yet, so the map point is only the middle of the town.
 * Members plan community sessions on an exact meeting point.
 */
export function isEventVenuePending(event: PkEvent): boolean {
  return (
    event.listingTier !== "community" &&
    !event.venueString &&
    // Search results leave out inline Spots and only carry this summary.
    !event.hasVenueSpot &&
    event.spotIds.length === 0 &&
    event.inlineSpots.length === 0
  );
}

export function eventVenueLine(event: PkEvent): string {
  const place = [event.venueString, eventPlaceCopy(event).label]
    .filter(Boolean)
    .join(", ");
  const announceable =
    isEventVenuePending(event) &&
    event.status() !== "past" &&
    event.lifecycleStatus !== "cancelled";
  if (place && !announceable) return place;
  return [place, $localize`:@@event.venue_tba:Venue to be announced`]
    .filter(Boolean)
    .join(" · ");
}

export function eventScheduleLabel(
  event: PkEvent,
  dateTime: DateTimeFormatService,
  dateStyle: "short" | "long" = "long",
  showUnknownTime = true,
): string {
  if (event.timing?.mode === "date_only") {
    const start = utcNoonForDateKey(event.timing.start_date);
    const end = utcNoonForDateKey(
      event.timing.end_date ?? event.timing.start_date,
    );
    const range = dateTime.formatDateRange(start, end, dateStyle, "UTC");
    if (!showUnknownTime) return range;
    return $localize`:@@event.timing.date_only_label:${range} · Time to be announced`;
  }
  if (event.timing?.mode === "open_end") {
    const start = dateTime.format(event.start, {
      dateStyle: dateStyle === "long" ? "full" : "medium",
      timeStyle: "short",
      timeZone: event.timeZone,
    });
    return $localize`:@@event.timing.open_end_label:${start} · Open end`;
  }
  return dateTime.formatDateRange(
    event.start,
    event.end,
    dateStyle,
    event.timeZone,
  );
}

function utcNoonForDateKey(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day, 12));
}

export function relativeFromNow(target: Date, locale: string): string {
  const diffMs = target.getTime() - Date.now();
  if (diffMs <= 0) {
    return $localize`:@@events.now_or_past:now`;
  }

  const formatter = new Intl.RelativeTimeFormat(locale, {
    numeric: "always",
  });

  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 48) {
    return hours >= 2
      ? formatter.format(hours, "hour")
      : formatter.format(1, "hour");
  }

  const days = Math.max(1, Math.round(diffMs / 86_400_000));
  if (days < 14) {
    return formatter.format(days, "day");
  }

  const weeks = Math.round(days / 7);
  if (weeks < 8) {
    return formatter.format(weeks, "week");
  }

  const months = Math.round(days / 30);
  return formatter.format(months, "month");
}

function capitalizeFirstLetter(value: string): string {
  return value.length > 0
    ? value.charAt(0).toLocaleUpperCase() + value.slice(1)
    : value;
}

export function promotedEventLabel(context: "full" | "short" = "full"): string {
  if (context === "short") {
    return $localize`:@@events.sponsored.short:Promoted`;
  }
  return $localize`:@@event_card.sponsored:Promoted Event`;
}

export function eventStatusLabel(
  event: Pick<PkEvent, "start" | "end" | "timing">,
  status: EventStatus,
  locale: string,
  context: EventStatusLabelContext = "default",
): string {
  if (status === "past") {
    return $localize`:@@events.status.past:Past event`;
  }

  const target = status === "live" ? event.end : event.start;
  const relative = relativeFromNow(target, locale);
  if (status === "live") {
    if (context === "mapIsland") {
      return $localize`:@@map_island.event_live:Live Event`;
    }
    if (event.timing?.mode === "open_end") {
      return $localize`:@@events.status.live_open_end:Ongoing — open end`;
    }
    if (event.timing?.mode === "date_only") {
      // No end time is known, so name the last day instead of a countdown.
      const lastDay = new Intl.DateTimeFormat(locale, {
        day: "numeric",
        month: "long",
        timeZone: "UTC",
      }).format(
        utcNoonForDateKey(event.timing.end_date ?? event.timing.start_date),
      );
      return $localize`:@@events.status.live_until_day:Ongoing — until ${lastDay}:LAST_DAY:`;
    }
    return $localize`:@@events.status.live_with_end:Ongoing — ends ${relative}`;
  }

  if (context === "compact") {
    return capitalizeFirstLetter(relative);
  }

  if (context === "mapIsland") {
    return $localize`:@@events.status.upcoming_event_relative:Event ${relative}`;
  }

  return $localize`:@@events.status.upcoming_starts:Starts ${relative}`;
}

/** Material Symbol for an event category, shared by event lists and pages. */
export function eventCategoryIcon(category: EventCategory | string): string {
  switch (category) {
    case "camp":
      return "camping";
    case "competition":
      return "trophy";
    case "jam":
      return "groups";
    case "workshop":
      return "school";
    case "show":
      return "theater_comedy";
    case "awards":
      return "workspace_premium";
    case "social":
      return "celebration";
    case "travel":
      return "directions_bus";
    default:
      return "sell";
  }
}
