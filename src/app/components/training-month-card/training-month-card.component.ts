import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  input,
} from "@angular/core";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import type { TrainingMonthSchema } from "../../../db/schemas/TrainingSummarySchema";
import {
  shiftMonth,
  summarizeTrainingPeriod,
} from "../../../db/utils/training-summary";
import { formatDuration, monthKey } from "../../features/training-log-activity";
import { DateTimeFormatService } from "../../services/date-time-format.service";

/** This month's training in numbers, next to last month's sessions. */
@Component({
  selector: "app-training-month-card",
  imports: [MatCardModule, MatIconModule],
  templateUrl: "./training-month-card.component.html",
  styleUrl: "./training-month-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingMonthCardComponent {
  private readonly locale = inject(LOCALE_ID);
  private readonly dateTime = inject(DateTimeFormatService);

  /** Private monthly summaries, this month's and last month's among them. */
  readonly months = input.required<TrainingMonthSchema[]>();
  readonly now = input.required<number>();
  readonly longestStreak = input.required<number>();

  private readonly monthKey = computed(() => monthKey(this.now()));
  readonly stats = computed(() =>
    summarizeTrainingPeriod(this.months(), new Set([this.monthKey()])),
  );
  readonly sessionDelta = computed(
    () =>
      this.stats().sessions -
      summarizeTrainingPeriod(
        this.months(),
        new Set([shiftMonth(this.monthKey(), -1)]),
      ).sessions,
  );
  readonly deltaLabel = computed(() => {
    const signed = new Intl.NumberFormat(this.locale, {
      signDisplay: "exceptZero",
    }).format(this.sessionDelta());
    return $localize`:@@train.reflection.vsLastMonth:${signed}:delta: vs last month`;
  });
  readonly name = computed(() =>
    this.dateTime.format(new Date(this.now()), { month: "long" }),
  );
  readonly trainingTime = computed(() => formatDuration(this.stats().minutes));
}
