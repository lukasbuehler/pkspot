import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CommunityOutlineService,
  communityViewBounds,
  type CommunityOutline,
} from "./community-outline.service";
import { ConsentService } from "./consent.service";

vi.mock("../../environments/environment.default", () => ({
  environment: { geo: { url: "https://geo.test" } },
}));

const towns = [
  { geonames_id: 2618425, near: [55.7, 12.6] as [number, number] },
  { geonames_id: 2621710, near: [55.7, 12.5] as [number, number] },
];

describe("CommunityOutlineService", () => {
  const request = vi.fn();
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
      providers: [{ provide: ConsentService, useValue: { hasConsent } }],
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    request.mockReset();
    vi.restoreAllMocks();
  });

  it("asks for all towns of a community at once, in the same order every time", () => {
    const service = TestBed.inject(CommunityOutlineService);
    const query = "town=2618425,55.7,12.6&town=2621710,55.7,12.5";
    expect(service.query(towns)).toBe(query);
    expect(service.query([...towns].reverse())).toBe(query);
    expect(service.query([])).toBeNull();
    expect(service.query(undefined)).toBeNull();
  });

  it("has nothing to load until the visitor agrees", () => {
    hasConsent.set(false);
    const service = TestBed.inject(CommunityOutlineService);
    expect(service.query(towns)).toBeNull();
    hasConsent.set(true);
    expect(service.query(towns)).not.toBeNull();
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
  const view = (bounds: google.maps.LatLngBoundsLiteral | null) =>
    communityViewBounds(
      center,
      10_000,
      bounds && { bounds, paths: [], sources: ["osm"] },
    );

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

  it("shows the circle without a border, or when the border is somewhere else", () => {
    expect(view(null).north).toBeCloseTo(0.09, 2);
    expect(view({ north: 5, south: 4, east: 5, west: 4 }).north).toBeCloseTo(0.09, 2);
  });
});
