import {
  WEATHER_WARNINGS,
  type WeatherWarning,
  type WeatherWarningTone,
} from "./weather-display";
import {
  getWeatherAlertCategory,
  getWeatherAlertDisplay,
  type WeatherAlertCategory,
} from "./weather-alert-display";
import {
  getWeatherWarningPeriod,
  getWeatherWarnings,
  type WeatherWarningPeriod,
} from "./weather-warnings";
import type {
  WeatherAlert,
  WeatherAlertSeverity,
  WeatherResponse,
} from "./weather.models";

export interface WeatherWarningEntry {
  /** Unique in the list; two entries can have the same label. */
  key: string;
  icon: string;
  label: string;
  message: string;
  tone: WeatherWarningTone;
  /** From our forecast. An official alert brings its own times instead. */
  period: WeatherWarningPeriod | null;
  alert?: WeatherAlert;
}

const ALERT_SEVERITY: Record<WeatherAlertSeverity, number> = {
  extreme: 4,
  severe: 3,
  moderate: 2,
  minor: 1,
  unknown: 0,
};

/** The official alerts that are about the same danger as one of our warnings. */
const SAME_HAZARD: Partial<Record<WeatherWarning, WeatherAlertCategory>> = {
  "heavy-rain": "precipitation",
  thunderstorm: "storm",
  hail: "hail",
  "ice-risk": "snow-ice",
  "high-temperature": "heat",
  "strong-wind": "wind",
};

/** True when our warning begins while an official alert applies. */
function covers(
  alert: WeatherAlert | undefined,
  period: WeatherWarningPeriod | null,
  forecastStart: string,
): boolean {
  const start = Date.parse(period?.startsAt ?? forecastStart);
  // Without a time, the alert applies to the whole forecast.
  return !(
    Date.parse(alert?.startsAt ?? "") > start ||
    Date.parse(alert?.expiresAt ?? "") < start
  );
}

/**
 * Everything in a forecast that should make someone think twice before they
 * train outside, most serious first. Official alerts come before our own
 * warnings, and a hazard is listed once even when both know about it. Rain and
 * wet ground are left out: the forecast says so itself.
 */
export function listWeatherWarnings(
  response: WeatherResponse,
): WeatherWarningEntry[] {
  const entries = new Map<string, WeatherWarningEntry>();
  const alerts = [...(response.alerts ?? [])].sort(
    (left, right) =>
      ALERT_SEVERITY[right.severity] - ALERT_SEVERITY[left.severity],
  );
  for (const alert of alerts) {
    const { icon, label } = getWeatherAlertDisplay(alert);
    const hazard = getWeatherAlertCategory(alert) ?? label;
    if (entries.has(hazard)) continue;
    entries.set(hazard, {
      key: hazard,
      icon,
      label,
      message: alert.title === label ? "" : alert.title,
      tone: ALERT_SEVERITY[alert.severity] >= 3 ? "error" : "primary",
      period: null,
      alert,
    });
  }
  const forecastStart = response.current?.time ?? response.generatedAt;
  const warnings = getWeatherWarnings(response)
    .map((warning) => ({ warning, ...WEATHER_WARNINGS[warning] }))
    .filter(({ tone }) => tone === "error")
    .sort(
      (left, right) =>
        Number(right.severity === "high") - Number(left.severity === "high"),
    );
  for (const { warning, icon, label, message } of warnings) {
    const period = getWeatherWarningPeriod(response, warning);
    const hazard = SAME_HAZARD[warning] ?? warning;
    const official = entries.get(hazard);
    if (official && covers(official.alert, period, forecastStart)) {
      entries.set(hazard, {
        ...official,
        message: official.message || message,
        tone: "error",
      });
    } else {
      // Also beside an alert for tonight when the wind is already strong now.
      const key = `forecast:${warning}`;
      entries.set(key, { key, icon, label, message, tone: "error", period });
    }
  }
  return [...entries.values()];
}
