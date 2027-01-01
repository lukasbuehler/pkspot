// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { WeatherResponse } from "./weather.models";
import {
  getWeatherVisualStatus,
  getWeatherWarningPeriod,
  getWeatherWarnings,
} from "./weather-warnings";
import { listWeatherWarnings } from "./weather-warning-list";

const response = (
  overrides: Partial<WeatherResponse> = {},
): WeatherResponse => ({
  provider: "google",
  mode: "current-and-near-future",
  location: { lat: 47.37, lng: 8.54 },
  generatedAt: "2026-07-19T10:00:00Z",
  expiresAt: "2026-07-19T10:45:00Z",
  current: {
    time: "2026-07-19T10:00:00Z",
    condition: "clear",
    isDay: true,
  },
  forecast: [],
  insights: {
    summary: "Clear",
    precipitationRisk: "none",
    sunExposure: "moderate",
    surfaceDrying: {
      status: "likely_dry",
      confidence: "low",
      factors: [],
    },
  },
  ...overrides,
});

describe("weather warning presentation", () => {
  it("does not show a current warning for high UV later in the forecast", () => {
    const weather = response({
      forecast: [
        {
          time: "2026-07-19T12:00:00Z",
          condition: "clear",
          isDay: true,
          uvIndex: 7,
        },
      ],
    });

    expect(getWeatherWarnings(weather)).not.toContain("high-uv");
    expect(getWeatherVisualStatus(weather)).toBe("great");
  });

  it("shows high UV only for the current daytime conditions", () => {
    const daytime = response({
      current: {
        time: "2026-07-19T10:00:00Z",
        condition: "clear",
        isDay: true,
        uvIndex: 8,
      },
    });
    const nighttime = response({
      current: {
        time: "2026-07-19T22:00:00Z",
        condition: "clear",
        isDay: false,
        uvIndex: 8,
      },
    });

    expect(getWeatherWarnings(daytime)).toContain("high-uv");
    expect(getWeatherVisualStatus(daytime)).toBe("warning");
    expect(getWeatherWarnings(nighttime)).not.toContain("high-uv");
  });

  it("does not warn below UV index 8", () => {
    const weather = response({
      current: {
        time: "2026-07-19T10:00:00Z",
        condition: "clear",
        isDay: true,
        uvIndex: 7,
      },
    });

    expect(getWeatherWarnings(weather)).not.toContain("high-uv");
  });

  it("warns only when the current actual or apparent temperature reaches 30 degrees", () => {
    const laterHeat = response({
      forecast: [
        {
          time: "2026-07-19T12:00:00Z",
          condition: "clear",
          temperatureC: 30,
        },
      ],
    });
    const apparentHeat = response({
      current: {
        time: "2026-07-19T10:00:00Z",
        condition: "clear",
        temperatureC: 28,
        apparentTemperatureC: 31,
      },
    });

    expect(getWeatherWarnings(laterHeat)).not.toContain("high-temperature");
    expect(getWeatherWarnings(apparentHeat)).toContain("high-temperature");
    expect(getWeatherVisualStatus(apparentHeat)).toBe("warning");
  });

  it("suppresses the generic temperature warning when an official heat alert exists", () => {
    const weather = response({
      current: {
        time: "2026-07-19T10:00:00Z",
        condition: "clear",
        isDay: true,
        temperatureC: 36,
      },
      alerts: [
        {
          id: "extreme-heat",
          type: "HEAT",
          title: "Extreme heat warning",
          severity: "extreme",
          certainty: "likely",
          urgency: "expected",
          areaName: "Calabria",
          instructions: [],
          safetyRecommendations: [],
          source: {
            name: "Italian Meteorological Service",
            url: "https://example.com/",
          },
        },
      ],
    });

    expect(getWeatherWarnings(weather)).not.toContain("high-temperature");
    expect(getWeatherVisualStatus(weather)).toBe("warning");
  });

  it("uses wet status for wet surfaces without escalating them to warning", () => {
    const weather = response({
      insights: {
        summary: "Wet",
        precipitationRisk: "low",
        sunExposure: "moderate",
        surfaceDrying: {
          status: "wet",
          confidence: "medium",
          factors: ["recent precipitation"],
        },
      },
    });

    expect(getWeatherWarnings(weather)).toContain("wet-surface");
    expect(getWeatherVisualStatus(weather)).toBe("wet");
  });

  it("uses great status for clear weather without warnings", () => {
    expect(getWeatherVisualStatus(response())).toBe("great");
  });

  it("gives active public alerts warning priority", () => {
    const weather = response({
      alerts: [
        {
          id: "storm",
          type: "STORM",
          title: "Severe storm warning",
          severity: "severe",
          certainty: "likely",
          urgency: "expected",
          areaName: "Zurich",
          instructions: [],
          safetyRecommendations: [],
          source: {
            name: "MeteoSwiss",
            url: "https://www.meteoswiss.admin.ch/",
          },
        },
      ],
    });

    expect(getWeatherVisualStatus(weather)).toBe("warning");
  });

  it("suppresses sun and wet conditions for covered spots", () => {
    const weather = response({
      current: {
        time: "2026-07-19T10:00:00Z",
        condition: "heavy-rain",
        precipitationMm: 4,
        precipitationProbabilityPercent: 90,
        uvIndex: 8,
      },
      insights: {
        summary: "Heavy rain",
        precipitationRisk: "high",
        sunExposure: "harsh",
        surfaceDrying: {
          status: "wet",
          confidence: "medium",
          factors: ["heavy rain"],
        },
      },
    });

    expect(getWeatherWarnings(weather, { covered: true })).not.toContain(
      "heavy-rain",
    );
    expect(getWeatherWarnings(weather, { covered: true })).not.toContain(
      "high-uv",
    );
    expect(getWeatherWarnings(weather, { covered: true })).not.toContain(
      "wet-surface",
    );
    expect(getWeatherVisualStatus(weather, { covered: true })).toBe("neutral");
  });
});

