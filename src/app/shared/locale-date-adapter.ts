import { inject, Injectable, Provider } from "@angular/core";
import {
  DateAdapter,
  MAT_DATE_FORMATS,
  MAT_NATIVE_DATE_FORMATS,
  NativeDateAdapter,
} from "@angular/material/core";
import { DateTimeFormatService } from "../services/date-time-format.service";

type DatePart = "day" | "month" | "year";

const NUMERIC_DATE = /^\s*(\d{1,4})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{1,4})\s*\.?\s*$/;

/**
 * The native adapter parses typed dates with `Date.parse`, which always reads
 * "1.5.2019" month first. Read numeric dates in the order the locale shows
 * them (day first in de, fr, it, es and nl), so what people type matches what
 * the field displays. Anything else falls back to the native parser.
 */
@Injectable()
export class LocaleDateAdapter extends NativeDateAdapter {
  private readonly dateTime = inject(DateTimeFormatService);

  override getFirstDayOfWeek(): number {
    return this.dateTime.weekStart();
  }

  override parse(value: unknown, parseFormat?: unknown): Date | null {
    if (typeof value === "string") {
      const match = NUMERIC_DATE.exec(value);
      if (match) return this.parseNumeric(match.slice(1, 4));
    }
    return super.parse(value, parseFormat);
  }

  private parseNumeric(parts: string[]): Date | null {
    // A four-digit first part is ISO order (year, month, day).
    const order: DatePart[] =
      parts[0].length === 4 ? ["year", "month", "day"] : this.localeOrder();
    const value = (part: DatePart) => Number(parts[order.indexOf(part)]);
    let year = value("year");
    const month = value("month");
    const day = value("day");
    // Two-digit years pivot like Date.parse: 00–49 is 20xx, 50–99 is 19xx,
    // so a start date typed as "1.5.98" stays in 1998.
    if (parts[order.indexOf("year")].length <= 2) year += year < 50 ? 2000 : 1900;
    if (month < 1 || month > 12 || day < 1 || day > 31) return this.invalid();

    const date = new Date(year, month - 1, day);
    // Reject overflow such as 31.2. instead of rolling into March.
    if (date.getMonth() !== month - 1 || date.getDate() !== day) {
      return this.invalid();
    }
    date.setFullYear(year);
    return date;
  }

  private localeOrder(): DatePart[] {
    const parts = new Intl.DateTimeFormat(this.locale, {
      day: "numeric",
      month: "numeric",
      year: "numeric",
    }).formatToParts(new Date(2001, 10, 22));
    const order = parts
      .map((part) => part.type)
      .filter((type): type is DatePart =>
        type === "day" || type === "month" || type === "year",
      );
    return order.length === 3 ? order : ["month", "day", "year"];
  }
}

/** `provideNativeDateAdapter()` with locale-aware parsing of typed dates. */
export function provideLocaleDateAdapter(): Provider[] {
  return [
    { provide: DateAdapter, useClass: LocaleDateAdapter },
    { provide: MAT_DATE_FORMATS, useValue: MAT_NATIVE_DATE_FORMATS },
  ];
}
