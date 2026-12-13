// One-off migration for the end of the 30-minute event reminder. Reminders
// now go out 1 day and 2 hours before the start (December 2026).
//
// Run it right after the Functions deploy that ships the new offsets. The new
// Functions already cancel 30-minute intents whenever they reschedule a
// person's reminders, but reminders that were queued before the deploy stay
// pending until something touches that RSVP or subscription. This script finds
// every pending `event_reminder` intent that is still due in the future with
// offset 30 and:
//
// - for an event: schedules the person's current reminders the way
//   `upsertEventReminders` does (subscription offsets, a stored 30 read as
//   2 hours, no subscription means 1 day and 2 hours), then cancels the
//   30-minute intent with `reminder_offset_retired`;
// - for a planned session (payload `session_id`): moves the reminder to
//   2 hours before the start, when that is still ahead.
//
// It is idempotent: a second run finds no pending legacy intents, and an
// already scheduled replacement for the same start is left alone.
//
//   node scripts/migrate_event_reminder_offsets.cjs           # dry run
//   node scripts/migrate_event_reminder_offsets.cjs --apply   # write
//
// Uses gcloud Application Default Credentials; see lib/firebase-admin-app.cjs.
// Against the emulator, set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT.
// Tests: node --test scripts/migrate_event_reminder_offsets.test.cjs (add
// `firebase emulators:exec --only firestore` around it for the Firestore run).

const path = require("node:path");

const INTENTS = "notification_intents";
const LEGACY_OFFSETS = new Set([30]);
const DEFAULT_OFFSETS = [1440, 120];
const SESSION_OFFSET_MINUTES = 120;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETIRED_REASON = "reminder_offset_retired";
const PAGE_SIZE = 300;

/** Mirrors `normalizeEventReminderOffsets` in src/db/schemas/NotificationSchema.ts. */
function normalizeOffsets(value) {
  if (!Array.isArray(value)) return [...DEFAULT_OFFSETS];
  const normalized = new Set();
  for (const item of value) {
    if (item === 1440 || item === 120) normalized.add(item);
    else if (item === 30 || item === 60) normalized.add(120);
  }
  return [...normalized].sort((left, right) => right - left);
}

/** Mirrors `eventReminderIntentId` in functions/src/notificationFunctions.ts. */
function eventReminderIntentId(eventId, userId, offsetMinutes) {
  const base = `event_reminder_${eventId}_${userId}`;
  return offsetMinutes === 120 ? base : `${base}_${offsetMinutes}`;
}

function isLegacyReminder(data) {
  return data?.type === "event_reminder"
    && data.status === "pending"
    && LEGACY_OFFSETS.has(Number(data.payload?.reminder_offset_minutes));
}

/** Offsets the person should get for this event, or [] when reminders are off. */
function subscriptionOffsets(subscription) {
  if (!subscription) return [...DEFAULT_OFFSETS];
  const enabled = subscription.event_reminders ?? subscription.active === true;
  return enabled ? normalizeOffsets(subscription.reminder_offsets_minutes) : [];
}

/**
 * Builds the replacement intents for one person and event from a legacy
 * intent, with the same fields `upsertEventReminders` writes.
 * @returns {{ id: string, offset: number, sendAfterMs: number, data: object }[]}
 */
function plannedEventReminders(legacy, offsets, nowMs) {
  const startMs = Date.parse(legacy.payload?.starts_at ?? "");
  if (!Number.isFinite(startMs)) return [];
  const eventId = legacy.payload.event_id;
  const userId = legacy.recipient_uid;
  return offsets.flatMap((offset) => {
    const sendAfterMs = startMs - offset * 60 * 1000;
    if (sendAfterMs <= nowMs) return [];
    const id = eventReminderIntentId(eventId, userId, offset);
    return [{
      id,
      offset,
      sendAfterMs,
      data: {
        recipient_uid: userId,
        type: "event_reminder",
        source_path: legacy.source_path,
        expires_at_ms: startMs + DAY_MS,
        dedupe_key: id,
        status: "pending",
        path: legacy.path,
        channel_id: legacy.channel_id ?? "event_reminders",
        payload: { ...legacy.payload, reminder_offset_minutes: String(offset) },
        ...(legacy.thread_key ? { thread_key: legacy.thread_key } : {}),
        ...(legacy.image_url ? { image_url: legacy.image_url } : {}),
        ...(Array.isArray(legacy.actions) && legacy.actions.length
          ? { actions: legacy.actions }
          : {}),
        attempts: 0,
      },
    }];
  });
}

/** New send time for a legacy planned-session reminder, or null to leave it. */
function plannedSessionSendAfterMs(intent, nowMs) {
  const startMs = intent.expires_at?.toMillis?.();
  if (!Number.isFinite(startMs)) return null;
  const sendAfterMs = startMs - SESSION_OFFSET_MINUTES * 60 * 1000;
  // Too late for 2 hours: the queued 30-minute reminder still says the truth.
  return sendAfterMs > nowMs ? sendAfterMs : null;
}

