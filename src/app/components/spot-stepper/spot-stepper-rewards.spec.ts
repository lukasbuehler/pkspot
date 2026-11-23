import { describe, expect, it } from "vitest";
import type { CommunityCandidate } from "../../../scripts/CommunityHelpers";
import {
  LEADERBOARD_SIZE,
  areaCommunityCandidates,
  countryDisplayName,
  leaderboardRank,
  leaderboardRankFor,
  spotCreatorBadgeProgress,
} from "./spot-stepper-rewards";

describe("spot stepper rewards", () => {
  it("awards the first Spot Creator badge for the first Spot", () => {
    const progress = spotCreatorBadgeProgress(0, 1);
    expect(progress.earned?.id).toBe("pioneer_spot");
    expect(progress.earned?.icon).toBe("assets/badges/spot_1.svg");
    expect(progress.next).toEqual({
      badge: expect.objectContaining({ id: "pathfinder" }),
      remaining: 4,
    });
  });

  it("only awards a badge when the count crosses its threshold", () => {
    expect(spotCreatorBadgeProgress(2, 3).earned).toBeNull();
    expect(spotCreatorBadgeProgress(2, 3).next?.remaining).toBe(2);
    expect(spotCreatorBadgeProgress(4, 5).earned?.id).toBe("pathfinder");
  });

  it("has no next badge past the top tier", () => {
    const progress = spotCreatorBadgeProgress(120, 121);
    expect(progress.earned).toBeNull();
    expect(progress.next).toBeNull();
  });

  it("reads a listed place and nothing for unlisted people", () => {
    const entries = [
      { uid: "a", count: 9 },
      { uid: "me", count: 4 },
    ];
    expect(leaderboardRank(entries, "me")).toBe(2);
    expect(leaderboardRank(entries, "someone")).toBeNull();
  });

  it("never claims a better place than the board will show", () => {
    const entries = [
      { uid: "a", count: 9 },
      { uid: "b", count: 5 },
      { uid: "me", count: 4 },
      { uid: "c", count: 5 },
    ];
    // Moving to 5 ties with b and c; a newcomer to a tie sorts after it.
    expect(leaderboardRankFor(entries, "me", 5)).toBe(4);
    expect(leaderboardRankFor(entries, "me", 6)).toBe(2);
  });

  it("is off the board when the board is full of higher counts", () => {
    const full = Array.from({ length: LEADERBOARD_SIZE }, (_, index) => ({
      uid: `u${index}`,
      count: 10,
    }));
    expect(leaderboardRankFor(full, "me", 3)).toBeNull();
    expect(leaderboardRankFor(full, "me", 11)).toBe(1);
  });

  it("looks for the most local community page first", () => {
    const candidate = (scope: CommunityCandidate["scope"]) =>
      ({ scope, communityKey: scope }) as CommunityCandidate;
    expect(
      areaCommunityCandidates([candidate("country"), candidate("locality")]).map(
        (c) => c.scope,
      ),
    ).toEqual(["locality", "country"]);
  });

  it("names the country in the app's language", () => {
    expect(countryDisplayName("CH", "de", "Switzerland")).toBe("Schweiz");
    expect(countryDisplayName("ch", "fr", "Switzerland")).toBe("Suisse");
    expect(countryDisplayName(undefined, "de", "Switzerland")).toBe("Switzerland");
  });
});
