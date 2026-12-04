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

test("reads legacy offsets as 1 hour and missing ones as both defaults", () => {
  assert.deepEqual(normalizeOffsets(undefined), [1440, 60]);
  assert.deepEqual(normalizeOffsets([]), []);
  assert.deepEqual(normalizeOffsets([120, 30]), [60]);
  assert.deepEqual(normalizeOffsets([30, 1440, 15]), [1440, 60]);
  assert.deepEqual(subscriptionOffsets(undefined), [1440, 60]);
  assert.deepEqual(subscriptionOffsets({ event_reminders: false, reminder_offsets_minutes: [120] }), []);
  assert.deepEqual(subscriptionOffsets({ active: true, reminder_offsets_minutes: [120] }), [60]);
});

test("keeps the intent IDs the Functions use", () => {
  assert.equal(eventReminderIntentId("e", "u", 120), "event_reminder_e_u");
  assert.equal(eventReminderIntentId("e", "u", 60), "event_reminder_e_u_60");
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
      reminder_offset_minutes: "120",
      rsvp: "interested",
    },
  };
  const planned = plannedEventReminders(legacy, [1440, 60], now);
  assert.deepEqual(planned.map((item) => item.id), ["event_reminder_e_u_60"]);
  assert.equal(planned[0].sendAfterMs, now + 4 * HOUR_MS);
  assert.equal(planned[0].data.payload.reminder_offset_minutes, "60");
  assert.deepEqual(planned[0].data.actions, [{ id: "mark_event_going" }]);
  assert.equal(planned[0].data.expires_at_ms, now + 5 * HOUR_MS + DAY_MS);
});

test("moves session reminders to 1 hour only while that is ahead", () => {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const at = (ms) => ({ expires_at: { toMillis: () => ms } });
  assert.equal(plannedSessionSendAfterMs(at(now + 3 * HOUR_MS), now), now + 2 * HOUR_MS);
  assert.equal(plannedSessionSendAfterMs(at(now + 45 * 60 * 1000), now), null);
});

const emulatorTest = process.env.FIRESTORE_EMULATOR_HOST ? test : test.skip;

emulatorTest("replaces pending legacy intents and is idempotent", async () => {
  const admin = require("firebase-admin");
  const app = admin.initializeApp(
    { projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" },
    `reminder-migration-${Date.now()}`,
  );
  const db = app.firestore();
  const { Timestamp } = admin.firestore;
  const now = Date.now();
  const start = now + 2 * DAY_MS;
  const intent = (eventId, userId, offset, extra = {}) => ({
    recipient_uid: userId,
    type: "event_reminder",
    source_path: `events/${eventId}/rsvps/${userId}`,
    send_after: Timestamp.fromMillis(start - offset * 60 * 1000),
    expires_at: Timestamp.fromMillis(start + DAY_MS),
    dedupe_key: eventReminderIntentId(eventId, userId, offset),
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
    ...extra,
  });
  try {
    // A saved event without a subscription: gets both defaults.
    await db.doc(`notification_intents/${eventReminderIntentId("m-event", "m-user", 120)}`)
      .set(intent("m-event", "m-user", 120));
    // A subscription that chose only the old 30-minute reminder: gets 1 hour.
    await db.doc("events/m-event-2/live_update_subscribers/m-user")
      .set({ user_id: "m-user", active: true, event_reminders: true, reminder_offsets_minutes: [30] });
    await db.doc(`notification_intents/${eventReminderIntentId("m-event-2", "m-user", 30)}`)
      .set(intent("m-event-2", "m-user", 30));
    // A planned-session reminder queued 30 minutes before the start.
    await db.doc("notification_intents/session-s1-m-user-1").set({
      ...intent("unused", "m-user", 30),
      payload: { session_id: "s1", session_revision: "1", event_name: "PK Spot", venue_name: "", reminder_offset_minutes: "30", rsvp: "interested" },
      expires_at: Timestamp.fromMillis(start),
      send_after: Timestamp.fromMillis(start - 30 * 60 * 1000),
    });
    // An unrelated current reminder stays untouched.
    await db.doc(`notification_intents/${eventReminderIntentId("m-event-3", "m-user", 60)}`)
      .set(intent("m-event-3", "m-user", 60));

    const quiet = () => undefined;
    const dryRun = await migrate({ db, Timestamp, apply: false, log: quiet });
    assert.equal(dryRun.legacyIntents, 3);
    assert.equal(
      (await db.doc("notification_intents/event_reminder_m-event_m-user").get()).data().status,
      "pending",
      "a dry run writes nothing",
    );

    const applied = await migrate({ db, Timestamp, apply: true, log: quiet });
    assert.deepEqual(
      { scheduled: applied.scheduled, retired: applied.retired, sessionsMoved: applied.sessionsMoved },
      { scheduled: 3, retired: 2, sessionsMoved: 1 },
    );
    const read = async (id) => (await db.doc(`notification_intents/${id}`).get()).data();
    const retired = await read("event_reminder_m-event_m-user");
    assert.equal(retired.status, "cancelled");
    assert.equal(retired.failure_reason, "reminder_offset_retired");
    assert.equal((await read("event_reminder_m-event_m-user_1440")).send_after.toMillis(), start - DAY_MS);
    assert.equal((await read("event_reminder_m-event_m-user_60")).send_after.toMillis(), start - HOUR_MS);
    assert.equal((await read("event_reminder_m-event-2_m-user_30")).status, "cancelled");
    assert.equal((await read("event_reminder_m-event-2_m-user_60")).payload.reminder_offset_minutes, "60");
    assert.equal(await read("event_reminder_m-event-2_m-user_1440"), undefined);
    const session = await read("session-s1-m-user-1");
    assert.equal(session.payload.reminder_offset_minutes, "60");
    assert.equal(session.send_after.toMillis(), start - HOUR_MS);

    const rerun = await migrate({ db, Timestamp, apply: true, log: quiet });
    assert.equal(rerun.legacyIntents, 0);
  } finally {
    await app.delete();
  }
});
