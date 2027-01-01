import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it } from "vitest";
import type { TrainingMonthSchema } from "../../../db/schemas/TrainingSummarySchema";
import { TrainingMonthCardComponent } from "./training-month-card.component";

const month = (key: string, sessions: number, minutes: number): TrainingMonthSchema => ({
  version: 1,
  month: key,
  session_count: sessions,
  sessions_with_duration: sessions,
  minutes,
  days: {},
  spots: {},
  weekday_sessions: [0, 0, 0, 0, 0, 0, 0],
  updated_at_raw_ms: 0,
});

describe("TrainingMonthCardComponent", () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TrainingMonthCardComponent],
      providers: [provideZonelessChangeDetection()],
    });
  });

  const render = async (months: TrainingMonthSchema[]) => {
    const fixture = TestBed.createComponent(TrainingMonthCardComponent);
    fixture.componentRef.setInput("months", months);
    fixture.componentRef.setInput("now", new Date(2027, 0, 15, 12).getTime());
    fixture.componentRef.setInput("longestStreak", 4);
    await fixture.whenStable();
    return fixture;
  };

  it("compares this month with the month before, across a new year", async () => {
    const fixture = await render([
      month("2026-11", 9, 900),
      month("2026-12", 2, 60),
      month("2027-01", 5, 135),
    ]);

    expect(fixture.componentInstance.stats().sessions).toBe(5);
    expect(fixture.componentInstance.sessionDelta()).toBe(3);
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("+3 vs last month");
    expect(text).toContain("2 h 15 min");
  });

  it("shows zeros for a month without training", async () => {
    const fixture = await render([]);

    expect(fixture.componentInstance.stats().sessions).toBe(0);
    expect(fixture.componentInstance.sessionDelta()).toBe(0);
  });
});
