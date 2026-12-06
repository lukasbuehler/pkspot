import {createHash} from "node:crypto";
import * as admin from "firebase-admin";
import * as functions from "firebase-functions/v1";
import { UserRecord } from "firebase-functions/lib/common/providers/identity";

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

    const { deletePlannedSessionData } = await import("./plannedSessionFunctions");
    await deletePlannedSessionData(userId);
    // Private check-ins, sessions, logs and the summaries and Spot-rank tallies
    // derived from them must not outlive the account.
    const { deleteTrainingDataForUser } = await import("./trainingSummaryFunctions");
    await deleteTrainingDataForUser(userId);
    await db.doc(`age_assurance_external_limits/${userId}`).delete();

    // Batch delete logic for followers and following
    // Note: If a user has thousands of followers, this might need chunking,
    // but for now we'll do simpler batch processing.

    // 1. Remove this user from others' "followers" (people this user was following)
    // Query: users/{userId}/following -> for each doc, delete users/{followingId}/followers/{userId}
    const followingSnapshot = await db
      .collection(`users/${userId}/following`)
      .get();

    if (!followingSnapshot.empty) {
      const batch = db.batch();
      let opCount = 0;

      for (const doc of followingSnapshot.docs) {
        const followingId = doc.id;
        const ref = db.doc(`users/${followingId}/followers/${userId}`);
        batch.delete(ref);
        opCount++;

        if (opCount >= 450) {
          await batch.commit();
          // Reset batch
          // Note: real implementation would need new batch
        }
      }
      if (opCount > 0) await batch.commit();
      console.log(`Refreshed followers for ${opCount} users.`);
    }

    // 2. Remove this user from others' "following" (people who were following this user)
    // Query: users/{userId}/followers -> for each doc, delete users/{followerId}/following/{userId}
    const followersSnapshot = await db
      .collection(`users/${userId}/followers`)
      .get();

    if (!followersSnapshot.empty) {
      const batch = db.batch();
      let opCount = 0;

      for (const doc of followersSnapshot.docs) {
        const followerId = doc.id;
        const ref = db.doc(`users/${followerId}/following/${userId}`);
        batch.delete(ref);
        opCount++;

        if (opCount >= 450) {
          await batch.commit();
        }
      }
      if (opCount > 0) await batch.commit();
      console.log(`Refreshed following for ${opCount} users.`);
    }

    // App Attest key material is scoped to this account and must not outlive it.
    await db.recursiveDelete(db.collection(`users/${userId}/apple_age_keys`));
    await db.doc(`age_assurance_challenges/apple-${createHash("sha256").update(userId).digest("hex")}`).delete();

    // A data export is a full copy of the account; it must not outlive it. A
    // failure here must not keep the user document alive, so it is reported
    // after the rest of the cleanup. The 7-day lifecycle rule on
    // `user_data_exports/` removes files a failed run leaves behind.
    let exportCleanupError: unknown;
    try {
      const { deleteUserDataExports } = await import("./userDataExportFunctions");
      await deleteUserDataExports(userId);
    } catch (error) {
      exportCleanupError = error;
    }

    // 3. Delete the user document itself if it exists
    await db.doc(`users/${userId}`).delete();

    if (exportCleanupError) {
      console.error(`Could not delete data exports for deleted user ${userId}`, exportCleanupError);
      throw exportCleanupError;
    }
    return null;
  });
