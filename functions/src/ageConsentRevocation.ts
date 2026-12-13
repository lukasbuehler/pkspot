import {createHash} from "node:crypto";
import * as admin from "firebase-admin";
import {profileAccessFieldsForPrivacy} from "../../src/db/utils/profile-access";

/**
 * Withdrawn parent approval. A parent can withdraw the approval for PK Spot
 * in the store. Apple then posts an App Store Server Notification
 * (`RESCIND_CONSENT`); Google lists the install on the Play Console "Age
 * signals" page. Both stores also stop the app from opening on the child's
 * device.
 *
 * To know which account a notice is about, the server keeps a link from the
 * store's identifier to the account: Apple's `appTransactionId`, Google's
 * `installId`. Only its SHA-256 is stored, only for accounts the store does
 * not report as 18 or older, in a collection clients cannot read.
 *
 * A notice puts the account in `needs_parental_consent`, the state a
 * declined significant change already uses. The next conclusive signal from
 * the same store clears it: the store blocks the app while the approval is
 * withdrawn, so a new signal means a parent approved again.
 */

// Collection names are also written out where they are used, so that the
// architecture diagrams (`npm run architecture`) can see the paths.
export const STORE_LINK_COLLECTION = "age_store_links";
export const REVOCATION_EVENT_COLLECTION = "age_consent_revocation_events";
export const CONSENT_WITHDRAWN_REASON =
  "A parent or guardian withdrew approval in the store";

export type StorePlatform = "ios" | "android";
export type RevocationSource =
  "app_store_server_notification" | "play_console_revoked_approvals";
export type RevocationDecision =
  "apply" | "already_applied" | "superseded" | "other_source" | "no_policy";

