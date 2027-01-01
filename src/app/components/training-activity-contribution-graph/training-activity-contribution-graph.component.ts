import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  LOCALE_ID,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from "@angular/core";
import type { LocaleCode } from "../../../db/models/Interfaces";
import {
  buildTrainingContributionWeeks,
  type TrainingActivityDay,
  type TrainingContributionDay,
  type TrainingContributionSelection,
} from "../../features/training-log-activity";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import type { RecoveryPauseDocument } from "../../../db/schemas/RecoveryPauseSchema";

/** Width of one week and the gap after it, as in the stylesheet. */
const WEEK_WIDTH_PX = 16;
const WEEK_GAP_PX = 3;
/** Until the width is known. Fits a phone. */
const DEFAULT_FITTING_WEEKS = 16;

@Component({
  selector: "app-training-activity-contribution-graph",
  templateUrl: "./training-activity-contribution-graph.component.html",
  styleUrl: "./training-activity-contribution-graph.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingActivityContributionGraphComponent {
  private readonly locale = inject(LOCALE_ID) as LocaleCode;
  private readonly dateTime = inject(DateTimeFormatService);
  private readonly scrollContainer = viewChild<ElementRef<HTMLElement>>("scrollContainer");

  readonly days = input<readonly TrainingActivityDay[]>([]);
  readonly recoveryPauses = input<readonly RecoveryPauseDocument[]>([]);
  readonly selected = input<TrainingContributionSelection | null>(null);
  readonly interactive = input(true);
  /**
   * Limits the graph to the most recent weeks: a number, or "fit" for as many
   * as fit without scrolling. The full history remains the default. A single
   * week renders as one row of days (used by the Train page rail together with
   * `showHeader` off).
   */
  readonly weeks = input<number | "fit" | null>(null);
  readonly showHeader = input(true);
  /** Off inside a panel, which already is the card around the graph. */
  readonly framed = input(true);
  readonly selectionChange = output<TrainingContributionSelection | null>();
  readonly weekdays = computed(() => {
    const formatter = new Intl.DateTimeFormat(this.locale, { weekday: "narrow" });
    return Array.from({ length: 7 }, (_, index) =>
      formatter.format(new Date(2024, 0, 7 + this.dateTime.weekStart() + index)),
    );
  });
  /** Weeks that fit side by side; null until the graph was measured. */
  private readonly fittingWeeks = signal<number | null>(null);
  readonly visibleWeeks = computed(() => {
    const fitting = this.fittingWeeks();
    // A short history still fills the width, with empty weeks before it.
    const weeks = buildTrainingContributionWeeks(
      this.days(),
      this.recoveryPauses(),
      this.dateTime.weekStart(),
      undefined,
      fitting ?? undefined,
    );
    const limit = this.weeks();
    const shown = limit === "fit" ? (fitting ?? DEFAULT_FITTING_WEEKS) : limit;
    return shown && shown > 0 ? weeks.slice(-shown) : weeks;
  });

  /**
   * Spoken names for each day and week, built once per data change. Screen
   * readers get a date and status instead of empty cells or ISO keys.
   */
  private readonly _labels = computed(() => {
    const dateFormat = new Intl.DateTimeFormat(this.locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
    const shortDate = new Intl.DateTimeFormat(this.locale, {
      day: "numeric",
      month: "long",
    });
    const days = new Map<string, string>();
    const weeks = new Map<string, string>();
    for (const week of this.visibleWeeks()) {
      let trainingDays = 0;
      let pauseDays = 0;
      for (const day of week.days) {
        const date = dateFormat.format(dayKeyToDate(day.key));
        days.set(day.key, describeDay(date, day));
        if (day.activity) trainingDays++;
        else if (day.recoveryPause) pauseDays++;
      }
      const first = week.days[0];
      if (!first) continue;
      const start = shortDate.format(dayKeyToDate(first.key));
      weeks.set(week.key, describeWeek(start, trainingDays, pauseDays));
    }
    return { days, weeks };
  });

  readonly singleWeek = computed(() => this.weeks() === 1);
  readonly currentWeekDays = computed(
    () => this.visibleWeeks().at(-1)?.days ?? [],
  );

  constructor() {
    afterRenderEffect({
      read: (onCleanup) => {
        const container = this.scrollContainer()?.nativeElement;
        if (!container || typeof ResizeObserver === "undefined") return;
        const measure = () => {
          const width = container.clientWidth;
          // A closed panel has no width; keep what was measured before.
          if (width <= 0) return;
          this.fittingWeeks.set(
            Math.max(
              1,
              Math.floor((width + WEEK_GAP_PX) / (WEEK_WIDTH_PX + WEEK_GAP_PX)),
            ),
          );
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(container);
        onCleanup(() => observer.disconnect());
      },
    });
    // Start at today, also after the width changed.
    afterRenderEffect({
      write: () => {
        this.fittingWeeks();
        const container = this.scrollContainer()?.nativeElement;
        if (container) container.scrollLeft = container.scrollWidth;
      },
    });
  }

  selectDay(day: TrainingContributionDay): void {
    const selection = day.activity
      ? ({ kind: "training-day", dayKey: day.key } as const)
      : day.recoveryPause
        ? ({ kind: "recovery-pause", recoveryPauseId: day.recoveryPause.id } as const)
        : null;
    if (!selection) return;
    this.selectionChange.emit(
      matchesSelection(selection, this.selected()) ? null : selection,
    );
  }

  isSelected(day: TrainingContributionDay): boolean {
    const selection = this.selected();
    return !!selection && (
      selection.kind === "training-day"
        ? selection.dayKey === day.key && !!day.activity
        : selection.recoveryPauseId === day.recoveryPause?.id && !day.activity
    );
  }

  dayLabel(day: TrainingContributionDay): string {
    return this._labels().days.get(day.key) ?? day.key;
  }

  weekLabel(weekKey: string): string {
    return this._labels().weeks.get(weekKey) ?? "";
  }
}

function dayKeyToDate(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1);
}

function describeDay(date: string, day: TrainingContributionDay): string {
  if (day.activity) {
    const count = day.activity.sessionCount;
    return count === 1
      ? $localize`:@@trainingContributionGraph.day_one_session:${date}:date:: 1 session`
      : $localize`:@@trainingContributionGraph.day_sessions:${date}:date:: ${count}:count: sessions`;
  }
  if (day.recoveryPause) {
    return `${date}: ${recoveryReasonLabel(day.recoveryPause.reason)}, ${recoveryPauseLabel()}`;
  }
  if (day.isFuture) return date;
  return $localize`:@@trainingContributionGraph.day_no_training:${date}:date:: no training`;
}

function describeWeek(
  start: string,
  trainingDays: number,
  pauseDays: number,
): string {
  const training =
    trainingDays === 1
      ? $localize`:@@trainingContributionGraph.week_one_day:Week of ${start}:start:: 1 training day`
      : $localize`:@@trainingContributionGraph.week_days:Week of ${start}:start:: ${trainingDays}:count: training days`;
  if (pauseDays === 0) return training;
  return `${training}, ${$localize`:@@trainingContributionGraph.week_pause_days:${pauseDays}:count: recovery days`}`;
}

function matchesSelection(
  left: TrainingContributionSelection,
  right: TrainingContributionSelection | null,
): boolean {
  if (!right || left.kind !== right.kind) return false;
  if (left.kind === "training-day" && right.kind === "training-day") {
    return left.dayKey === right.dayKey;
  }
  if (left.kind === "recovery-pause" && right.kind === "recovery-pause") {
    return left.recoveryPauseId === right.recoveryPauseId;
  }
  return false;
}

function recoveryReasonLabel(reason: RecoveryPauseDocument["reason"]): string {
  switch (reason) {
    case "illness":
      return $localize`:@@recoveryPause.reason.illness:Illness`;
    case "personal_break":
      return $localize`:@@recoveryPause.reason.personalBreak:Personal break`;
    case "other":
      return $localize`:@@recoveryPause.reason.other:Other`;
    default:
      return $localize`:@@recoveryPause.reason.injury:Injury`;
  }
}

function recoveryPauseLabel(): string {
  return $localize`:@@trainingContributionGraph.recovery:Recovery pause`;
}
