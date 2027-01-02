import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { Timestamp } from "firebase/firestore";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import type { EventId, EventSchema } from "../../../db/schemas/EventSchema";
import { AnalyticsService } from "../../services/analytics.service";
import type { EventSearchPreview } from "../../services/search.service";
import { EventCardComponent } from "./event-card.component";

function dateRange(event: Partial<EventSearchPreview>): string | null {
  TestBed.configureTestingModule({
    providers: [
      { provide: LOCALE_ID, useValue: "en" },
      { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
    ],
  });
  // Only the computed label matters here, not the card around it.
  TestBed.overrideComponent(EventCardComponent, {
    set: { template: "", imports: [] },
  });
  const fixture = TestBed.createComponent(EventCardComponent);
  fixture.componentRef.setInput("event", { id: "camp", name: "Camp", ...event });
  return fixture.componentInstance.dateRange();
}

describe("EventCardComponent date", () => {
  it("shows only the dates of an event without a time", () => {
    const label = dateRange({
      timing: { mode: "date_only", start_date: "2027-07-19", end_date: "2027-07-25" },
    });

    expect(label).toContain("19");
    expect(label).toContain("25, 2027");
    expect(label).not.toContain("·");
  });

  it("still says when the end is open", () => {
    const start = Date.UTC(2027, 6, 19, 16) / 1000;

    expect(dateRange({
      startSeconds: start,
      endSeconds: start + 3600,
      timeZone: "Europe/Zurich",
      timing: { mode: "open_end", start_date: "2027-07-19" },
    })).toContain("Open end");
  });
});

const buildEvent = (data: Partial<EventSchema> = {}): PkEvent =>
  new PkEvent("event-123" as EventId, {
    name: "Swiss Jam",
    slug: "swissjam",
    venue_string: "Sportzentrum Josef",
    locality_string: "Zurich",
    start: Timestamp.fromDate(new Date("2027-06-14T10:00:00Z")),
    end: Timestamp.fromDate(new Date("2027-06-15T10:00:00Z")),
    time_zone: "Europe/Zurich",
    published: true,
    ...data,
  } as EventSchema);

async function render(
  event: PkEvent | EventSearchPreview,
  inputs: Record<string, unknown> = {},
  now = "2027-06-01T12:00:00Z",
) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: LOCALE_ID, useValue: "en" },
      { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(EventCardComponent);
  fixture.componentRef.setInput("event", event);
  // Saving the event has its own component and tests.
  fixture.componentRef.setInput("showRsvp", false);
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  return {
    card: fixture.componentInstance,
    element,
    link: element.querySelector("a")!,
    text: element.textContent!.replace(/\s+/gu, " "),
  };
}

