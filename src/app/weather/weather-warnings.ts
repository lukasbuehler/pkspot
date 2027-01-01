import {
  HIGH_UV_INDEX_THRESHOLD,
  WEATHER_STATES,
  getWeatherForecastState,
  hasMeaningfulPrecipitation,
  type WeatherCondition,
  type WeatherWarning,
} from "./weather-display";
import { isHeatWeatherAlert } from "./weather-alert-display";
import type { WeatherPoint, WeatherResponse } from "./weather.models";

export type WeatherVisualStatus = "neutral" | "great" | "wet" | "warning";

export interface WeatherPresentationContext {
  covered?: boolean;
}

const STRONG_WIND_KMH = 40;

/** Warnings that a single point of the forecast causes, so they have a time. */
const TIMED_WARNINGS: Partial<
  Record<WeatherWarning, (point: WeatherPoint) => boolean>
> = {
  thunderstorm: (point) => point.condition === "thunderstorm",
  hail: (point) => point.condition === "hail",
  "heavy-rain": (point) => point.condition === "heavy-rain",
  "ice-risk": (point) =>
    point.condition === "freezing-rain" ||
    ((point.temperatureC ?? Infinity) <= 0 && (point.precipitationMm ?? 0) > 0),
  "strong-wind": (point) => (point.windSpeedKmh ?? 0) >= STRONG_WIND_KMH,
};

const ATTENTION_WARNINGS = new Set<WeatherWarning>([
  "heavy-rain",
  "thunderstorm",
  "hail",
  "ice-risk",
  "harsh-sun",
  "high-uv",
  "high-temperature",
  "strong-wind",
  "poor-air-quality",
]);

export function getWeatherWarnings(
  response: WeatherResponse,
  context: WeatherPresentationContext = {},
): WeatherWarning[] {
  const warnings = new Set<WeatherWarning>();
  const points = [response.current, ...(response.forecast ?? [])].filter(
    (point): point is WeatherPoint => point !== undefined,
  );
  const isExpected = (warning: WeatherWarning) =>
    points.some((point) => TIMED_WARNINGS[warning]?.(point));
  const current = response.current ?? response.forecast?.[0];

  if (isExpected("thunderstorm")) warnings.add("thunderstorm");
  if (isExpected("hail")) warnings.add("hail");
  if (!context.covered) {
    if (isExpected("heavy-rain")) warnings.add("heavy-rain");
    if (isExpected("ice-risk")) warnings.add("ice-risk");
    if (
      current?.isDay === true &&
      response.insights.sunExposure === "harsh"
    ) {
      warnings.add("harsh-sun");
    } else if (
      current?.isDay === true &&
      (current.uvIndex ?? 0) >= HIGH_UV_INDEX_THRESHOLD
    ) {
      warnings.add("high-uv");
    }
  }
  if (isExpected("strong-wind")) warnings.add("strong-wind");
  if (
    current &&
    Math.max(
      current.temperatureC ?? -Infinity,
      current.apparentTemperatureC ?? -Infinity,
    ) >= 30 &&
    !response.alerts?.some(isHeatWeatherAlert)
  ) {
    warnings.add("high-temperature");
  }
  if (!context.covered && response.insights.surfaceDrying.status === "wet") {
    warnings.add("wet-surface");
  }

  return [...warnings];
}

export interface WeatherWarningPeriod {
  /** Missing when it has already begun. */
  startsAt?: string;
  /** Missing when it lasts until the end of the forecast. */
  endsAt?: string;
  /** For strong wind. */
  maxWindSpeedKmh?: number;
}

/** When a warning applies, or null for one that does not depend on the hour. */
export function getWeatherWarningPeriod(
  response: WeatherResponse,
  warning: WeatherWarning,
): WeatherWarningPeriod | null {
  const applies = TIMED_WARNINGS[warning];
  const { current, forecast = [] } = response;
  if (!applies) return null;
  // The current conditions replace the hour that is already running.
  const points = current
    ? [
        current,
        ...forecast.filter(
          (point) => Date.parse(point.time) > Date.parse(current.time),
        ),
      ]
    : forecast;
  const affected = points.filter(applies);
  if (affected.length === 0) return null;
  const end = points[points.indexOf(affected[affected.length - 1]) + 1];
  return {
    ...(affected[0] !== points[0] ? { startsAt: affected[0].time } : {}),
    ...(end ? { endsAt: end.time } : {}),
    ...(warning === "strong-wind"
      ? {
          maxWindSpeedKmh: Math.round(
            Math.max(...affected.map((point) => point.windSpeedKmh ?? 0)),
          ),
        }
      : {}),
  };
}

export function getWeatherVisualStatus(
  response: WeatherResponse,
  context: WeatherPresentationContext = {},
): WeatherVisualStatus {
  if ((response.alerts?.length ?? 0) > 0) {
    return "warning";
  }
  const warnings = getWeatherWarnings(response, context);
  const current = response.current ?? response.forecast?.[0];
  const condition = current?.condition ?? "unknown";
  const currentState = current
    ? getWeatherForecastState({ ...current, condition })
    : WEATHER_STATES.unknown;

  if (
    warnings.some((warning) => ATTENTION_WARNINGS.has(warning)) ||
    isRelevantSevereCondition(condition, context)
  ) {
    return "warning";
  }
  if (
    !context.covered &&
    (response.insights.surfaceDrying.status === "wet" ||
      currentState.tone === "wet" ||
      hasMeaningfulPrecipitation(current))
  ) {
    return "wet";
  }
  return WEATHER_STATES[condition].tone === "sun" ? "great" : "neutral";
}

function isRelevantSevereCondition(
  condition: WeatherCondition,
  context: WeatherPresentationContext,
): boolean {
  if (WEATHER_STATES[condition].tone !== "severe") {
    return false;
  }
  return (
    !context.covered ||
    condition === "thunderstorm" ||
    condition === "hail" ||
    condition === "heavy-snow"
  );
}
