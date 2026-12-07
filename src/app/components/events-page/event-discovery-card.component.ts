import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  LOCALE_ID,
} from "@angular/core";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import { EventHostLineComponent } from "../event-host-line/event-host-line.component";
import { RouterLink } from "@angular/router";
import type { EventSearchPreview } from "../../services/search.service";
import type { SeriesDocument } from "../../services/firebase/firestore/series.service";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import { AnalyticsService } from "../../services/analytics.service";
import {
  eventCategoryIcon,
  eventImageDisplaySrc,
  eventStatusLabel,
} from "../event-display/event-display.helpers";
import { EventRsvpComponent } from "../event-rsvp/event-rsvp.component";
import { MediaPlaceholderComponent } from "../media-placeholder/media-placeholder.component";
import { eventDiscoveryAccessibleLabel } from "./event-discovery-accessibility";

@Component({
  selector: "app-event-discovery-card",
  imports: [
    EventHostLineComponent,
    MatCardModule,
    MatIconModule,
    RouterLink,
    EventRsvpComponent,
    MediaPlaceholderComponent,
  ],
  templateUrl: "./event-discovery-card.component.html",
  styleUrl: "./event-discovery-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.compact]": "compact()",
  },
})
export class EventDiscoveryCardComponent {
  private readonly _dateTime = inject(DateTimeFormatService);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _locale = inject(LOCALE_ID);

  readonly event = input.required<EventSearchPreview>();
  readonly seriesById = input<Record<string, SeriesDocument>>({});
  readonly compact = input(false);
  /**
   * Set for the card whose banner is likely the largest thing on the page.
   * That banner loads at once, with high priority, instead of lazily.
   */
  readonly priority = input(false);
  /** `_blank` opens PK Spot in a new tab, as embeds on partner sites need. */
  readonly linkTarget = input<"_blank" | null>(null);

