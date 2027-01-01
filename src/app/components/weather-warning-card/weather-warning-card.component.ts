import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import {
  listWeatherWarnings,
  type WeatherWarningEntry,
} from "../../weather/weather-warning-list";
import type { WeatherResponse } from "../../weather/weather.models";

/** More than these would push the page away; the forecast shows all of them. */
const MAX_WARNINGS = 3;
const HOURS_WITHOUT_WEEKDAY = 12;

/** Spells out a storm, strong wind, ice and the like, before someone heads out. */
@Component({
  selector: "app-weather-warning-card",
  imports: [MatButtonModule, MatCardModule, MatIconModule],
  templateUrl: "./weather-warning-card.component.html",
  styleUrl: "./weather-warning-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WeatherWarningCardComponent {
  private readonly dateTime = inject(DateTimeFormatService);

  readonly response = input.required<WeatherResponse>();
  readonly forecastRequested = output<void>();

  protected readonly warnings = computed(() =>
    listWeatherWarnings(this.response())
      .slice(0, MAX_WARNINGS)
      .map((warning) => ({ ...warning, facts: this.facts(warning) })),
  );
  protected readonly serious = computed(() =>
    this.warnings().some(({ tone }) => tone === "error"),
  );

  /** How strong, when, and who says so, in one line. */
  private facts({ period, alert }: WeatherWarningEntry): string {
    const speed = period?.maxWindSpeedKmh;
    return [
      speed
        ? $localize`:@@weather.warning.wind_speed:Up to ${speed}:speed: km/h`
        : null,
      alert
        ? this.timeLabel(
            // An alert that has begun is only interesting for its end.
            Date.parse(alert.startsAt ?? "") > Date.now()
              ? alert.startsAt
              : undefined,
            alert.expiresAt,
          )
        : period &&
          (this.timeLabel(period.startsAt, period.endsAt) ??
            $localize`:@@weather.warning.time_next_hours:For the next hours`),
      alert?.source.name,
    ]
      .filter((fact): fact is string => !!fact)
      .join(" · ");
  }

  private timeLabel(start?: string, end?: string): string | null {
    if (start && end) {
      return $localize`:@@weather.warning.time_range:About ${this.formatTime(start)}:start: to ${this.formatTime(end)}:end:`;
    }
    if (start) {
      return $localize`:@@weather.warning.time_from:From about ${this.formatTime(start)}:start:`;
    }
    return end
      ? $localize`:@@weather.warning.time_until:Until about ${this.formatTime(end)}:end:`
      : null;
  }

  private formatTime(value: string): string {
    const date = new Date(value);
    return this.dateTime.format(date, {
      hour: "2-digit",
      minute: "2-digit",
      // An official alert can last for days.
      ...(date.getTime() - Date.now() > HOURS_WITHOUT_WEEKDAY * 3_600_000
        ? { weekday: "short" }
        : {}),
      timeZone: this.response().timeZone,
    });
  }
}
