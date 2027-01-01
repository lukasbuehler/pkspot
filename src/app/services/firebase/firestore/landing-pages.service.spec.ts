import { Subject } from "rxjs";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestBed } from "@angular/core/testing";
import { LandingPagesService } from "./landing-pages.service";
import { FirestoreAdapterService } from "../firestore-adapter.service";
import { PlatformService } from "../../platform.service";
import { FunctionsAdapterService } from "../functions-adapter.service";
import { communityPlaceFingerprint } from "../../../../scripts/CommunityPlaceNames";

const createMockFirestoreAdapter = () => ({
  getDocument: vi.fn(),
  documentSnapshots: vi.fn(),
  getCollection: vi.fn(),
  setDocument: vi.fn(),
  updateDocument: vi.fn(),
});

const buildCommunityDoc = (overrides: Record<string, unknown> = {}) => ({
  id: "locality:gb:london",
  communityKey: "locality:gb:london",
  scope: "locality",
  displayName: "London",
  preferredSlug: "london",
  allSlugs: ["london", "london-uk"],
  canonicalPath: "/map/communities/london",
  title: "Parkour in London, United Kingdom | PK Spot Community",
  description:
    "Discover 7 parkour spots and 3 dry training options in London, United Kingdom on PK Spot.",
  geography: {
    countryCode: "GB",
    countryName: "United Kingdom",
    countrySlug: "united-kingdom",
    localityName: "London",
    localitySlug: "london",
  },
  breadcrumbs: [
    { name: "Map", path: "/map" },
    { name: "United Kingdom", path: "/map/communities/united-kingdom" },
    { name: "London", path: "/map/communities/london" },
  ],
  counts: {
    totalSpots: 7,
    topRated: 4,
    dry: 3,
  },
  spots: [
    { id: "spot-1", name: "Southbank" },
    { id: "spot-3", name: "Unrated Estate" },
  ],
  communityPicks: [
    {
      category: "standout",
      title: "Standout Spots",
      spots: [{ id: "spot-1", name: "Southbank" }],
    },
  ],
  topRatedSpots: [{ id: "spot-1", name: "Southbank" }],
  drySpots: [{ id: "spot-2", name: "Brixton" }],
  image: {
    type: "default",
    url: "assets/banner_1200x630.png",
  },
  links: {},
  infoCards: [],
  resources: [],
  organisations: [],
  athletes: [],
  events: [],
  eventPreviews: [],
  published: true,
  ...overrides,
});

