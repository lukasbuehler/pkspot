import * as admin from "firebase-admin";
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";

/** IDs added to `blocked_users` by this write. */
export function newlyBlockedUserIds(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): string[] {
  const ids = (data: Record<string, unknown> | undefined) =>
    Array.isArray(data?.["blocked_users"])
      ? (data["blocked_users"] as unknown[]).filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : [];
  const previous = new Set(ids(before));
  return [...new Set(ids(after))].filter((id) => !previous.has(id));
}

/** Follow edges and requests between two users, in both directions. */
export function followPathsBetween(userId: string, otherUserId: string): string[] {
  return [
    `users/${userId}/following/${otherUserId}`,
    `users/${otherUserId}/followers/${userId}`,
    `users/${otherUserId}/following/${userId}`,
    `users/${userId}/followers/${otherUserId}`,
    `users/${userId}/follow_requests/${otherUserId}`,
    `users/${otherUserId}/follow_requests/${userId}`,
  ];
}

/** The new display name when this write changed it, otherwise null. */
export function renamedDisplayName(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): string | null {
  const name = after?.["display_name"];
  if (!before || typeof name !== "string" || !name.trim()) return null;
  return before["display_name"] === name ? null : name;
}

/**
 * What one user write asks of the follow graph, judged against the user as
 * it is now (`current`), not only the event. A late or redelivered event
 * must not cut a follow made after an unblock, or put back an older name
 * after a quicker later rename.
 */
export function followEdgeSyncPlan(
  userId: string,
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  current: Record<string, unknown> | undefined,
): { blocked: string[]; newName: string | null } {
  const stillBlocked = new Set(newlyBlockedUserIds(undefined, current));
  const blocked = newlyBlockedUserIds(before, after).filter(
    (id) => id !== userId && stillBlocked.has(id),
  );
  const currentName = current?.["display_name"];
  const newName =
    renamedDisplayName(before, after) !== null &&
    typeof currentName === "string" && currentName.trim()
      ? currentName
      : null;
  return { blocked, newName };
}

/**
 * Removes every follow relationship and follow request of one account, in
 * both directions. Used when the account's known age is under 16: following
 * and being followed are for people aged 16 and over, and the Firestore
 * rules stop new ones. Follower counts update through their own triggers.
 *
 * Follow requests the account sent sit under the accounts it asked and
 * carry no field naming the sender, so they are found by document id among
 * all pending requests. Those are few, and this runs only when an account
 * becomes under 16.
 * @param {string} userId Account.
 * @return {Promise<number>} Documents deleted.
 */
export async function removeAllFollowsOf(userId: string): Promise<number> {
  const db = admin.firestore();
  const [following, followers, received, pending] = await Promise.all([
    db.collection(`users/${userId}/following`).select().get(),
    db.collection(`users/${userId}/followers`).select().get(),
    db.collection(`users/${userId}/follow_requests`).select().get(),
    db.collectionGroup("follow_requests").select().get(),
  ]);
  const refs = [
    ...following.docs.flatMap((edge) =>
      [edge.ref, db.doc(`users/${edge.id}/followers/${userId}`)]),
    ...followers.docs.flatMap((edge) =>
      [edge.ref, db.doc(`users/${edge.id}/following/${userId}`)]),
    ...received.docs.map((request) => request.ref),
    ...pending.docs
      .filter((request) => request.id === userId)
      .map((request) => request.ref),
  ];
  if (refs.length === 0) return 0;
  const writer = db.bulkWriter();
  for (const ref of refs) void writer.delete(ref);
  await writer.close();
  return refs.length;
}

/** Firestore's NOT_FOUND, from an update of a document that is gone. */
export function isMissingDocumentError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 5;
}

/**
 * Keeps the follow graph in line with the user document:
 *
 * - Blocking someone ends the follow relationship both ways and drops pending
 *   requests. Clients may not remove someone else's follow edge, so the server
 *   does it for every client, older apps included. Follower counts update
 *   through their own triggers.
 * - A new display name is copied to the edges other users hold about this
 *   user, so follower and following lists don't show an old name.
 */
export const syncFollowEdgesOnUserWrite = onDocumentWritten(
  "users/{userId}",
  async (event) => {
    const userId = event.params.userId;
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    const blocks = newlyBlockedUserIds(before, after).some((id) => id !== userId);
    if (!blocks && renamedDisplayName(before, after) === null) return;

    const db = admin.firestore();
    const userRef = db.doc(`users/${userId}`);
    // The block list is read and the edges are deleted in one transaction.
    // An unblock in between waits for it, so a follow made after the unblock
    // is never cut.
    const current = blocks
      ? await db.runTransaction(async (transaction) => {
          const data = (await transaction.get(userRef)).data();
          for (const otherUserId of followEdgeSyncPlan(userId, before, after, data).blocked) {
            for (const path of followPathsBetween(userId, otherUserId)) {
              transaction.delete(db.doc(path));
            }
          }
          return data;
        })
      : (await userRef.get()).data();

    const { newName } = followEdgeSyncPlan(userId, before, after, current);
    if (newName !== null) {
      const [following, followers] = await Promise.all([
        db.collection(`users/${userId}/following`).get(),
        db.collection(`users/${userId}/followers`).get(),
      ]);
      const writer = db.bulkWriter();
      // An edge may be gone by now; a failed update must not retry forever.
      writer.onWriteError(() => false);
      for (const edge of following.docs) {
        writer.update(db.doc(`users/${edge.id}/followers/${userId}`), { display_name: newName })
          .catch(() => undefined);
      }
      for (const edge of followers.docs) {
        writer.update(db.doc(`users/${edge.id}/following/${userId}`), { display_name: newName })
          .catch(() => undefined);
      }
      await writer.close();
    }
  },
);

/**
 * An approved follower edge carries the name from the follow request, which
 * the rules require; the requester may have renamed since asking.
 */
export const refreshFollowerNameOnCreate = onDocumentCreated(
  "users/{userId}/followers/{followerId}",
  async (event) => {
    const edgeName = event.data?.data()?.["display_name"];
    const follower = await admin.firestore().doc(`users/${event.params.followerId}`).get();
    const currentName = follower.data()?.["display_name"];
    if (typeof currentName !== "string" || !currentName.trim() || currentName === edgeName) {
      return;
    }
    await event.data?.ref.update({ display_name: currentName }).catch((error: unknown) => {
      // An unfollow or a block can delete the edge before this runs. An update
      // never recreates it; only that NOT_FOUND is expected.
      if (!isMissingDocumentError(error)) throw error;
    });
  },
);
