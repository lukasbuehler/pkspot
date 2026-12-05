import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { describe, expect, it, vi } from "vitest";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import { LeaderboardPageComponent } from "./leaderboard-page.component";

describe("LeaderboardPageComponent", () => {
  it("waits for the restored session before marking the own row and blocked users", async () => {
    let resolveAuthorization!: () => void;
    const auth = {
      user: {} as { uid?: string; data?: { data?: { blocked_users?: string[] } } },
      waitForAuthorizationState: vi.fn(
        () => new Promise<void>((resolve) => (resolveAuthorization = resolve)),
      ),
    };
    const getCollection = vi.fn().mockResolvedValue([
      { id: "me", display_name: "Me", spot_edits_count: 3 },
      { id: "blocked", display_name: "Someone", spot_edits_count: 2 },
    ]);
    TestBed.configureTestingModule({
      imports: [LeaderboardPageComponent],
      providers: [
        { provide: AuthenticationService, useValue: auth },
        { provide: FirestoreAdapterService, useValue: { getCollection } },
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
});
