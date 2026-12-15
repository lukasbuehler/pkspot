import {FieldValue} from "firebase-admin/firestore";

/**
 * The public contributor leaderboards (`leaderboards/{id}`). Only people who
 * switched on "Show me on the leaderboard" and may use public 18+ features
 * are listed; everyone else stays off the boards and only sees their own
 * counts. Each entry carries all three counts so the leaderboard page can
 * show a full row from any board.
 */
export const LEADERBOARD_COUNT_FIELDS = {
  spots_edited: "spot_edits_count",
  spots_created: "spot_creates_count",
  media_added: "media_added_count",
} as const;

export type LeaderboardId = keyof typeof LEADERBOARD_COUNT_FIELDS;

export const LEADERBOARD_IDS = Object.keys(
  LEADERBOARD_COUNT_FIELDS,
) as LeaderboardId[];

/** Matches `LEADERBOARD_SIZE` in src/app/components/spot-stepper/spot-stepper-rewards.ts. */
export const LEADERBOARD_SIZE = 50;

export interface LeaderboardEntry {
  uid: string;
  display_name: string;
  profile_picture?: string;
  /** This board's count; kept for clients that read one board. */
  count: number;
  spot_edits_count: number;
  spot_creates_count: number;
  media_added_count: number;
}

type UserData = Record<string, unknown> | null | undefined;

const countOf = (user: UserData, field: string): number => {
  const value = user?.[field];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ?
    Math.floor(value) :
    0;
};

/** Whether a user document may appear on the public leaderboards. */
export function leaderboardEligible(user: UserData): boolean {
  return user?.["leaderboard_opt_in"] === true &&
    user?.["adult_features"] === true;
}

/** The user's entry for one board, or null when they are not listed there. */
export function leaderboardEntry(
  uid: string,
  user: UserData,
  board: LeaderboardId,
): LeaderboardEntry | null {
  if (!leaderboardEligible(user)) return null;
  const count = countOf(user, LEADERBOARD_COUNT_FIELDS[board]);
  if (count === 0) return null;
  const name = user?.["display_name"];
  const picture = user?.["profile_picture"];
  return {
    uid,
    display_name: typeof name === "string" && name.trim() ?
      name.trim().slice(0, 80) :
      "Anonymous",
    ...(typeof picture === "string" && picture ? {profile_picture: picture} : {}),
    count,
    spot_edits_count: countOf(user, "spot_edits_count"),
    spot_creates_count: countOf(user, "spot_creates_count"),
    media_added_count: countOf(user, "media_added_count"),
  };
}

/** Replaces or removes one user's entry and keeps the top of the board. */
export function nextLeaderboardEntries(
  entries: readonly unknown[],
  uid: string,
  entry: LeaderboardEntry | null,
): LeaderboardEntry[] {
  const others = entries.filter((item): item is LeaderboardEntry =>
    !!item && typeof item === "object" &&
    (item as LeaderboardEntry).uid !== uid,
  );
  return [...others, ...(entry ? [entry] : [])]
    .sort((left, right) => (right.count ?? 0) - (left.count ?? 0))
    .slice(0, LEADERBOARD_SIZE);
}

const RELEVANT_FIELDS = [
  "leaderboard_opt_in",
  "adult_features",
  "display_name",
  "profile_picture",
  ...Object.values(LEADERBOARD_COUNT_FIELDS),
];

/**
 * True when a user write can change the boards: someone listed before or
 * after, and a field the boards show or depend on changed.
 */
export function leaderboardSyncNeeded(before: UserData, after: UserData): boolean {
  if (!leaderboardEligible(before) && !leaderboardEligible(after)) return false;
  return RELEVANT_FIELDS.some((field) =>
    JSON.stringify(before?.[field] ?? null) !==
      JSON.stringify(after?.[field] ?? null),
  );
}

/**
 * Writes the user's current entries to all three boards in one transaction.
 * The user document is read in that transaction, never taken from a trigger
 * event: events can arrive late or out of order, and an old snapshot could
 * list someone again after they opted out, lost 18+ access or left.
 */
export async function syncUserLeaderboards(
  db: FirebaseFirestore.Firestore,
  uid: string,
): Promise<void> {
  const userRef = db.doc(`users/${uid}`);
  const refs = LEADERBOARD_IDS.map((id) => db.doc(`leaderboards/${id}`));
  await db.runTransaction(async (transaction) => {
    const [userSnapshot, ...boards] = await Promise.all(
      [userRef, ...refs].map((ref) => transaction.get(ref)),
    );
    const user = userSnapshot.exists ? userSnapshot.data() : null;
    boards.forEach((board, index) => {
      const id = LEADERBOARD_IDS[index];
      const current = Array.isArray(board.data()?.["entries"]) ?
        board.data()!["entries"] as unknown[] :
        [];
      const next = nextLeaderboardEntries(current, uid, leaderboardEntry(uid, user, id));
      if (JSON.stringify(next) === JSON.stringify(current)) return;
      transaction.set(refs[index], {
        entries: next,
        updated_at: FieldValue.serverTimestamp(),
      });
    });
  });
}
