import * as admin from "firebase-admin";
import { onDocumentWritten } from "firebase-functions/v2/firestore";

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

/**
 * Blocking someone ends the follow relationship both ways and drops pending
 * requests. Clients may not remove someone else's follow edge, so the server
 * does it for every client, older apps included. The follower counts update
 * through their own triggers.
 */
export const removeFollowsOnBlock = onDocumentWritten(
  "users/{userId}",
  async (event) => {
    const userId = event.params.userId;
    const blocked = newlyBlockedUserIds(
      event.data?.before.data(),
      event.data?.after.data(),
    ).filter((id) => id !== userId);
    if (blocked.length === 0) return;

    const db = admin.firestore();
    const batch = db.batch();
    for (const otherUserId of blocked) {
      for (const path of followPathsBetween(userId, otherUserId)) {
        batch.delete(db.doc(path));
      }
    }
    await batch.commit();
  },
);
