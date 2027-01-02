// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import { buildVisibleEventMarkers, eventPinSize } from "./map-event-map-items.model";

function eventStub(
  overrides: Partial<PkEvent> & { id: string },
): PkEvent {
  return {
    slug: overrides.id,
    name: overrides.id,
    location: { lat: 47, lng: 8 },
    customMarkers: [],
    communityKeys: [],
    eventCategories: [],
    isPast: () => false,
    isLive: () => false,
    isUpcoming: () => true,
    isPromotable: () => false,
    start: new Date("2026-06-01T10:00:00Z"),
    status: () => "upcoming",
    effectiveBadgeLogoSrc: () => undefined,
    effectiveBadgeLogoFit: () => "contain",
    effectiveBadgeLogoBackgroundColor: () => undefined,
    ...overrides,
  } as PkEvent;
}

describe("map event map items", () => {
  const now = new Date("2026-05-27T10:00:00Z");
  const storageEventImageUrl =
    "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/event_media%2Fbadge.png?alt=media";

  it("pins only events listed under the open community", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        eventStub({ id: "lausanne", communityKeys: ["locality:ch:vd:lausanne"] }),
        eventStub({ id: "merged", communityKeys: ["locality:ch:vd:pully"] }),
        eventStub({ id: "hamburg", communityKeys: ["country:de"] }),
        eventStub({ id: "unlisted" }),
      ],
      selectedEvent: null,
      mode: "all",
      now,
      communityKeys: ["locality:ch:vd:lausanne", "locality:ch:vd:pully"],
    });

    expect(markers.map((marker) => marker.id)).toEqual([
      "event:lausanne",
      "event:merged",
    ]);
  });

  it("also pins events inside the open community's circle without its key", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        // About 1 km from the centre, tagged only with its suburb.
        eventStub({ id: "inside", location: { lat: -33.87, lng: 151.2 }, communityKeys: ["locality:au:nsw:surry-hills"] }),
        // About 100 km away and untagged.
        eventStub({ id: "outside", location: { lat: -34.8, lng: 151.2 }, communityKeys: [] }),
      ],
      selectedEvent: null,
      mode: "all",
      now,
      communityKeys: ["locality:au:nsw:sydney"],
      communityArea: { center: { lat: -33.8688, lng: 151.2093 }, radiusM: 40_000 },
    });

    expect(markers.map((marker) => marker.id)).toEqual(["event:inside"]);
  });

  it("marks the pin of the open event and keeps it above the others", () => {
    const selectedEvent = eventStub({ id: "event-1" });

    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        selectedEvent,
        eventStub({ id: "event-2", status: () => "live" }),
        eventStub({ id: "event-3", isPast: () => true }),
      ],
      selectedEvent,
      mode: "events",
      now,
    });

    expect(markers.map(({ id, selected, color }) => [id, selected, color])).toEqual([
      ["event:event-2", false, "secondary"],
      ["event:event-1", true, "primary"],
    ]);
    // Nothing else on the map may push it away.
    expect(markers[1].priority).toBe("required");
  });

  it("keeps the open event's pin whatever the map lists or filters", () => {
    const pins = (mode: "spots" | "events", overrides: Partial<PkEvent> = {}) =>
      buildVisibleEventMarkers({
        visibleEvents: [eventStub({ id: "event-2" })],
        selectedEvent: eventStub({ id: "event-1", ...overrides }),
        mode,
        now,
        communityKeys: ["locality:ch:zh:zurich"],
      }).map((marker) => marker.id);

    expect(pins("spots")).toEqual(["event:event-1"]);
    expect(pins("events")).toEqual(["event:event-1"]);
    expect(pins("events", { isPast: () => true })).toEqual(["event:event-1"]);
  });

  it("uses resized storage images for event marker logos", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        eventStub({
          id: "event-2",
          effectiveBadgeLogoSrc: () => storageEventImageUrl,
        }),
      ],
      selectedEvent: null,
      mode: "events",
      now,
    });

    expect(markers[0].imageSrc).toBe(
      "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/event_media%2Fbadge_800x800.png?alt=media",
    );
    expect(markers[0].imageFit).toBe("contain");
  });

  it("adds venue context to event marker hover previews", () => {
    const event = eventStub({
      id: "event-2",
      venueString: "Main Hall",
      localityString: "Zurich",
      localityLabel: "Zurich",
    });
    const markers = buildVisibleEventMarkers({
      visibleEvents: [event],
      selectedEvent: null,
      mode: "events",
      now,
    });

    expect(markers[0].description).toBe("Main Hall, Zurich");
    expect(markers[0].previewEvent).toBe(event);
  });

  it("preserves an event logo cover setting", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        eventStub({
          id: "event-2",
          effectiveBadgeLogoSrc: () => storageEventImageUrl,
          effectiveBadgeLogoFit: () => "cover",
        }),
      ],
      selectedEvent: null,
      mode: "events",
      now,
    });

    expect(markers[0].imageFit).toBe("cover");
  });

  it("uses the primary container color when an event has no marker background override", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [eventStub({ id: "event-2" })],
      selectedEvent: null,
      mode: "events",
      now,
    });

    expect(markers[0].imageBackgroundColor).toBe(
      "var(--mat-sys-primary-container)",
    );
  });

  it("preserves the effective event logo background color", () => {
    const markers = buildVisibleEventMarkers({
      visibleEvents: [
        eventStub({
          id: "event-2",
          effectiveBadgeLogoSrc: () => storageEventImageUrl,
          effectiveBadgeLogoBackgroundColor: () => "#fefefe",
        }),
      ],
      selectedEvent: null,
      mode: "events",
      now,
    });

    expect(markers[0].imageBackgroundColor).toBe("#fefefe");
  });

  it("draws an event's pin larger the closer its start is", () => {
    const size = (start: string) => eventPinSize(eventStub({ id: "jam", start: new Date(start) }), now);

    expect(size("2026-05-26T10:00:00Z")).toBe(44); // Since yesterday: live.
    expect(size("2026-06-10T10:00:00Z")).toBe(44); // In two weeks.
    expect(size("2026-06-11T10:00:00Z")).toBe(36);
    expect(size("2026-07-27T10:00:00Z")).toBe(36); // In two months.
    expect(size("2026-07-28T10:00:00Z")).toBe(28);
  });

  it("gives the open event the largest pin, however far away it is", () => {
    const event = eventStub({ id: "jam", start: new Date("2027-05-01T10:00:00Z") });
    const [marker] = buildVisibleEventMarkers({
      visibleEvents: [event],
      selectedEvent: event,
      mode: "all",
      now,
    });
    expect(marker.size).toBeGreaterThan(44);
  });

  it("shows the event's first type on its pin, live or not", () => {
    const icon = (overrides: Partial<PkEvent>) =>
      buildVisibleEventMarkers({
        visibleEvents: [eventStub({ id: "jam", ...overrides })],
        selectedEvent: null,
        mode: "all",
        now,
      })[0].icons;

    expect(icon({ eventCategories: ["jam", "competition"] })).toEqual(["groups"]);
    expect(icon({ eventCategories: ["competition"], status: () => "live" })).toEqual(["trophy"]);
    // Without a type that says something: a calendar.
    expect(icon({ eventCategories: ["other"] })).toEqual(["event"]);
    expect(icon({ eventCategories: [] })).toEqual(["event"]);
  });
});
