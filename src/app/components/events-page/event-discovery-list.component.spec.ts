import { TestBed } from "@angular/core/testing";
import { describe, expect, it } from "vitest";
import type { EventDiscoveryItem } from "../../services/search.service";
import { EventDiscoveryListComponent } from "./event-discovery-list.component";

function event(id: string, bannerSrc?: string): EventDiscoveryItem {
  return { id, bannerSrc } as EventDiscoveryItem;
}

/** The cards are not rendered: only the choice of the priority card is under test. */
function priorityEventId(events: EventDiscoveryItem[]): string | null {
  const fixture = TestBed.createComponent(EventDiscoveryListComponent);
  fixture.componentRef.setInput("events", events);
  return fixture.componentInstance.priorityEventId();
}

describe("EventDiscoveryListComponent", () => {
  it("gives priority to the first card with a banner, not to the first card", () => {
    expect(
      priorityEventId([
        event("no-banner"),
        event("also-no-banner"),
        event("first-banner", "https://example.com/a.jpg"),
        event("second-banner", "https://example.com/b.jpg"),
      ]),
    ).toBe("first-banner");
  });

  it("gives no card priority when the first banner is below the first screen", () => {
    expect(
      priorityEventId([
        event("1"), event("2"), event("3"), event("4"),
        event("far-down", "https://example.com/a.jpg"),
      ]),
    ).toBeNull();
    expect(priorityEventId([])).toBeNull();
  });
});