const POLICY_SOURCE: Record<StorePlatform, string> = {
  ios: "ios_declared_age_range",
  android: "android_play_age_signals",
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const millis = (value: unknown): number | undefined => {
  if (value instanceof admin.firestore.Timestamp) return value.toMillis();
  if (isRecord(value) && typeof value["toMillis"] === "function") {
    const result: unknown = (value["toMillis"] as () => unknown)();
    return typeof result === "number" ? result : undefined;
  }
  return typeof value === "number" && Number.isFinite(value) ?
    value :
    undefined;
};

/**
 * The stored form of a store identifier. Hashed with the platform, so the
 * raw value is never kept and an Apple and a Google value cannot collide.
 * @param {StorePlatform} platform The store.
 * @param {string} identifier `appTransactionId` or `installId`.
 * @return {string} Hex SHA-256.
 */
export const storeIdentifierHash = (
  platform: StorePlatform,
  identifier: string
): string =>
  createHash("sha256")
    .update(`pkspot-store-link-v1:${platform}:${identifier}`, "utf8")
    .digest("hex");

/**
 * Whether a store identifier has a usable shape. Both stores send short
 * printable tokens; anything else is refused before it is hashed.
 * @param {unknown} value The value a client or a store sent.
 * @return {boolean} True for 4 to 200 printable ASCII characters.
 */
export const validStoreIdentifier = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{4,200}$/u.test(value);

/**
 * A store signal that carries an answer: the store shared an age range.
 * Declined and unavailable signals say nothing about a parent's approval.
 * @param {object} signal The sanitized signal.
 * @return {boolean} True when the signal can replace a revocation.
 */
export const conclusiveStoreSignal = (
  signal: {available: boolean; response?: string}
): boolean => signal.available && signal.response === "shared";

/**
 * Whether a stored `age_policy` is under a parent's withdrawn approval.
 * @param {unknown} policy `users/{uid}.age_policy`.
 * @return {boolean} True while a revocation is recorded.
 */
export const hasConsentRevocation = (policy: unknown): boolean =>
  isRecord(policy) && isRecord(policy["consent_revocation"]);

/**
 * What to do with a revocation notice for one account.
 * - `no_policy`, `other_source`: the account does not rely on that store.
 * - `superseded`: the store sent a signal after the revocation, so a parent
 *   approved again in between (the CSV from Google can be days old).
 * - `already_applied`: this or a later revocation is already recorded.
 * @param {unknown} policy `users/{uid}.age_policy`.
 * @param {StorePlatform} platform The store that sent the notice.
 * @param {number} revokedAtMs When the approval was withdrawn.
 * @return {RevocationDecision} The decision.
 */
export const decideRevocation = (
  policy: unknown,
  platform: StorePlatform,
  revokedAtMs: number
): RevocationDecision => {
  if (!isRecord(policy)) return "no_policy";
  if (policy["source"] !== POLICY_SOURCE[platform]) return "other_source";
  const recorded = policy["consent_revocation"];
  const recordedAt = isRecord(recorded) ?
    millis(recorded["revoked_at"]) :
    undefined;
  if (recordedAt !== undefined && recordedAt >= revokedAtMs) {
    return "already_applied";
  }
  const signalAt = millis(policy["signal_updated_at"]);
  if (signalAt !== undefined && signalAt > revokedAtMs) return "superseded";
  return "apply";
};

const linkRef = (
  db: admin.firestore.Firestore,
  platform: StorePlatform,
  idHash: string,
  uid: string
) => db.collection("age_store_links").doc(`${platform}_${idHash}_${uid}`);

/**
 * Keeps the link between an account and its store identifier up to date
 * after a store signal. An account the store reports as 18 or older has no
 * parent who can withdraw approval, so its links are deleted. Callers catch
 * errors: a link that cannot be saved must not fail the age check.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {object} input Account, store, identifier and the new age band.
 * @return {Promise<string>} "linked", "removed" or "none".
 */
export const syncStoreLink = async (
  db: admin.firestore.Firestore,
  input: {
    uid: string;
    platform: StorePlatform;
    identifier?: string;
    ageBand: string;
  }
): Promise<"linked" | "removed" | "none"> => {
  if (input.ageBand === "18_plus") {
    const links = await db
      .collection("age_store_links")
      .where("uid", "==", input.uid)
      .where("platform", "==", input.platform)
      .get();
    if (links.empty) return "none";
    const batch = db.batch();
    links.docs.forEach((link) => batch.delete(link.ref));
    await batch.commit();
    return "removed";
  }
  if (!validStoreIdentifier(input.identifier)) return "none";
  const idHash = storeIdentifierHash(input.platform, input.identifier);
  await linkRef(db, input.platform, idHash, input.uid).set(
    {
      uid: input.uid,
      platform: input.platform,
      id_hash: idHash,
      last_seen_at: admin.firestore.FieldValue.serverTimestamp(),
    },
    {merge: true}
  );
  return "linked";
};

/**
 * Deletes every store link of an account, for account deletion.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {string} uid The account.
 */
export const deleteStoreLinksForUser = async (
  db: admin.firestore.Firestore,
  uid: string
): Promise<void> => {
  const links = await db
    .collection("age_store_links")
    .where("uid", "==", uid)
    .get();
  if (links.empty) return;
  const batch = db.batch();
  links.docs.forEach((link) => batch.delete(link.ref));
  await batch.commit();
};

/**
 * The accounts linked to a store identifier. Several PK Spot accounts can
 * share one store account or device.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {StorePlatform} platform The store.
 * @param {string} idHash `storeIdentifierHash` of the identifier.
 * @return {Promise<string[]>} Account IDs, at most 50.
 */
export const linkedUserIds = async (
  db: admin.firestore.Firestore,
  platform: StorePlatform,
  idHash: string
): Promise<string[]> => {
  const links = await db
    .collection("age_store_links")
    .where("id_hash", "==", idHash)
    .where("platform", "==", platform)
    .limit(50)
    .get();
  return links.docs
    .map((link) => link.data()["uid"])
    .filter((uid): uid is string => typeof uid === "string");
};

/**
 * Applies one revocation notice to one account, if `decideRevocation` says
 * so. The account loses public participation, its profile turns private and
 * it leaves Local Legend, until the store reports the child again. Existing
 * followers stay: the child accepted them, and removing them could not be
 * undone if the store's notice was wrong.
 *
 * Leaving Local Legend runs after the policy write and again for a notice
 * that was already applied, so a failure there is repaired by the store's
 * retry or by the next import instead of being lost.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {string} uid The account.
 * @param {object} notice Store, time and source of the notice.
 * @return {Promise<RevocationDecision>} What was done.
 */
export const applyStoreConsentRevocation = async (
  db: admin.firestore.Firestore,
  uid: string,
  notice: {
    platform: StorePlatform;
    revokedAtMs: number;
    source: RevocationSource;
  }
): Promise<RevocationDecision> => {
  const userRef = db.collection("users").doc(uid);
  const decision = await db.runTransaction(async (transaction) => {
    const user = await transaction.get(userRef);
    const policy: unknown = user.data()?.["age_policy"];
    const decision = user.exists ?
      decideRevocation(policy, notice.platform, notice.revokedAtMs) :
      "no_policy";
    if (decision !== "apply" || !isRecord(policy)) return decision;

    const appliedAt = admin.firestore.Timestamp.now();
    const assurance = policy["assurance"];
    const verificationId =
      isRecord(assurance) && typeof assurance["verification_id"] === "string" ?
        assurance["verification_id"] :
        undefined;
    const approvalBasis =
      isRecord(assurance) && typeof assurance["approval_basis"] === "string" ?
        assurance["approval_basis"] :
        undefined;
    const status = {
      status: "invalidated",
      status_reason: "parental_consent_withdrawn",
      status_changed_at: appliedAt,
    };
    transaction.set(
      userRef,
      {
        age_policy: {
          participation_state: "needs_parental_consent",
          reason: CONSENT_WITHDRAWN_REASON,
          adult_eligibility: "not_verified",
          consent_revocation: {
            platform: notice.platform,
            source: notice.source,
            revoked_at: admin.firestore.Timestamp.fromMillis(
              notice.revokedAtMs
            ),
            applied_at: appliedAt,
          },
          assurance: {
            ...status,
            ...(approvalBasis ? {previous_approval_basis: approvalBasis} : {}),
            approval_basis: admin.firestore.FieldValue.delete(),
          },
        },
        ...profileAccessFieldsForPrivacy("private", false),
      },
      {merge: true}
    );
    if (verificationId) {
      transaction.set(
        userRef.collection("age_assurance_records").doc(verificationId),
        status,
        {merge: true}
      );
    }
    return decision;
  });
  if (decision === "apply" || decision === "already_applied") {
    const {leaveLocalLegend} = await import("./trainingSummaryFunctions");
    if (await leaveLocalLegend(uid)) {
      // The notice in the app names it, so the person knows why it is off.
      await userRef.set(
        {age_policy: {consent_revocation: {local_legend_left: true}}},
        {merge: true}
      );
    }
  }
  return decision;
};

export interface RevocationOutcome {
  matched_users: number;
  decisions: Partial<Record<RevocationDecision, number>>;
}

/**
 * Applies a revocation notice to every account linked to the identifier.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {object} notice Store, identifier hash, time and source.
 * @return {Promise<RevocationOutcome>} Counts only, for the log.
 */
export const applyRevocationToLinkedUsers = async (
  db: admin.firestore.Firestore,
  notice: {
    platform: StorePlatform;
    idHash: string;
    revokedAtMs: number;
    source: RevocationSource;
  }
): Promise<RevocationOutcome> => {
  const uids = await linkedUserIds(db, notice.platform, notice.idHash);
  const decisions: Partial<Record<RevocationDecision, number>> = {};
  for (const uid of uids) {
    const decision = await applyStoreConsentRevocation(db, uid, notice);
    decisions[decision] = (decisions[decision] ?? 0) + 1;
  }
  return {matched_users: uids.length, decisions};
};

export interface RevokedInstall {
  installId: string;
  /** Undefined when the file has no readable time for the row. */
  revokedAtMs?: number;
}

const splitCsvLine = (line: string): string[] => {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === "\"" && line[index + 1] === "\"") {
        cell += "\"";
        index++;
      } else if (char === "\"") {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === "\"") {
      quoted = true;
    } else if (char === ",") {
      cells.push(cell.trim());
      cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell.trim());
  return cells;
};

