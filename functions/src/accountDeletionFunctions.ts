import {createHash} from "node:crypto";
import * as admin from "firebase-admin";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import {onDocumentDeleted} from "firebase-functions/v2/firestore";

/**
 * Account deletion on gen 2 Functions.
 *
 * Firebase has no gen 2 trigger for Auth user deletion, so three paths
 * replace the former gen 1 `auth.user().onDelete` trigger:
 *
 * - `deleteAccount`: current app builds call it after reauthentication. It
 *   deletes the Auth user and then the account's data right away.
 * - `cleanupOnUserDocumentDelete`: older app builds, and the current app when
 *   the callable is unavailable, delete the Auth user and then `users/{uid}`
 *   on the client. Deleting that document removes what the sweep looks for,
 *   while subcollections, follow edges and training data stay. This trigger
 *   cleans up when the document is deleted and its Auth user is gone.
 * - `cleanupDeletedAccounts`: a daily sweep that finds `users/{uid}` documents
 *   whose Auth user no longer exists and deletes their data. It covers
 *   deletions in the Firebase console or Admin SDK, client deletions that
 *   stopped before removing `users/{uid}`, and cleanups that failed.
 *
 * `deleteAccountData` deletes `users/{uid}` last, so an interrupted cleanup
 * leaves the document behind and the next sweep finishes it.
 */

/** Firebase Auth's own window for sensitive operations such as deleteUser. */
const RECENT_LOGIN_SECONDS = 5 * 60;
const BATCH_LIMIT = 450;
const SWEEP_PAGE_SIZE = 300;
const AUTH_LOOKUP_LIMIT = 100;
/** Bounds one sweep run; the next run continues with what is left. */
const SWEEP_MAX_DELETIONS = 100;

async function deleteDocuments(
  db: admin.firestore.Firestore,
  refs: admin.firestore.DocumentReference[],
): Promise<void> {
  for (let start = 0; start < refs.length; start += BATCH_LIMIT) {
    const batch = db.batch();
    refs.slice(start, start + BATCH_LIMIT).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

/**
 * Deletes everything that must not outlive an account. Safe to run more than
 * once for the same uid.
 */
export async function deleteAccountData(userId: string): Promise<void> {
  const db = admin.firestore();

  console.log(`Cleaning up data for deleted user ${userId}`);

  // A data export is a full copy of the account and must not outlive it. It
  // runs first, so a failing later step cannot skip it. If it fails, the rest
  // still runs and `users/{uid}` stays, so the sweep tries again. The 7-day
  // lifecycle rule on `user_data_exports/` removes files a failed run leaves.
  let exportCleanupError: unknown;
  try {
    const {deleteUserDataExports} = await import("./userDataExportFunctions");
    await deleteUserDataExports(userId);
  } catch (error) {
    exportCleanupError = error;
  }

  const {deletePlannedSessionData} = await import("./plannedSessionFunctions");
  await deletePlannedSessionData(userId);
  // Private check-ins, sessions, logs and the summaries and Spot-rank tallies
  // derived from them must not outlive the account.
  const {deleteTrainingDataForUser} = await import("./trainingSummaryFunctions");
  await deleteTrainingDataForUser(userId);
  await db.doc(`age_assurance_external_limits/${userId}`).delete();
  await db.doc(`user_age/${userId}`).delete();
  // The hashed store identifiers kept to match a parent's withdrawn approval.
  const {deleteStoreLinksForUser} = await import("./ageConsentRevocation");
  await deleteStoreLinksForUser(db, userId);

  // Remove this user from the "followers" of everyone they followed, and from
  // the "following" of everyone who followed them.
  const following = await db.collection(`users/${userId}/following`).get();
  await deleteDocuments(
    db,
    following.docs.map((doc) => db.doc(`users/${doc.id}/followers/${userId}`)),
  );
  const followers = await db.collection(`users/${userId}/followers`).get();
  await deleteDocuments(
    db,
    followers.docs.map((doc) => db.doc(`users/${doc.id}/following/${userId}`)),
  );

  // App Attest key material is scoped to this account and must not outlive it.
  await db.recursiveDelete(db.collection(`users/${userId}/apple_age_keys`));
  await db.doc(`age_assurance_challenges/apple-${createHash("sha256").update(userId).digest("hex")}`).delete();

  if (exportCleanupError) {
    console.error(`Could not delete data exports for deleted user ${userId}`, exportCleanupError);
    throw exportCleanupError;
  }
  // Last, so an interrupted cleanup is picked up again by the sweep.
  await db.doc(`users/${userId}`).delete();
}

/**
 * Deletes the caller's Auth user and account data. The caller must have
 * signed in or reauthenticated within the last five minutes, the same rule
 * the client SDK's deleteUser applies.
 */
export const deleteAccount = onCall({timeoutSeconds: 300}, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in to delete your account.");
  }
  const authTime = Number(request.auth?.token?.auth_time);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authTime) || nowSeconds - authTime > RECENT_LOGIN_SECONDS) {
    throw new HttpsError("failed-precondition", "requires-recent-login");
  }

  try {
    await admin.auth().deleteUser(uid);
  } catch (error) {
    if ((error as {code?: string})?.code !== "auth/user-not-found") {
      throw error;
    }
  }

  // The account is gone at this point. A failed cleanup is not reported to
  // the client, which would otherwise retry a deletion that already happened;
  // the daily sweep finishes it.
  try {
    await deleteAccountData(uid);
  } catch (error) {
    console.error(`Account data cleanup failed for ${uid}; the sweep retries it`, error);
  }

  return {deleted: true};
});

