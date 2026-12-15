import { signal } from "@angular/core";
import { describe, expect, it, vi } from "vitest";
import { Spot } from "../../../db/models/Spot";
import { SpotDetailsComponent } from "./spot-details.component";

type UndoBookmark = (uid: string, spotId: string, saved: boolean) => Promise<void>;

function spotWithId(id: string): Spot {
  return Object.assign(Object.create(Spot.prototype), { id }) as Spot;
}

function undoHost(currentSpotId: string, bookmarked: boolean) {
  return {
    spot: signal(spotWithId(currentSpotId)),
    bookmarked: signal(bookmarked),
    isBookmarkUpdating: signal(false),
    bookmarkClick: vi.fn().mockResolvedValue(undefined),
    _bookmarkedSpotIds: new Set<string>(["spot-b"]),
    _usersService: { updateSavedSpot: vi.fn().mockResolvedValue(undefined) },
    _snackbar: { open: vi.fn() },
  };
}

const undoBookmark = (
  SpotDetailsComponent.prototype as unknown as { _undoBookmark: UndoBookmark }
)._undoBookmark;

describe("SpotDetailsComponent bookmark undo", () => {
  it("undoes the saved Spot even after the view moved to another Spot", async () => {
    // Saved Spot B, then went Back to Spot A while the snackbar was open.
    const host = undoHost("spot-a", false);

    await undoBookmark.call(host, "user-1", "spot-b", true);

    expect(host.bookmarkClick).not.toHaveBeenCalled();
    expect(host._usersService.updateSavedSpot).toHaveBeenCalledWith(
      "user-1",
      "spot-b",
      false,
    );
    expect(host._bookmarkedSpotIds.has("spot-b")).toBe(false);
  });

  it("holds the bookmark guard while undoing another Spot, so a save waits", async () => {
    const host = undoHost("spot-a", false);
    let finish: () => void = () => undefined;
    host._usersService.updateSavedSpot.mockImplementation(
      () => new Promise<void>((resolve) => { finish = resolve; }),
    );

    const undo = undoBookmark.call(host, "user-1", "spot-b", true);
    expect(host.isBookmarkUpdating()).toBe(true);
    finish();
    await undo;
    expect(host.isBookmarkUpdating()).toBe(false);
  });

  it("skips an undo while another saved-list write is running", async () => {
    const host = undoHost("spot-a", false);
    host.isBookmarkUpdating.set(true);

    await undoBookmark.call(host, "user-1", "spot-b", true);

    expect(host._usersService.updateSavedSpot).not.toHaveBeenCalled();
  });

  it("toggles the shown Spot back when it is still the one that was saved", async () => {
    const host = undoHost("spot-b", true);

    await undoBookmark.call(host, "user-1", "spot-b", true);

    expect(host.bookmarkClick).toHaveBeenCalledOnce();
    expect(host._usersService.updateSavedSpot).not.toHaveBeenCalled();
  });
});
