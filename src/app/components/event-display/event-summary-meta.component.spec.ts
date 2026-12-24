import { LOCALE_ID } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { Timestamp } from "firebase/firestore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import { EventId, EventSchema } from "../../../db/schemas/EventSchema";
import { EventSummaryMetaComponent } from "./event-summary-meta.component";

const buildEvent = (
  id: string,
  start: string,
  end: string,
  patch: Partial<EventSchema> = {},
): PkEvent =>
  new PkEvent(id as EventId, {
    name: "Swiss Jam 2026",
    venue_string: "Sportzentrum Josef",
    locality_string: "Zurich, Switzerland",
    start: Timestamp.fromDate(new Date(start)),
    end: Timestamp.fromDate(new Date(end)),
    bounds: { north: 47.4, south: 47.3, east: 8.6, west: 8.5 },
    ...patch,
  } as EventSchema);

describe("EventSummaryMetaComponent", () => {
  let fixture: ComponentFixture<EventSummaryMetaComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [EventSummaryMetaComponent],
      providers: [{ provide: LOCALE_ID, useValue: "en" }],
    });

    fixture = TestBed.createComponent(EventSummaryMetaComponent);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks event page status text with semantic statuses", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-14T12:00:00.000Z"));
    fixture.componentRef.setInput(
      "event",
      buildEvent(
        "live-event",
        "2026-06-14T10:00:00.000Z",
        "2026-06-15T10:00:00.000Z",
      ),
    );
    fixture.detectChanges();

    let status = fixture.debugElement.query(By.css(".event-status"));
    let dateRange = fixture.debugElement.query(By.css(".event-date-range"));
    expect(status.attributes["data-status"]).toBe("live");
    expect(dateRange.nativeElement.textContent).toContain("Jun");

    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    fixture.componentRef.setInput(
      "event",
      buildEvent(
        "upcoming-event",
        "2026-06-14T10:00:00.000Z",
        "2026-06-15T10:00:00.000Z",
      ),
    );
    fixture.detectChanges();

    status = fixture.debugElement.query(By.css(".event-status"));
    dateRange = fixture.debugElement.query(By.css(".event-date-range"));
    expect(status.attributes["data-status"]).toBe("upcoming");
    expect(dateRange.nativeElement.textContent).toContain("Jun");
  });

  it("says that the venue is still open, also when the town is known", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T12:00:00.000Z"));
    const venueOf = (patch: Partial<EventSchema>) => {
      fixture.componentRef.setInput(
        "event",
        buildEvent(
          "jam",
          "2026-06-14T10:00:00.000Z",
          "2026-06-15T10:00:00.000Z",
          { venue_string: "", ...patch },
        ),
      );
      fixture.detectChanges();
      return fixture.debugElement
        .query(By.css(".event-venue"))
        .nativeElement.textContent.trim();
    };

    expect(venueOf({})).toMatch(/Zurich.* · Venue to be announced$/);
    expect(venueOf({ venue_string: "Hall" })).not.toContain("announced");
    expect(venueOf({ spot_ids: ["hall"] })).not.toContain("announced");
    expect(venueOf({ has_venue_spot: true })).not.toContain("announced");
    expect(venueOf({ listing_tier: "community" })).not.toContain("announced");
    vi.setSystemTime(new Date("2026-07-01T12:00:00.000Z"));
    expect(venueOf({})).not.toContain("announced");
  });

  it("shows structured attendance restrictions", () => {
    fixture.componentRef.setInput(
      "event",
      buildEvent(
        "member-event",
        "2026-06-14T10:00:00.000Z",
        "2026-06-15T10:00:00.000Z",
        {
          attendance: {
            social: "rsvp",
            admission: "registration",
            eligibility: {
              type: "organization_members",
              organization_id: "club-1",
            },
          },
        },
      ),
    );
    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.css(".attendance-restriction"))
        .nativeElement.textContent,
    ).toContain("Organization members only");
  });
});