/**
 * Reads Google's "Revoked app approvals" CSV from the Play Console. Google
 * does not document the columns, so they are found by their header: the
 * install column is named like "Install ID", the time column has "revo",
 * "date" or "time" in its name. A file without such a header row is read as
 * one install ID per line. Rows without a usable install ID are counted, not
 * guessed. `columns` names what was found, for the person running the
 * import to check.
 * @param {string} csv The file content.
 * @return {object} The rows, how many were skipped and the columns used.
 */
export const parseRevokedInstallCsv = (
  csv: string
): {
  rows: RevokedInstall[];
  skipped: number;
  columns: {install: string | null; time: string | null};
} => {
  const lines = csv
    .replace(/^﻿/u, "")
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0);
  const none = {install: null, time: null};
  if (!lines.length) return {rows: [], skipped: 0, columns: none};

  const headerCells = splitCsvLine(lines[0]);
  const header = headerCells.map((cell) => cell.toLowerCase());
  // A name, not a value: "Install ID", "install_id", "installId". An install
  // ID that happens to contain "install" is not a header.
  const installColumn = header.findIndex((cell) =>
    /^(play)?install(ation)?ids?$/u.test(cell.replace(/[^a-z]/gu, "")));
  const hasHeader = installColumn >= 0;
  const idColumn = hasHeader ? installColumn : 0;
  const timeColumn = hasHeader ?
    header.findIndex((cell, index) =>
      index !== idColumn && /revo|date|time/u.test(cell)) :
    -1;
  const columns = {
    install: hasHeader ? headerCells[idColumn] : null,
    time: timeColumn >= 0 ? headerCells[timeColumn] : null,
  };

  const rows: RevokedInstall[] = [];
  let skipped = 0;
  for (const line of lines.slice(hasHeader ? 1 : 0)) {
    const cells = splitCsvLine(line);
    const installId = cells[idColumn];
    if (!validStoreIdentifier(installId)) {
      skipped++;
      continue;
    }
    const rawTime = timeColumn >= 0 ? cells[timeColumn] : undefined;
    const numeric = rawTime && /^\d{10,13}$/u.test(rawTime) ?
      Number(rawTime) * (rawTime.length <= 10 ? 1000 : 1) :
      undefined;
    const parsed = numeric ?? (rawTime ? Date.parse(rawTime) : Number.NaN);
    rows.push({
      installId,
      ...(Number.isFinite(parsed) ? {revokedAtMs: parsed as number} : {}),
    });
  }
  return {rows, skipped, columns};
};
