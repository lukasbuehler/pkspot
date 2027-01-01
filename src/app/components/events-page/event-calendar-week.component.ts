import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import { EventCalendarItemComponent } from "./event-calendar-item.component";
import {
  CALENDAR_VISIBLE_LANES,
  type EventCalendarDay,
  type EventCalendarWeek,
} from "./event-calendar.model";

/** One row of a month: its days, the events across them and what is hidden. */
@Component({
  selector: "app-event-calendar-week",
  imports: [MatButtonModule, MatIconModule, EventCalendarItemComponent],
  templateUrl: "./event-calendar-week.component.html",
  styleUrl: "./event-calendar-week.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.is-wide]": "wide()",
    "[style.--calendar-lanes]": "lanes()",
  },
})
export class EventCalendarWeekComponent {
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _injector = inject(Injector);
  private readonly _dateTime = inject(DateTimeFormatService);

  readonly week = input.required<EventCalendarWeek>();
  readonly selectedDay = input("");
  readonly wide = input(false);
  /** The days have room for a button that shows all events of the week. */
  readonly expandable = input(false);
  readonly nowSeconds = input.required<number>();
  /** The spoken summary of each day, by day key. */
  readonly dayLabels = input.required<Record<string, string>>();
  /** The name of a month, by the key of its first day. */
  readonly monthLabels = input<Record<string, string>>({});
  /** Months shown one at a time fade the days that belong to the next one. */
  readonly fadeOutsideMonth = input(false);
  readonly linkTarget = input<"_blank" | null>(null);

  readonly daySelected = output<string>();

  /** The day whose button expanded the week. It keeps the button to collapse it. */
  private readonly _expandedFrom = signal<string | null>(null);
  readonly expanded = computed(
    () =>
      this.expandable() &&
      this._expandedFrom() !== null &&
      this.week().laneCount > CALENDAR_VISIBLE_LANES,
  );
  readonly lanes = computed(() =>
    this.expanded() ? this.week().laneCount : CALENDAR_VISIBLE_LANES,
  );
  readonly segments = computed(() =>
    this.expanded() ? this.week().allSegments : this.week().segments,
  );
  /** The days with a button or, in calendars too narrow for it, a count. */
  readonly overflow = computed(() =>
    this.week()
      .days.map((day, index) => ({ day, column: index + 1 }))
      .filter(({ day }) =>
        this.expanded()
          ? day.key === this._expandedFrom()
          : day.hiddenEventCount > 0,
      )
      .map(({ day, column }) => ({
        key: day.key,
        column,
        hiddenCount: day.hiddenEventCount,
        label: this.expandable() ? this._buttonLabel(day) : null,
      })),
  );

  toggle(day: string): void {
    const expand = !this.expanded();
    this._expandedFrom.set(expand ? day : null);
    // The thin bars of narrower days are only drawn. The list of the selected
    // day links their events and is what assistive technology reads.
    if (expand && !this.wide()) this.daySelected.emit(day);
    // Near the edge of the scroll area, a row that grew would continue below it.
    afterNextRender(
      () => this._host.nativeElement.scrollIntoView?.({ block: "nearest" }),
      { injector: this._injector },
    );
  }

  /** Names the day, which the visible "+3 more" leaves to its column. */
  private _buttonLabel(day: EventCalendarDay): string {
    if (this.expanded()) return $localize`Show less`;
    const date = this._dateTime.format(day.date, {
      dateStyle: "full",
      timeZone: "UTC",
    });
    return $localize`:@@events.calendar_more_aria:Show ${day.hiddenEventCount}:eventCount: more events on ${date}:localDate:`;
  }
}
