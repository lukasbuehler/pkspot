import {createHash} from "node:crypto";
import * as admin from "firebase-admin";
import {Timestamp} from "firebase-admin/firestore";
import * as logger from "firebase-functions/logger";
import {defineSecret} from "firebase-functions/params";
import {onDocumentCreated, onDocumentWritten} from "firebase-functions/v2/firestore";
import {recordValue, stringValue, type UnknownRecord} from "./reportLifecycleHelpers";
import {buildReportStaffEmail, type StaffReportKind} from "./reportStaffEmail";
import {deliverStaffEmail} from "./staffEmailDelivery";

/** Shares the support mailbox's Resend key with the contact form. */
const resendKey = defineSecret("CONTACT_RESEND_API_KEY");
const isEmulator =
  process.env.FUNCTIONS_EMULATOR === "true" || !!process.env.FIRESTORE_EMULATOR_HOST;
const reportStaffEmailSecrets = isEmulator ? [] : [resendKey];
const triggerOptions = {
  region: "europe-west1",
  secrets: reportStaffEmailSecrets,
  retry: true,
};

/**
 * Signed-in pre-1.2 clients can still write reports directly, which skips the
 * callables' rate limits. Every report is still stored and posted to Discord,
 * but each sender gets at most this many support emails per hour, so the
 * shared Resend key and the support inbox cannot be flooded.
 */
export const STAFF_EMAILS_PER_SENDER_PER_HOUR = 5;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Scanner reports are system-generated and never capped. Guests are keyed by
 * the hashed network identity the media report callable stores. */
export const staffEmailSenderKey = (data: UnknownRecord): string | undefined => {
  const uid = stringValue(recordValue(data["user"])["uid"]);
  if (uid === "system_media_scanner" || data["source"] === "scanner") return undefined;
  if (uid) return `uid:${uid}`;
  const network = stringValue(recordValue(data["submission"])["ip_hash"]);
  return `guest:${network ?? "unknown"}`;
};

/**
 * Counts this email against its sender's hourly quota once. The decision is
 * stored on the delivery document, so a retried trigger reuses it instead of
 * counting again. The window comes from the report's creation time.
 * @return {Promise<boolean>} Whether the email may be sent.
 */
const claimStaffEmailQuota = async (params: {
  deliveryPath: string;
  senderKey: string;
  createdAtMs: number;
}): Promise<boolean> => {
  const db = admin.firestore();
  const windowStart = Math.floor(params.createdAtMs / HOUR_MS) * HOUR_MS;
  const counterId = createHash("sha256")
    .update(`staff-email:${params.senderKey}:${windowStart}`)
    .digest("hex");
  const deliveryRef = db.doc(params.deliveryPath);
  const counterRef = db.doc(`report_rate_limits/${counterId}`);
  return db.runTransaction(async (transaction) => {
    const [delivery, counter] = await Promise.all([
      transaction.get(deliveryRef),
      transaction.get(counterRef),
    ]);
    const previous = delivery.data()?.["rate_limit_decision"];
    if (previous === "allowed" || previous === "limited") return previous === "allowed";
    const count = counter.data()?.["count"];
    const current = typeof count === "number" ? count : 0;
    const allowed = current < STAFF_EMAILS_PER_SENDER_PER_HOUR;
    if (allowed) {
      transaction.set(counterRef, {
        count: current + 1,
        updated_at: Timestamp.now(),
        expires_at: Timestamp.fromMillis(windowStart + HOUR_MS + DAY_MS),
      }, {merge: true});
    }
    transaction.set(deliveryRef, {
      rate_limit_decision: allowed ? "allowed" : "limited",
      ...(allowed ? {} : {status: "rate_limited"}),
    }, {merge: true});
    return allowed;
  });
};

const nameFromLocalized = (value: unknown): string | undefined => {
  const direct = stringValue(value);
  if (direct) return direct;
  for (const entry of Object.values(recordValue(value))) {
    const text = stringValue(entry) ?? stringValue(recordValue(entry)["text"]);
    if (text) return text;
  }
  return undefined;
};

const resolveTargetName = async (
  kind: StaffReportKind,
  data: UnknownRecord,
): Promise<string | undefined> => {
  if (kind === "spot") return stringValue(recordValue(data["spot"])["name"]);
  if (kind === "profile") return stringValue(recordValue(data["reportedUser"])["display_name"]);
  const targetId = stringValue(data["targetId"]) ?? stringValue(data["spotId"]);
  if (!targetId || !/^[A-Za-z0-9_-]{1,128}$/u.test(targetId)) return undefined;
  const collection = data["context"] === "event" ? "events" : "spots";
  try {
    const target = await admin.firestore().doc(`${collection}/${targetId}`).get();
    return nameFromLocalized(target.data()?.["name"]);
  } catch {
    return undefined;
  }
};

