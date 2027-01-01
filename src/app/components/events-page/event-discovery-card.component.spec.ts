import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../../services/analytics.service";
import type { EventSearchPreview } from "../../services/search.service";
import { EventDiscoveryCardComponent } from "./event-discovery-card.component";

function dateRange(event: Partial<EventSearchPreview>): string | null {
  TestBed.configureTestingModule({
    providers: [
      { provide: LOCALE_ID, useValue: "en" },
      { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
    ],
  });
  // Only the computed label matters here, not the card around it.
  TestBed.overrideComponent(EventDiscoveryCardComponent, {
    set: { template: "", imports: [] },
  });
  const fixture = TestBed.createComponent(EventDiscoveryCardComponent);
  fixture.componentRef.setInput("event", { id: "camp", name: "Camp", ...event });
  return fixture.componentInstance.dateRange();
}

describe("EventDiscoveryCardComponent date", () => {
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
