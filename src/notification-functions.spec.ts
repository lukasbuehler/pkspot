// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import {
  clampFcmTtlMs,
  firstSpotIdPayload,
  notificationCopy,
} from "../functions/src/notificationFunctions";
import { normalizeEventReminderOffsets } from "./db/schemas/NotificationSchema";

describe("notification functions", () => {
  it("clamps FCM transport TTLs independently from intent retention", () => {
    const now = Date.parse("2026-08-03T12:00:00Z");
    const dayMs = 24 * 60 * 60 * 1000;

    expect(clampFcmTtlMs(now - dayMs, now)).toBe(0);
    expect(clampFcmTtlMs(now + dayMs, now)).toBe(dayMs);
    expect(clampFcmTtlMs(now + 90 * dayMs, now)).toBe(28 * dayMs);
  });

  it.each([
    ["en", "1 new Spot worth a look", "Alpha is a fresh recommendation from a community you follow."],
    ["de", "1 neuer sehenswerter Spot", "Entdecke Alpha, neu empfohlen in deinen Communities."],
  ])("words a %s Spot digest with a single Spot in the singular", (locale, title, body) => {
    const digest = (count: string) => ({
      type: "community_spot_digest",
      payload: { spot_count: count, top_spot_name: "Alpha" },
    }) as unknown as Parameters<typeof notificationCopy>[0];

    expect(notificationCopy(digest("1"), locale)).toEqual({ title, body });
    expect(notificationCopy(digest("3"), locale).title).toMatch(/^3 \S+ .*Spots/);
  });

  it.each(["es", "fr", "it", "nl"])("writes %s push notifications in that language, not English", (locale) => {
    const intents: Array<[string, Record<string, string>]> = [
      ["follow_request", { requester_name: "Alex" }],
      ["follow_accepted", { followed_user_name: "Alex" }],
      ["new_follower", { follower_name: "Alex" }],
      ["new_follower", { follower_name: "Alex", relationship: "mutual" }],
      ["event_reminder", { event_name: "Jam", rsvp: "interested", venue_name: "Park" }],
      ["event_reminder", { event_name: "Jam", rsvp: "going" }],
      ["event_registration_update", { event_name: "Jam" }],
      ["event_update", { event_name: "Jam", change: "cancelled" }],
      ["event_update", { event_name: "Jam", change: "location", venue_name: "Park" }],
      ["spot_edit_update", { outcome: "approved", spot_name: "Alpha" }],
      ["spot_edit_update", { outcome: "rejected", spot_name: "Alpha" }],
      ["spot_report_update", { outcome: "action_taken", target_name: "Alpha" }],
      ["spot_report_update", { outcome: "closed", target_name: "Alpha" }],
      ["community_info_update", { outcome: "approved", community_name: "Zurich" }],
      ["community_info_update", { outcome: "rejected", community_name: "Zurich" }],
      ["community_event", { event_name: "Jam", community_name: "Zurich" }],
      ["community_spot_digest", { spot_count: "3", top_spot_name: "Alpha" }],
      ["community_spot_digest", { spot_count: "3" }],
    ];
    for (const [type, payload] of intents) {
      const intent = { type, payload } as unknown as Parameters<typeof notificationCopy>[0];
      const english = notificationCopy(intent, "en");
      const localized = notificationCopy(intent, locale);
      expect(localized.title, `${type} title`).not.toBe(english.title);
      expect(localized.body, `${type} body`).not.toBe(english.body);
    }
  });

  it("reads the legacy 30-minute reminder offset as 2 hours", () => {
    expect(normalizeEventReminderOffsets(undefined)).toEqual([1440, 120]);
    expect(normalizeEventReminderOffsets(null)).toEqual([1440, 120]);
    expect(normalizeEventReminderOffsets([])).toEqual([]);
    expect(normalizeEventReminderOffsets([120])).toEqual([120]);
    expect(normalizeEventReminderOffsets([30])).toEqual([120]);
    // No build ever wrote 60; it is read as 2 hours to be safe.
    expect(normalizeEventReminderOffsets([60])).toEqual([120]);
    expect(normalizeEventReminderOffsets([30, 120, 1440])).toEqual([1440, 120]);
    expect(normalizeEventReminderOffsets([15, "120", 1440])).toEqual([1440]);
  });

  it("words event reminder pushes for 1 day, 2 hours and the legacy 30 minutes", () => {
    const title = (offset: string, locale: string) =>
      notificationCopy(
        {
          type: "event_reminder",
          payload: {
            event_name: "Jam",
            reminder_offset_minutes: offset,
            rsvp: "going",
          },
        } as unknown as Parameters<typeof notificationCopy>[0],
        locale,
      ).title;

    expect(title("1440", "en")).toBe("Jam is tomorrow");
    expect(title("120", "en")).toBe("Jam starts in 2 hours");
    expect(title("30", "en")).toBe("Jam starts in 30 minutes");
    expect(title("120", "de")).toBe("Jam beginnt in 2 Stunden");
    expect(title("120", "es")).toBe("Jam empieza en 2 horas");
    expect(title("120", "fr")).toBe("Jam commence dans 2 heures");
    expect(title("120", "it")).toBe("Jam inizia tra 2 ore");
    expect(title("120", "nl")).toBe("Jam begint over 2 uur");
  });

  it("bounds legacy digest Spot IDs to one FCM payload item", () => {
    const fullList = Array.from({ length: 500 }, (_, index) => `spot-${index}`);

    expect(firstSpotIdPayload(JSON.stringify(fullList))).toBe('["spot-0"]');
    expect(firstSpotIdPayload("not-json")).toBeUndefined();
  });

  it("immediately claims newly-created due intents and retains scheduled recovery", () => {
    const source = readFileSync(
      resolve("functions/src/notificationFunctions.ts"),
      "utf8",
    );
    const index = readFileSync(resolve("functions/src/index.ts"), "utf8");

    expect(source).toContain("export const onImmediateNotificationIntentCreate");
    expect(source).toContain('onDocumentCreated(\n  "notification_intents/{intentId}"');
    expect(source).toContain("sendAfter.toMillis() > Date.now()");
    expect(source.indexOf("await syncNotificationFeedProjection(snapshot.id"))
      .toBeLessThan(source.indexOf("await processIntent(snapshot.ref)"));
    expect(source).toContain("await processIntent(snapshot.ref)");
    expect(source).toContain('{ schedule: "every 1 minutes", timeZone: "UTC" }');
    expect(index).toContain("onImmediateNotificationIntentCreate");
  });

  it("projects duplicate resolutions as reporter-visible outcomes", () => {
    const notifications = readFileSync(
      resolve("functions/src/notificationFunctions.ts"),
      "utf8",
    );
    const safetyCases = readFileSync(
      resolve("functions/src/safetyCaseProjectionFunctions.ts"),
      "utf8",
    );

    expect(notifications).toContain('value === "resolve_duplicate_spot"');
    expect(safetyCases).toContain(
      'actionType === "delete_spot" || actionType === "resolve_duplicate_spot"',
    );
  });

  it("delivers notification navigation data needed by every click surface", () => {
    const deliverySource = readFileSync(
      resolve("functions/src/notificationFunctions.ts"),
      "utf8",
    );
    const digestSource = readFileSync(
      resolve("functions/src/communityNotificationFunctions.ts"),
      "utf8",
    );
    const serviceWorkerSource = readFileSync(
      resolve("src/firebase-messaging-sw.js"),
      "utf8",
    );

    expect(digestSource).toContain("path: topSpotPath");
    expect(digestSource).toContain("top_spot_path: topSpotPath");
    expect(deliverySource).toContain('intent.payload["top_spot_path"]');
    expect(deliverySource).toContain(
      'firstSpotIdPayload(intent.payload["spot_ids"])',
    );
    expect(deliverySource).toContain(
      '...(fcmSpotIds ? { spot_ids: fcmSpotIds } : {})',
    );
    expect(serviceWorkerSource).toContain("notificationPath(data)");
    expect(serviceWorkerSource).toContain('data.type !== "community_spot_digest"');
  });

  it("keeps service-worker notification paths on the app origin", () => {
    const source = readFileSync(resolve("src/firebase-messaging-sw.js"), "utf8");
    const context: Record<string, unknown> = {
      URL,
      URLSearchParams,
      importScripts: () => undefined,
      firebase: {
        initializeApp: () => undefined,
        messaging: () => ({ onBackgroundMessage: () => undefined }),
      },
      self: {
        location: { origin: "https://pkspot.app" },
        addEventListener: () => undefined,
      },
    };
    runInNewContext(source, context);
    const safeOptionalPath = context["safeOptionalPath"] as (
      value: unknown,
    ) => string | null;

    expect(safeOptionalPath("/map/spots/test?tab=media#photo")).toBe(
      "/map/spots/test?tab=media#photo",
    );
    expect(safeOptionalPath("/\\attacker.example")).toBeNull();
    expect(safeOptionalPath("//attacker.example")).toBeNull();
  });
});
