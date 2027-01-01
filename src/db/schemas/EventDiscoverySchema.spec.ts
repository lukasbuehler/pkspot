// @vitest-environment node
import { describe, expect, it } from "vitest";
import { EventSchema } from "./EventSchema";
import {
  EVENT_DISCOVERY_FIELDS,
  buildEventDiscoveryProjection,
  isEventOpenableByKnownReference,
  isEventPubliclyDiscoverable,
} from "./EventDiscoverySchema";

const event = (patch: Partial<EventSchema> = {}): EventSchema =>
  ({
    name: "Public jam",
    venue_string: "Main Hall",
    locality_string: "Zurich",
    location: { latitude: 47.37, longitude: 8.54 },
    location_raw: { lat: 47.37, lng: 8.54 },
    start: { seconds: 1, nanoseconds: 0 },
    end: { seconds: 2, nanoseconds: 0 },
    published: true,
    ...patch,
  }) as unknown as EventSchema;

describe("event discovery projection", () => {
  it.each([true, false])("forwards explicit livestream state %s for Typesense", (live) => {
    expect(buildEventDiscoveryProjection(event({livestream_live: live}))?.livestream_live).toBe(live);
  });

  it("says that an event is free only when it is marked as free", () => {
    expect(buildEventDiscoveryProjection(event({ is_free: true }))?.is_free).toBe(true);
    expect(buildEventDiscoveryProjection(event())).not.toHaveProperty("is_free");
  });

  it("lists picked and derived communities so followers of the place are reached", () => {
    const projection = buildEventDiscoveryProjection(
      event({
        community_keys: ["country:ch"],
        resolved_community_keys: ["country:ch", "locality:ch:zh:zuerich"],
      }),
    );
    expect(projection?.community_keys).toEqual(["country:ch", "locality:ch:zh:zuerich"]);
    expect(projection).not.toHaveProperty("resolved_community_keys");
  });

  it("keeps legacy published events publicly discoverable by default", () => {
    expect(isEventPubliclyDiscoverable(event())).toBe(true);
  });

  it("projects a public locationless date-only event", () => {
    const projection = buildEventDiscoveryProjection(
      event({
        venue_string: undefined,
        locality_string: undefined,
        location: undefined,
        location_raw: undefined,
        time_zone: undefined,
        has_location: false,
        timing: { start_date: "2026-09-12", mode: "date_only" },
      }),
    );

    expect(projection).toMatchObject({
      name: "Public jam",
      has_location: false,
      timing: { start_date: "2026-09-12", mode: "date_only" },
    });
    expect(projection).not.toHaveProperty("location");
    expect(projection).not.toHaveProperty("time_zone");
  });

  it.each(["draft", "unlisted", "private"] as const)(
    "excludes %s events from discovery",
    (state) => {
      const source =
        state === "draft"
          ? event({ publication_state: "draft" })
          : event({ visibility: state });
      expect(isEventPubliclyDiscoverable(source)).toBe(false);
      expect(buildEventDiscoveryProjection(source)).toBeNull();
    },
  );

  it("does not globally project organization-scoped discovery", () => {
    const source = event({
      discoverability: {
        audience: "organization_followers",
        organization_id: "club-1",
      },
    });

    expect(isEventPubliclyDiscoverable(source)).toBe(false);
    expect(buildEventDiscoveryProjection(source)).toBeNull();
  });

  it("allows known links only for published public and unlisted events", () => {
    expect(isEventOpenableByKnownReference(event())).toBe(true);
    expect(
      isEventOpenableByKnownReference(event({ visibility: "unlisted" })),
    ).toBe(true);
    expect(
      isEventOpenableByKnownReference(event({ visibility: "private" })),
    ).toBe(false);
    expect(
      isEventOpenableByKnownReference(event({ publication_state: "draft" })),
    ).toBe(false);
  });

  it("copies only approved public fields", () => {
    const projection = buildEventDiscoveryProjection(
      event({
        slug: "public-jam",
        time_zone: "Europe/Zurich",
        banner_fit: "contain",
        banner_accent_color: "#ffffff",
        lifecycle_status: "planned",
        rsvp_counts: {
          going: 10,
          interested: 4,
          notgoing: 1,
          total: 15,
        },
        program: { active_plan_id: "main", plans: [] },
        owner: { type: "user", user_id: "owner-1" },
        viewer_policy: { audience: "invited" },
        created_by: { uid: "admin-1" },
      }),
    );

    expect(projection).toMatchObject({
      slug: "public-jam",
      publication_state: "published",
      visibility: "public",
      discoverability: { audience: "global" },
      published: true,
      time_zone: "Europe/Zurich",
      banner_fit: "contain",
      banner_accent_color: "#ffffff",
      lifecycle_status: "planned",
      rsvp_counts: {
        going: 10,
        interested: 4,
        notgoing: 1,
        total: 15,
      },
    });
    expect(projection).not.toHaveProperty("program");
    expect(projection).not.toHaveProperty("owner");
    expect(projection).not.toHaveProperty("viewer_policy");
    expect(projection).not.toHaveProperty("created_by");
  });

  it("keeps sensitive and full-detail fields out of the allowlist", () => {
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("program");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("owner");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("viewer_policy");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("created_by");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("media");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("custom_markers");
    expect(EVENT_DISCOVERY_FIELDS).not.toContain("area_polygon");
  });
});
