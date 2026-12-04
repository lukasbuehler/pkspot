const test = require("node:test");
const assert = require("node:assert/strict");
const {
  eventReminderIntentId,
  migrate,
  normalizeOffsets,
  plannedEventReminders,
  plannedSessionSendAfterMs,
  subscriptionOffsets,
} = require("./migrate_event_reminder_offsets.cjs");

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

test("reads the legacy 30 minutes as 2 hours and missing offsets as both defaults", () => {
  assert.deepEqual(normalizeOffsets(undefined), [1440, 120]);
  assert.deepEqual(normalizeOffsets([]), []);
  assert.deepEqual(normalizeOffsets([120]), [120]);
  assert.deepEqual(normalizeOffsets([30]), [120]);
  assert.deepEqual(normalizeOffsets([30, 1440, 60, 15]), [1440, 120]);
  assert.deepEqual(subscriptionOffsets(undefined), [1440, 120]);
  assert.deepEqual(subscriptionOffsets({ event_reminders: false, reminder_offsets_minutes: [30] }), []);
  assert.deepEqual(subscriptionOffsets({ active: true, reminder_offsets_minutes: [30] }), [120]);
});

test("keeps the intent IDs the Functions use", () => {
  assert.equal(eventReminderIntentId("e", "u", 120), "event_reminder_e_u");
  assert.equal(eventReminderIntentId("e", "u", 30), "event_reminder_e_u_30");
  assert.equal(eventReminderIntentId("e", "u", 1440), "event_reminder_e_u_1440");
});

test("plans only reminders that are still ahead", () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const legacy = {
    recipient_uid: "u",
    source_path: "events/e/rsvps/u",
    path: "/events/e",
    channel_id: "event_reminders",
    thread_key: "event:e",
    actions: [{ id: "mark_event_going" }],
    payload: {
      event_id: "e",
      event_name: "Jam",
      starts_at: new Date(now + 5 * HOUR_MS).toISOString(),
      reminder_offset_minutes: "30",
      rsvp: "interested",
    },
  };
  const planned = plannedEventReminders(legacy, [1440, 120], now);
  assert.deepEqual(planned.map((item) => item.id), ["event_reminder_e_u"]);
  assert.equal(planned[0].sendAfterMs, now + 3 * HOUR_MS);
  assert.equal(planned[0].data.payload.reminder_offset_minutes, "120");
  assert.deepEqual(planned[0].data.actions, [{ id: "mark_event_going" }]);
  assert.equal(planned[0].data.expires_at_ms, now + 5 * HOUR_MS + DAY_MS);
});

test("moves session reminders to 2 hours only while that is ahead", () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const at = (ms) => ({ expires_at: { toMillis: () => ms } });
  assert.equal(plannedSessionSendAfterMs(at(now + 3 * HOUR_MS), now), now + HOUR_MS);
  assert.equal(plannedSessionSendAfterMs(at(now + 90 * 60 * 1000), now), null);
});

const emulatorTest = process.env.FIRESTORE_EMULATOR_HOST ? test : test.skip;

