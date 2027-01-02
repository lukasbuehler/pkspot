import { describe, it, expect, beforeEach, vi } from "vitest";
import { TestBed } from "@angular/core/testing";
import { PLATFORM_ID } from "@angular/core";
import {
  getMapSpotSearchLimit,
  getSpotPresenceGroupTileZoom,
  SearchService,
  SSR_TYPESENSE_TIMEOUT_MS,
} from "./search.service";
import { MapsApiService } from "./maps-api.service";
import { PlatformService } from "./platform.service";
import { GeoPoint } from "firebase/firestore";
import {
  SpotFilterMode,
  SPOT_FILTER_CONFIGS,
} from "../components/spot-map/spot-filter-config";

const typesenseSearchMock = vi.hoisted(() => vi.fn());
const typesenseMultiSearchMock = vi.hoisted(() => vi.fn());
const typesenseClientConfigs = vi.hoisted(
  () => [] as { requestTimeoutMs?: number }[],
);

vi.mock("./typesense-search-client", () => ({
  TypesenseSearchClient: function TypesenseSearchClient(config: {
    requestTimeoutMs?: number;
  }) {
    typesenseClientConfigs.push(config);
    return {
      multiSearch: {
        perform: typesenseMultiSearchMock,
      },
      collections: vi.fn().mockReturnValue({
        documents: vi.fn().mockReturnValue({
          search: typesenseSearchMock,
        }),
      }),
    };
  },
}));

// Mock environment
vi.mock("../../environments/environment", () => ({
  environment: {
    keys: {
      typesense: {
        host: "mock-host",
        apiKey: "mock-key",
      },
    },
  },
}));

