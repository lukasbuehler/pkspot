import {createHash} from "node:crypto";
import * as admin from "firebase-admin";
import * as functions from "firebase-functions/v1";
import { UserRecord } from "firebase-functions/lib/common/providers/identity";

/**
 * Deletes documents in batches below Firestore's 500-write limit. A committed
 * batch cannot take more writes, so each chunk gets its own.
 */
async function deleteInBatches(refs: admin.firestore.DocumentReference[]): Promise<void> {
  for (let start = 0; start < refs.length; start += 450) {
    const batch = admin.firestore().batch();
    for (const ref of refs.slice(start, start + 450)) batch.delete(ref);
    await batch.commit();
  }
}

/**
 * Firebase Auth lifecycle triggers are still gen 1-only in the Functions SDK.
 * Keep this file as the explicit exception until Firebase ships a v2 onDelete
 * equivalent or account deletion is moved to a Firestore-owned workflow.
 */
export const cleanupOnUserDelete = functions.auth
  .user()
  .onDelete(async (user: UserRecord) => {
    const userId = user.uid;
    const db = admin.firestore();

    console.log(`Cleaning up data for deleted user ${userId}`);

    // A data export is a full copy of the account; it must not outlive it. It
    // runs first so that a failing later step cannot skip it, and its own
    // failure is reported only after the user document is deleted. The 7-day
    // lifecycle rule on `user_data_exports/` removes files a failed run leaves
    // behind.
    let exportCleanupError: unknown;
    try {
      const { deleteUserDataExports } = await import("./userDataExportFunctions");
      await deleteUserDataExports(userId);
    } catch (error) {
      exportCleanupError = error;
    }

    const { deletePlannedSessionData } = await import("./plannedSessionFunctions");
    await deletePlannedSessionData(userId);
    // Private check-ins, sessions, logs and the summaries and Spot-rank tallies
    // derived from them must not outlive the account.
    const { deleteTrainingDataForUser } = await import("./trainingSummaryFunctions");
    await deleteTrainingDataForUser(userId);
    await db.doc(`age_assurance_external_limits/${userId}`).delete();

    // 1. Remove this user from others' "followers" (people this user was following)
    // Query: users/{userId}/following -> for each doc, delete users/{followingId}/followers/{userId}
    const followingSnapshot = await db
      .collection(`users/${userId}/following`)
      .get();

    if (!followingSnapshot.empty) {
      await deleteInBatches(
        followingSnapshot.docs.map((doc) => db.doc(`users/${doc.id}/followers/${userId}`)),
      );
      console.log(`Refreshed followers for ${followingSnapshot.size} users.`);
    }

    // 2. Remove this user from others' "following" (people who were following this user)
    // Query: users/{userId}/followers -> for each doc, delete users/{followerId}/following/{userId}
    const followersSnapshot = await db
      .collection(`users/${userId}/followers`)
      .get();

    if (!followersSnapshot.empty) {
      await deleteInBatches(
        followersSnapshot.docs.map((doc) => db.doc(`users/${doc.id}/following/${userId}`)),
      );
      console.log(`Refreshed following for ${followersSnapshot.size} users.`);
    }

    // App Attest key material is scoped to this account and must not outlive it.
    await db.recursiveDelete(db.collection(`users/${userId}/apple_age_keys`));
    await db.doc(`age_assurance_challenges/apple-${createHash("sha256").update(userId).digest("hex")}`).delete();

    // 3. Delete the user document itself if it exists
    await db.doc(`users/${userId}`).delete();

    if (exportCleanupError) {
      console.error(`Could not delete data exports for deleted user ${userId}`, exportCleanupError);
      throw exportCleanupError;
    }
    return null;
  });
