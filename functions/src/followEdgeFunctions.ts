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
    const newlyBlocked = newlyBlockedUserIds(before, after).filter((id) => id !== userId);
    if (newlyBlocked.length === 0 && renamedDisplayName(before, after) === null) return;

    // Act on the user as it is now, not on this event: a late or redelivered
    // event must not cut a follow made after an unblock, or put back an older
    // name after a quicker later rename.
    const db = admin.firestore();
    const current = (await db.doc(`users/${userId}`).get()).data();
    const stillBlocked = new Set(
      Array.isArray(current?.["blocked_users"]) ? current["blocked_users"] : [],
    );
    const blocked = newlyBlocked.filter((id) => stillBlocked.has(id));
    const currentName = current?.["display_name"];
    const newName =
      renamedDisplayName(before, after) !== null &&
      typeof currentName === "string" && currentName.trim()
        ? currentName
        : null;

    if (blocked.length > 0) {
      const batch = db.batch();
      for (const otherUserId of blocked) {
        for (const path of followPathsBetween(userId, otherUserId)) {
          batch.delete(db.doc(path));
        }
      }
      await batch.commit();
    }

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
    await event.data?.ref.update({ display_name: currentName }).catch((error: { code?: unknown }) => {
      // An unfollow or a block can delete the edge before this runs. An update
      // never recreates it; only that NOT_FOUND is expected.
      if (error?.code !== 5) throw error;
    });
  },
);
