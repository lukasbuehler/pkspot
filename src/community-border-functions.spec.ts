import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeRing } from "./db/utils/community-border";

vi.mock("firebase-functions/params", () => ({ defineSecret: () => ({}) }));

const query = "town=2657896,47.4,8.5";
const answer = {
  outline: {
    box: { north: 47.43, south: 47.32, east: 8.62, west: 8.44 },
    paths: [[47.43, 8.5, 47.32, 8.44, 47.35, 8.62, 47.43, 8.5]],
    sources: ["osm"],
  },
};

describe("loadCommunityBorder", () => {
  let load: typeof import("../functions/src/communityBorder")["loadCommunityBorder"];
  const fetchMock = vi.fn();

  beforeEach(async () => {
    // The pause after a failure is kept in the module.
    vi.resetModules();
    fetchMock.mockReset().mockImplementation(async () => Response.json(answer));
    vi.stubGlobal("fetch", fetchMock);
    ({ loadCommunityBorder: load } = await import("../functions/src/communityBorder"));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("stores the coarse border, as our own server", async () => {
    const border = await load(query, undefined, { serverKey: "key" });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://geo.pkspot.app/v1/outline?${query}&detail=low`);
    expect(init.headers).toEqual({ authorization: "Bearer key" });
    expect(border).toMatchObject({ box: answer.outline.box, sources: ["osm"], query });
    expect(border?.rings.map((ring) => decodeRing(ring)[1])).toEqual([
      { lat: 47.32, lng: 8.44 },
    ]);
  });

  it("asks again only when the towns have changed", async () => {
    const border = await load(query, undefined);
    expect(await load(query, border)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await load("town=1,47.4,8.5", border)).toMatchObject({ query: "town=1,47.4,8.5" });
  });

  it("removes the border of a community that has none", async () => {
    expect(await load(null, undefined)).toBeNull();
    fetchMock.mockImplementation(async () => Response.json({ outline: null }));
    expect(await load(query, undefined)).toBeNull();
  });

  it("removes the border of other towns when the new one cannot be loaded, and tries again later", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const border = (await load(query, undefined))!;
    fetchMock.mockImplementation(async () => new Response("", { status: 503 }));
    expect(await load("town=1,47.4,8.5", border)).toBeNull();
    // The pause after the failure.
    expect(await load("town=2,47.4,8.5", border)).toBeNull();
    expect(await load(query, border)).toBeUndefined();
  });

  it("leaves the page alone after a failure, and does not try every page of a rebuild", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockImplementation(async () => new Response("", { status: 503 }));
    expect(await load(query, undefined)).toBeUndefined();
    expect(await load("town=1,47.4,8.5", undefined)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