/**
 * Cleans up after a client deleted its Auth user and then `users/{uid}`.
 * A document deleted while its Auth user still exists is left alone. The
 * cleanup is idempotent, so a second run after `deleteAccount` (which also
 * deletes the document) only repeats empty deletes.
 */
// Retried on failure: with `users/{uid}` already gone, the sweep cannot find
// this account again, and the cleanup is safe to repeat.
export const cleanupOnUserDocumentDelete = onDocumentDeleted(
  {document: "users/{uid}", timeoutSeconds: 300, retry: true},
  async (event) => {
    const uid = event.params.uid;
    try {
      await admin.auth().getUser(uid);
      return;
    } catch (error) {
      if ((error as {code?: string})?.code !== "auth/user-not-found") {
        throw error;
      }
    }
    await deleteAccountData(uid);
  },
);

/**
 * Finds `users/{uid}` documents without an Auth user and deletes their data.
 * Each candidate is confirmed with a second, single-user lookup before
 * anything is deleted.
 */
export async function sweepDeletedAccounts(
  maxDeletions: number = SWEEP_MAX_DELETIONS,
): Promise<{scanned: number; deleted: number}> {
  const db = admin.firestore();
  const auth = admin.auth();
  let scanned = 0;
  let deleted = 0;
  let lastId: string | undefined;

  while (deleted < maxDeletions) {
    let query = db
      .collection("users")
      .orderBy(admin.firestore.FieldPath.documentId())
      .select()
      .limit(SWEEP_PAGE_SIZE);
    if (lastId) query = query.startAfter(lastId);
    const page = await query.get();
    if (page.empty) break;
    lastId = page.docs[page.docs.length - 1].id;
    scanned += page.size;

    const ids = page.docs.map((doc) => doc.id);
    for (let start = 0; start < ids.length && deleted < maxDeletions; start += AUTH_LOOKUP_LIMIT) {
      const chunk = ids.slice(start, start + AUTH_LOOKUP_LIMIT);
      const {notFound} = await auth.getUsers(chunk.map((uid) => ({uid})));
      for (const identifier of notFound) {
        if (deleted >= maxDeletions) break;
        const uid = (identifier as {uid: string}).uid;
        try {
          await auth.getUser(uid);
          continue;
        } catch (error) {
          if ((error as {code?: string})?.code !== "auth/user-not-found") {
            throw error;
          }
        }
        // One failing account must not stop the others. It keeps its
        // `users/{uid}` document, so the next run tries it again.
        try {
          await deleteAccountData(uid);
          deleted++;
        } catch (error) {
          console.error(`Account data cleanup failed for ${uid}; the next sweep retries it`, error);
        }
      }
    }

    if (page.size < SWEEP_PAGE_SIZE) break;
  }

  return {scanned, deleted};
}

export const cleanupDeletedAccounts = onSchedule(
  {
    schedule: "41 3 * * *",
    timeZone: "Europe/Zurich",
    timeoutSeconds: 540,
  },
  async () => {
    const {scanned, deleted} = await sweepDeletedAccounts();
    console.log(`Deleted-account sweep: scanned ${scanned} user documents, cleaned ${deleted} accounts`);
  },
);
