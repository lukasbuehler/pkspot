import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { LeaderboardPageComponent, leaderboardRows } from "./leaderboard-page.component";

describe("LeaderboardPageComponent", () => {
  it("waits for the restored session before marking the own row and blocked users", async () => {
    let resolveAuthorization!: () => void;
    const auth = {
      user: {} as { uid?: string; data?: { data?: { blocked_users?: string[] } } },
      waitForAuthorizationState: vi.fn(
        () => new Promise<void>((resolve) => (resolveAuthorization = resolve)),
      ),
    };
    const getDocument = vi.fn(async (path: string) =>
      path === "leaderboards/spots_edited"
        ? {
            entries: [
              { uid: "me", display_name: "Me", count: 3 },
              { uid: "blocked", display_name: "Someone", count: 2 },
            ],
          }
        : null,
    );
    TestBed.configureTestingModule({
      imports: [LeaderboardPageComponent],
      providers: [
        { provide: AuthenticationService, useValue: auth },
        { provide: FirestoreAdapterService, useValue: { getDocument } },
        { provide: UsersService, useValue: { updateUser: vi.fn() } },
        { provide: FeatureTelemetryService, useValue: { failure: vi.fn() } },
        { provide: PLATFORM_ID, useValue: "server" },
      ],
    }).overrideComponent(LeaderboardPageComponent, { set: { template: "" } });
    const component = TestBed.createComponent(LeaderboardPageComponent).componentInstance;

    const loading = component.loadLeaderboard();
    // A reload restores the session only after the page started loading.
    auth.user = { uid: "me", data: { data: { blocked_users: ["blocked"] } } };
    resolveAuthorization();
    await loading;

    expect(component.ownUid).toBe("me");
    expect(component.leaderboardData.map((entry) => entry.display_name)).toEqual([
      "Me",
      "Blocked user",
    ]);
  });

  it("reads only the opt-in boards and merges one row per person", () => {
    const rows = leaderboardRows({
      spots_edited: [{ uid: "a", display_name: "A", count: 5, spot_edits_count: 5, spot_creates_count: 1 }],
      spots_created: [
        { uid: "a", display_name: "A", count: 1 },
        { uid: "b", display_name: "B", count: 3 },
      ],
      media_added: [],
    });
    expect([...rows.values()]).toEqual([
      expect.objectContaining({ uid: "a", spot_edits_count: 5, spot_creates_count: 1, media_added_count: 0 }),
      expect.objectContaining({ uid: "b", spot_edits_count: 0, spot_creates_count: 3 }),
    ]);
  });
});
