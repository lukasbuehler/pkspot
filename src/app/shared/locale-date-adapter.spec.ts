import { TestBed } from "@angular/core/testing";
import { DateAdapter, MAT_DATE_LOCALE } from "@angular/material/core";
import { describe, expect, it } from "vitest";
import { AppSettingsService } from "../services/app-settings.service";
import { provideLocaleDateAdapter } from "./locale-date-adapter";

function adapterFor(locale: string): DateAdapter<Date> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      provideLocaleDateAdapter(),
      { provide: MAT_DATE_LOCALE, useValue: locale },
    ],
  });
  return TestBed.inject(DateAdapter) as DateAdapter<Date>;
}

const ymd = (date: Date | null) =>
  date && !Number.isNaN(date.getTime())
    ? [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    : null;

describe("LocaleDateAdapter", () => {
  it.each(["de", "fr", "it", "es", "nl"])(
    "reads typed dates day first in %s",
    (locale) => {
      const adapter = adapterFor(locale);
      expect(ymd(adapter.parse("1.5.2019", null))).toEqual([2019, 5, 1]);
      expect(ymd(adapter.parse("03/12/2026", null))).toEqual([2026, 12, 3]);
      expect(ymd(adapter.parse("24-12-2020", null))).toEqual([2020, 12, 24]);
    },
  );

  it("keeps month first in English", () => {
    expect(ymd(adapterFor("en").parse("5/1/2019", null))).toEqual([2019, 5, 1]);
  });

  it("reads ISO dates in every locale and rejects impossible dates", () => {
    const adapter = adapterFor("de");
    expect(ymd(adapter.parse("2019-05-01", null))).toEqual([2019, 5, 1]);
    expect(adapter.isValid(adapter.parse("31.2.2020", null) as Date)).toBe(false);
    expect(adapter.isValid(adapter.parse("12.13.2020", null) as Date)).toBe(false);
  });

  it("reads two-digit years like the native parser", () => {
    const adapter = adapterFor("de");
    expect(ymd(adapter.parse("1.5.98", null))).toEqual([1998, 5, 1]);
    expect(ymd(adapter.parse("1.5.19", null))).toEqual([2019, 5, 1]);
    expect(ymd(adapterFor("en").parse("5/1/98", null))).toEqual([1998, 5, 1]);
  });

  it("opens date pickers on the chosen first day of the week", () => {
    const adapter = adapterFor("de");
    TestBed.tick();
    TestBed.inject(AppSettingsService).weekStart.set("sunday");
    expect(adapter.getFirstDayOfWeek()).toBe(0);
    TestBed.inject(AppSettingsService).weekStart.set("monday");
    expect(adapter.getFirstDayOfWeek()).toBe(1);
  });

  it("leaves other input to the native parser", () => {
    const adapter = adapterFor("de");
    expect(adapter.parse("", null)).toBeNull();
    expect(ymd(adapter.parse(Date.UTC(2020, 0, 2, 12), null))).toEqual([2020, 1, 2]);
  });
});
