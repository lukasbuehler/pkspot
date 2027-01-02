import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommunityOutlineService,
  communityViewBounds,
} from "./community-outline.service";
import { ConsentService } from "./consent.service";
import { SearchService } from "./search.service";
import type { CommunityBorderSchema } from "../../db/schemas/CommunityPageSchema";
import { encodeRing } from "../../db/utils/community-border";

vi.mock("../../environments/environment.default", () => ({
  environment: { geo: { url: "https://geo.test" } },
}));

const towns = [
  { geonames_id: 2618425, near: [55.7, 12.6] as [number, number] },
  { geonames_id: 2621710, near: [55.7, 12.5] as [number, number] },
];

describe("CommunityOutlineService", () => {
  const request = vi.fn();
  const getCommunityBorders = vi.fn();
  const hasConsent = signal(true);
  const answer = (outline: unknown, ok = true) => ({
    ok,
    status: ok ? 200 : 503,
    json: async () => ({ outline }),
  });

  beforeEach(() => {
    vi.stubGlobal("fetch", request);
    hasConsent.set(true);
    TestBed.configureTestingModule({
      providers: [
        { provide: ConsentService, useValue: { hasConsent } },
        { provide: SearchService, useValue: { getCommunityBorders } },
      ],
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    request.mockReset();
    getCommunityBorders.mockReset();
    vi.restoreAllMocks();
  });

  it("asks for all towns of a community at once, in the same order every time", () => {
    const service = TestBed.inject(CommunityOutlineService);
    const query = "town=2618425,55.7,12.6&town=2621710,55.7,12.5";
    const scope = "locality";
    expect(service.query({ scope, towns })).toBe(query);
    expect(service.query({ scope, towns: [...towns].reverse() })).toBe(query);
    expect(service.query({ scope, towns: [] })).toBeNull();
    expect(service.query({ scope })).toBeNull();
    expect(service.query({ scope: "country", countryCode: "ch" })).toBe("country=CH");
    // A preview has no towns yet. The page then asks for the same, or for newer towns.
    expect(service.query({ scope, borderQuery: query })).toBe(query);
    expect(service.query({ scope, towns, borderQuery: "town=1,1,3" })).toBe(query);
  });

  const border: CommunityBorderSchema = {
    box: { north: 2, south: 1, east: 4, west: 3 },
    rings: [encodeRing([1, 3, 2, 3, 2, 4])],
    sources: ["osm"],
    query: "town=1,1,3",
  };
  const coarse = {
    bounds: border.box,
    paths: [[{ lat: 1, lng: 3 }, { lat: 2, lng: 3 }, { lat: 2, lng: 4 }]],
    sources: ["osm"],
  };

  it("loads the coarse border of every community once", async () => {
    getCommunityBorders.mockResolvedValue(new Map([["zurich", border]]));
    const service = TestBed.inject(CommunityOutlineService);
    expect(service.coarse("zurich")).toBeUndefined();
    await service.loadCoarse(["zurich", "sydney"]);
    expect(service.coarse("zurich")).toEqual(coarse);
    expect(service.coarse("sydney")).toBeNull();
    await service.loadCoarse(["sydney", "zurich"]);
    expect(getCommunityBorders).toHaveBeenCalledTimes(1);
    await service.loadCoarse(["zurich", "bern"]);
    expect(getCommunityBorders).toHaveBeenLastCalledWith(["bern"]);
  });

  it("asks again for the coarse borders after a failure and keeps the circles until then", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    getCommunityBorders.mockRejectedValueOnce(new TypeError("offline"));
    const service = TestBed.inject(CommunityOutlineService);
    await service.loadCoarse(["zurich"]);
    expect(service.coarse("zurich")).toBeNull();
    getCommunityBorders.mockResolvedValueOnce(new Map([["zurich", border]]));
    await service.loadCoarse(["zurich"]);
    expect(service.coarse("zurich")).toEqual(coarse);
  });

  it("gives the same object for the same stored border, so the map does not draw it again", () => {
    const service = TestBed.inject(CommunityOutlineService);
    expect(service.decode(border)).toEqual(coarse);
    expect(service.decode(border)).toBe(service.decode(border));
  });

  it("has nothing to load until the visitor agrees", async () => {
    hasConsent.set(false);
    const service = TestBed.inject(CommunityOutlineService);
    expect(service.query({ scope: "locality", towns })).toBeNull();
    await service.loadCoarse(["zurich"]);
    expect(getCommunityBorders).not.toHaveBeenCalled();
    hasConsent.set(true);
    expect(service.query({ scope: "locality", towns })).not.toBeNull();
  });

  it("turns the answer into rings for the map and asks only once", async () => {
    const box = { north: 2, south: 1, east: 4, west: 3 };
    request.mockResolvedValue(
      answer({ box, paths: [[1, 3, 2, 3, 2, 4]], sources: ["osm"] }),
    );
    const service = TestBed.inject(CommunityOutlineService);
    const expected = {
      bounds: box,
      paths: [[{ lat: 1, lng: 3 }, { lat: 2, lng: 3 }, { lat: 2, lng: 4 }]],
      sources: ["osm"],
    };
    expect(await service.load("town=1,1,3")).toEqual(expected);
    expect(await service.load("town=1,1,3")).toEqual(expected);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("https://geo.test/v1/outline?town=1,1,3");
  });

  it("keeps the circle when a town has no border or the answer fails, and tries a failure again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const service = TestBed.inject(CommunityOutlineService);
    request.mockResolvedValue(answer(null));
    expect(await service.load("town=1,1,3")).toBeNull();
    request.mockResolvedValue(answer(null, false));
    expect(await service.load("town=2,1,3")).toBeNull();
    request.mockRejectedValue(new TypeError("offline"));
    expect(await service.load("town=2,1,3")).toBeNull();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("aborts the fetch when its only caller cancels, but keeps shared lookups alive for others", async () => {
    const signals: AbortSignal[] = [];
    let resolveSecond!: (value: unknown) => void;
    request
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            signals.push(init!.signal!);
            init!.signal!.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise((resolve) => {
            signals.push(init!.signal!);
            resolveSecond = resolve;
          }),
      );

    const service = TestBed.inject(CommunityOutlineService);

    const sole = new AbortController();
    const soleLoad = service.load("town=10,1,2", sole.signal);
    sole.abort();
    expect(await soleLoad).toBeNull();
    expect(signals[0].aborted).toBe(true);

    const first = new AbortController();
    const second = new AbortController();
    const firstLoad = service.load("town=20,1,2", first.signal);
    const secondLoad = service.load("town=20,1,2", second.signal);
    expect(request).toHaveBeenCalledTimes(2);
    first.abort();
    expect(await firstLoad).toBeNull();
    expect(signals[1].aborted).toBe(false);

    const box = { north: 2, south: 1, east: 4, west: 3 };
    resolveSecond(answer({ box, paths: [[1, 3, 2, 3, 2, 4]], sources: ["osm"] }));
    expect(await secondLoad).toEqual({
      bounds: box,
      paths: [[{ lat: 1, lng: 3 }, { lat: 2, lng: 3 }, { lat: 2, lng: 4 }]],
      sources: ["osm"],
    });
  });
});

describe("communityViewBounds", () => {
  const center = { lat: 0, lng: 0 };
  /** A circle of 10 km reaches about 0.09 degrees in every direction. */
  const view = (box: google.maps.LatLngBoundsLiteral | null, scope = "locality") =>
    communityViewBounds({ scope, center, radiusM: 10_000 }, box);

  it("shows the whole border when it is not much larger than the area with Spots", () => {
    const border = { north: 0.2, south: -0.05, east: 0.1, west: -0.2 };
    expect(view(border)).toEqual(border);
  });

  it("shows only the part around the Spots of a border that reaches far beyond them", () => {
    const { north, south, east, west } = view({ north: 5, south: -0.05, east: 0.1, west: -5 });
    expect([south, east]).toEqual([-0.05, 0.1]);
    expect(north).toBeCloseTo(0.27, 2);
    expect(west).toBeCloseTo(-0.27, 2);
  });

  it("shows a whole country, also where its Spots are all in one corner", () => {
    const border = { north: 5, south: -0.05, east: 0.1, west: -5 };
    expect(view(border, "country")).toEqual(border);
  });

  it("shows the circle without a border, or when the border is somewhere else", () => {
    expect(view(null).north).toBeCloseTo(0.09, 2);
    expect(view({ north: 5, south: 4, east: 5, west: 4 }).north).toBeCloseTo(0.09, 2);
  });
});