  readonly route = computed(() => [
    "/events",
    this.event().slug ?? this.event().id,
  ]);
  readonly dataIssue = computed(() => {
    const event = this.event();
    const needsTimeZone = event.timing?.mode !== "date_only";
    if (needsTimeZone && !event.timeZone && event.startSeconds === undefined) {
      return $localize`Local time zone and start time are missing`;
    }
    if (needsTimeZone && !event.timeZone && event.endSeconds === undefined) {
      return $localize`Local time zone and end time are missing`;
    }
    if (needsTimeZone && !event.timeZone) return $localize`Local time zone missing`;
    if (
      event.startSeconds === undefined ||
      event.endSeconds === undefined
    ) {
      return $localize`Start or end time missing`;
    }
    return null;
  });
  readonly start = computed(() => {
    const seconds = this.event().startSeconds;
    return seconds === undefined ? null : new Date(seconds * 1000);
  });
  readonly end = computed(() => {
    const seconds = this.event().endSeconds;
    return seconds === undefined ? null : new Date(seconds * 1000);
  });
  readonly dateRange = computed(() => {
    const event = this.event();
    if (event.timing?.mode === "date_only") {
      const start = new Date(`${event.timing.start_date}T12:00:00.000Z`);
      const end = new Date(
        `${event.timing.end_date ?? event.timing.start_date}T12:00:00.000Z`,
      );
      const range = this._dateTime.formatDateRange(start, end, "long", "UTC");
      return $localize`:@@event.timing.date_only_label:${range} · Time to be announced`;
    }
    const start = this.start();
    const end = this.end();
    if (!start || !end || !event.timeZone) return null;
    if (event.timing?.mode === "open_end") {
      const formatted = this._dateTime.format(start, {
        dateStyle: "full",
        timeStyle: "short",
        timeZone: event.timeZone,
      });
      return $localize`:@@event.timing.open_end_label:${formatted} · Open end`;
    }
    const inclusiveEnd = new Date(
      Math.max(start.getTime(), end.getTime() - 1),
    );
    return this._dateTime.formatDateRange(
      start,
      inclusiveEnd,
      "long",
      event.timeZone,
    );
  });
  readonly accessibleLabel = computed(() => {
    const event = this.event();
    const dateRange = this.dateRange();
    if (
      dateRange &&
      event.startSeconds !== undefined &&
      event.endSeconds !== undefined &&
      event.lifecycleStatus &&
      event.rsvpCounts
    ) {
      return eventDiscoveryAccessibleLabel(
        {
          ...event,
          startSeconds: event.startSeconds,
          endSeconds: event.endSeconds,
          timeZone: event.timeZone,
          lifecycleStatus: event.lifecycleStatus,
          rsvpCounts: event.rsvpCounts,
        },
        dateRange,
      );
    }
    return [
      event.name,
      this.dataIssue(),
      event.venueString,
      event.localityString,
    ]
      .filter(Boolean)
      .join("; ");
  });
  readonly status = computed<"upcoming" | "live" | "past" | "invalid">(() => {
    if (this.dataIssue()) return "invalid";
    const start = this.start();
    const end = this.end();
    if (!start || !end) return "invalid";
    const now = Date.now();
    if (now < start.getTime()) return "upcoming";
    if (now > end.getTime()) return "past";
    return "live";
  });
  /** Green "Ongoing" line, shown only while the event is happening. */
  readonly liveLabel = computed(() => {
    const start = this.start();
    const end = this.end();
    if (this.status() !== "live" || !start || !end) return null;
    if (this.event().lifecycleStatus === "cancelled") return null;
    return eventStatusLabel(
      { start, end, timing: this.event().timing },
      "live",
      this._locale,
    );
  });
  /** Day and short month for the cover fallback, in the event's time zone. */
  readonly coverDate = computed(() => {
    const event = this.event();
    const dateOnly = event.timing?.mode === "date_only";
    const start = dateOnly
      ? new Date(`${event.timing!.start_date}T12:00:00.000Z`)
      : this.start();
    const timeZone = dateOnly ? "UTC" : event.timeZone;
    if (!start || !timeZone) return null;
    return {
      day: this._dateTime.format(start, { day: "numeric", timeZone }),
      month: this._dateTime.format(start, { month: "short", timeZone }),
    };
  });
  readonly coverIcon = computed(() =>
    eventCategoryIcon(this.event().eventCategories[0] ?? "other"),
  );
  readonly imageSrc = computed(() =>
    eventImageDisplaySrc(this.event().bannerSrc),
  );
  readonly seriesBadges = computed(() =>
    this.event().seriesIds.map((id) => ({
      id,
      label: this.seriesById()[id]?.name ?? seriesFallbackLabel(id),
      initials: seriesInitials(
        this.seriesById()[id]?.name ?? seriesFallbackLabel(id),
      ),
      logoSrc: eventImageDisplaySrc(this.seriesById()[id]?.logo_src),
      background:
        this.seriesById()[id]?.logo_background_color ??
        "var(--mat-sys-surface-container-high)",
    })),
  );
  readonly locationLabel = computed(() =>
    [this.event().venueString, this.event().localityString]
      .filter(Boolean)
      .join(", ") ||
    $localize`:@@event.venue_tba:Venue to be announced`,
  );

  trackClick(): void {
    const event = this.event();
    this._analytics.trackEvent("event_card_clicked", {
      event_id: event.id,
      event_slug: event.slug ?? null,
      event_name: event.name,
      event_status: this.status(),
      action: "navigate",
      select_mode: false,
      is_promoted: event.isSponsored,
      external_provider: event.externalProvider ?? null,
      surface: "events_discovery",
    });
  }
}

function seriesFallbackLabel(seriesId: string): string {
  return seriesId
    .split("-")
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
}

/** Up to two initials, so a series without a logo still fits its badge. */
function seriesInitials(label: string): string {
  const words = label.split(/[\s-]+/u).filter(Boolean);
  const letters =
    words.length > 1
      ? words.slice(0, 2).map((word) => word[0])
      : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase();
}
