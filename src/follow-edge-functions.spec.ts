// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  followEdgeSyncPlan,
  followPathsBetween,
  isMissingDocumentError,
  newlyBlockedUserIds,
} from "../functions/src/followEdgeFunctions";

describe("follow edge sync plan", () => {
  it("cleans up only users this write blocked, never the user itself", () => {
    expect(newlyBlockedUserIds({ blocked_users: ["a"] }, { blocked_users: ["a", "b", "me"] }))
      .toEqual(["b", "me"]);
    const plan = followEdgeSyncPlan(
      "me",
      { blocked_users: ["a"] },
      { blocked_users: ["a", "b", "me"] },
      { blocked_users: ["a", "b", "me"] },
    );
    expect(plan.blocked).toEqual(["b"]);
  });

  it("skips a block that was undone before the event ran", () => {
    const plan = followEdgeSyncPlan(
      "me",
      { blocked_users: [] },
      { blocked_users: ["b"] },
      { blocked_users: [] },
    );
    expect(plan.blocked).toEqual([]);
  });

  it("writes the current name, not the one from a late rename event", () => {
    const plan = followEdgeSyncPlan(
      "me",
      { display_name: "A" },
      { display_name: "B" },
      { display_name: "C" },
    );
    expect(plan.newName).toBe("C");
  });

  it("does nothing for a write that changed neither blocks nor name", () => {
    expect(followEdgeSyncPlan("me", { display_name: "A" }, { display_name: "A", bio: "x" }, { display_name: "A" }))
      .toEqual({ blocked: [], newName: null });
  });

  it("covers both directions of every follow path", () => {
    expect(followPathsBetween("me", "b")).toEqual([
      "users/me/following/b",
      "users/b/followers/me",
      "users/b/following/me",
      "users/me/followers/b",
      "users/me/follow_requests/b",
      "users/b/follow_requests/me",
    ]);
  });

  it("treats only NOT_FOUND as a missing edge", () => {
    expect(isMissingDocumentError({ code: 5 })).toBe(true);
    expect(isMissingDocumentError({ code: 7 })).toBe(false);
    expect(isMissingDocumentError(null)).toBe(false);
  });
});
