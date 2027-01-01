import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import type { WeatherResponse } from "../../weather/weather.models";
import { WeatherWarningCardComponent } from "./weather-warning-card.component";

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const response = (overrides: Partial<WeatherResponse>): WeatherResponse => ({
  provider: "google",
  mode: "current-and-near-future",
  location: { lat: 47.37, lng: 8.54 },
  generatedAt: inHours(0),
  expiresAt: inHours(1),
  current: { time: inHours(0), condition: "rain", windSpeedKmh: 52 },
  forecast: [
    { time: inHours(1), condition: "rain", windSpeedKmh: 61 },
    { time: inHours(2), condition: "cloudy", windSpeedKmh: 20 },
  ],
  insights: {
    summary: "", precipitationRisk: "high", sunExposure: "dark",
    surfaceDrying: { status: "wet", confidence: "medium", factors: [] },
  },
  ...overrides,
}) as WeatherResponse;

const render = async (weather: WeatherResponse) => {
  TestBed.configureTestingModule({ providers: [{ provide: LOCALE_ID, useValue: "en-CH" }] });
  const fixture = TestBed.createComponent(WeatherWarningCardComponent);
  fixture.componentRef.setInput("response", weather);
  await fixture.whenStable();
  return { fixture, text: (fixture.nativeElement as HTMLElement).textContent ?? "" };
};

describe("WeatherWarningCardComponent", () => {
  it("spells out how strong the wind is and how long it lasts", async () => {
    const { fixture, text } = await render(response({}));
    expect(text).toContain("Strong wind");
    expect(text).toContain("Up to 61 km/h");
    expect(text).toMatch(/Until about \d{2}:\d{2}/);
    const requested = vi.fn();
    fixture.componentInstance.forecastRequested.subscribe(requested);
    (fixture.nativeElement as HTMLElement).querySelector("button")!.click();
    expect(requested).toHaveBeenCalledOnce();
  });

  it("names the source of an official alert", async () => {
    const { text } = await render(response({
      alerts: [{
        id: "a", type: "WIND", title: "Gusts up to 110 km/h", severity: "severe", certainty: "likely",
        urgency: "expected", areaName: "Zürich", startsAt: inHours(-3), expiresAt: inHours(40),
        instructions: [], safetyRecommendations: [], source: { name: "MeteoSwiss", url: "https://example.test" },
      }] as WeatherResponse["alerts"],
    }));
    expect(text).toContain("MeteoSwiss");
    expect(text).toContain("Gusts up to 110 km/h");
    // The end is more than half a day away, so the weekday is named.
    expect(text).toMatch(/Until about (Mon|Tue|Wed|Thu|Fri|Sat|Sun)/);
  });
});
