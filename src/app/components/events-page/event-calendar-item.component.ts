import { NgTemplateOutlet } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  LOCALE_ID,
} from "@angular/core";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";
import { AnalyticsService } from "../../services/analytics.service";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import type { EventDiscoveryItem } from "../../services/search.service";
import {
  eventCountryFlag,
  eventCountryName,
} from "../../shared/event-calendar-filters";
import { eventCountry, eventRegion, eventRegionColor } from "./event-region";
import { eventDiscoveryAccessibleLabel } from "./event-discovery-accessibility";
import {
  eventCalendarLogoSrc,
  EventCalendarThumbnailComponent,
} from "./event-calendar-thumbnail.component";
import { EventHostLineComponent } from "../event-host-line/event-host-line.component";

@Component({
  selector: "app-event-calendar-item",
  imports: [
    NgTemplateOutlet,
    MatIconModule,
    RouterLink,
    EventCalendarThumbnailComponent,
    EventHostLineComponent,
  ],
  templateUrl: "./event-calendar-item.component.html",
  styleUrl: "./event-calendar-item.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[style.grid-column]": "gridColumn()",
    "[style.grid-row]": "gridRow()",
    "[class.is-compact]": "compact()",
    "[style.--event-region-color]": "regionColor()",
    "[attr.aria-hidden]": "compact() ? 'true' : null",
  },
})
export class EventCalendarItemComponent {
  private readonly _dateTime = inject(DateTimeFormatService);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _locale = inject(LOCALE_ID);

  readonly event = input.required<EventDiscoveryItem>();
  readonly startColumn = input.required<number>();
  readonly span = input.required<number>();
  readonly lane = input.required<number>();
  readonly nowSeconds = input.required<number>();
  readonly continuesBefore = input(false);
  readonly continuesAfter = input(false);
  /**
   * A thin bar for narrow calendars: name only, no thumbnail or counts. It is
   * decorative there; tapping passes through to the day, whose agenda lists
   * the events with full names, and the day cell carries the spoken summary.
   */
  readonly compact = input(false);
  /** "_blank" inside a frame, so an event does not open in the frame itself. */
  readonly linkTarget = input<"_blank" | null>(null);

  readonly gridColumn = computed(
    () => `${this.startColumn()} / span ${this.span()}`,
  );
  readonly gridRow = computed(() => String(this.lane() + 2));
  readonly regionColor = computed(() =>
    eventRegionColor(eventRegion(this.event())),
  );
  private readonly _country = computed(() => eventCountry(this.event()));
  readonly flag = computed(() => eventCountryFlag(this._country() ?? ""));
  readonly hasLogo = computed(() => !!eventCalendarLogoSrc(this.event()));
  readonly route = computed(() => [
    "/events",
    this.event().slug ?? this.event().id,
  ]);
  readonly isLive = computed(() => {
    const now = this.nowSeconds();
    return now >= this.event().startSeconds && now <= this.event().endSeconds;
  });
  readonly isPast = computed(
    () => this.event().endSeconds < this.nowSeconds(),
  );
  /** Says in words what the bar's colour shows; nothing for upcoming events. */
  readonly stateLabel = computed(() => {
    if (this.event().lifecycleStatus === "cancelled") {
      return $localize`:@@events.calendar.state_cancelled:Cancelled:`;
    }
    if (this.isLive()) return $localize`:@@events.calendar.state_live:Live:`;
    if (this.isPast()) return $localize`:@@events.calendar.state_past:Past:`;
    return "";
  });
  readonly accessibleLabel = computed(() => {
    const event = this.event();
    const date =
      event.timing?.mode === "date_only"
        ? this._dateTime.format(
            new Date(`${event.timing.start_date}T12:00:00.000Z`),
            { dateStyle: "full", timeZone: "UTC" },
          )
        : this._dateTime.format(event.startSeconds * 1000, {
            dateStyle: "full",
            timeZone: event.timeZone,
          });
    const country = this._country();
    const label = eventDiscoveryAccessibleLabel(
      event,
      date,
      country && eventCountryName(country, this._locale),
    );
    return [this.stateLabel(), label].filter(Boolean).join(" ");
  });

  trackClick(): void {
    const event = this.event();
    this._analytics.trackEvent("event_calendar_item_clicked", {
      event_id: event.id,
      event_slug: event.slug ?? null,
      month_span_days: this.span(),
    });
  }
}
