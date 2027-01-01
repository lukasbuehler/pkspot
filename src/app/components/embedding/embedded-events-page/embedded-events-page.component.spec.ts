import { ComponentFixture, TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, provideRouter } from "@angular/router";
import { of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../../../services/analytics.service";
import { SeriesService } from "../../../services/firebase/firestore/series.service";
import { type EventDiscoveryItem, SearchService } from "../../../services/search.service";
import { EmbeddedEventsPageComponent } from "./embedded-events-page.component";

const seconds = (iso: string) => Date.parse(iso) / 1000;
const JAM = {
  id: "jam", slug: "spring-jam", name: "Spring Jam", venueString: "Park", localityString: "Basel",
  startSeconds: seconds("2027-03-13T10:00:00Z"), endSeconds: seconds("2027-03-14T16:00:00Z"),
  timeZone: "Europe/Zurich", lifecycleStatus: "planned", countryCode: "CH",
  communityKeys: [], regionKeys: ["europe"], seriesIds: [], eventCategories: ["jam"], ticketOptions: [],
  rsvpCounts: { going: 0, interested: 0, notgoing: 0, total: 0 },
} as unknown as EventDiscoveryItem;

describe("EmbeddedEventsPageComponent", () => {
  let fixture: ComponentFixture<EmbeddedEventsPageComponent>;
  const upcoming = vi.fn();
  const month = vi.fn();
  const open = async (query: Record<string, string>): Promise<HTMLElement> => {
    const params = convertToParamMap(query);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { queryParamMap: of(params), snapshot: { queryParamMap: params } } },
        { provide: SearchService, useValue: { searchEventDiscovery: upcoming, searchAllEventDiscovery: month } },
        { provide: SeriesService, useValue: { getSeriesByIds: vi.fn().mockResolvedValue({}) } },
        { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
      ],
    });
    fixture = TestBed.createComponent(EmbeddedEventsPageComponent);
    await fixture.whenStable();
    return fixture.nativeElement;
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-28T12:00:00Z"), toFake: ["Date"] });
    upcoming.mockReset().mockResolvedValue({ items: [JAM], invalidItems: [], found: 1 });
    month.mockReset().mockResolvedValue({ items: [JAM], invalidItems: [], found: 1 });
  });
  afterEach(() => vi.useRealTimers());

  it("shows the list unless the snippet asks for the calendar", async () => {
    const element = await open({ view: "month" });
    expect(element.querySelector("app-event-discovery-list")).not.toBeNull();
    expect(element.querySelector("app-event-calendar")).toBeNull();
    expect(month).not.toHaveBeenCalled();
  });

  it("opens the calendar on the next event, with links that leave the frame", async () => {
    const element = await open({ view: "calendar", country: "ch" });
    expect(fixture.componentInstance.selectedDay()).toBe("2027-03-13");
    expect(element.querySelector(".day-agenda")?.textContent).toContain("Spring Jam");
    // Named bars in the days, as in the narrow calendar of the Events page.
    expect(element.querySelector("app-event-calendar .calendar-bar")?.textContent).toContain("Spring Jam");
    expect(element.querySelector('a[href="/events/spring-jam"]')?.getAttribute("target")).toBe("_blank");
    expect(month).toHaveBeenCalledWith(expect.objectContaining({ countryCodes: ["CH"], sort: "calendar" }));
  });

  it("pages through months and returns to today", async () => {
    await open({ view: "calendar" });
    const page = fixture.componentInstance;
    page.changeMonth(1);
    expect(page.selectedDay()).toBe("2027-04-01");
    page.changeMonth(-4);
    expect(page.selectedDay()).toBe("2026-12-28");
    page.changeMonth(1);
    page.goToToday();
    await fixture.whenStable();
    expect(page.calendar().monthKey).toBe("2026-12");
  });

  it("opens on the venue's day when that is another date than here", async () => {
    // Already the 28th here (tests run in UTC), still the 27th at an event under way in New York.
    vi.setSystemTime(new Date("2026-12-28T00:30:00Z"));
    const event = {
      ...JAM, timeZone: "America/New_York",
      startSeconds: seconds("2026-12-26T15:00:00Z"), endSeconds: seconds("2026-12-28T20:00:00Z"),
    };
    upcoming.mockResolvedValue({ items: [event], invalidItems: [], found: 1 });
    await open({ view: "calendar" });
    expect(fixture.componentInstance.selectedDay()).toBe("2026-12-27");
  });

  it("keeps the visitor's month when the results load again", async () => {
    await open({ view: "calendar" });
    fixture.componentInstance.changeMonth(2);
    fixture.componentInstance.eventsResource.reload();
    await fixture.whenStable();
    expect(fixture.componentInstance.selectedDay()).toBe("2027-05-01");
  });

  it("does not claim a day is empty while its month loads", async () => {
    const element = await open({ view: "calendar" });
    let finish: (value: unknown) => void = () => {};
    month.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    fixture.componentInstance.changeMonth(1);
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector(".day-agenda [role=status]")?.textContent).toContain("Loading events");
    });
    finish({ items: [], invalidItems: [], found: 0 });
    await fixture.whenStable();
    expect(element.querySelector(".day-agenda")?.textContent).toContain("No events on this day");
  });

  it("shows an empty calendar when there are no upcoming events", async () => {
    upcoming.mockResolvedValue({ items: [], invalidItems: [], found: 0 });
    month.mockResolvedValue({ items: [], invalidItems: [], found: 0 });
    const element = await open({ view: "calendar" });
    expect(element.querySelector("app-event-calendar")).not.toBeNull();
    expect(fixture.componentInstance.selectedDay()).toBe("2026-12-28");
  });
});