const resolveAccount = async (
  data: UnknownRecord,
): Promise<{accountEmail?: string; accountEmailVerified?: boolean}> => {
  const uid = stringValue(recordValue(data["user"])["uid"]);
  if (!uid || uid === "system_media_scanner") return {};
  try {
    const user = await admin.auth().getUser(uid);
    return user.email ? {accountEmail: user.email, accountEmailVerified: user.emailVerified} : {};
  } catch {
    return {};
  }
};

const sendReportStaffEmail = async (params: {
  kind: StaffReportKind;
  reportId: string;
  sourcePath: string;
  deliveryId: string;
  createdAtMs: number;
  data: UnknownRecord;
}): Promise<void> => {
  if (isEmulator) {
    logger.info("Skipping report staff email in the emulator", {sourcePath: params.sourcePath});
    return;
  }
  const deliveryPath = `report_email_delivery/${params.deliveryId}`;
  const senderKey = staffEmailSenderKey(params.data);
  if (senderKey && !(await claimStaffEmailQuota({deliveryPath, senderKey, createdAtMs: params.createdAtMs}))) {
    logger.warn("Report staff email skipped: sender exceeded the hourly email cap", {
      sourcePath: params.sourcePath,
      sender: createHash("sha256").update(senderKey).digest("hex").slice(0, 16),
    });
    return;
  }
  const [targetName, account] = await Promise.all([
    resolveTargetName(params.kind, params.data),
    resolveAccount(params.data),
  ]);
  await deliverStaffEmail({
    deliveryPath,
    idempotencyKey: `report-${params.deliveryId}`,
    createdAtMs: params.createdAtMs,
    apiKey: () => resendKey.value(),
    email: buildReportStaffEmail({
      kind: params.kind,
      reportId: params.reportId,
      sourcePath: params.sourcePath,
      data: params.data,
      ...account,
      ...(targetName ? {targetName} : {}),
    }),
  });
};

/** Media reports from the callable, older direct-write clients, and the scanner. */
export const onRootReportStaffEmailCreate = onDocumentCreated(
  {...triggerOptions, document: "reports/{reportId}"},
  async (event) => {
    if (!event.data) return;
    const data = event.data.data() as UnknownRecord;
    if (data["kind"] !== undefined && data["kind"] !== "media") return;
    await sendReportStaffEmail({
      kind: "media",
      reportId: event.params.reportId,
      sourcePath: event.data.ref.path,
      deliveryId: `media_${event.params.reportId}`,
      createdAtMs: event.data.createTime.toMillis(),
      data,
    });
  },
);

/** Oldest app versions still write guest-capable media reports here. */
export const onLegacyMediaReportStaffEmailCreate = onDocumentCreated(
  {...triggerOptions, document: "media_reports/{reportId}"},
  async (event) => {
    if (!event.data) return;
    await sendReportStaffEmail({
      kind: "media",
      reportId: event.params.reportId,
      sourcePath: event.data.ref.path,
      deliveryId: `legacy_media_${event.params.reportId}`,
      createdAtMs: event.data.createTime.toMillis(),
      data: event.data.data() as UnknownRecord,
    });
  },
);

/**
 * Spot reports become canonical either at callable creation or when the
 * legacy bridge accepts a raw client write. Superseded duplicates and later
 * edits by the same reporter never send another email.
 */
export const onSpotReportStaffEmailWrite = onDocumentWritten(
  {...triggerOptions, document: "spots/{spotId}/reports/{reportId}"},
  async (event) => {
    const after = event.data?.after;
    if (!after?.exists) return;
    const data = after.data() as UnknownRecord;
    const isCanonical = (value: UnknownRecord | undefined) =>
      recordValue(value?.["submission"])["canonical"] === true;
    const before = event.data?.before.exists ?
      event.data.before.data() as UnknownRecord :
      undefined;
    if (!isCanonical(data) || isCanonical(before) || data["status"] === "superseded") return;
    await sendReportStaffEmail({
      kind: "spot",
      reportId: event.params.reportId,
      sourcePath: after.ref.path,
      deliveryId: `spot_${event.params.spotId}_${event.params.reportId}`,
      createdAtMs: after.createTime?.toMillis() ?? Date.now(),
      data,
    });
  },
);

export const onUserReportStaffEmailCreate = onDocumentCreated(
  {...triggerOptions, document: "user_reports/{reportId}"},
  async (event) => {
    if (!event.data) return;
    await sendReportStaffEmail({
      kind: "profile",
      reportId: event.params.reportId,
      sourcePath: event.data.ref.path,
      deliveryId: `profile_${event.params.reportId}`,
      createdAtMs: event.data.createTime.toMillis(),
      data: event.data.data() as UnknownRecord,
    });
  },
);
