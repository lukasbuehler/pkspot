import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it } from "vitest";
import { AnalyticsService } from "../../services/analytics.service";
import type { EventDiscoveryItem } from "../../services/search.service";
import { EventCalendarItemComponent } from "./event-calendar-item.component";

const EVENT = {
  id: "jam",
  name: "Winter Jam",
  venueString: "Hall",
  localityString: "Gdańsk",
  startSeconds: 2_000,
  endSeconds: 3_000,
  timeZone: "UTC",
  lifecycleStatus: "planned",
  countryCode: "PL",
  communityKeys: [],
  regionKeys: ["europe"],
  rsvpCounts: { going: 0, interested: 0, notgoing: 0, total: 0 },
} as unknown as EventDiscoveryItem;

describe("EventCalendarItemComponent", () => {
  let fixture: ComponentFixture<EventCalendarItemComponent>;
  const render = (event: Partial<EventDiscoveryItem> = {}, now = 1_000, compact = false): HTMLElement => {
    for (const [name, value] of Object.entries({
      event: { ...EVENT, ...event }, startColumn: 1, span: 1, lane: 0, nowSeconds: now, compact,
    })) {
      fixture.componentRef.setInput(name, value);
    }
    fixture.detectChanges();
    return fixture.nativeElement;
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: AnalyticsService, useValue: { trackEvent: () => {} } }],
    });
    fixture = TestBed.createComponent(EventCalendarItemComponent);
  });

  it("shows the region colour and flag, and says the country", () => {
    const element = render();
    expect(element.style.getPropertyValue("--event-region-color")).toBe("var(--event-region-europe)");
    expect(element.querySelector(".event-flag")?.textContent).toBe("🇵🇱");
    expect(element.querySelector("a")?.getAttribute("aria-label")).toContain("Hall, Gdańsk, Poland");
  });

  it("shows a logo only when the event has one", () => {
    expect(render().querySelector("app-event-calendar-thumbnail")).toBeNull();
    expect(render({ logoSrc: "assets/logo.png" }).querySelector("app-event-calendar-thumbnail img")).not.toBeNull();
  });

  it("names the state of live, past and cancelled events", () => {
    const title = (event: Partial<EventDiscoveryItem>, now: number) =>
      render(event, now).querySelector(".event-name")?.textContent?.trim();
    expect(title({}, 1_000)).toBe("Winter Jam");
    expect(title({}, 2_500)).toBe("Live: Winter Jam");
    expect(title({}, 4_000)).toBe("Past: Winter Jam");
    expect(title({ lifecycleStatus: "cancelled" }, 4_000)).toBe("Cancelled: Winter Jam");
    expect(fixture.nativeElement.querySelector("a").getAttribute("aria-label")).toMatch(/^Cancelled: Winter Jam/u);
  });

  it("opens the event outside a frame only when asked to", () => {
    expect(render().querySelector("a")?.hasAttribute("target")).toBe(false);
    fixture.componentRef.setInput("linkTarget", "_blank");
    fixture.detectChanges();
    const link = fixture.nativeElement.querySelector("a");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener");
  });

  it("does not repeat a country the place already names", () => {
    const label = render({ localityString: "Gdańsk, Poland" }).querySelector("a")?.getAttribute("aria-label");
    expect(label?.match(/Poland/gu)).toHaveLength(1);
  });

  it("shows the flag on compact bars and none without a country", () => {
    expect(render({}, 1_000, true).querySelector(".calendar-bar")?.textContent?.replace(/\s+/gu, " ").trim())
      .toBe("🇵🇱Winter Jam");
    const element = render({ countryCode: undefined, regionKeys: [] });
    expect(element.querySelector(".event-flag")).toBeNull();
    expect(element.style.getPropertyValue("--event-region-color")).toBe("var(--mat-sys-primary)");
  });
});