describe("weather warnings for a training session", () => {
  const hour = (offset: number, windSpeedKmh: number) => ({
    time: new Date(Date.parse("2026-07-19T10:00:00Z") + offset * 3_600_000).toISOString(),
    condition: "cloudy" as const,
    windSpeedKmh,
  });
  const alert = (overrides: object = {}) => ({
    id: "alert", type: "WIND", title: "Gusts up to 110 km/h", severity: "severe" as const,
    certainty: "likely", urgency: "expected", areaName: "Zürich",
    startsAt: "2026-07-19T08:00:00Z", expiresAt: "2026-07-19T20:00:00Z",
    instructions: [], safetyRecommendations: [], source: { name: "MeteoSwiss" },
    ...overrides,
  }) as unknown as NonNullable<WeatherResponse["alerts"]>[number];

  it("says when strong wind is expected and how strong it gets", () => {
    const now = response({ current: hour(0, 52), forecast: [hour(-0.5, 20), hour(0.5, 61), hour(1.5, 30)] });
    expect(getWeatherWarningPeriod(now, "strong-wind")).toEqual({
      endsAt: hour(1.5, 0).time, maxWindSpeedKmh: 61,
    });
    const later = response({ current: hour(0, 10), forecast: [hour(1, 20), hour(2, 45), hour(3, 48)] });
    expect(getWeatherWarningPeriod(later, "strong-wind")).toEqual({
      startsAt: hour(2, 0).time, maxWindSpeedKmh: 48,
    });
    expect(getWeatherWarningPeriod(later, "thunderstorm")).toBeNull();
    expect(getWeatherWarningPeriod(later, "high-temperature")).toBeNull();
  });

  it("lists an official alert and our own warning for the same hazard once", () => {
    const [first, ...rest] = listWeatherWarnings(response({ current: hour(0, 52), alerts: [alert()] }));
    expect(first).toMatchObject({ tone: "error", message: "Gusts up to 110 km/h", alert: { id: "alert" } });
    expect(rest).toEqual([]);
  });

  it("knows the same hazard under another name", () => {
    const entries = listWeatherWarnings(response({
      current: { ...hour(0, 10), condition: "thunderstorm" },
      alerts: [alert({ type: "THUNDERSTORM", title: "Thunderstorms, level 3" })],
    }));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ icon: "thunderstorm", message: "Thunderstorms, level 3" });
  });

  it.each([["WIND", 52, "cloudy"], ["HAIL", 0, "hail"]] as const)(
    "does not let a %s alert for later hide what is happening now",
    (type, wind, condition) => {
      const entries = listWeatherWarnings(response({
        current: { ...hour(0, wind), condition },
        alerts: [alert({ type, startsAt: new Date(Date.now() + 6 * 3_600_000).toISOString() })],
      }));
      expect(entries.map((entry) => !!entry.alert)).toEqual([true, false]);
    },
  );

  it("keeps a forecast warning that begins after the official alert has ended", () => {
    const start = Date.now();
    const point = (hours: number, windSpeedKmh: number) => ({
      time: new Date(start + hours * 3_600_000).toISOString(), condition: "cloudy" as const, windSpeedKmh,
    });
    const entries = listWeatherWarnings(response({
      current: point(0, 10),
      forecast: [point(3, 20), point(6, 50)],
      alerts: [alert({ startsAt: point(-2, 0).time, expiresAt: point(2, 0).time })],
    }));
    expect(entries.map(({ key }) => key)).toEqual(["wind", "forecast:strong-wind"]);
    expect(new Set(entries.map(({ label }) => label)).size).toBe(1);
  });

  it("puts the most severe alert first and keeps minor ones calm", () => {
    const entries = listWeatherWarnings(response({
      alerts: [alert({ type: "FOG", title: "Fog", severity: "minor" }), alert()],
    }));
    expect(entries.map(({ tone }) => tone)).toEqual(["error", "primary"]);
  });

  it("stays silent for rain and wet ground, which the forecast shows itself", () => {
    const wet = response({ current: { ...hour(0, 5), condition: "rain", precipitationMm: 1 } });
    wet.insights.surfaceDrying.status = "wet";
    expect(getWeatherWarnings(wet)).toContain("wet-surface");
    expect(listWeatherWarnings(wet)).toEqual([]);
  });
});
