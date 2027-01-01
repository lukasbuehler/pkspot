// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { EventDiscoveryItem } from "../../services/search.service";
import {
  buildEventCalendarMonth,
  calendarWeekdayLabels,
  eventLocalDateKeys,
  isDayKey,
  shiftMonthKey,
} from "./event-calendar.model";

function event(
  id: string,
  start: string,
  end: string,
  timeZone = "Europe/Zurich",
): EventDiscoveryItem {
  return {
    id,
    slug: id,
    name: id,
    localityString: "Test locality",
    isSponsored: false,
    hasOrganization: false,
    hasVenueSpot: false,
    venueSpotCount: 0,
    startSeconds: Date.parse(start) / 1000,
    endSeconds: Date.parse(end) / 1000,
    timeZone,
    lifecycleStatus: "planned",
    eventLinks: [],
    ticketOptions: [],
    spotIds: [],
    communityKeys: [],
    seriesIds: [],
    eventCategories: [],
    rsvpCounts: { going: 0, interested: 0, notgoing: 0, total: 0 },
    seriesRoles: [],
    qualifiesToKeys: [],
    requiredQualifierKeys: [],
  };
}

describe("event calendar model", () => {
  it("validates real calendar dates including leap days", () => {
    expect(isDayKey("2028-02-29")).toBe(true);
    for (const day of ["2026-02-29", "2026-09-31", "2026-13-01", "invalid"]) {
      expect(isDayKey(day)).toBe(false);
    }
  });
  it("shifts months across year boundaries and renders leap day", () => {
    expect(shiftMonthKey("2026-12", 1)).toBe("2027-01");
    expect(shiftMonthKey("2027-01", -1)).toBe("2026-12");

    const month = buildEventCalendarMonth("2028-02", 1, []);
    expect(month.days.some((day) => day.key === "2028-02-29")).toBe(true);
    expect(month.days).toHaveLength(35);
  });

  it("uses regional week starts", () => {
    const swiss = buildEventCalendarMonth("2026-08", 1, []);
    const american = buildEventCalendarMonth("2026-08", 0, []);

    expect(swiss.weeks[0]?.days[0]?.key).toBe("2026-07-27");
    expect(american.weeks[0]?.days[0]?.key).toBe("2026-07-26");
    expect(calendarWeekdayLabels("en-US", 0)[0]).toMatch(/Sun/u);
    expect(calendarWeekdayLabels("de-CH", 1)[0]).toMatch(/Mo/u);
  });

  it("places events by venue-local date when UTC is on another day", () => {
    const lateNewYork = event(
      "new-york-night",
      "2026-03-01T00:30:00.000Z",
      "2026-03-01T02:00:00.000Z",
      "America/New_York",
    );

    expect(eventLocalDateKeys(lateNewYork)).toEqual(["2026-02-28"]);
    const month = buildEventCalendarMonth("2026-02", 0, [
      lateNewYork,
    ]);
    expect(
      month.days.find((day) => day.key === "2026-02-28")?.events,
    ).toContain(lateNewYork);
  });

  it("handles DST transitions and treats midnight endings as exclusive", () => {
    const zurichDstWeekend = event(
      "dst-weekend",
      "2026-03-28T09:00:00.000Z",
      "2026-03-29T22:00:00.000Z",
    );

    expect(eventLocalDateKeys(zurichDstWeekend)).toEqual([
      "2026-03-28",
      "2026-03-29",
    ]);
  });

  it("splits multi-day events at week boundaries with continuation flags", () => {
    const multiDay = event(
      "multi-day",
      "2026-01-30T09:00:00.000Z",
      "2026-02-10T17:00:00.000Z",
    );
    const month = buildEventCalendarMonth("2026-02", 1, [multiDay]);
    const segments = month.weeks.flatMap((week) =>
      week.segments.filter((segment) => segment.id === multiDay.id),
    );

    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({
      startColumn: 5,
      span: 3,
      continuesBefore: false,
      continuesAfter: true,
    });
    expect(segments[1]).toMatchObject({
      startColumn: 1,
      span: 7,
      continuesBefore: true,
      continuesAfter: true,
    });
    expect(segments[2]).toMatchObject({
      startColumn: 1,
      span: 2,
      continuesBefore: true,
      continuesAfter: false,
    });
  });

  it("allocates three visible lanes and reports per-day overflow", () => {
    const events = Array.from({ length: 4 }, (_, index) =>
      event(
        `event-${index}`,
        "2026-08-12T08:00:00.000Z",
        "2026-08-12T10:00:00.000Z",
      ),
    );
    const month = buildEventCalendarMonth("2026-08", 1, events);
    const day = month.days.find((candidate) => candidate.key === "2026-08-12");
    const week = month.weeks.find((candidate) =>
      candidate.days.some((candidateDay) => candidateDay.key === day?.key),
    );

    expect(week?.segments).toHaveLength(3);
    expect(week?.segments.map((segment) => segment.lane)).toEqual([0, 1, 2]);
    expect(day?.hiddenEventCount).toBe(1);
    expect(week?.allSegments.map((segment) => segment.lane)).toEqual([0, 1, 2, 3]);
    expect(week?.laneCount).toBe(4);
  });

  it("puts events of the same length in order of people going, then interested", () => {
    const withCounts = (
      id: string,
      going: number,
      interested: number,
      end = "2026-08-15T10:00:00.000Z",
      start = "2026-08-15T08:00:00.000Z",
    ): EventDiscoveryItem => ({
      ...event(id, start, end),
      rsvpCounts: { going, interested, notgoing: 0, total: going + interested },
    });
    const month = buildEventCalendarMonth("2026-08", 1, [
      withCounts("b-nobody", 0, 0),
      withCounts("a-nobody", 0, 0),
      withCounts("early-nobody", 0, 0, undefined, "2026-08-15T06:00:00.000Z"),
      withCounts("interested", 0, 9),
      withCounts("going", 2, 0),
      withCounts("going-and-interested", 2, 1),
      withCounts("longer", 0, 0, "2026-08-16T10:00:00.000Z"),
    ]);
    const week = month.weeks.find((candidate) => candidate.laneCount > 0);

    expect(week?.allSegments.map((segment) => segment.id)).toEqual([
      "longer",
      "going-and-interested",
      "going",
      "interested",
      "early-nobody",
      "a-nobody",
      "b-nobody",
    ]);
  });

  it("puts events in the person's country first, then those in their region", () => {
    const from = (id: string, countryCode: string, start: string, end: string) => ({
      ...event(id, start, end),
      countryCode,
    });
    const events = [
      from("japan-week", "JP", "2026-08-10T08:00:00.000Z", "2026-08-16T16:00:00.000Z"),
      from("usa-week", "US", "2026-08-10T08:00:00.000Z", "2026-08-16T16:00:00.000Z"),
      from("germany", "DE", "2026-08-12T09:00:00.000Z", "2026-08-12T16:00:00.000Z"),
      from("swiss", "CH", "2026-08-12T10:00:00.000Z", "2026-08-12T16:00:00.000Z"),
      from("swiss-weekend", "CH", "2026-08-15T10:00:00.000Z", "2026-08-16T16:00:00.000Z"),
    ];
    const build = (homeCountry: string | null) => {
      const month = buildEventCalendarMonth("2026-08", 1, events, new Date("2026-08-01T00:00:00Z"), homeCountry);
      const week = month.weeks.find(({ days }) => days[0].key === "2026-08-10")!;
      return {
        day: month.days.find(({ key }) => key === "2026-08-12")!.events.map(({ id }) => id),
        lanes: Object.fromEntries(week.segments.map(({ id, lane }) => [id, lane])),
        columns: week.segments.map(({ startColumn }) => startColumn),
        hidden: week.days[2].hiddenEventCount,
      };
    };

    const near = build("CH");
    expect(near.day).toEqual(["swiss", "germany", "japan-week", "usa-week"]);
    // The near events take the first rows, side by side where the days allow it.
    // The fourth row is the one that "+1 more" hides.
    expect(near.lanes).toEqual({
      swiss: 0, "swiss-weekend": 0, germany: 1, "japan-week": 2,
    });
    // The keyboard still goes from left to right.
    expect(near.columns).toEqual([...near.columns].sort((left, right) => left - right));
    expect(near.hidden).toBe(1);

    const unknown = build(null);
    expect(unknown.day.slice(0, 2)).toEqual(["japan-week", "usa-week"]);
    expect(unknown.lanes["japan-week"]).toBe(0);
  });

  it("adds a full 24-hour query buffer around the visible grid", () => {
    const month = buildEventCalendarMonth("2026-08", 1, []);

    expect(month.queryStartSeconds).toBe(
      Math.floor(
        (Date.UTC(
          month.firstDay.getUTCFullYear(),
          month.firstDay.getUTCMonth(),
          month.firstDay.getUTCDate(),
        ) -
          86_400_000) /
          1000,
      ),
    );
    expect(month.queryEndSeconds).toBe(
      Math.ceil(
        (Date.UTC(
          month.lastDay.getUTCFullYear(),
          month.lastDay.getUTCMonth(),
          month.lastDay.getUTCDate(),
        ) +
          2 * 86_400_000) /
          1000,
      ),
    );
  });

  it("marks past dates relative to the supplied time", () => {
    const finished = event(
      "finished",
      "2026-08-11T08:00:00.000Z",
      "2026-08-11T10:00:00.000Z",
    );
    const ongoing = event(
      "ongoing",
      "2026-08-12T08:00:00.000Z",
      "2026-08-12T14:00:00.000Z",
    );
    const now = new Date("2026-08-12T12:00:00.000Z");
    const month = buildEventCalendarMonth(
      "2026-08",
      1,
      [finished, ongoing],
      now,
    );

    expect(month.nowSeconds).toBe(now.getTime() / 1000);
    expect(
      month.days.find((candidate) => candidate.key === "2026-08-11"),
    ).toMatchObject({ isPast: true });
    expect(
      month.days.find((candidate) => candidate.key === "2026-08-12"),
    ).toMatchObject({ isPast: false });
  });
});
