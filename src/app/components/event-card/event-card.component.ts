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
import { Event as PkEvent } from "../../../db/models/Event";
import { localizedLocalityLabel } from "../../../scripts/LocalizedPlaceLabels";
import type { EventSearchPreview } from "../../services/search.service";
import type { SeriesDocument } from "../../services/firebase/firestore/series.service";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import { seriesBadge } from "../event-display/series-badge";
import { AnalyticsService } from "../../services/analytics.service";
import {
  eventCategoryIcon,
  eventImageDisplaySrc,
  eventStatusLabel,
  promotedEventLabel,
} from "../event-display/event-display.helpers";
import { eventPriceLabel } from "../event-display/event-price";
import { EventRsvpComponent } from "../event-rsvp/event-rsvp.component";
import { MediaPlaceholderComponent } from "../media-placeholder/media-placeholder.component";
import { eventDiscoveryAccessibleLabel } from "../events-page/event-discovery-accessibility";
import { eventSearchPreviewFromEvent } from "../events-page/event-search-preview-from-event";

/** The one card for an event, in every list, grid and map preview. */
@Component({
  selector: "app-event-card",
  imports: [
    EventHostLineComponent,
    MatCardModule,
    MatIconModule,
    RouterLink,
    EventRsvpComponent,
    MediaPlaceholderComponent,
  ],
  templateUrl: "./event-card.component.html",
  styleUrl: "./event-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.compact]": "compact()",
  },
})
export class EventCardComponent {
  private readonly _dateTime = inject(DateTimeFormatService);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _locale = inject(LOCALE_ID);

  /** Search results are previews; pages that loaded the event pass the model. */
  readonly event = input.required<
    EventSearchPreview,
    EventSearchPreview | PkEvent
  >({
    transform: (event) =>
      event instanceof PkEvent ? eventSearchPreviewFromEvent(event) : event,
  });
  readonly seriesById = input<Record<string, SeriesDocument>>({});
  readonly compact = input(false);
  readonly showRsvp = input(true);
  /**
   * Set for the card whose banner is likely the largest thing on the page.
   * That banner loads at once, with high priority, instead of lazily.
   */
  readonly priority = input(false);
  /** For administrators: names what an event lacks to be listed. */
  readonly showDataIssues = input(false);
  /** Names the list in the analytics event of a click, such as the events page. */
  readonly surface = input<string | null>(null);
  /** `_blank` opens PK Spot in a new tab, as embeds on partner sites need. */
  readonly linkTarget = input<"_blank" | null>(null);

  readonly route = computed(() => [
    "/events",
    this.event().slug ?? this.event().id,
  ]);
  readonly dataIssue = computed(() => {
    if (!this.showDataIssues()) return null;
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
  /**
   * Copies of events on Spots and community pages had no time zone before
   * January 2027. All-day events are stored as UTC days, so UTC names the right
   * days until Functions have renewed those copies. Administrators see the gap
   * itself, not a day that may be wrong.
   */
  private readonly _timeZone = computed(
    () => this.event().timeZone ?? (this.showDataIssues() ? null : "UTC"),
  );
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
      return this._dateTime.formatDateRange(start, end, "long", "UTC");
    }
    const start = this.start();
    const end = this.end();
    if (!start || !end) return null;
    if (event.timing?.mode === "open_end") {
      const formatted = this._dateTime.format(start, {
        dateStyle: "full",
        timeStyle: "short",
        timeZone: event.timeZone,
      });
      return $localize`:@@event.timing.open_end_label:${formatted} · Open end`;
    }
    const timeZone = this._timeZone();
    if (!timeZone) return null;
    const inclusiveEnd = new Date(
      Math.max(start.getTime(), end.getTime() - 1),
    );
    return this._dateTime.formatDateRange(
      start,
      inclusiveEnd,
      "long",
      timeZone,
    );
  });
  readonly promotedLabel = promotedEventLabel("short");

  /** The link's label replaces the text of the card, so it names all of it. */
  readonly accessibleLabel = computed(() =>
    [
      this.event().isSponsored && this.promotedLabel,
      this.event().isDraft && $localize`:@@event_card.draft:Draft`,
      this.event().lifecycleStatus === "cancelled" && $localize`Cancelled`,
      this.liveLabel(),
      this._summaryLabel(),
      this.priceLabel(),
    ]
      .filter(Boolean)
      .join(", "),
  );
  private readonly _summaryLabel = computed(() => {
    const event = this.event();
    const dateRange = this.dateRange();
    if (
      !this.dataIssue() &&
      dateRange &&
      event.startSeconds !== undefined &&
      event.endSeconds !== undefined &&
      event.lifecycleStatus &&
      event.rsvpCounts
    ) {
      return eventDiscoveryAccessibleLabel(
        {
          ...event,
          localityString: this._localityLabel(),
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
      this._localityLabel(),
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
    const timeZone = dateOnly ? "UTC" : this._timeZone();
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
    this.event().seriesIds.map((id) => seriesBadge(id, this.seriesById()[id])),
  );
  /** What it costs, as long as that can still matter to someone. */
  readonly priceLabel = computed(() =>
    this.status() === "past" || this.event().lifecycleStatus === "cancelled"
      ? null
      : eventPriceLabel(this.event(), this._locale),
  );
  private readonly _localityLabel = computed(() =>
    localizedLocalityLabel(
      this.event().localityString,
      this.event().placeNames,
      this._locale,
    ),
  );
  readonly locationLabel = computed(() =>
    [this.event().venueString, this._localityLabel()]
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
      ...(this.surface() ? { surface: this.surface() } : {}),
    });
  }
}
