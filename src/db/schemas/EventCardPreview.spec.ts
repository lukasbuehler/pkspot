import { describe, expect, it } from "vitest";
import { buildEventCardPreview } from "./EventCardPreview";
import type { EventSchema } from "./EventSchema";

const event = (data: Partial<EventSchema> = {}): EventSchema =>
  ({
    name: "Jam",
    start: { seconds: 1_800_000_000, nanoseconds: 0 },
    end: { seconds: 1_800_010_000, nanoseconds: 0 },
    published: true,
    ...data,
  }) as EventSchema;

describe("buildEventCardPreview", () => {
  it("carries what a card needs for the right day, host and price", () => {
    const preview = buildEventCardPreview(
      "jam",
      event({
        time_zone: "Europe/Zurich",
        timing: { mode: "date_only", start_date: "2027-06-09", end_date: "2027-06-13" },
        lifecycle_status: "cancelled",
        organizer_name: "Parkour Club",
        is_free: true,
      }),
    );

    expect(preview).toMatchObject({
      id: "jam",
      name: "Jam",
      time_zone: "Europe/Zurich",
      timing: { mode: "date_only", start_date: "2027-06-09" },
      lifecycle_status: "cancelled",
      organizer_name: "Parkour Club",
      is_free: true,
    });
  });

  it("keeps a member's name and picture out of the copies", () => {
    const preview = buildEventCardPreview(
      "jam",
      event({
        organizer_user: { id: "member", display_name: "Member" },
      } as unknown as Partial<EventSchema>),
    );

    expect(JSON.stringify(preview)).not.toContain("Member");
  });

  it("copies only the parts of a ticket that decide the price", () => {
    const preview = buildEventCardPreview(
      "jam",
      event({
        ticket_options: [
          {
            id: "pass",
            label: "Weekend pass",
            description: "Long text",
            url: "https://example.com/tickets",
            price: { currency: "CHF", amount: 30 },
            availability: "available",
          },
          { id: "spectator", label: "Spectator" },
        ],
      }),
    );

    expect(preview.ticket_options).toEqual([
      {
        id: "pass",
        label: "Weekend pass",
        price: { currency: "CHF", amount: 30 },
        availability: "available",
      },
      { id: "spectator", label: "Spectator" },
    ]);
  });

  it("has no undefined values, which Firestore rejects", () => {
    expect(Object.values(buildEventCardPreview("jam", event()))).not.toContain(
      undefined,
    );
  });

  it("fills the old and the new promotion field from either one", () => {
    expect(buildEventCardPreview("jam", event({ is_sponsored: true }))).toMatchObject({
      is_promoted: true,
      is_sponsored: true,
    });
  });
});
