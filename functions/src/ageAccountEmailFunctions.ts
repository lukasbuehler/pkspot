import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import {defineSecret} from "firebase-functions/params";
import {onDocumentWritten} from "firebase-functions/v2/firestore";
import {
  AGE_DELETION_REMINDER_MS,
  AgeEmailKind,
  ageEmailRecipient,
  ageNoticeKind,
  buildAgeAccountEmail,
} from "./ageAccountEmail";
import {bandLowerAge, isDeclaredAgeBand} from "../../src/db/utils/age-eligibility";

/** The Resend key the support receipts use; same sender domain. */
export const ageEmailKey = defineSecret("CONTACT_RESEND_API_KEY");

/** Who gets an age email, read while the account still exists. */
export interface AgeEmailRecipient {
  to: string;
  locale?: string;
  timeZone?: string;
  name?: string;
  store?: "Apple" | "Google Play";
}

/**
 * The verified login email and what the email needs (app language, time
 * zone, display name, reporting store). Undefined without a verified email.
 * @param {string} uid Account.
 * @return {Promise<AgeEmailRecipient|undefined>} Recipient.
 */
export async function ageEmailRecipientFor(
  uid: string,
): Promise<AgeEmailRecipient | undefined> {
  let account: admin.auth.UserRecord;
  try {
    account = await admin.auth().getUser(uid);
  } catch {
    return undefined;
  }
  const to = ageEmailRecipient(account);
  if (!to) return undefined;
  const db = admin.firestore();
  const [user, privateData] = await Promise.all([
    db.doc(`users/${uid}`).get(),
    db.doc(`users/${uid}/private_data/main`).get(),
  ]);
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  const source = user.get("age_policy.source");
  return {
    to,
    locale: text(privateData.get("ui_locale")),
    timeZone: text(privateData.get("time_zone")),
    name: text(user.get("display_name")),
    store: source === "ios_declared_age_range" ?
      "Apple" :
      source === "android_play_age_signals" ? "Google Play" : undefined,
  };
}

/**
 * Sends one age email through Resend. The idempotency key makes a retried
 * delivery within 24 hours a no-op at the provider. Never logs the address.
 * @param {AgeEmailRecipient} recipient Recipient.
 * @param {object} notice Kind and deletion date.
 * @param {string} idempotencyKey Stable per notice.
 * @param {object} deps API key and fetch, replaceable in tests.
 * @return {Promise<boolean>} Whether the provider accepted it.
 */
export async function sendAgeAccountEmail(
  recipient: AgeEmailRecipient,
  notice: {
    kind: AgeEmailKind;
    deletionDueMs?: number;
    region?: string;
    minimumAge?: number;
    nowMs?: number;
  },
  idempotencyKey: string,
  deps: {apiKey?: string; send?: typeof fetch} = {},
): Promise<boolean> {
  const email = buildAgeAccountEmail({...recipient, ...notice});
  if (!email) return false;
  const key = (deps.apiKey ?? ageEmailKey.value()).trim();
  if (!key) {
    logger.warn("Age emails are not configured.", {kind: notice.kind});
    return false;
  }
  const response = await (deps.send ?? fetch)("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(15_000),
    headers: {
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(email),
  });
  if (!response.ok) {
    logger.error("Age email was not accepted.", {
      kind: notice.kind,
      status: response.status,
    });
    return false;
  }
  return true;
}

/**
 * Emails a suspension (declared or reported under 13, or below the minimum
 * account age where the person lives), its end, and 18+ features turned off
 * by a residence lock, as `user_age/{uid}` changes. The reminder and the
 * deletion email come from the daily age job.
 */
export const onUserAgeNotice = onDocumentWritten(
  {document: "user_age/{uid}", secrets: [ageEmailKey], retry: false},
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    const kind = ageNoticeKind(before, after);
    if (!kind) return;
    const uid = event.params.uid;
    const recipient = await ageEmailRecipientFor(uid);
    if (!recipient) return;
    const due = after?.["deletion_due_raw_ms"] ?? before?.["deletion_due_raw_ms"];
    // The rule the minimum-age check found names the country and the age.
    const check = after?.["minimum_age_check"];
    const minimumBand = check?.["minimum_band"];
    await sendAgeAccountEmail(
      recipient,
      {
        kind,
        deletionDueMs: after?.["deletion_due_raw_ms"],
        ...(typeof check?.["region"] === "string" ?
          {region: check["region"].split("-")[0]} :
          {}),
        ...(isDeclaredAgeBand(minimumBand) ?
          {minimumAge: bandLowerAge(minimumBand)} :
          {}),
      },
      `age-${kind}-${uid}-${due ?? event.id}`,
    );
  },
);

/**
 * Sends the one reminder before a suspended account is deleted, from 7 days
 * before. A hold is marked only once the provider accepted the email, or
 * when the account has no verified address, so a failed attempt is tried
 * again the next day (the idempotency key stays the same, so a repeat within
 * 24 hours is not sent twice). The email states the days actually left.
 * Lifting a hold clears the mark.
 * @param {number} nowMs Current time.
 * @param {object} deps Recipient lookup and sending, replaceable in tests.
 * @return {Promise<number>} Reminders the provider accepted.
 */
export async function sendDeletionReminders(
  nowMs: number,
  deps: {
    recipientFor?: (uid: string) => Promise<AgeEmailRecipient | undefined>;
    apiKey?: string;
    send?: typeof fetch;
  } = {},
): Promise<number> {
  const snapshot = await admin.firestore().collection("user_age")
    .where("deletion_due_raw_ms", ">", nowMs)
    .where("deletion_due_raw_ms", "<=", nowMs + AGE_DELETION_REMINDER_MS)
    .limit(500)
    .get();
  let sent = 0;
  for (const document of snapshot.docs) {
    if (document.get("deletion_reminder_sent_raw_ms") !== undefined) continue;
    const due = document.get("deletion_due_raw_ms") as number;
    try {
      const recipient = await (deps.recipientFor ?? ageEmailRecipientFor)(document.id);
      const accepted = recipient !== undefined && await sendAgeAccountEmail(
        recipient,
        {kind: "deletion_reminder", deletionDueMs: due, nowMs},
        `age-deletion_reminder-${document.id}-${due}`,
        deps,
      );
      if (recipient && !accepted) continue;
      // Only while this hold still stands: lifting one clears its mark.
      await admin.firestore().runTransaction(async (transaction) => {
        const current = await transaction.get(document.ref);
        if (current.get("deletion_due_raw_ms") !== due) return;
        transaction.update(document.ref, {
          deletion_reminder_sent_raw_ms: nowMs,
        });
      });
      if (accepted) sent++;
    } catch (error) {
      logger.error("Could not send a deletion reminder.", {uid: document.id, error});
    }
  }
  return sent;
}