describe("LandingPagesService", () => {
  let service: LandingPagesService;
  let mockFirestoreAdapter: ReturnType<typeof createMockFirestoreAdapter>;
  let platformServiceSpy: { isNative: ReturnType<typeof vi.fn> };
  let functionsCall: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    mockFirestoreAdapter = createMockFirestoreAdapter();
    platformServiceSpy = {
      isNative: vi.fn().mockReturnValue(false),
    };
    functionsCall = vi.fn();

    TestBed.configureTestingModule({
      providers: [
        LandingPagesService,
        { provide: FirestoreAdapterService, useValue: mockFirestoreAdapter },
        { provide: PlatformService, useValue: platformServiceSpy },
        { provide: FunctionsAdapterService, useValue: { call: functionsCall } },
      ],
    });

    service = TestBed.inject(LandingPagesService);
  });

  it("should build a community landing page from a single Firestore document", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london-uk",
        communityKey: "locality:gb:london",
        isPreferred: false,
      })
      .mockResolvedValueOnce(buildCommunityDoc());

    const result = await service.getCommunityPage("london-uk");

    expect(result).toMatchObject({
      scope: "locality",
      preferredSlug: "london",
      requestedSlug: "london-uk",
      displayName: "London",
      country: {
        name: "United Kingdom",
        slug: "united-kingdom",
      },
      canonicalPath: "/map/communities/london",
    });
    expect(result?.spots.map((spot) => spot.name)).toEqual([
      "Southbank",
      "Unrated Estate",
    ]);
    expect(result?.communityPicks).toEqual([
      {
        category: "standout",
        title: "Standout Spots",
        spots: [{ id: "spot-1", name: "Southbank" }],
      },
    ]);
    expect(result?.topRatedSpots.length).toBe(1);
    expect(result?.drySpots.length).toBe(1);

    expect(mockFirestoreAdapter.getDocument).toHaveBeenNthCalledWith(
      1,
      "community_slugs/london-uk"
    );
    expect(mockFirestoreAdapter.getDocument).toHaveBeenNthCalledWith(
      2,
      "community_pages/locality:gb:london"
    );
  });

  describe("towns whose border is the area of the community", () => {
    const geography = buildCommunityDoc().geography;
    const place_localization = {
      source: "geonames",
      geonamesId: 2643743,
      center: [51.50853, -0.12574],
      names: { en: "London" },
      updatedAtMs: 1,
      fingerprint: communityPlaceFingerprint({
        communityKey: "locality:gb:london",
        scope: "locality",
        geography,
      }),
    };
    const townsOf = async (overrides: Record<string, unknown>) => {
      mockFirestoreAdapter.getDocument
        .mockResolvedValueOnce({ communityKey: "locality:gb:london" })
        .mockResolvedValueOnce(buildCommunityDoc(overrides));
      return (await service.getCommunityPage("london"))?.towns;
    };

    it("come from the Spots of the page", async () => {
      const towns = [
        { geonames_id: 1, near: [1, 2] },
        { geonames_id: 2, near: [3, 4] },
      ];
      expect(await townsOf({ towns, place_localization })).toEqual(towns);
    });

    it("are the page's own town until its Spots have numbers", async () => {
      const own = [{ geonames_id: 2643743, near: [51.5, -0.1] }];
      expect(await townsOf({ place_localization })).toEqual(own);
      expect(await townsOf({ towns: [], place_localization })).toEqual(own);
    });

    it("are unknown for merged pages without numbers, countries and outdated names", async () => {
      expect(
        await townsOf({ place_localization, merged_community_keys: ["locality:gb:x"] }),
      ).toBeUndefined();
      expect(await townsOf({ place_localization, scope: "country" })).toBeUndefined();
      expect(
        await townsOf({ place_localization: { ...place_localization, fingerprint: "old" } }),
      ).toBeUndefined();
      expect(await townsOf({})).toBeUndefined();
    });
  });

  it("rewrites default community image URLs for native builds", async () => {
    platformServiceSpy.isNative.mockReturnValue(true);
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(buildCommunityDoc());

    const result = await service.getCommunityPage("london");

    expect(result?.imageUrl).toBe("/en/assets/banner_1200x630.png");
  });

  it("maps curated community info cards from the page document", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(
        buildCommunityDoc({
          infoCards: [
            {
              id: "supaxxl",
              title: { en: "Supa XXL Jam" },
              body: {
                en: "Follow the organizer account for current jam locations.",
              },
              category: "jams",
              cta: {
                label: { en: "Open Instagram" },
                target: "url",
                url: "https://instagram.com/supaxxl",
              },
            },
          ],
        })
      );

    const result = await service.getCommunityPage("london");

    expect(result?.infoCards).toEqual([
      {
        id: "supaxxl",
        title: { en: "Supa XXL Jam" },
        body: {
          en: "Follow the organizer account for current jam locations.",
        },
        category: "jams",
        cta: {
          label: { en: "Open Instagram" },
          target: "url",
          url: "https://instagram.com/supaxxl",
        },
      },
    ]);
  });

  it("keeps the time zone, host and price of the events of the page", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(
        buildCommunityDoc({
          eventPreviews: [
            {
              id: "jam",
              name: "Jam",
              venue_string: "Hall",
              locality_string: "London",
              start: { seconds: 1_800_000_000, nanoseconds: 0 },
              end: { seconds: 1_800_010_000, nanoseconds: 0 },
              time_zone: "Europe/London",
              organizer_name: "Parkour Club",
              is_free: true,
              ticket_options: [
                { id: "day", label: "Day", price: { currency: "GBP", amount: 5 } },
              ],
            },
          ],
        }),
      );

    const [event] = (await service.getCommunityPage("london"))!.eventPreviews;

    expect(event).toMatchObject({
      id: "jam",
      published: true,
      timeZone: "Europe/London",
      isFree: true,
    });
    expect(event.organizerName).toBe("Parkour Club");
    expect(event.ticketOptions[0].price).toEqual({ currency: "GBP", amount: 5 });
  });

  it("strips signed-in-only chat URLs from public community page data", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(
        buildCommunityDoc({
          infoCards: [
            {
              id: "public-jam",
              title: { en: "Public jam" },
              category: "jams",
            },
            {
              id: "chat",
              title: { en: "London group chat" },
              category: "chat",
              cta: {
                label: { en: "Join chat" },
                target: "url",
                url: "https://chat.whatsapp.com/example",
              },
            },
          ],
        }),
      );

    const result = await service.getCommunityPage("london");

    expect(result?.infoCards).toEqual([
      {
        id: "public-jam",
        title: { en: "Public jam" },
        category: "jams",
      },
      {
        id: "chat",
        title: { en: "London group chat" },
        category: "chat",
        ctaVisibility: "signed-in",
      },
    ]);
  });

  it("reads private community info cards from the authenticated companion document", async () => {
    mockFirestoreAdapter.getDocument.mockResolvedValueOnce({
      id: "locality:gb:london",
      infoCards: [
        {
          id: "chat",
          title: { en: "London group chat" },
          category: "chat",
        },
      ],
    });

    const result = await service.getCommunityPrivateInfoCards(
      "locality:gb:london",
    );

    expect(mockFirestoreAdapter.getDocument).toHaveBeenCalledWith(
      "community_pages/locality:gb:london/private_info/link_cards",
    );
    expect(result).toEqual([
      {
        id: "chat",
        title: { en: "London group chat" },
        category: "chat",
      },
    ]);
  });

  it("falls back to top rated spots for older community documents", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(buildCommunityDoc({ spots: undefined }));

    const result = await service.getCommunityPage("london");

    expect(result?.spots).toEqual([{ id: "spot-1", name: "Southbank" }]);
  });

  it("should return null when a community page does not exist", async () => {
    mockFirestoreAdapter.getDocument.mockResolvedValueOnce(null);

    await expect(service.getCommunityPage("missing")).resolves.toBeNull();
  });

  it("should return null when the materialized page is unpublished", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "london",
        communityKey: "locality:gb:london",
        isPreferred: true,
      })
      .mockResolvedValueOnce(
        buildCommunityDoc({
          published: false,
        })
      );

    await expect(service.getCommunityPage("london")).resolves.toBeNull();
  });

  it("should read child communities embedded on country pages", async () => {
    mockFirestoreAdapter.getDocument
      .mockResolvedValueOnce({
        id: "united-kingdom",
        communityKey: "country:gb",
        isPreferred: true,
      })
      .mockResolvedValueOnce(
        buildCommunityDoc({
          id: "country:gb",
          communityKey: "country:gb",
          scope: "country",
          displayName: "United Kingdom",
          preferredSlug: "united-kingdom",
          canonicalPath: "/map/communities/united-kingdom",
          breadcrumbs: [
            { name: "Map", path: "/map" },
            { name: "United Kingdom", path: "/map/communities/united-kingdom" },
          ],
          geography: {
            countryCode: "GB",
            countryName: "United Kingdom",
            countrySlug: "united-kingdom",
          },
          childCommunities: [
            {
              communityKey: "locality:gb:london",
              scope: "locality",
              displayName: "London",
              preferredSlug: "london",
              canonicalPath: "/map/communities/london",
              totalSpotCount: 18,
              dryCount: 3,
              geography: { countryCode: "GB", countryName: "United Kingdom", regionName: "England" },
            },
            {
              communityKey: "locality:gb:manchester",
              scope: "locality",
              displayName: "Manchester",
              preferredSlug: "manchester",
              canonicalPath: "/map/communities/manchester",
              totalSpotCount: 12,
              dryCount: 1,
            },
          ],
        })
      );

    const result = await service.getCommunityPage("united-kingdom");

    expect(mockFirestoreAdapter.getCollection).not.toHaveBeenCalled();
    expect(result?.communitiesHeading).toBe("Communities in the United Kingdom");
    expect(result?.communities).toEqual([
      expect.objectContaining({
        displayName: "London",
        slug: "london",
        regionName: "England",
        countryCode: "GB",
        totalSpots: 18,
        canonicalPath: "/map/communities/london",
      }),
      expect.objectContaining({ displayName: "Manchester", totalSpots: 12 }),
    ]);
  });

  describe("the list of all Spots", () => {
    const directory = (page: number) => ({
      page,
      page_count: 3,
      total: 201,
      spots: [{ id: "spot-1", name: "Southbank" }],
    });
    const load = (documents: Record<string, unknown>, page?: number | null) => {
      mockFirestoreAdapter.getDocument.mockImplementation(async (path: string) => {
        const found = { "community_slugs/london": { communityKey: "locality:gb:london" }, ...documents }[path];
        if (found instanceof Error) throw found;
        return found ?? null;
      });
      return service.getCommunityPage("london", page);
    };
    const pagePath = "community_pages/locality:gb:london";

    it("comes with the community page", async () => {
      const result = await load({
        [pagePath]: buildCommunityDoc(),
        [`${pagePath}/spot_directory/1`]: directory(1),
      });

      expect(result?.directory).toEqual(directory(1));
      expect(result?.pagePath).toBeUndefined();
      expect(result?.canonicalPath).toBe("/map/communities/london");
    });

    it("has an address and a title of its own on later pages", async () => {
      const result = await load(
        {
          [pagePath]: buildCommunityDoc(),
          [`${pagePath}/spot_directory/2`]: directory(2),
        },
        2,
      );

      expect(result?.pagePath).toBe("/map/communities/london/page/2");
      expect(result?.canonicalPath).toBe("/map/communities/london");
      expect(result?.title).toContain("page 2 of 3");
    });

    it("does not exist beyond its last page", async () => {
      expect(await load({ [pagePath]: buildCommunityDoc() }, 4)).toBeNull();
    });

    it("may be missing on the community page, but not fail silently on a later one", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const denied = (page: number) => ({
        [pagePath]: buildCommunityDoc(),
        [`${pagePath}/spot_directory/${page}`]: new Error("permission-denied"),
      });

      expect((await load(denied(1)))?.displayName).toBe("London");
      await expect(load(denied(2), 2)).rejects.toThrow("permission-denied");
    });

    it("is not read for callers that do not show it", async () => {
      await load({ [pagePath]: buildCommunityDoc() }, null);

      expect(mockFirestoreAdapter.getDocument.mock.calls.flat()).toEqual([
        "community_slugs/london",
        pagePath,
      ]);
    });

    it("stands next to the places and the towns nearby", async () => {
      const gym = { id: "gym", name: "Gym" };
      const result = await load({
        [pagePath]: buildCommunityDoc({
          counts: { totalSpots: 201, topRated: 1, dry: 1, gyms: 13, parks: 0 },
          places: { gyms: [gym], parks: [], indoor: [] },
          nearby_communities: [
            {
              communityKey: "locality:gb:croydon",
              scope: "locality",
              displayName: "Croydon",
              preferredSlug: "croydon",
              canonicalPath: "/map/communities/croydon",
              totalSpotCount: 14,
              dryCount: 0,
              distance_km: 14,
            },
          ],
        }),
      });

      expect(result?.places?.gyms).toEqual([gym]);
      expect(result?.placeCounts).toEqual({ gyms: 13, parks: 0 });
      expect(result?.communitiesHeading).toBe("Communities nearby");
      expect(result?.communities).toEqual([
        expect.objectContaining({ displayName: "Croydon", totalSpots: 14, distanceKm: 14 }),
      ]);
    });
  });

  it("loads and updates unpublished locality merges through callable functions", async () => {
    const state = {
      candidates: [
        {
          communityKey: "locality:dk:84:frederiksberg",
          displayName: "Frederiksberg",
          geography: { countryCode: "DK", localityName: "Frederiksberg" },
          spotCount: 3,
        },
      ],
      mergedLocalities: [],
    };
    functionsCall.mockResolvedValueOnce(state).mockResolvedValue({ ok: true });

    await expect(
      service.getCommunityMergeAdminState("locality:dk:84:copenhagen"),
    ).resolves.toEqual(state);
    await service.mergeUnpublishedLocality(
      "locality:dk:84:frederiksberg",
      "locality:dk:84:copenhagen",
    );
    await service.unmergeUnpublishedLocality(
      "locality:dk:84:frederiksberg",
      "locality:dk:84:copenhagen",
    );

    expect(functionsCall).toHaveBeenNthCalledWith(1, "getCommunityMergeAdminState", {
      targetCommunityKey: "locality:dk:84:copenhagen",
    });
    expect(functionsCall).toHaveBeenNthCalledWith(
      2,
      "mergeUnpublishedLocality",
      {
        sourceCommunityKey: "locality:dk:84:frederiksberg",
        targetCommunityKey: "locality:dk:84:copenhagen",
      },
      // Merges rebuild every page, so they wait longer than 70 s.
      { timeoutMs: 550_000 },
    );
    expect(functionsCall).toHaveBeenNthCalledWith(
      3,
      "unmergeUnpublishedLocality",
      {
        sourceCommunityKey: "locality:dk:84:frederiksberg",
        targetCommunityKey: "locality:dk:84:copenhagen",
      },
      // Merges rebuild every page, so they wait longer than 70 s.
      { timeoutMs: 550_000 },
    );
  });
  it("finishes following a rebuild once it covers the saved change", async () => {
    const states = new Subject<Record<string, unknown> | null>();
    mockFirestoreAdapter.documentSnapshots.mockReturnValue(states);
    const done = vi.fn();
    service.communityRebuildDone(4).subscribe({ next: done });

    expect(mockFirestoreAdapter.documentSnapshots).toHaveBeenCalledWith(
      "maintenance/community-rebuild-state",
    );
    // An earlier request finishing is not enough.
    states.next({ status: "running", requested_seq: 4, completed_seq: 3 });
    expect(done).not.toHaveBeenCalled();
    states.next({ status: "done", requested_seq: 4, completed_seq: 4 });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("reports a failed rebuild instead of waiting for it", () => {
    const states = new Subject<Record<string, unknown> | null>();
    mockFirestoreAdapter.documentSnapshots.mockReturnValue(states);
    const failed = vi.fn();
    service.communityRebuildDone(2).subscribe({ error: failed });

    states.next({ status: "failed", requested_seq: 2, completed_seq: 1, error: "boom" });
    expect(failed).toHaveBeenCalledWith(new Error("boom"));
  });
});