describe("EventCardComponent", () => {
  afterEach(() => vi.useRealTimers());

  it("takes a loaded event as well as a search result", async () => {
    const { link, text } = await render(buildEvent());

    expect(link.getAttribute("href")).toBe("/events/swissjam");
    expect(text).toContain("Swiss Jam");
    expect(text).toContain("Sportzentrum Josef, Zurich");
  });

  it("links to the id of an event without a slug", async () => {
    const { link } = await render(buildEvent({ slug: undefined }));

    expect(link.getAttribute("href")).toBe("/events/event-123");
  });

  it("names the lowest price on the card and in the label of the link", async () => {
    const { link, text } = await render(
      buildEvent({
        ticket_options: [
          { id: "a", label: "Weekend", price: { currency: "USD", amount: 45 } },
          { id: "b", label: "Day", price: { currency: "USD", amount: 30 } },
        ],
      }),
    );

    expect(text).toContain("From $30");
    expect(link.getAttribute("aria-label")).toMatch(/, From \$30$/u);
  });

  it("announces drafts and cancelled events, which the label would hide", async () => {
    const draft = await render(buildEvent({ published: false }));
    expect(draft.link.getAttribute("aria-label")).toMatch(/^Draft, Swiss Jam/u);
    TestBed.resetTestingModule();

    const cancelled = await render(buildEvent({ lifecycle_status: "cancelled" }));
    expect(cancelled.link.getAttribute("aria-label")).toMatch(/^Cancelled, Swiss Jam/u);
  });

  it("says in words that an event is promoted, also in the label of the link", async () => {
    const promoted = await render(buildEvent({ is_promoted: true }));
    expect(promoted.element.querySelector(".promoted-label")?.textContent).toContain("Promoted");
    expect(promoted.link.getAttribute("aria-label")).toMatch(/^Promoted, Swiss Jam/u);
    TestBed.resetTestingModule();

    expect((await render(buildEvent())).text).not.toContain("Promoted");
  });

  it("tells a free event from one without a price", async () => {
    const free = await render(buildEvent({ is_free: true }));
    expect(free.element.querySelector(".price")?.textContent).toContain("Free");
    TestBed.resetTestingModule();

    const unknown = await render(buildEvent());
    expect(unknown.element.querySelector(".price")).toBeNull();
  });

  it("names no price for an event that is over or cancelled", async () => {
    const past = await render(buildEvent({ is_free: true }), {}, "2027-07-01T12:00:00Z");
    expect(past.card.priceLabel()).toBeNull();
    TestBed.resetTestingModule();

    const cancelled = await render(
      buildEvent({ is_free: true, lifecycle_status: "cancelled" }),
    );
    expect(cancelled.card.priceLabel()).toBeNull();
  });

  it("marks unpublished events as drafts", async () => {
    expect((await render(buildEvent({ published: false }))).text).toContain("Draft");
  });

  it("shows the right days of an older copy without a time zone", async () => {
    const copy = buildEvent({
      start: Timestamp.fromDate(new Date("2027-06-09T00:00:00Z")),
      end: Timestamp.fromDate(new Date("2027-06-14T00:00:00Z")),
      time_zone: undefined,
    });
    const { card, element, text } = await render(copy);

    expect(card.dateRange()).toMatch(/9.*13, 2027/u);
    expect(card.coverDate()).toEqual({ day: "9", month: "Jun" });
    expect(text).not.toContain("time zone missing");
    expect(element.querySelector("[data-status=invalid]")).toBeNull();
  });

  it("names what an event lacks only where administrators ask for it", async () => {
    const { text, element } = await render(buildEvent({ time_zone: undefined }), {
      showDataIssues: true,
    });

    expect(text).toContain("Local time zone missing");
    expect(element.querySelector("[data-status=invalid]")).not.toBeNull();
  });

  it("marks an event that is happening as ongoing", async () => {
    const { card, text } = await render(buildEvent(), {}, "2027-06-14T12:00:00Z");

    expect(card.status()).toBe("live");
    expect(text).toContain("Ongoing");
  });

  it("can be compact and leave out the button to save the event", async () => {
    const { element } = await render(buildEvent(), { compact: true });

    expect(element.classList.contains("compact")).toBe(true);
    expect(element.querySelector("app-event-rsvp")).toBeNull();
  });

  it("loads the resized banner and the logos of the event's series", async () => {
    const { element } = await render(
      buildEvent({
        banner_src:
          "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/event_media%2Fbanner.png?alt=media",
        series_ids: ["tour"],
      }),
      {
        seriesById: {
          tour: { id: "tour", name: "Tour", logo_src: "https://example.com/tour.png" },
        },
      },
    );

    expect(
      element.querySelector(".banner-frame img")?.getAttribute("src"),
    ).toContain("banner_800x800.png");
    expect(element.querySelector(".series-badge img")?.getAttribute("src")).toBe(
      "https://example.com/tour.png",
    );
  });

  it("opens in a new tab from pages of other sites", async () => {
    const { link } = await render(buildEvent(), { linkTarget: "_blank" });

    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener");
  });
});
