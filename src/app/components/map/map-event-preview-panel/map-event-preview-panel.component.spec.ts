import { Component, input } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { Timestamp } from "firebase/firestore";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Event as PkEvent } from "../../../../db/models/Event";
import type { EventId, EventSchema } from "../../../../db/schemas/EventSchema";
import { AnalyticsService } from "../../../services/analytics.service";
import { EventRsvpComponent } from "../../event-rsvp/event-rsvp.component";
import { MapEventPreviewPanelComponent } from "./map-event-preview-panel.component";

@Component({ selector: "app-event-rsvp", template: "" })
class RsvpStubComponent {
  readonly eventId = input<string>();
  readonly single = input(false);
  readonly defaultNotificationLevel = input<string>();
}

const buildEvent = (data: Partial<EventSchema> = {}): PkEvent =>
  new PkEvent("event-123" as EventId, {
    name: "City Jam",
    slug: "city-jam",
    venue_string: "Main Hall",
    locality_string: "Zurich",
    start: Timestamp.fromDate(new Date("2027-06-14T10:00:00Z")),
    end: Timestamp.fromDate(new Date("2027-06-15T10:00:00Z")),
    time_zone: "Europe/Zurich",
    published: true,
    ...data,
  } as EventSchema);

async function render(inputs: Record<string, unknown>) {
  const trackEvent = vi.fn();
  TestBed.configureTestingModule({
    providers: [provideRouter([{ path: "**", children: [] }]), { provide: AnalyticsService, useValue: { trackEvent } }],
  }).overrideComponent(MapEventPreviewPanelComponent, {
    remove: { imports: [EventRsvpComponent] },
    add: { imports: [RsvpStubComponent] },
  });
  const fixture = TestBed.createComponent(MapEventPreviewPanelComponent);
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  await fixture.whenStable();
  const element = fixture.nativeElement as HTMLElement;
  const button = (name: string) =>
    Array.from(element.querySelectorAll<HTMLElement>("a, button")).find((candidate) =>
      `${candidate.getAttribute("aria-label")} ${candidate.textContent}`.includes(name),
    );
  return { fixture, element, button, trackEvent };
}

describe("MapEventPreviewPanelComponent", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-06-01T12:00:00Z") });
  });
  afterEach(() => vi.useRealTimers());

  it.each([true, false])("shows the card, Interested and the way to the page (sheet: %s)", async (compact) => {
    const { element, button, trackEvent } = await render({ event: buildEvent(), compact });

    expect(element.querySelector("app-event-card")?.textContent).toContain("City Jam");
    expect(element.querySelector("app-event-rsvp")).not.toBeNull();
    const open = button("Open event")!;
    expect(open.getAttribute("href")).toBe("/events/city-jam");
    open.click();
    expect(trackEvent).toHaveBeenCalledWith(
      "event_card_clicked",
      expect.objectContaining({ event_id: "event-123", surface: "map_event_preview" }),
    );
  });

  it.each([true, false])("can be closed, also while the event loads (sheet: %s)", async (compact) => {
    const { fixture, element, button } = await render({ event: null, compact });
    const dismissed = vi.fn();
    fixture.componentInstance.dismiss.subscribe(dismissed);

    expect(element.textContent).toContain("Loading event");
    button("Close")!.click();
    expect(dismissed).toHaveBeenCalledOnce();
  });

  it.each([true, false])("leads back to the panel it came from (sheet: %s)", async (compact) => {
    const { fixture, button } = await render({ event: buildEvent(), compact, backLabel: "Zurich City" });
    const back = vi.fn();
    fixture.componentInstance.back.subscribe(back);
    button("Zurich City")!.click();
    expect(back).toHaveBeenCalledOnce();
  });

  it("asks nobody to come to an event that is over or cancelled", async () => {
    const { fixture, element } = await render({ event: buildEvent({ lifecycle_status: "cancelled" }) });
    expect(element.querySelector("app-event-rsvp")).toBeNull();

    vi.setSystemTime(new Date("2027-07-01T12:00:00Z"));
    fixture.componentRef.setInput("event", buildEvent());
    await fixture.whenStable();
    expect(element.querySelector("app-event-rsvp")).toBeNull();
  });
});
