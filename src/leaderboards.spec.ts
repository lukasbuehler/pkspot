import { describe, expect, it } from "vitest";
import {
  LEADERBOARD_SIZE,
  leaderboardEligible,
  leaderboardEntry,
  leaderboardSyncNeeded,
  nextLeaderboardEntries,
  syncUserLeaderboards,
} from "../functions/src/leaderboards";

const optedIn = {
  leaderboard_opt_in: true,
  adult_features: true,
  display_name: "Ada",
  spot_edits_count: 4,
  spot_creates_count: 2,
  media_added_count: 0,
};

describe("opt-in leaderboards", () => {
  it("lists only people who opted in and may use public 18+ features", () => {
    expect(leaderboardEligible(optedIn)).toBe(true);
    expect(leaderboardEligible({ ...optedIn, leaderboard_opt_in: false })).toBe(false);
    expect(leaderboardEligible({ ...optedIn, leaderboard_opt_in: undefined })).toBe(false);
    expect(leaderboardEligible({ ...optedIn, adult_features: undefined })).toBe(false);
    expect(leaderboardEligible(null)).toBe(false);
  });

  it("builds one entry per board with all three counts, and none for a zero count", () => {
    expect(leaderboardEntry("u1", optedIn, "spots_edited")).toEqual({
      uid: "u1",
      display_name: "Ada",
      count: 4,
      spot_edits_count: 4,
      spot_creates_count: 2,
      media_added_count: 0,
    });
    expect(leaderboardEntry("u1", optedIn, "media_added")).toBeNull();
    expect(leaderboardEntry("u1", { ...optedIn, leaderboard_opt_in: false }, "spots_edited")).toBeNull();
  });

  it("removes someone who leaves and keeps the board sorted and capped", () => {
    const board = Array.from({ length: LEADERBOARD_SIZE }, (_, index) => ({
      uid: `u${index}`,
      count: LEADERBOARD_SIZE - index,
    }));
    const left = nextLeaderboardEntries(board, "u0", null);
    expect(left.map((entry) => entry.uid)).not.toContain("u0");
    expect(left).toHaveLength(LEADERBOARD_SIZE - 1);

    const joined = nextLeaderboardEntries(board, "new", leaderboardEntry("new", { ...optedIn, spot_edits_count: 1000 }, "spots_edited"));
    expect(joined[0].uid).toBe("new");
    expect(joined).toHaveLength(LEADERBOARD_SIZE);
  });

  it("syncs only when someone listed changes something the boards use", () => {
    const private_ = { ...optedIn, leaderboard_opt_in: false };
    expect(leaderboardSyncNeeded(private_, { ...private_, spot_edits_count: 9 })).toBe(false);
    expect(leaderboardSyncNeeded(private_, optedIn)).toBe(true);
    expect(leaderboardSyncNeeded(optedIn, private_)).toBe(true);
    expect(leaderboardSyncNeeded(optedIn, null)).toBe(true);
    expect(leaderboardSyncNeeded(optedIn, { ...optedIn, biography: "new" })).toBe(false);
    expect(leaderboardSyncNeeded(optedIn, { ...optedIn, spot_edits_count: 5 })).toBe(true);
  });
});

describe("syncUserLeaderboards", () => {
  /** Just enough Firestore for one transaction over a map of documents. */
  const fakeDb = (docs: Map<string, Record<string, unknown>>) => {
    const snapshot = (path: string) => ({
      exists: docs.has(path),
      data: () => docs.get(path),
    });
    return {
      doc: (path: string) => ({ path }),
      runTransaction: (run: (transaction: unknown) => Promise<void>) =>
        run({
          get: async (ref: { path: string }) => snapshot(ref.path),
          set: (ref: { path: string }, data: Record<string, unknown>) =>
            docs.set(ref.path, data),
        }),
    } as unknown as Parameters<typeof syncUserLeaderboards>[0];
  };
  const uids = (docs: Map<string, Record<string, unknown>>) =>
    ((docs.get("leaderboards/spots_edited")?.["entries"] ?? []) as { uid: string }[]).map(
      (entry) => entry.uid,
    );

  it("lists the user from their current document", async () => {
    const docs = new Map<string, Record<string, unknown>>([["users/u1", optedIn]]);
    await syncUserLeaderboards(fakeDb(docs), "u1");
    expect(uids(docs)).toEqual(["u1"]);
  });

  it.each([
    ["opted out", { ...optedIn, leaderboard_opt_in: false }],
    ["lost 18+ access", { ...optedIn, adult_features: false }],
    ["was deleted", null],
  ])("a late event cannot list someone again who %s", async (_, current) => {
    const docs = new Map<string, Record<string, unknown>>([["users/u1", optedIn]]);
    const db = fakeDb(docs);
    await syncUserLeaderboards(db, "u1");
    if (current) docs.set("users/u1", current);
    else docs.delete("users/u1");
    // The event for the removal runs first, the delayed one for an earlier
    // contribution after it.
    await syncUserLeaderboards(db, "u1");
    await syncUserLeaderboards(db, "u1");
    expect(uids(docs)).toEqual([]);
  });
});

describe("rebuild_leaderboards script", () => {
  it("builds the same entries as the Functions sync", async () => {
    const { buildBoards } = await import("../scripts/rebuild_leaderboards.cjs");
    const boards = buildBoards([
      { id: "u1", data: optedIn },
      { id: "u2", data: { ...optedIn, leaderboard_opt_in: false } },
    ]);
    expect(boards.spots_edited).toEqual([leaderboardEntry("u1", optedIn, "spots_edited")]);
    expect(boards.media_added).toEqual([]);
  });
});
