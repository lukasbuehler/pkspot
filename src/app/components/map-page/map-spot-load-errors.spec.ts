// @vitest-environment node
import { signal } from "@angular/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpotLoadError } from "../../../db/models/SpotLoadError";
import { MapPageComponent } from "./map-page.component";

afterEach(() => vi.restoreAllMocks());

describe("map route Spot failures", () => {
  it.each([
    [new SpotLoadError("missing-spot", "not_found"), 404, false],
    [new SpotLoadError("missing-spot", "missing_location"), 503, false],
    [new Error("Firestore unavailable"), 500, true],
  ] as const)("handles %s without an unhandled route rejection", async (error, status, logsError) => {
    const serverResponse: ResponseInit = {};
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "debug").mockImplementation(() => {});
    const page = {
      serverResponse,
      _spotLoadRequestVersion: 0,
      _spotPreviewCache: new Map(),
      pendingSpotPreview: signal<unknown>(null),
      selectedChallenge: () => null,
      selectedSpotIdOrSlug: () => null,
      showAllChallenges: signal(false),
      showSpotEditHistory: signal(false),
      _openPendingSpotPanel: vi.fn(),
      _getSpotIdFromSlugOrId: vi.fn().mockResolvedValue("missing-spot"),
      _spotsService: { getSpotById: vi.fn().mockRejectedValue(error) },
      loadSpotById: MapPageComponent.prototype.loadSpotById,
    };

    await expect(MapPageComponent.prototype._handleURLParamsChange.call(
      page as unknown as MapPageComponent, "missing-spot", false, null, false,
    )).resolves.toBeUndefined();

    expect(serverResponse.status).toBe(status);
    expect(page._spotsService.getSpotById).toHaveBeenCalledOnce();
    expect(page.pendingSpotPreview()).toBeNull();
    expect(errorLog.mock.calls.length > 0).toBe(logsError);
  });

  it("does not let an earlier Spot take the panel back while a newer one resolves", async () => {
    vi.spyOn(console, "debug").mockImplementation(() => {});
    let resolveNewerSlug!: (id: string) => void;
    let resolveEarlierSpot!: (spot: unknown) => void;
    const selectSpot = vi.fn();
    const page = {
      serverResponse: {},
      locale: "en",
      _spotLoadRequestVersion: 0,
      _spotPreviewCache: new Map(),
      pendingSpotPreview: signal<unknown>(null),
      selectedChallenge: () => null,
      selectedSpotIdOrSlug: () => null,
      showAllChallenges: signal(false),
      showSpotEditHistory: signal(false),
      _openPendingSpotPanel: vi.fn(),
      selectSpot,
      _getSpotIdFromSlugOrId: vi.fn()
        .mockResolvedValueOnce("earlier")
        .mockReturnValueOnce(new Promise<string>((resolve) => (resolveNewerSlug = resolve))),
      _spotsService: {
        getSpotById: vi.fn()
          .mockReturnValueOnce(new Promise((resolve) => (resolveEarlierSpot = resolve)))
          .mockResolvedValueOnce({ id: "newer" }),
      },
      loadSpotById: MapPageComponent.prototype.loadSpotById,
    };
    const open = (id: string) => MapPageComponent.prototype._handleURLParamsChange.call(
      page as unknown as MapPageComponent, id, false, null, false,
    );

    const earlier = open("earlier");
    await vi.waitFor(() => expect(page._spotsService.getSpotById).toHaveBeenCalledOnce());
    const newer = open("newer");

    // The earlier Spot arrives while the newer one's slug is still looked up.
    resolveEarlierSpot({ id: "earlier" });
    await earlier;
    expect(selectSpot).not.toHaveBeenCalled();

    resolveNewerSlug("newer");
    await newer;
    expect(selectSpot).toHaveBeenCalledExactlyOnceWith({ id: "newer" }, false);
  });
});
