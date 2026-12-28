import { LOCALE_ID } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { vi } from "vitest";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import type {
  EventDiscoveryItem,
  EventDiscoverySearchResult,
} from "../../services/search.service";
import {
  ContinuousEventCalendarComponent,
  type ContinuousEventCalendarLoader,
} from "./continuous-event-calendar.component";

const EMPTY_RESULT: EventDiscoverySearchResult = {
  items: [],
  found: 0,
  page: 1,
  facets: { categories: [], series: [], communities: [] },
  invalidItems: [],
  invalidItemCount: 0,
};

describe("ContinuousEventCalendarComponent", () => {
  let fixture: ComponentFixture<ContinuousEventCalendarComponent>;
  let loader: ReturnType<typeof vi.fn<ContinuousEventCalendarLoader>>;

  beforeEach(() => {
    loader = vi.fn<ContinuousEventCalendarLoader>().mockResolvedValue(
      EMPTY_RESULT,
    );
    TestBed.configureTestingModule({
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: LOCALE_ID, useValue: "en-CH" },
        {
          provide: DateTimeFormatService,
          useValue: {
            weekStart: () => 1,
            format: (
              value: Date | number | string,
              options: Intl.DateTimeFormatOptions,
            ) => new Intl.DateTimeFormat("en-CH", options).format(new Date(value)),
            formatDateRange: () => "",
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ContinuousEventCalendarComponent);
    fixture.componentRef.setInput("anchorMonth", "2026-08");
    fixture.componentRef.setInput("selectedDay", "2026-08-14");
    fixture.componentRef.setInput("loadEvents", loader);
  });

  it("shows the date field when the calendar cannot open or the person types", () => {
    const component = fixture.componentInstance;
    const showPicker = vi.fn(() => {
      throw new DOMException("cross-origin frame", "SecurityError");
    });
    vi.stubGlobal("CSS", { supports: () => false });
    try {
      component.openDatePicker({ currentTarget: { showPicker } } as unknown as Event);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(showPicker).toHaveBeenCalledOnce();
    expect(component.typingDate()).toBe(true);

    component.typingDate.set(false);
    component.onDateKey(new KeyboardEvent("keyup", { key: "Escape" }));
    expect(component.typingDate()).toBe(false);
    component.onDateKey(new KeyboardEvent("keyup", { key: "Tab" }));
    expect(component.typingDate()).toBe(true);
  });

  it("renders fixed weekdays and month markers in one scrolling grid", async () => {
    const loadedResults: EventDiscoverySearchResult[] = [];
    fixture.componentInstance.resultLoaded.subscribe((result) =>
      loadedResults.push(result),
    );
    await fixture.whenStable();

    const weekdayRow = fixture.nativeElement.querySelector(".weekday-row");
    const scrollViewport =
      fixture.nativeElement.querySelector(".calendar-scroll");
    const augustMarker = [...fixture.nativeElement.querySelectorAll(
      ".month-marker",
      // Narrow calendars name the month short ("Aug"), wide ones in full.
    )].find((element: Element) => element.textContent?.includes("Aug"));

    expect(weekdayRow.parentElement).not.toBe(scrollViewport);
    expect(augustMarker).toBeTruthy();
    expect(fixture.nativeElement.querySelectorAll(".calendar-week").length)
      .toBeGreaterThan(20);
    expect(loader).toHaveBeenCalledWith(
      expect.objectContaining({
        startsBeforeSeconds: expect.any(Number),
        endsAfterSeconds: expect.any(Number),
        abortSignal: expect.any(AbortSignal),
      }),
    );
    expect(loadedResults.at(-1)).toBe(EMPTY_RESULT);
  });

  it("extends the loaded month window near the bottom edge", async () => {
    const expandedResult: EventDiscoverySearchResult = {
      ...EMPTY_RESULT,
      facets: {
        categories: [{ value: "competition", count: 2 }],
        series: [],
        communities: [],
      },
    };
    const loadedResults: EventDiscoverySearchResult[] = [];
    loader.mockResolvedValue(expandedResult);
    fixture.componentInstance.resultLoaded.subscribe((result) =>
      loadedResults.push(result),
    );
    await fixture.whenStable();
    const viewport = fixture.nativeElement.querySelector(
      ".calendar-scroll",
    ) as HTMLDivElement;
    const initialMonths = fixture.componentInstance.monthKeys().length;
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 500 },
      scrollHeight: { configurable: true, value: 2_000 },
    });
    viewport.scrollTop = 1_300;

    viewport.dispatchEvent(new Event("scroll"));
    await fixture.whenStable();

    expect(fixture.componentInstance.monthKeys()).toHaveLength(
      initialMonths + 2,
    );
    expect(loader).toHaveBeenCalledTimes(2);
    expect(loadedResults).toHaveLength(2);
    expect(loadedResults.at(-1)).toBe(expandedResult);
  });

  it("jumps to a date and emits a shareable URL anchor", async () => {
    await fixture.whenStable();
    const jumps: string[] = [];
    fixture.componentInstance.dateJumped.subscribe((day) => jumps.push(day));
    const dateInput = fixture.nativeElement.querySelector(
      'input[type="date"]',
    ) as HTMLInputElement;

    // The button shows the day itself, because the native field is invisible.
    const label = fixture.nativeElement.querySelector(".date-jump-button span");
    expect(label.textContent).toContain("2026");

    dateInput.value = "2027-02-10";
    dateInput.dispatchEvent(new Event("change"));
    await fixture.whenStable();

    expect(fixture.componentInstance.monthKeys()).toContain("2027-02");
    expect(jumps).toEqual(["2027-02-10"]);
  });

  it("restores a shared day beyond the initial window without resetting on taps", async () => {
    fixture.componentRef.setInput("selectedDay", "2027-08-10");
    await fixture.whenStable();
    const component = fixture.componentInstance;
    expect(component.monthKeys()).toContain("2027-08");
    expect(component.selectedDayModel()?.key).toBe("2027-08-10");
    const months = component.monthKeys();
    component.daySelected.subscribe(day => fixture.componentRef.setInput("selectedDay", day));

    const button: HTMLButtonElement = fixture.nativeElement.querySelector('[data-day="2027-09-12"]');
    button.click();
    await fixture.whenStable();

    expect(component.selectedDayModel()?.key).toBe("2027-09-12");
    expect(component.monthKeys()).toBe(months);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("offers the next events below a day without events, once each", async () => {
    const day = (key: string): number => Date.parse(`${key}T12:00:00.000Z`) / 1000;
    const event = (id: string, start: string, end = start): EventDiscoveryItem => ({
      id, name: id, startSeconds: day(start), endSeconds: day(end), timeZone: "UTC",
      lifecycleStatus: "planned", listingTier: "formal", communityKeys: [], regionKeys: [],
      seriesIds: [], eventCategories: [],
      rsvpCounts: { going: 0, interested: 0, notgoing: 0, total: 0 },
    }) as unknown as EventDiscoveryItem;
    loader.mockResolvedValue({
      ...EMPTY_RESULT,
      items: [
        event("before", "2026-08-10"),
        event("weekend", "2026-08-20", "2026-08-22"),
        event("later", "2026-09-05"),
      ],
      found: 3,
    });
    const component = fixture.componentInstance;
    TestBed.tick();
    await vi.waitFor(() => expect(component.nextEvents().map((item) => item.id))
      .toEqual(["weekend", "later"]));

    fixture.componentRef.setInput("selectedDay", "2026-08-21");
    expect(component.selectedDayModel()?.events.map((item) => item.id)).toEqual(["weekend"]);
    expect(component.nextEvents()).toEqual([]);
  });
});