describe("SearchService", () => {
  let service: SearchService;
  let mapsApiServiceSpy: {
    autocompletePlaceSearch: ReturnType<typeof vi.fn>;
    ensureGoogleMapsApi: ReturnType<typeof vi.fn>;
  };
  let platformServiceSpy: { isNative: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    typesenseSearchMock.mockReset();
    typesenseSearchMock.mockResolvedValue({ hits: [], found: 0 });
    typesenseMultiSearchMock.mockReset();
    typesenseMultiSearchMock.mockResolvedValue({
      results: [
        { hits: [], found: 0 },
        { hits: [], found: 0 },
        { hits: [], found: 0 },
        { hits: [], found: 0 },
      ],
    });

    mapsApiServiceSpy = {
      autocompletePlaceSearch: vi.fn().mockResolvedValue([]),
      ensureGoogleMapsApi: vi.fn().mockResolvedValue(true),
    };
    platformServiceSpy = {
      isNative: vi.fn().mockReturnValue(false),
    };

    TestBed.configureTestingModule({
      providers: [
        SearchService,
        { provide: MapsApiService, useValue: mapsApiServiceSpy },
        { provide: PlatformService, useValue: platformServiceSpy },
      ],
    });

    service = TestBed.inject(SearchService);
  });

  it.each([
    ["server", SSR_TYPESENSE_TIMEOUT_MS],
    ["browser", undefined],
  ])("uses a Typesense request timeout only on the %s platform", (platform, timeout) => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        SearchService,
        { provide: PLATFORM_ID, useValue: platform },
        { provide: MapsApiService, useValue: mapsApiServiceSpy },
        { provide: PlatformService, useValue: platformServiceSpy },
      ],
    });

    TestBed.inject(SearchService);

    expect(typesenseClientConfigs.at(-1)?.requestTimeoutMs).toBe(timeout);
  });

  it("uses the map preview budget for filtered viewport searches", () => {
    expect(getMapSpotSearchLimit(undefined)).toBe(10);
    expect(getMapSpotSearchLimit(4)).toBe(160);
    expect(getMapSpotSearchLimit(8)).toBe(120);
    expect(getMapSpotSearchLimit(10)).toBe(160);
    expect(getMapSpotSearchLimit(12)).toBe(200);
    expect(getMapSpotSearchLimit(14)).toBe(250);
  });

  it("searches only publicly searchable user profiles", async () => {
    typesenseSearchMock.mockResolvedValue({
      hits: [
        {
          document: {
            id: "user-1",
            display_name: "Traceur",
            profile_picture: "https://example.com/avatar.jpg",
          },
        },
      ],
    });

    await expect(service.searchUsers("tra")).resolves.toEqual([
      {
        uid: "user-1",
        display_name: "Traceur",
        profile_picture: "https://example.com/avatar.jpg",
      },
    ]);
    expect(typesenseSearchMock).toHaveBeenCalledWith(
      expect.objectContaining({
        q: "tra",
        query_by: "display_name",
        filter_by: "public_search:=true",
      }),
      {},
    );
  });

  describe("getSpotPreviewFromHit", () => {
    it("should handle string name correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test Spot",
          type: "outdoor",
          access: "public",
          location: [48.1234, 11.5678],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.name).toBe("Test Spot");
      expect(preview.id).toBe("test-id");
      expect(preview.type).toBe("outdoor");
    });

    it("should handle locale map name (object)", () => {
      const hit = {
        document: {
          id: "test-id",
          name: {
            en: "English Name",
            de: "German Name",
          },
          location: [48.1234, 11.5678],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      // Should pick first available locale
      expect(preview.name).toBeTruthy();
      expect(["English Name", "German Name"]).toContain(preview.name);
    });

    it("should handle missing name", () => {
      const hit = {
        document: {
          id: "test-id",
          location: [48.1234, 11.5678],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.name).toBe("Unnamed Spot");
    });

    it("should parse location array correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          location: [48.1234, 11.5678],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.location).toBeInstanceOf(GeoPoint);
      expect(preview.location?.latitude).toBe(48.1234);
      expect(preview.location?.longitude).toBe(11.5678);
    });

    it("preserves only published activity bands from search", () => {
      for (const value of [2, 5, 10, 25, null, undefined, 3, 42]) {
        const preview = service.getSpotPreviewFromHit({
          document: { id: "activity", name: "Test", recent_activity_min_30d: value },
        });
        expect(preview.recent_activity_min_30d).toBe(
          [2, 5, 10, 25].includes(value as number) ? value : null,
        );
      }
    });

    it("should parse location object correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          location: { latitude: 48.1234, longitude: 11.5678 },
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.location).toBeInstanceOf(GeoPoint);
      expect(preview.location?.latitude).toBe(48.1234);
      expect(preview.location?.longitude).toBe(11.5678);
    });

    it("should parse Firestore-style internal geopoint objects", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          location: { _latitude: 47.389738, _longitude: 8.517314 },
          bounds_center: { _latitude: 47.389739, _longitude: 8.517315 },
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.location).toBeInstanceOf(GeoPoint);
      expect(preview.location?.latitude).toBe(47.389738);
      expect(preview.location?.longitude).toBe(8.517314);
      expect(preview.bounds_center).toBeInstanceOf(GeoPoint);
      expect(preview.bounds_center?.latitude).toBe(47.389739);
      expect(preview.bounds_center?.longitude).toBe(8.517315);
    });

    it("should build locality string correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          address: {
            sublocality: "Schwabing",
            locality: "Munich",
            country: { code: "de" },
          },
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.locality).toBe("Schwabing, Munich, DE");
    });

    it("carries server-copied town names for localized cards", () => {
      const preview = service.getSpotPreviewFromHit({
        document: {
          id: "liege-steps",
          name: "Steps",
          address: { locality: "Liège", country: { code: "be" } },
          place_names: { key: "BE:liege:51:6", locality: { de: "Lüttich", fr: "Liège", bad: 3 } },
        },
      });

      expect(preview.locality).toBe("Liège, BE");
      expect(preview.localityNames).toEqual({ de: "Lüttich", fr: "Liège" });
    });

    it("keeps an event's original town for editing and its names for display", () => {
      const preview = service.getEventPreviewFromHit({
        document: {
          id: "jam", name: "Jam", locality_string: "Liège", start_seconds: 1, end_seconds: 2,
          place_names: { key: "BE:liege:51:6", locality: { de: "Lüttich" } },
        },
      });

      expect(preview.localityString).toBe("Liège");
      expect(preview.placeNames?.locality).toEqual({ de: "Lüttich" });
    });

    it("should handle partial address data", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          address: {
            locality: "Berlin",
          },
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.locality).toBe("Berlin");
    });

    it("should reconstruct amenities from arrays", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          amenities_true: ["dry", "covered"],
          amenities_false: ["toilet"],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.amenities).toEqual({
        dry: true,
        covered: true,
        toilet: false,
      });
    });

    it("should parse isIconic boolean correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          isIconic: true,
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.isIconic).toBe(true);
    });

    it("should parse isIconic string correctly", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          isIconic: "true",
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.isIconic).toBe(true);
    });

    it("should handle errors gracefully", () => {
      const hit = null;

      const preview = service.getSpotPreviewFromHit(hit as any);

      expect(preview).toEqual({});
    });

    it("should include slug when present", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          slug: "test-spot-slug",
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.slug).toBe("test-spot-slug");
    });

    it("should use thumbnail_url for imageSrc", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          thumbnail_url: "https://example.com/thumb.jpg",
          image_url: "https://example.com/image.jpg",
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.imageSrc).toBe("https://example.com/thumb.jpg");
    });

    it("should preserve spot area fields from Typesense hits", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          bounds_raw: [
            [47.1, 8.1],
            { lat: 47.2, lng: 8.2 },
            { latitude: 47.3, longitude: 8.3 },
          ],
          bounds_center: [47.2, 8.2],
          bounds_radius_m: "42",
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.bounds_raw).toEqual([
        { lat: 47.1, lng: 8.1 },
        { lat: 47.2, lng: 8.2 },
        { lat: 47.3, lng: 8.3 },
      ]);
      expect(preview.bounds?.map((point) => [point.latitude, point.longitude]))
        .toEqual([
          [47.1, 8.1],
          [47.2, 8.2],
          [47.3, 8.3],
        ]);
      expect(preview.bounds_center).toBeInstanceOf(GeoPoint);
      expect(preview.bounds_center?.latitude).toBe(47.2);
      expect(preview.bounds_center?.longitude).toBe(8.2);
      expect(preview.bounds_radius_m).toBe(42);
    });

    it("should preserve Firestore-style internal geopoints in spot bounds", () => {
      const hit = {
        document: {
          id: "test-id",
          name: "Test",
          bounds: [
            { _latitude: 47.389738, _longitude: 8.517314 },
            { _latitude: 47.38974, _longitude: 8.517316 },
            { _latitude: 47.389742, _longitude: 8.517312 },
          ],
        },
      };

      const preview = service.getSpotPreviewFromHit(hit);

      expect(preview.bounds_raw).toEqual([
        { lat: 47.389738, lng: 8.517314 },
        { lat: 47.38974, lng: 8.517316 },
        { lat: 47.389742, lng: 8.517312 },
      ]);
    });
  });

  describe("searchSpotsInRawBounds", () => {
    it("keeps enough coordinate precision for close zoom viewport searches", async () => {
      await service.searchSpotsInRawBounds(
        47.3897383,
        47.3891289,
        8.5179139,
        8.5173139,
        10,
      );

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          filter_by:
            "location:(47.389738, 8.517914, 47.389129, 8.517914, 47.389129, 8.517314, 47.389738, 8.517314)",
        }),
        {},
      );
    });
  });

  describe("searchSpotPresenceInRawBounds", () => {
    const groupedHit = (id: string) => ({
      hits: [{ document: { id, name: id, location: [47, 8] } }],
    });

    it("picks a tile level that makes squares of 16 or 32 screen pixels", () => {
      expect(getSpotPresenceGroupTileZoom(6)).toBe(10);
      expect(getSpotPresenceGroupTileZoom(7.6)).toBe(10);
      expect(getSpotPresenceGroupTileZoom(12)).toBe(16);
      expect(getSpotPresenceGroupTileZoom(13)).toBe(16);
      expect(getSpotPresenceGroupTileZoom(0)).toBe(4);
      expect(getSpotPresenceGroupTileZoom(14)).toBeUndefined();
      expect(getSpotPresenceGroupTileZoom(undefined)).toBeUndefined();
    });

    it("asks for the best Spot per map tile when zoomed out", async () => {
      typesenseSearchMock.mockResolvedValueOnce({
        found: 2,
        grouped_hits: [groupedHit("a"), groupedHit("b")],
      });
      const result = await service.searchSpotPresenceInRawBounds(48, 47, 9, 8, 1000, 6);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(1);
      expect(typesenseSearchMock.mock.calls[0][0]).toMatchObject({
        group_by: "tile_coordinates.z10.x,tile_coordinates.z10.y",
        group_limit: 1,
        sort_by: "rating:desc",
        per_page: 250,
      });
      expect(result.map((spot) => spot.id)).toEqual(["a", "b"]);
    });

    it("pages through groups by the group count, not the Spot count", async () => {
      const page = (prefix: string) => ({
        // Top-level found counts groups; each group's found counts its Spots.
        found: 300,
        grouped_hits: Array.from({ length: 250 }, (_, i) => ({
          found: 20,
          ...groupedHit(`${prefix}${i}`),
        })),
      });
      typesenseSearchMock
        .mockResolvedValueOnce(page("p1-"))
        .mockResolvedValueOnce({ found: 300, grouped_hits: [groupedHit("last")] });
      const result = await service.searchSpotPresenceInRawBounds(48, 47, 9, 8, 1000, 6);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(251);
    });

    it("loads ungrouped points when zoomed in", async () => {
      await service.searchSpotPresenceInRawBounds(48, 47, 9, 8, 100, 15);
      expect(typesenseSearchMock.mock.calls[0][0]).not.toHaveProperty("group_by");
    });
  });

  describe("searchTopSpotPreviewsNearLocation", () => {
    it("uses the map spot ordering for nearby preview results", async () => {
      typesenseSearchMock.mockResolvedValue({
        found: 2,
        hits: [
          {
            document: {
              id: "reported",
              name: "Reported spot",
              rating: 5,
              is_reported: true,
              location: [47.37, 8.54],
            },
          },
          {
            document: {
              id: "iconic",
              name: "Iconic spot",
              rating: 3,
              is_iconic: true,
              thumbnail_small_url: "https://example.com/iconic.jpg",
              location: [47.38, 8.55],
            },
          },
        ],
      });

      const previews = await service.searchTopSpotPreviewsNearLocation(
        { lat: 47.3769, lng: 8.5417 },
        25,
        4,
      );

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "*",
          filter_by: "location:(47.376900, 8.541700, 25.000 km)",
          sort_by: "rating:desc",
          per_page: 4,
          page: 1,
        }),
        {},
      );
      expect(previews.map((spot) => spot.id)).toEqual([
        "iconic",
        "reported",
      ]);
    });

    it("applies the shared map preset filters to nearby previews", async () => {
      await service.searchTopSpotPreviewsNearLocation(
        { lat: 47.3769, lng: 8.5417 },
        25,
        4,
        SpotFilterMode.Dry,
      );

      const searchParameters = typesenseSearchMock.mock.calls[0][0] as {
        filter_by?: string;
      };
      expect(searchParameters.filter_by).toContain(
        "location:(47.376900, 8.541700, 25.000 km)",
      );
      expect(searchParameters.filter_by).toContain(
        "amenities_true:=[covered, indoor]",
      );
    });
  });

  describe("getCommunityPreviewFromHit", () => {
    it("should parse Typesense community bounds from array values", () => {
      const preview = service.getCommunityPreviewFromHit({
        document: {
          communityKey: "locality:ch:zh:zurich",
          displayName: "Zurich",
          bounds_center: [47.3769, 8.5417],
          bounds_radius_m: 4200,
        },
      });

      expect(preview.boundsCenter).toEqual([47.3769, 8.5417]);
      expect(preview.boundsRadiusM).toBe(4200);
    });

    it("should parse Typesense community bounds from object and string values", () => {
      const preview = service.getCommunityPreviewFromHit({
        document: {
          communityKey: "locality:ch:zh:zurich",
          displayName: "Zurich",
          bounds_center: { latitude: 47.3769, longitude: 8.5417 },
          bounds_radius_m: "4200",
        },
      });

      expect(preview.boundsCenter).toEqual([47.3769, 8.5417]);
      expect(preview.boundsRadiusM).toBe(4200);
    });

    it("rewrites bundled community image URLs for native builds", () => {
      platformServiceSpy.isNative.mockReturnValue(true);

      const preview = service.getCommunityPreviewFromHit({
        document: {
          communityKey: "locality:ch:ag:baden",
          displayName: "Baden",
          image: {
            url: "https://pkspot.app/assets/banner_1200x630.png",
          },
        },
      });

      expect(preview.imageUrl).toBe("/en/assets/banner_1200x630.png");
    });
  });

  describe("listCommunities", () => {
    it("paginates beyond Typesense's per-page limit for map fallback markers", async () => {
      typesenseSearchMock
        .mockResolvedValueOnce({
          found: 300,
          hits: Array.from({ length: 250 }, (_, index) => ({
            document: {
              communityKey: `locality:page-1:${index}`,
              displayName: `Community ${index}`,
            },
          })),
        })
        .mockResolvedValueOnce({
          found: 300,
          hits: Array.from({ length: 50 }, (_, index) => ({
            document: {
              communityKey: `locality:page-2:${index}`,
              displayName: `Community ${index + 250}`,
            },
          })),
        });

      const communities = await service.listCommunities();

      expect(communities).toHaveLength(300);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      expect(typesenseSearchMock.mock.calls[0][0]).toMatchObject({
        page: 1,
        per_page: 250,
      });
      expect(typesenseSearchMock.mock.calls[1][0]).toMatchObject({
        page: 2,
        per_page: 250,
      });
      for (const [parameters] of typesenseSearchMock.mock.calls) {
        const fields = parameters.include_fields.split(",");
        expect(fields).toEqual(expect.arrayContaining([
          "bounds_center", "bounds_radius_m", "image.url",
          "merged_community_keys", "place_localization.names",
        ]));
        expect(fields).not.toContain("description");
        // Only the box. The lines of all borders are loaded where they are drawn.
        expect(fields).toEqual(expect.arrayContaining(["border.box", "border.query"]));
        expect(fields).not.toContain("border");
        expect(parameters.highlight_fields).toBe("none");
      }
    });

    it("gives the box of the border and its query, and nothing where a side is missing", async () => {
      const box = { north: 47.4, south: 47.3, east: 8.6, west: 8.4 };
      const query = "town=2657896,47.4,8.5";
      typesenseSearchMock.mockResolvedValueOnce({
        found: 2,
        hits: [
          { document: { communityKey: "zurich", displayName: "Zürich", border: { box, query } } },
          { document: { communityKey: "sydney", displayName: "Sydney", border: { box: { north: 1 } } } },
        ],
      });
      const communities = await service.listCommunities(2);
      expect(communities.map(({ borderBox }) => borderBox)).toEqual([box, undefined]);
      expect(communities.map(({ borderQuery }) => borderQuery)).toEqual([query, undefined]);
    });
  });

  describe("getCommunityBorders", () => {
    const border = {
      box: { north: 47.4, south: 47.3, east: 8.6, west: 8.4 },
      rings: ["_p~iF~ps|U"],
      sources: ["osm"],
      query: "town=2657896,47.4,8.5",
    };

    it("asks for 50 communities at a time and leaves out those without a border", async () => {
      typesenseSearchMock.mockImplementation(async ({ filter_by }: { filter_by: string }) => ({
        hits: [...filter_by.matchAll(/`(.+?)`/gu)].map(([, communityKey]) => ({
          document: {
            communityKey,
            ...(communityKey === "key-7" ? {} : { border }),
          },
        })),
      }));
      const keys = Array.from({ length: 120 }, (_, index) => `key-${index}`);
      const borders = await service.getCommunityBorders([...keys, "key-0"]);
      expect(typesenseSearchMock.mock.calls.map(([{ per_page }]) => per_page)).toEqual([50, 50, 20]);
      expect(borders.size).toBe(119);
      expect(borders.get("key-0")).toEqual(border);
      expect(borders.has("key-7")).toBe(false);
    });

    it("asks for nothing without communities", async () => {
      expect((await service.getCommunityBorders([])).size).toBe(0);
      expect(typesenseSearchMock).not.toHaveBeenCalled();
    });
  });

  describe("searchSpotsInBoundsWithFilter", () => {
    it("should return empty results for unknown filter mode", async () => {
      const mockBounds = {
        getNorthEast: () => ({ lat: () => 48.2, lng: () => 11.7 }),
        getSouthWest: () => ({ lat: () => 48.1, lng: () => 11.5 }),
        toJSON: () => ({}),
      } as unknown as google.maps.LatLngBounds;

      const results = await service.searchSpotsInBoundsWithFilter(
        mockBounds,
        "unknown-filter" as SpotFilterMode
      );

      expect(results.hits).toEqual([]);
      expect(results.found).toBe(0);
    });

    it("groups active filter result lists by viewport tile and sums group counts", async () => {
      const mockBounds = {
        getNorthEast: () => ({ lat: () => 48.2, lng: () => 11.7 }),
        getSouthWest: () => ({ lat: () => 48.1, lng: () => 11.5 }),
        toJSON: () => ({}),
      } as unknown as google.maps.LatLngBounds;

      typesenseSearchMock.mockResolvedValueOnce({
        found: 2,
        grouped_hits: [
          {
            group_key: [33, 21],
            found: 120,
            hits: [{ document: { id: "spot-a", rating: 5 } }],
          },
          {
            group_key: [34, 21],
            found: 2,
            hits: [{ document: { id: "spot-b", rating: 4 } }],
          },
        ],
      });

      const results = await service.searchSpotsInBoundsWithFilter(
        mockBounds,
        SpotFilterMode.ForParkour,
        10,
        6.4,
      );

      const params = typesenseSearchMock.mock.calls[0][0];
      expect(params.group_by).toBe(
        "tile_coordinates.z8.x,tile_coordinates.z8.y",
      );
      expect(params.group_limit).toBe(1);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(1);
      expect(results.found).toBe(122);
      expect(results.hits.map((hit) => hit.document.id)).toEqual([
        "spot-a",
        "spot-b",
      ]);
    });

    it("omits unsafe world-scale viewport filters for active spot filters", async () => {
      const mockBounds = {
        getNorthEast: () => ({ lat: () => 70, lng: () => 0 }),
        getSouthWest: () => ({ lat: () => -70, lng: () => 0 }),
        toJSON: () => ({}),
      } as unknown as google.maps.LatLngBounds;

      typesenseSearchMock.mockResolvedValueOnce({
        found: 0,
        grouped_hits: [],
      });

      await service.searchSpotsInBoundsWithFilter(
        mockBounds,
        SpotFilterMode.Indoor,
        10,
        2,
      );

      const params = typesenseSearchMock.mock.calls[0][0];
      expect(params.filter_by).not.toContain("location:(");
      expect(params.filter_by).toContain("type:=[");
      expect(params.filter_by).toContain("amenities_true:=[indoor]");
      expect(params.group_by).toBe(
        "tile_coordinates.z4.x,tile_coordinates.z4.y",
      );
      expect(params.group_limit).toBe(1);
    });

    it("falls back to top-level found when grouped hit counts are unavailable", async () => {
      const mockBounds = {
        getNorthEast: () => ({ lat: () => 48.2, lng: () => 11.7 }),
        getSouthWest: () => ({ lat: () => 48.1, lng: () => 11.5 }),
        toJSON: () => ({}),
      } as unknown as google.maps.LatLngBounds;

      typesenseSearchMock.mockResolvedValueOnce({
        found: 1,
        grouped_hits: [
          {
            group_key: [33, 21],
            hits: [{ document: { id: "spot-a", rating: 5 } }],
          },
        ],
      });

      const results = await service.searchSpotsInBounds(
        mockBounds,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        6.4,
      );

      expect(typesenseSearchMock).toHaveBeenCalledTimes(1);
      expect(results.found).toBe(1);
      expect(results.hits.map((hit) => hit.document.id)).toEqual(["spot-a"]);
    });

    it.each([12, 14])("returns all three Locarno Spots within the preview budget at zoom %s", async (zoom) => {
      const hits = [
        { document: { id: "burbaglio", rating: 0 } },
        { document: { id: "scuola", rating: 0 } },
        { document: { id: "castello", rating: 0 } },
      ];
      typesenseSearchMock
        .mockResolvedValueOnce({
          found: zoom === 12 ? 1 : 2,
          found_docs: 3,
          grouped_hits: zoom === 12
            ? [{ group_key: [8592, 5817], found: 3, hits: hits.slice(0, 1) }]
            : [
                { group_key: [34371, 23270], found: 1, hits: hits.slice(0, 1) },
                { group_key: [34368, 23271], found: 2, hits: hits.slice(1, 2) },
              ],
        })
        .mockResolvedValueOnce({ found: 3, hits });

      const result = await service.searchSpotsInRawBounds(
        46.2, 46.14, 8.84, 8.74, 250,
        undefined, undefined, undefined, undefined, false, zoom,
      );

      expect(result.hits).toEqual(hits);
      expect(result.found).toBe(3);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      const [sampledParams] = typesenseSearchMock.mock.calls[0];
      const [completeParams] = typesenseSearchMock.mock.calls[1];
      expect(completeParams.group_by).toBeUndefined();
      expect(completeParams.group_limit).toBeUndefined();
      expect(completeParams.filter_by).toBe(sampledParams.filter_by);
    });

    it("uses finer groups so a lower-rated geographic pocket remains represented", async () => {
      typesenseSearchMock.mockResolvedValueOnce({
        found: 2,
        grouped_hits: [
          {
            group_key: [34322, 22950],
            found: 50,
            hits: [{ document: { id: "rated-a", rating: 4 } }],
          },
          {
            group_key: [34322, 22948],
            found: 30,
            hits: [{ document: { id: "walchestrasse", rating: 0 } }],
          },
        ],
      });

      const result = await service.searchSpotsInRawBounds(
        47.4,
        47.3,
        8.6,
        8.5,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        14,
      );

      expect(typesenseSearchMock.mock.calls[0][0]).toMatchObject({
        group_by: "tile_coordinates.z16.x,tile_coordinates.z16.y",
        group_limit: 1,
      });
      expect(result.hits.map((hit) => hit.document.id)).toEqual([
        "rated-a",
        "walchestrasse",
      ]);
      expect(typesenseSearchMock).toHaveBeenCalledTimes(1);
    });

    it("keeps sampling when the total document count exceeds the budget", async () => {
      const hit = { document: { id: "sample", rating: 0 } };
      typesenseSearchMock.mockResolvedValueOnce({
        found: 300,
        found_docs: 600,
        grouped_hits: [{ found: 2, hits: [hit] }],
      });
      typesenseSearchMock.mockResolvedValue({ grouped_hits: [], found: 300 });

      await service.searchSpotsInRawBounds(
        46.2, 46.14, 8.84, 8.74, 250,
        undefined, undefined, undefined, undefined, false, 12,
      );

      for (const [params] of typesenseSearchMock.mock.calls) {
        expect(params.group_by).toBeDefined();
      }
    });

    it("clamps close-zoom spot grouping at the finest indexed tile level", async () => {
      await service.searchSpotsInRawBounds(
        47.4,
        47.3,
        8.6,
        8.5,
        10,
        undefined,
        undefined,
        undefined,
        undefined,
        false,
        16,
      );

      expect(typesenseSearchMock.mock.calls[0][0].group_by).toBe(
        "tile_coordinates.z16.x,tile_coordinates.z16.y",
      );
      expect(typesenseSearchMock.mock.calls[0][0].group_limit).toBe(5);
    });
  });

  describe("searchSpotsAndPlaces", () => {
    it("should include Google Places autocomplete results with spot results", async () => {
      const places = [
        {
          place_id: "place-1",
          description: "Bern, Switzerland",
          types: ["locality", "political"],
        },
      ] as google.maps.places.AutocompletePrediction[];
      mapsApiServiceSpy.autocompletePlaceSearch.mockResolvedValue(places);

      const results = await service.searchSpotsAndPlaces("bern");

      expect(mapsApiServiceSpy.autocompletePlaceSearch).toHaveBeenCalledWith(
        "bern",
        ["geocode"]
      );
      expect(results.places).toBe(places);
      expect(results.spots).toMatchObject({ hits: [], found: 0 });
    });

    it("should keep place results when the spot search has no hits", async () => {
      const places = [
        {
          place_id: "place-zurich",
          description: "Zurich, Switzerland",
          types: ["locality", "political"],
        },
      ] as google.maps.places.AutocompletePrediction[];
      mapsApiServiceSpy.autocompletePlaceSearch.mockResolvedValue(places);

      const results = await service.searchSpotsAndPlaces("zurich");

      expect(results.places).toEqual(places);
      expect((results.spots as any).hits).toEqual([]);
    });
  });

  describe("searchAreaPlaces", () => {
    const kinds = () =>
      mapsApiServiceSpy.autocompletePlaceSearch.mock.calls.map((call) => call[4]);

    it("asks Google for areas only, so that no company is offered", async () => {
      mapsApiServiceSpy.autocompletePlaceSearch.mockResolvedValue([{ place_id: "a" }]);
      expect(await service.searchAreaPlaces("Oerlikon")).toHaveLength(1);
      await service.searchAreaPlaces("8050");
      expect(kinds()).toEqual([["(regions)"], ["(regions)"]]);
    });

    it("looks for addresses when the query has a house number or no area fits", async () => {
      mapsApiServiceSpy.autocompletePlaceSearch.mockResolvedValue([{ place_id: "a" }]);
      await service.searchAreaPlaces("Langstrasse 20 Zürich");
      expect(kinds()).toEqual([expect.arrayContaining(["street_address", "route"])]);
      mapsApiServiceSpy.autocompletePlaceSearch.mockClear();
      mapsApiServiceSpy.autocompletePlaceSearch.mockResolvedValueOnce([]);
      expect(await service.searchAreaPlaces("Langstrasse")).toHaveLength(1);
      expect(kinds()).toEqual([["(regions)"], expect.arrayContaining(["route"])]);
    });

    it("finds nothing without Google Maps", async () => {
      mapsApiServiceSpy.ensureGoogleMapsApi.mockResolvedValue(false);
      expect(await service.searchAreaPlaces("Bern")).toEqual([]);
      expect(mapsApiServiceSpy.autocompletePlaceSearch).not.toHaveBeenCalled();
    });
  });

  describe("SPOT_FILTER_CONFIGS", () => {
    it("should have Valid filter configurations", () => {
      expect(SPOT_FILTER_CONFIGS.size).toBeGreaterThan(0);
    });

    it("should have ForParkour filter configured", () => {
      const config = SPOT_FILTER_CONFIGS.get(SpotFilterMode.ForParkour);
      expect(config).toBeDefined();
    });

    it("should have Indoor filter configured", () => {
      const config = SPOT_FILTER_CONFIGS.get(SpotFilterMode.Indoor);
      expect(config).toBeDefined();
    });
  });

  describe("sort order fallback", () => {
    it("should rank Spots by text relevance before rating", () => {
      expect(service.spotSearchParameters.sort_by).toBe(
        "_text_match:desc,rating:desc",
      );
    });

    it("should rank Events by text relevance before start time", () => {
      expect(service.eventSearchParameters.sort_by).toBe(
        "_text_match:desc,start_seconds:desc",
      );
    });

    it("should require every query word to match instead of dropping words", () => {
      expect(service.spotSearchParameters.drop_tokens_threshold).toBe(0);
      expect(service.communitySearchParameters.drop_tokens_threshold).toBe(0);
      expect(service.eventSearchParameters.drop_tokens_threshold).toBe(0);
    });

    it("should keep a weaker text match below a stronger one despite rating", () => {
      const strong = {
        text_match_info: {
          tokens_matched: 2,
          best_field_weight: 10,
          typo_prefix_score: 0,
        },
        document: { id: "menlo-skatepark", rating: 0 },
      };
      const weak = {
        text_match_info: {
          tokens_matched: 1,
          best_field_weight: 4,
          typo_prefix_score: 0,
        },
        document: { id: "loosely-related", rating: 5 },
      };

      const ordered = (service as any).sortHitsByPriorityThenMedia([
        strong,
        weak,
      ]);

      expect(ordered.map((hit: any) => hit.document.id)).toEqual([
        "menlo-skatepark",
        "loosely-related",
      ]);
    });

    it("should use spot count as the community search relevance tiebreaker", () => {
      expect(service.communitySearchParameters.sort_by).toBe(
        "_text_match:desc,counts.totalSpots:desc"
      );
    });

    it("should apply the media boost while keeping non-media spots in the results", () => {
      const hits = [
        {
          document: {
            id: "same-rating-no-media",
            rating: 4.2,
          },
        },
        {
          document: {
            id: "higher-rated-no-media",
            rating: 4.8,
          },
        },
        {
          document: {
            id: "near-rating-with-media",
            rating: 4.4,
            thumbnail_small_url: "https://example.com/near-thumb.jpg",
          },
        },
        {
          document: {
            id: "same-rating-with-media",
            rating: 4.2,
            thumbnail_small_url: "https://example.com/thumb.jpg",
          },
        },
        {
          document: {
            id: "unrated-with-media",
            rating: 0,
            thumbnail_medium_url: "https://example.com/unrated-thumb.jpg",
          },
        },
        {
          document: {
            id: "unrated-no-media",
            rating: 0,
          },
        },
      ];

      const ordered = (service as any).sortHitsByPriorityThenMedia(hits);
      const orderedIds = ordered.map((hit: any) => hit.document.id);

      expect(orderedIds).toEqual([
        "near-rating-with-media",
        "higher-rated-no-media",
        "same-rating-with-media",
        "same-rating-no-media",
        "unrated-with-media",
        "unrated-no-media",
      ]);
    });

    it("applies reported spot priority penalties in the fallback client sort", () => {
      const hits = [
        {
          document: {
            id: "reported-higher-rating",
            rating: 4.8,
            is_reported: true,
          },
        },
        {
          document: {
            id: "normal-lower-rating",
            rating: 3.2,
          },
        },
      ];

      const ordered = (service as any).sortHitsByPriorityThenMedia(hits);
      const orderedIds = ordered.map((hit: any) => hit.document.id);

      expect(orderedIds).toEqual([
        "normal-lower-rating",
        "reported-higher-rating",
      ]);
    });
  });

  describe("getEventPreviewFromHit", () => {
    it.each([true, false, undefined])("carries explicit livestream status %s through a Typesense-only map preview", (live) => {
      const hit = {document: {id: "broadcast", name: "Broadcast", start_seconds: 1792750000,
        end_seconds: 1792850000, livestream_live: live}};
      expect(service.getEventPreviewFromHit(hit).livestreamLive).toBe(live === true);
      expect(service.getEventFromHit(hit)?.livestreamLive).toBe(live === true);
    });

    const eventHit = (fields: Record<string, unknown>) => ({
      document: {
        id: "hosted",
        name: "Hosted jam",
        start_seconds: 1792750000,
        end_seconds: 1792850000,
        ...fields,
      },
    });

    it("maps indexed organization organizer fields", () => {
      const hit = eventHit({
        has_organization: true,
        organizer_kind: "organization",
        organizer_display_name: "Parkour Zurich",
        organizer_organization_id: "org-1",
        organizer_organization_slug: "parkour-zurich",
        organizer_logo_url: "https://example.test/logo.png",
        organizer_logo_background_color: "#ffffff",
      });

      expect(service.getEventPreviewFromHit(hit)).toEqual(
        expect.objectContaining({
          hasOrganization: true,
          organizerKind: "organization",
          organizerName: "Parkour Zurich",
          organizerOrganizationId: "org-1",
          organizerSlug: "parkour-zurich",
          organizerLogoSrc: "https://example.test/logo.png",
          organizerLogoBackgroundColor: "#ffffff",
        }),
      );
      expect(service.getEventFromHit(hit)?.organizerName).toBe(
        "Parkour Zurich",
      );
    });

    it("maps an indexed community organizer", () => {
      const hit = eventHit({
        listing_tier: "community",
        organizer_kind: "user",
        organizer_display_name: "Alex",
        organizer_user_id: "user-1",
        organizer_user_avatar_url: "https://example.test/alex.jpg",
      });
      const preview = service.getEventPreviewFromHit(hit);

      expect(preview).toEqual(
        expect.objectContaining({
          listingTier: "community",
          hasOrganization: false,
          organizerKind: "user",
          organizerName: "Alex",
          organizerUserId: "user-1",
          organizerAvatarSrc: "https://example.test/alex.jpg",
        }),
      );
      expect(preview.organizerSlug).toBeUndefined();
      expect(service.getEventFromHit(hit)?.organizerName).toBe("Alex");
    });

    it("maps a plain organizer name", () => {
      const hit = eventHit({
        organizer_kind: "name",
        organizer_display_name: "Jam crew",
      });

      expect(service.getEventPreviewFromHit(hit)).toEqual(
        expect.objectContaining({
          organizerKind: "name",
          organizerName: "Jam crew",
        }),
      );
      expect(service.getEventFromHit(hit)?.organizerName).toBe("Jam crew");
    });

    it("falls back to nested organizer fields on documents not yet reindexed", () => {
      const preview = service.getEventPreviewFromHit(
        eventHit({
          has_organization: true,
          organizer: {
            type: "organization",
            organization: {
              id: "org-1",
              name: "Parkour Zurich",
              slug: "parkour-zurich",
            },
          },
        }),
      );

      expect(preview).toEqual(
        expect.objectContaining({
          hasOrganization: true,
          organizerKind: "organization",
          organizerName: "Parkour Zurich",
          organizerSlug: "parkour-zurich",
        }),
      );
    });

    it("leaves organizer fields empty for an unindexed legacy document", () => {
      const preview = service.getEventPreviewFromHit(
        eventHit({ has_organization: true }),
      );

      expect(preview.hasOrganization).toBe(true);
      expect(preview.organizerKind).toBeUndefined();
      expect(preview.organizerName).toBeUndefined();
      expect(service.getEventFromHit(eventHit({}))?.organizerName).toBeUndefined();
    });

    it("ignores an unknown organizer kind", () => {
      const preview = service.getEventPreviewFromHit(
        eventHit({ organizer_kind: "sponsor", organizer_display_name: "X" }),
      );
      expect(preview.organizerKind).toBeUndefined();
      expect(preview.organizerName).toBeUndefined();
    });

    it("maps Typesense event hits to lightweight previews with resolved media and geo fields", () => {
      const preview = service.getEventPreviewFromHit({
        document: {
          id: "event-123",
          slug: "swissjam26",
          name: "Swiss Jam 2026",
          description: "The annual Zurich jam.",
          venue_string: "Sportzentrum Josef",
          locality_string: "Zurich, Switzerland",
          banner_src: "assets/swissjam/banner.jpg",
          banner_fit: "contain",
          banner_accent_color: "#f8f8f8",
          logo_src: "assets/swissjam/logo.png",
          logo_fit: "cover",
          sponsor: {
            name: "Sponsor",
            logo_src: "assets/sponsors/sponsor.png",
            logo_fit: "contain",
            logo_background_color: "#ffffff",
          },
          is_sponsored: true,
          has_organization: true,
          has_venue_spot: true,
          venue_spot_count: "2",
          start_seconds: "1781431200",
          end_seconds: 1781517600,
          promo_starts_at_seconds: "1781000000",
          location_raw: { lat: "47.37", lng: "8.55" },
          bounds_center: [47.3769, 8.5417],
          bounds_radius_m: "2500",
          promo_region_center: { lat: "47.38", lng: "8.54" },
          promo_region_radius_m: "1200",
          external_source: {
            provider: "instagram",
            url: "https://instagram.example/source",
          },
          url: "https://example.test/swissjam",
          event_links: [
            {
              label: "Registration",
              url: "https://example.test/register",
              kind: "website",
              primary: true,
              provider: "Organizer",
            },
          ],
          ticket_options: [
            {
              id: "adult",
              label: "Adult ticket",
              url: "https://example.test/tickets",
              price: { amount: 75, currency: "CHF" },
              original_price: { amount: 100, currency: "CHF" },
              availability: "available",
            },
          ],
          is_free: true,
          spot_ids: ["spot-a"],
          community_keys: ["ch/zurich"],
          series_ids: ["swissjam"],
          rsvp_counts: {
            going: "7",
            interested: 3,
            notgoing: 1,
            total: "11",
          },
        },
      });

      expect(preview).toMatchObject({
        id: "event-123",
        slug: "swissjam26",
        name: "Swiss Jam 2026",
        description: "The annual Zurich jam.",
        venueString: "Sportzentrum Josef",
        localityString: "Zurich, Switzerland",
        bannerSrc: "assets/swissjam/banner.jpg",
        bannerFit: "contain",
        bannerAccentColor: "#f8f8f8",
        logoSrc: "assets/swissjam/logo.png",
        logoFit: "cover",
        sponsorName: "Sponsor",
        sponsorLogoSrc: "assets/sponsors/sponsor.png",
        sponsorLogoFit: "contain",
        sponsorLogoBackgroundColor: "#ffffff",
        isSponsored: true,
        hasOrganization: true,
        hasVenueSpot: true,
        venueSpotCount: 2,
        startSeconds: 1781431200,
        endSeconds: 1781517600,
        promoStartsAtSeconds: 1781000000,
        location: [47.37, 8.55],
        boundsCenter: [47.3769, 8.5417],
        boundsRadiusM: 2500,
        promoRegionCenter: [47.38, 8.54],
        promoRegionRadiusM: 1200,
        externalProvider: "instagram",
        externalSourceUrl: "https://instagram.example/source",
        url: "https://example.test/swissjam",
        eventLinks: [
          {
            label: "Registration",
            url: "https://example.test/register",
            kind: "website",
            primary: true,
            provider: "Organizer",
          },
        ],
        ticketOptions: [
          {
            id: "adult",
            label: "Adult ticket",
            url: "https://example.test/tickets",
            price: { amount: 75, currency: "CHF" },
            original_price: { amount: 100, currency: "CHF" },
            availability: "available",
          },
        ],
        isFree: true,
        spotIds: ["spot-a"],
        communityKeys: ["ch/zurich"],
        seriesIds: ["swissjam"],
        rsvpCounts: {
          going: 7,
          interested: 3,
          notgoing: 1,
          total: 11,
        },
      });
    });

    it("builds an Event model from search hits for map-island ranking", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-05-21T12:00:00.000Z"));

      const event = service.getEventFromHit({
        document: {
          id: "event-123",
          slug: "swissjam26",
          name: "Swiss Jam 2026",
          venue_string: "Sportzentrum Josef",
          locality_string: "Zurich, Switzerland",
          start_seconds: Math.floor(
            new Date("2026-06-14T10:00:00.000Z").getTime() / 1000,
          ),
          end_seconds: Math.floor(
            new Date("2026-06-15T10:00:00.000Z").getTime() / 1000,
          ),
          promo_region_center: [47.3769, 8.5417],
          promo_region_radius_m: 1500,
          bounds_center: [47.3769, 8.5417],
          bounds_radius_m: 3000,
        },
      });

      expect(event?.id).toBe("event-123");
      expect(event?.slug).toBe("swissjam26");
      expect(event?.status()).toBe("upcoming");
      expect(event?.promoRegion).toEqual({
        center: { lat: 47.3769, lng: 8.5417 },
        radius_m: 1500,
      });
      expect(event?.bounds.north).toBeGreaterThan(event!.bounds.south);
      expect(event?.bounds.east).toBeGreaterThan(event!.bounds.west);

      vi.useRealTimers();
    });

    it("uses the event location as the marker anchor instead of bounds center", () => {
      const event = service.getEventFromHit({
        document: {
          id: "event-123",
          name: "WPF Camp",
          venue_string: "Camp venue",
          locality_string: "Basel, Switzerland",
          banner_fit: "contain",
          banner_accent_color: "#111111",
          start_seconds: Math.floor(
            new Date("2026-06-10T10:00:00.000Z").getTime() / 1000,
          ),
          end_seconds: Math.floor(
            new Date("2026-06-14T10:00:00.000Z").getTime() / 1000,
          ),
          location_raw: { lat: 47.5596, lng: 7.5886 },
          bounds_center: [47.35, 7.9],
          bounds_radius_m: 30_000,
          promo_region_center: [47.35, 7.9],
          promo_region_radius_m: 150_000,
          "rsvp_counts.going": "2",
          "rsvp_counts.interested": "4",
          "rsvp_counts.total": "6",
        },
      });

      expect(event?.location).toEqual({ lat: 47.5596, lng: 7.5886 });
      expect(event?.bannerFit).toBe("contain");
      expect(event?.bannerAccentColor).toBe("#111111");
      expect(event?.rsvpCounts).toEqual({
        going: 2,
        interested: 4,
        notgoing: 0,
        total: 6,
      });
    });

    it("fetches map events broadly and filters visible markers locally", async () => {
      const bounds = {
        getNorthEast: () => ({ lat: () => 47.4, lng: () => 8.55 }),
        getSouthWest: () => ({ lat: () => 47.39, lng: () => 8.54 }),
      } as google.maps.LatLngBounds;

      typesenseMultiSearchMock.mockResolvedValueOnce({
        results: [
          { hits: [], found: 0 },
          {
            found: 2,
            hits: [
              {
                document: {
                  id: "visible-event",
                  name: "Visible Event",
                  venue_string: "Visible venue",
                  locality_string: "Zurich",
                  logo_src: "assets/events/visible-event.png",
                  logo_background_color: "#fefefe",
                  start_seconds: 1_800_000_000,
                  end_seconds: 1_800_086_400,
                  location: [47.395, 8.545],
                },
              },
              {
                document: {
                  id: "outside-event",
                  name: "Outside Event",
                  venue_string: "Outside venue",
                  locality_string: "Bern",
                  start_seconds: 1_800_000_000,
                  end_seconds: 1_800_086_400,
                  location: [46.948, 7.447],
                },
              },
            ],
          },
          { hits: [], found: 0 },
          { hits: [], found: 0 },
        ],
      });

      const events = await service.searchEventsInBounds(bounds);

      const searches = typesenseMultiSearchMock.mock.calls[0][0].searches;
      expect(searches[1].collection).toBe("events_v1");
      expect(searches[1].filter_by).toContain("published:!=false");
      expect(searches[1].filter_by).toContain("end_seconds:>=");
      expect(searches[1].filter_by).not.toContain("location:(");
      expect(searches[1].include_fields).toContain("banner_fit");
      expect(searches[1].include_fields).toContain("banner_accent_color");
      expect(searches[1].include_fields).toContain("logo_fit");
      expect(searches[1].include_fields.split(",")).toContain(
        "logo_background_color",
      );
      expect(searches[1].include_fields).toContain("sponsor.logo_fit");
      expect(searches[1].per_page).toBe(250);
      expect(events.map((event) => event.id)).toEqual(["visible-event"]);
      expect(events[0].effectiveBadgeLogoBackgroundColor()).toBe("#fefefe");

      expect(searches[2].collection).toBe("events_v1");
      expect(searches[2].filter_by).toContain("promo_radius_m:>0");
      expect(searches[2].filter_by).toContain("promo_bounds_north:>=47.39");
      expect(searches[2].filter_by).toContain("promo_bounds_south:<=47.4");
    });

    it("omits viewport geo filters when bounds cover the world", async () => {
      const bounds = {
        getNorthEast: () => ({ lat: () => 85, lng: () => 180 }),
        getSouthWest: () => ({ lat: () => -85, lng: () => -180 }),
      } as google.maps.LatLngBounds;

      await service.searchMapObjectsInBounds(bounds);

      const searches = typesenseMultiSearchMock.mock.calls[0][0].searches;
      expect(searches[0].filter_by).toBeUndefined();
      expect(searches[1].filter_by).toContain("published:!=false");
      expect(searches[1].filter_by).toContain("end_seconds:>=");
      expect(searches[1].filter_by).not.toContain("location:(");
      expect(searches[2].filter_by).toContain("promo_radius_m:>0");
      expect(searches[2].filter_by).not.toContain("promo_bounds_");
      expect(searches[3].filter_by).toContain("scope:=[locality]");
      expect(searches[3].filter_by).not.toContain("visibility_bounds_");
    });

    it("treats equal east and west longitudes as a full-world viewport", async () => {
      const bounds = {
        getNorthEast: () => ({ lat: () => 70, lng: () => 0 }),
        getSouthWest: () => ({ lat: () => -70, lng: () => 0 }),
      } as google.maps.LatLngBounds;

      await service.searchMapObjectsInBounds(bounds);

      const searches = typesenseMultiSearchMock.mock.calls[0][0].searches;
      expect(searches[0].filter_by).toBeUndefined();
      expect(searches[2].filter_by).not.toContain("promo_bounds_");
      expect(searches[3].filter_by).not.toContain("visibility_bounds_");
    });

    it("splits very wide spot viewports instead of sending one huge geo polygon", async () => {
      const bounds = {
        getNorthEast: () => ({ lat: () => 70, lng: () => 150 }),
        getSouthWest: () => ({ lat: () => -70, lng: () => -130 }),
      } as google.maps.LatLngBounds;

      await service.searchMapObjectsInBounds(bounds);

      const spotFilter = typesenseMultiSearchMock.mock.calls[0][0].searches[0]
        .filter_by;
      expect(spotFilter).toContain(" || ");
      expect(spotFilter.match(/location:\(/g)?.length).toBe(2);
      expect(spotFilter).toContain("70, 0, -70, 0, -70, -130, 70, -130");
      expect(spotFilter).toContain("70, 150, -70, 150, -70, 0, 70, 0");
    });

    it("splits very wide antimeridian spot viewports before multi-searching", async () => {
      const bounds = {
        getNorthEast: () => ({
          lat: () => 87.22105657762411,
          lng: () => -159.51298475337524,
        }),
        getSouthWest: () => ({
          lat: () => -79.80482445119773,
          lng: () => -138.77080436765948,
        }),
      } as google.maps.LatLngBounds;

      await service.searchMapObjectsInBounds(bounds);

      const spotFilter = typesenseMultiSearchMock.mock.calls[0][0].searches[0]
        .filter_by;
      expect(spotFilter.match(/location:\(/g)?.length).toBe(3);
      expect(spotFilter).toContain(
        "87.221, 20.615, -79.805, 20.615, -79.805, -138.771, 87.221, -138.771",
      );
      expect(spotFilter).toContain(
        "87.221, 180, -79.805, 180, -79.805, 20.615, 87.221, 20.615",
      );
      expect(spotFilter).toContain(
        "87.221, -159.513, -79.805, -159.513, -79.805, -180, 87.221, -180",
      );
      expect(spotFilter).not.toContain(
        "87.221, 180, -79.805, 180, -79.805, -138.771, 87.221, -138.771",
      );
    });

    it("groups locality communities by viewport tile and fetches countries only when requested", async () => {
      const bounds = {
        getNorthEast: () => ({ lat: () => 47.4, lng: () => 8.55 }),
        getSouthWest: () => ({ lat: () => 47.39, lng: () => 8.54 }),
      } as google.maps.LatLngBounds;

      typesenseMultiSearchMock.mockResolvedValueOnce({
        results: [
          { hits: [], found: 0 },
          { hits: [], found: 0 },
          { hits: [], found: 0 },
          {
            found: 2,
            grouped_hits: [
              {
                group_key: [134, 91],
                hits: [
                  {
                    document: {
                      communityKey: "locality:ch:zh:zurich",
                      displayName: "Zurich",
                      scope: "locality",
                      counts: { totalSpots: 42 },
                      border: { box: { north: 47.44, south: 47.32, east: 8.63, west: 8.45 } },
                    },
                  },
                ],
              },
            ],
          },
          {
            found: 1,
            hits: [
              {
                document: {
                  communityKey: "country:ch",
                  displayName: "Switzerland",
                  scope: "country",
                  counts: { totalSpots: 120 },
                  border: { box: { north: 47.81, south: 45.82, east: 10.49, west: 5.96 } },
                },
              },
            ],
          },
        ],
      });

      const result = await service.searchMapObjectsInBounds(bounds, {
        includeCountryCommunities: true,
        viewportZoom: 8.7,
      });

      const searches = typesenseMultiSearchMock.mock.calls[0][0].searches;
      expect(searches[3]).toMatchObject({
        collection: "communities_v1",
        group_by: "tile_coordinates.z8.x,tile_coordinates.z8.y",
        group_limit: 2,
      });
      expect(searches[3].filter_by).toContain("scope:=[locality]");
      expect(searches[4].filter_by).toContain("scope:=[country]");
      // Every country of a view: Europe alone has more than 40.
      expect(searches[4].per_page).toBe(250);
      expect(searches[4].group_by).toBeUndefined();
      expect(result.counts.communities).toBe(3);
      expect(
        result.communities.map((community) => community.communityKey),
      ).toEqual(["locality:ch:zh:zurich", "country:ch"]);
      // The areas under the pins need the box, and the map page opens with it.
      for (const search of searches.slice(3, 5)) {
        expect(search.include_fields.split(",")).toEqual(
          expect.arrayContaining(["border.box", "border.query"]),
        );
      }
      expect(result.communities.map(({ borderBox }) => borderBox)).toEqual([
        { north: 47.44, south: 47.32, east: 8.63, west: 8.45 },
        { north: 47.81, south: 45.82, east: 10.49, west: 5.96 },
      ]);
    });
  });

  describe("event discovery", () => {
    const validDocument = {
      id: "zurich-jam",
      slug: "zurich-jam",
      name: "Zurich Jam",
      locality_string: "Zurich, Switzerland",
      start_seconds: 1_800_000_000,
      end_seconds: 1_800_007_200,
      time_zone: "Europe/Zurich",
      lifecycle_status: "planned",
      published: true,
      event_categories: ["jam"],
      series_ids: ["parkour-earth"],
      community_keys: ["country:ch", "region:zh"],
      rsvp_counts: {
        going: 8,
        interested: 5,
        notgoing: 1,
        total: 14,
      },
    };

    it("resolves shared hierarchical area keys without text-search guessing", async () => {
      typesenseSearchMock.mockResolvedValueOnce({
        hits: [
          {
            document: {
              communityKey: "locality:ch:zh:zurich",
              displayName: "Zurich",
              scope: "locality",
              counts: { totalSpots: 42 },
            },
          },
        ],
      });

      const result = await service.getCommunityPreviewsByKeys([
        "locality:ch:zh:zurich",
      ]);

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "*",
          query_by: "displayName",
          filter_by:
            "published:!=false && (communityKey:=[`locality:ch:zh:zurich`] || merged_community_keys:=[`locality:ch:zh:zurich`])",
          per_page: 1,
          page: 1,
        }),
        {},
      );
      expect(result[0]).toMatchObject({
        communityKey: "locality:ch:zh:zurich",
        displayName: "Zurich",
      });
    });

    it("constructs combined Typesense filters, pagination, facets, and sorting", async () => {
      const abortController = new AbortController();
      typesenseSearchMock.mockResolvedValueOnce({
        hits: [{ document: validDocument }],
        found: 1,
        page: 2,
        facet_counts: [
          {
            field_name: "event_categories",
            counts: [{ value: "jam", count: 1 }],
          },
          {
            field_name: "series_ids",
            counts: [{ value: "parkour-earth", count: 1 }],
          },
          {
            field_name: "community_keys",
            counts: [{ value: "country:ch", count: 1 }],
          },
        ],
      });

      const result = await service.searchEventDiscovery({
        query: "  Zurich Jam  ",
        startsBeforeSeconds: 1_900_000_000.9,
        endsAfterSeconds: 1_700_000_000.9,
        areaKeys: ["country:ch", "region:zh", "country:ch"],
        categories: ["jam", "competition"],
        seriesIds: ["parkour-earth"],
        sort: "past",
        page: 2,
        perPage: 40,
        abortSignal: abortController.signal,
      });

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "Zurich Jam",
          filter_by:
            "published:=true && start_seconds:<=1900000000 && " +
            "end_seconds:>=1700000000 && " +
            "community_keys:=[`country:ch`,`region:zh`] && " +
            "event_categories:=[`jam`,`competition`] && " +
            "series_ids:=[`parkour-earth`]",
          sort_by: "start_seconds:desc",
          facet_by:
            "event_categories,series_ids,community_keys,listing_tier," +
            "region_keys,country_code",
          page: 2,
          per_page: 40,
        }),
        { abortSignal: abortController.signal },
      );
      expect(result.items[0]).toMatchObject({
        id: "zurich-jam",
        timeZone: "Europe/Zurich",
        lifecycleStatus: "planned",
        rsvpCounts: { going: 8, interested: 5, notgoing: 1, total: 14 },
      });
      expect(result.facets).toEqual({
        categories: [{ value: "jam", count: 1 }],
        series: [{ value: "parkour-earth", count: 1 }],
        communities: [{ value: "country:ch", count: 1 }],
        listingTiers: [],
        regions: [],
        countries: [{ value: "CH", count: 1 }],
      });
    });

    it("filters countries through the country key or the explicit country code", async () => {
      typesenseSearchMock.mockResolvedValueOnce({
        hits: [],
        found: 0,
        page: 1,
        facet_counts: [
          { field_name: "community_keys", counts: [{ value: "country:ch", count: 3 }] },
          { field_name: "country_code", counts: [{ value: "CH", count: 1 }, { value: "DE", count: 2 }] },
        ],
      });

      const result = await service.searchEventDiscovery({
        countryCodes: ["ch", "xx", "CH"],
      });

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          filter_by:
            "published:=true && (community_keys:=[`country:ch`] || country_code:=[`CH`])",
        }),
        expect.anything(),
      );
      expect(result.facets.countries).toEqual([
        { value: "CH", count: 3 },
        { value: "DE", count: 2 },
      ]);
    });

    it("falls back safely when the deployed schema cannot filter discovery tiers", async () => {
      typesenseSearchMock
        .mockRejectedValueOnce(
          new Error("Could not find a filter field named `listing_tier` in the schema."),
        )
        .mockResolvedValueOnce({
          hits: [{ document: validDocument }],
          found: 1,
          page: 1,
        });

      const result = await service.searchEventDiscovery({
        listingTiers: ["formal"],
      });

      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      expect(typesenseSearchMock.mock.calls[1][0]).toMatchObject({
        filter_by: "published:=true",
        facet_by: "event_categories,series_ids,community_keys",
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].listingTier).toBe("formal");
    });

    it("does not mislabel legacy search results as Community activities", async () => {
      typesenseSearchMock
        .mockRejectedValueOnce(
          new Error("Could not find a filter field named `listing_tier` in the schema."),
        )
        .mockResolvedValueOnce({
          hits: [{ document: validDocument }],
          found: 1,
          page: 1,
        });

      const result = await service.searchEventDiscovery({
        listingTiers: ["community"],
      });

      expect(result.items).toEqual([]);
      expect(result.found).toBe(0);
    });

    it("uses wildcard search and excludes invalid time-zone projections", async () => {
      typesenseSearchMock.mockResolvedValueOnce({
        hits: [
          { document: validDocument },
          {
            document: {
              ...validDocument,
              id: "missing-zone",
              time_zone: undefined,
            },
          },
        ],
        found: 2,
      });

      const result = await service.searchEventDiscovery({
        endsBeforeSeconds: 1_900_000_000,
      });

      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          q: "*",
          filter_by:
            "published:=true && end_seconds:<1900000000",
          sort_by: "start_seconds:asc",
          page: 1,
          per_page: 24,
        }),
        {},
      );
      expect(result.items.map((item) => item.id)).toEqual(["zurich-jam"]);
      expect(result.invalidItems).toEqual([
        expect.objectContaining({
          id: "missing-zone",
          timeZone: undefined,
        }),
      ]);
      expect(result.invalidItemCount).toBe(1);
    });

    it("escapes backticks and backslashes in array filters", async () => {
      await service.searchEventDiscovery({
        areaKeys: ["locality:`zurich\\west"],
      });

      const parameters = typesenseSearchMock.mock.calls[0]?.[0];
      expect(parameters.filter_by).toContain(
        "community_keys:=[`locality:\\`zurich\\\\west`]",
      );
    });

    it("passes cancellation through and preserves abort failures", async () => {
      const controller = new AbortController();
      const abortError = new DOMException("Aborted", "AbortError");
      typesenseSearchMock.mockRejectedValueOnce(abortError);
      controller.abort();

      await expect(
        service.searchEventDiscovery({ abortSignal: controller.signal }),
      ).rejects.toBe(abortError);
      expect(typesenseSearchMock).toHaveBeenCalledWith(
        expect.any(Object),
        { abortSignal: controller.signal },
      );
    });

    it("loads every calendar page in batches of 250", async () => {
      typesenseSearchMock
        .mockResolvedValueOnce({
          hits: [{ document: validDocument }],
          found: 251,
          page: 1,
        })
        .mockResolvedValueOnce({
          hits: [
            {
              document: {
                ...validDocument,
                id: "second-page",
                name: "Second page",
              },
            },
          ],
          found: 251,
          page: 2,
        });

      const result = await service.searchAllEventDiscovery({
        sort: "calendar",
      });

      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      expect(typesenseSearchMock.mock.calls[0]?.[0]).toMatchObject({
        page: 1,
        per_page: 250,
      });
      expect(typesenseSearchMock.mock.calls[1]?.[0]).toMatchObject({
        page: 2,
        per_page: 250,
      });
      expect(result.items.map((item) => item.id)).toEqual([
        "zurich-jam",
        "second-page",
      ]);
    });

    it("audits every published event independently of discovery filters", async () => {
      typesenseSearchMock
        .mockResolvedValueOnce({
          hits: [
            {
              document: {
                ...validDocument,
                id: "first-missing-zone",
                time_zone: undefined,
              },
            },
          ],
          found: 251,
          page: 1,
        })
        .mockResolvedValueOnce({
          hits: [
            {
              document: {
                ...validDocument,
                id: "second-missing-zone",
                time_zone: undefined,
              },
            },
          ],
          found: 251,
          page: 2,
        });
      const controller = new AbortController();

      const result = await service.searchInvalidEventDiscovery({
        abortSignal: controller.signal,
      });

      expect(typesenseSearchMock).toHaveBeenCalledTimes(2);
      expect(typesenseSearchMock.mock.calls[0]?.[0]).toMatchObject({
        q: "*",
        filter_by: "published:=true",
        page: 1,
        per_page: 250,
      });
      expect(typesenseSearchMock.mock.calls[1]?.[0]).toMatchObject({
        q: "*",
        filter_by: "published:=true",
        page: 2,
        per_page: 250,
      });
      expect(typesenseSearchMock.mock.calls[0]?.[1]).toEqual({
        abortSignal: controller.signal,
      });
      expect(result.map((event) => event.id)).toEqual([
        "first-missing-zone",
        "second-missing-zone",
      ]);
    });
  });
});