emulatorTest("replaces pending 30-minute intents and is idempotent", async () => {
  const admin = require("firebase-admin");
  const app = admin.initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" },
    `reminder-migration-${Date.now()}`,
  );
  const db = app.firestore();
  const { Timestamp } = admin.firestore;
  const now = Date.now();
  const start = now + 2 * DAY_MS;
  const intentPath = (eventId, offset) =>
    `notification_intents/${eventReminderIntentId(eventId, "m-user", offset)}`;
  const intent = (eventId, offset) => ({
    recipient_uid: "m-user",
    type: "event_reminder",
    source_path: `events/${eventId}/rsvps/m-user`,
    send_after: Timestamp.fromMillis(start - offset * 60 * 1000),
    expires_at: Timestamp.fromMillis(start + DAY_MS),
    dedupe_key: eventReminderIntentId(eventId, "m-user", offset),
    status: "pending",
    path: `/events/${eventId}`,
    channel_id: "event_reminders",
    payload: {
      event_id: eventId,
      event_name: "Jam",
      starts_at: new Date(start).toISOString(),
      reminder_offset_minutes: String(offset),
      rsvp: "going",
    },
    attempts: 0,
  });
  try {
    // A saved event without a subscription: gets both defaults.
    await db.doc(intentPath("m-event", 30)).set(intent("m-event", 30));
    // A subscription that chose only 30 minutes: gets 2 hours.
    await db.doc("events/m-event-2/live_update_subscribers/m-user")
      .set({ user_id: "m-user", active: true, event_reminders: true, reminder_offsets_minutes: [30] });
    await db.doc(intentPath("m-event-2", 30)).set(intent("m-event-2", 30));
    // Both 2 hours and 30 minutes queued: the 2-hour one is kept as is.
    await db.doc("events/m-event-4/live_update_subscribers/m-user")
      .set({ user_id: "m-user", active: true, event_reminders: true, reminder_offsets_minutes: [120, 30] });
    const keptTwoHour = { ...intent("m-event-4", 120), created_at: Timestamp.fromMillis(1) };
    await db.doc(intentPath("m-event-4", 120)).set(keptTwoHour);
    await db.doc(intentPath("m-event-4", 30)).set(intent("m-event-4", 30));
    // A planned-session reminder queued 30 minutes before the start.
    await db.doc("notification_intents/session-s1-m-user-1").set({
      ...intent("unused", 30),
      payload: { session_id: "s1", session_revision: "1", event_name: "PK Spot", venue_name: "", reminder_offset_minutes: "30", rsvp: "interested" },
      expires_at: Timestamp.fromMillis(start),
    });
    // An unrelated current reminder stays untouched.
    await db.doc(intentPath("m-event-3", 120)).set(intent("m-event-3", 120));

    const quiet = () => undefined;
    const dryRun = await migrate({ db, Timestamp, apply: false, log: quiet });
    assert.equal(dryRun.legacyIntents, 4);
    assert.equal(
      (await db.doc(intentPath("m-event", 30)).get()).data().status,
      "pending",
      "a dry run writes nothing",
    );

    const applied = await migrate({ db, Timestamp, apply: true, log: quiet });
    assert.deepEqual(
      {
        scheduled: applied.scheduled,
        alreadyScheduled: applied.alreadyScheduled,
        retired: applied.retired,
        sessionsMoved: applied.sessionsMoved,
      },
      { scheduled: 3, alreadyScheduled: 1, retired: 3, sessionsMoved: 1 },
    );
    const read = async (path) => (await db.doc(path).get()).data();
    const retired = await read(intentPath("m-event", 30));
    assert.equal(retired.status, "cancelled");
    assert.equal(retired.failure_reason, "reminder_offset_retired");
    assert.equal((await read(intentPath("m-event", 1440))).send_after.toMillis(), start - DAY_MS);
    const twoHour = await read(intentPath("m-event", 120));
    assert.equal(twoHour.send_after.toMillis(), start - 2 * HOUR_MS);
    assert.equal(twoHour.payload.reminder_offset_minutes, "120");
    assert.equal((await read(intentPath("m-event-2", 30))).status, "cancelled");
    assert.equal((await read(intentPath("m-event-2", 120))).status, "pending");
    assert.equal(await read(intentPath("m-event-2", 1440)), undefined);
    assert.equal((await read(intentPath("m-event-4", 30))).status, "cancelled");
    assert.equal((await read(intentPath("m-event-4", 120))).created_at.toMillis(), 1);
    const session = await read("notification_intents/session-s1-m-user-1");
    assert.equal(session.payload.reminder_offset_minutes, "120");
    assert.equal(session.send_after.toMillis(), start - 2 * HOUR_MS);
    assert.equal((await read(intentPath("m-event-3", 120))).status, "pending");

    const rerun = await migrate({ db, Timestamp, apply: true, log: quiet });
    assert.equal(rerun.legacyIntents, 0);
  } finally {
    await app.delete();
  }
});
