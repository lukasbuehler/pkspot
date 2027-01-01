import { LOCALE_ID } from "@angular/core";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import type { EventDiscoveryItem } from "../../services/search.service";
import { buildEventCalendarMonth } from "./event-calendar.model";
import { EventCalendarWeekComponent } from "./event-calendar-week.component";

const event = (id: string, day: string, endDay = day): EventDiscoveryItem =>
  ({
    id,
    name: id,
    startSeconds: Date.parse(`${day}T10:00:00.000Z`) / 1000,
    endSeconds: Date.parse(`${endDay}T12:00:00.000Z`) / 1000,
    timeZone: "UTC",
    lifecycleStatus: "planned",
    communityKeys: [],
    seriesIds: [],
    eventCategories: [],
    rsvpCounts: { going: 0, interested: 0, notgoing: 0, total: 0 },
  }) as unknown as EventDiscoveryItem;

/** The week of 10 August 2026 with this many events over Saturday and Sunday. */
const week = (count: number) =>
  buildEventCalendarMonth(
    "2026-08",
    1,
    Array.from({ length: count }, (_, index) =>
      event(`event-${index}`, "2026-08-15", "2026-08-16"),
    ),
  ).weeks.find((candidate) => candidate.key === "2026-08-10")!;

describe("EventCalendarWeekComponent", () => {
  let fixture: ComponentFixture<EventCalendarWeekComponent>;
  let host: HTMLElement;

  const names = (): string[] =>
    [...host.querySelectorAll(".event-title")].map((name) => name.textContent!.trim());
  const buttons = (): HTMLButtonElement[] => [
    ...host.querySelectorAll<HTMLButtonElement>("button.more-events"),
  ];

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideNoopAnimations(),
        provideRouter([]),
        { provide: LOCALE_ID, useValue: "en" },
        {
          provide: DateTimeFormatService,
          useValue: {
            format: (value: Date | number, options: Intl.DateTimeFormatOptions) =>
              new Intl.DateTimeFormat("en", options).format(new Date(value)),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(EventCalendarWeekComponent);
    host = fixture.nativeElement;
    fixture.componentRef.setInput("week", week(5));
    fixture.componentRef.setInput("wide", true);
    fixture.componentRef.setInput("expandable", true);
    fixture.componentRef.setInput("nowSeconds", 0);
    fixture.componentRef.setInput("dayLabels", {});
    await fixture.whenStable();
  });

  it("shows every event of the week in place and hides them again", async () => {
    const selected: string[] = [];
    fixture.componentInstance.daySelected.subscribe((day) => selected.push(day));
    expect(names()).toHaveLength(3);
    expect(buttons()).toHaveLength(2);
    const [, sunday] = buttons();
    expect(sunday.textContent).toContain("+2");
    expect(sunday.getAttribute("aria-label")).toBe(
      "Show 2 more events on Sunday, August 16, 2026",
    );
    expect(sunday.getAttribute("aria-expanded")).toBe("false");

    sunday.click();
    await fixture.whenStable();

    expect(names()).toHaveLength(5);
    expect(host.style.getPropertyValue("--calendar-lanes")).toBe("5");
    // The same button stays, so the keyboard focus does too.
    expect(buttons()).toEqual([sunday]);
    expect(sunday.textContent).toContain("Show less");
    expect(sunday.getAttribute("aria-expanded")).toBe("true");
    expect(sunday.getAttribute("aria-label")).toBe("Show less");

    sunday.click();
    await fixture.whenStable();

    expect(names()).toHaveLength(3);
    expect(buttons()).toHaveLength(2);
    expect(host.style.getPropertyValue("--calendar-lanes")).toBe("3");
    expect(selected).toEqual([]);
  });

  it("collapses when a filter leaves nothing to hide", async () => {
    buttons()[0].click();
    fixture.componentRef.setInput("week", week(3));
    await fixture.whenStable();

    expect(names()).toHaveLength(3);
    expect(buttons()).toEqual([]);
  });

  it("also selects the day where the bars are no links", async () => {
    const selected: string[] = [];
    fixture.componentInstance.daySelected.subscribe((day) => selected.push(day));
    fixture.componentRef.setInput("wide", false);
    await fixture.whenStable();
    const [saturday] = buttons();
    expect(saturday.textContent).toContain("+2");
    expect(saturday.textContent).not.toContain("more ");

    saturday.click();
    await fixture.whenStable();

    expect(names()).toHaveLength(5);
    expect(saturday.textContent).not.toContain("Show less");
    expect(saturday.getAttribute("aria-label")).toBe("Show less");
    expect(selected).toEqual(["2026-08-15"]);

    saturday.click();
    expect(selected).toEqual(["2026-08-15"]);
  });

  it("only counts the hidden events on phones", async () => {
    fixture.componentRef.setInput("wide", false);
    fixture.componentRef.setInput("expandable", false);
    await fixture.whenStable();

    expect(buttons()).toEqual([]);
    expect(
      [...host.querySelectorAll(".more-events")].map((count) => count.textContent!.trim()),
    ).toEqual(["+2", "+2"]);
  });
});