async function findLegacyIntents(db, Timestamp, nowMs) {
  const found = [];
  let last = null;
  // Uses the existing (status, send_after) index; due intents are about to be
  // sent by the scheduler anyway.
  for (;;) {
    let query = db.collection(INTENTS)
      .where("status", "==", "pending")
      .where("send_after", ">", Timestamp.fromMillis(nowMs))
      .orderBy("send_after", "asc")
      .limit(PAGE_SIZE);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    for (const doc of page.docs) {
      if (isLegacyReminder(doc.data())) found.push(doc);
    }
    if (page.size < PAGE_SIZE) return found;
    last = page.docs[page.docs.length - 1];
  }
}

async function migrate({ db, Timestamp, apply, nowMs = Date.now(), log = console.log }) {
  const legacyDocs = await findLegacyIntents(db, Timestamp, nowMs);
  const summary = {
    legacyIntents: legacyDocs.length,
    eventPairs: 0,
    scheduled: 0,
    alreadyScheduled: 0,
    retired: 0,
    sessionsMoved: 0,
    sessionsLeft: 0,
    skipped: 0,
  };

  const eventGroups = new Map();
  for (const doc of legacyDocs) {
    const data = doc.data();
    if (data.payload?.session_id) {
      const sendAfterMs = plannedSessionSendAfterMs(data, nowMs);
      if (sendAfterMs === null) {
        summary.sessionsLeft += 1;
        log(`session ${doc.id}: 2 hours before has passed, left as is`);
        continue;
      }
      summary.sessionsMoved += 1;
      log(`session ${doc.id}: move to ${new Date(sendAfterMs).toISOString()}`);
      if (apply) {
        await db.runTransaction(async (transaction) => {
          const fresh = await transaction.get(doc.ref);
          if (!isLegacyReminder(fresh.data())) return;
          transaction.update(doc.ref, {
            send_after: Timestamp.fromMillis(sendAfterMs),
            "payload.reminder_offset_minutes": String(SESSION_OFFSET_MINUTES),
            updated_at: Timestamp.now(),
          });
        });
      }
      continue;
    }
    const eventId = data.payload?.event_id;
    const userId = data.recipient_uid;
    if (typeof eventId !== "string" || typeof userId !== "string") {
      summary.skipped += 1;
      log(`skip ${doc.id}: no event_id or recipient_uid`);
      continue;
    }
    const key = `${eventId}/${userId}`;
    eventGroups.set(key, [...(eventGroups.get(key) ?? []), doc]);
  }

  for (const [key, docs] of eventGroups) {
    summary.eventPairs += 1;
    const [eventId, userId] = key.split("/");
    const legacy = docs[0].data();
    const subscription = (await db
      .doc(`events/${eventId}/live_update_subscribers/${userId}`)
      .get()).data();
    const offsets = subscriptionOffsets(subscription);
    const planned = plannedEventReminders(legacy, offsets, nowMs);
    log(`event ${key}: retire ${docs.map((doc) => doc.id).join(", ")}; `
      + `schedule [${planned.map((item) => item.offset).join(", ")}]`);

    for (const item of planned) {
      const ref = db.collection(INTENTS).doc(item.id);
      if (!apply) {
        const existing = (await ref.get()).data();
        if (sameStartScheduled(existing, item)) summary.alreadyScheduled += 1;
        else summary.scheduled += 1;
        continue;
      }
      const wrote = await db.runTransaction(async (transaction) => {
        const existing = (await transaction.get(ref)).data();
        if (sameStartScheduled(existing, item)) return false;
        const { expires_at_ms: expiresAtMs, ...fields } = item.data;
        const now = Timestamp.now();
        transaction.set(ref, {
          ...fields,
          send_after: Timestamp.fromMillis(item.sendAfterMs),
          expires_at: Timestamp.fromMillis(expiresAtMs),
          created_at: now,
          updated_at: now,
        });
        return true;
      });
      if (wrote) summary.scheduled += 1;
      else summary.alreadyScheduled += 1;
    }

    for (const doc of docs) {
      summary.retired += 1;
      if (!apply) continue;
      await db.runTransaction(async (transaction) => {
        const fresh = await transaction.get(doc.ref);
        if (!isLegacyReminder(fresh.data())) return;
        const now = Timestamp.now();
        transaction.set(doc.ref, {
          status: "cancelled",
          failure_reason: RETIRED_REASON,
          cancelled_at: now,
          updated_at: now,
        }, { merge: true });
      });
    }
  }
  return summary;
}

function sameStartScheduled(existing, item) {
  return (existing?.status === "pending" || existing?.status === "sent")
    && existing.payload?.starts_at === item.data.payload.starts_at;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const admin = require("firebase-admin");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" });
  } else {
    require(path.resolve(__dirname, "lib/firebase-admin-app.cjs")).initAdminApp(admin);
  }
  const db = admin.firestore();
  const { projectId } = admin.app().options;
  console.log(`${apply ? "Applying" : "Dry run"} on ${projectId}`);
  const summary = await migrate({ db, Timestamp: admin.firestore.Timestamp, apply });
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  eventReminderIntentId,
  migrate,
  normalizeOffsets,
  plannedEventReminders,
  plannedSessionSendAfterMs,
  subscriptionOffsets,
};
