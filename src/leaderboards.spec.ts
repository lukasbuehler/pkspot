import { describe, expect, it } from "vitest";
import {
  LEADERBOARD_SIZE,
  leaderboardEligible,
  leaderboardEntry,
  leaderboardSyncNeeded,
  nextLeaderboardEntries,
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
