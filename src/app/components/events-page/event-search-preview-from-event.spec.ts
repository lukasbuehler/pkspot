import { describe, expect, it } from "vitest";
import { Event as PkEvent } from "../../../db/models/Event";
import type { EventSchema } from "../../../db/schemas/EventSchema";
import { eventSearchPreviewFromEvent } from "./event-search-preview-from-event";

function eventWith(fields: Partial<EventSchema>): PkEvent {
  return new PkEvent("event-1", {
    name: "Jam",
    start: new Date("2026-12-05T10:00:00Z"),
    end: new Date("2026-12-05T16:00:00Z"),
    ...fields,
  } as unknown as EventSchema);
}

describe("eventSearchPreviewFromEvent", () => {
  it("keeps an organization host with its logo", () => {
    const preview = eventSearchPreviewFromEvent(
      eventWith({
        organizer: {
          type: "organization",
          organization: {
            id: "org-a",
            name: "Parkour Association",
            slug: "parkour-association",
            logo_url: "https://example.com/logo.png",
            logo_background_color: "#ffffff",
          },
        } as EventSchema["organizer"],
      }),
    );

    expect(preview).toMatchObject({
      organizerKind: "organization",
      organizerName: "Parkour Association",
      organizerOrganizationId: "org-a",
      organizerSlug: "parkour-association",
      organizerLogoSrc: "https://example.com/logo.png",
      organizerLogoBackgroundColor: "#ffffff",
    });
  });

  it("keeps a community member host", () => {
    const preview = eventSearchPreviewFromEvent(
      eventWith({
        organizer_user: {
          uid: "user-b",
          display_name: "Sam",
          profile_picture: "https://example.com/sam.jpg",
        },
      }),
    );

    expect(preview).toMatchObject({
      organizerKind: "user",
      organizerName: "Sam",
      organizerUserId: "user-b",
      organizerAvatarSrc: "https://example.com/sam.jpg",
    });
  });

  it("keeps a plain organizer name and leaves hostless events without one", () => {
    expect(
      eventSearchPreviewFromEvent(eventWith({ organizer_name: "Local crew" })),
    ).toMatchObject({ organizerKind: "name", organizerName: "Local crew" });
    expect(eventSearchPreviewFromEvent(eventWith({})).organizerKind).toBeUndefined();
  });
});
