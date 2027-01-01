import { PbfWriter } from "pbf";
import { describe, expect, it, vi } from "vitest";
import { outline } from "../src/outline";
import { contains, distance, reverse, type TileSource } from "../src/reverse";
import worker, { type Environment } from "../src/worker";

type Box = [number, number, number, number];
interface Fixture { name: string | null; rank: number; boxes: Box[]; id?: number; from?: string }
const EXTENT = 4096;

/** Minimal vector tile with one layer of rectangles, coordinates in tile units. A box with x0 > x1 is a hole. */
function tile(towns: Fixture[]): ArrayBuffer {
  const keys = ["n", "k", "c", "id", "s"];
  const values: (string | number)[] = [];
  const zig = (n: number) => (n << 1) ^ (n >> 31);
  const pbf = new PbfWriter();
  pbf.writeMessage(3, (_: unknown, layer: PbfWriter) => {
    layer.writeVarintField(15, 2);
    layer.writeStringField(1, "towns");
    for (const t of towns) {
      const tags: number[] = [];
      for (const [k, v] of [...(t.name ? [[0, t.name]] : []), [1, t.rank], [2, "XX"], ...(t.id ? [[3, t.id]] : []), [4, t.from ?? "osm"]] as [number, string | number][]) tags.push(k, values.push(v) - 1);
      const geometry: number[] = [];
      let x = 0, y = 0;
      const to = (nx: number, ny: number) => { geometry.push(zig(nx - x), zig(ny - y)); x = nx; y = ny; };
      for (const [x0, y0, x1, y1] of t.boxes) {
        geometry.push(9); to(x0, y0);
        geometry.push((3 << 3) | 2); to(x1, y0); to(x1, y1); to(x0, y1);
        geometry.push(15);
      }
      layer.writeMessage(2, (_f: unknown, f: PbfWriter) => { f.writePackedVarint(2, tags); f.writeVarintField(3, 3); f.writePackedVarint(4, geometry); }, null);
    }
    for (const k of keys) layer.writeStringField(3, k);
    for (const v of values) layer.writeMessage(4, (_v: unknown, m: PbfWriter) => { if (typeof v === "string") m.writeStringField(1, v); else m.writeVarintField(4, v); }, null);
    layer.writeVarintField(5, EXTENT);
  }, null);
  const out = pbf.finish();
  return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
}
const ZOOM = 10;
/** Position of a point given in tile units inside tile 512/512, right below the equator. */
const at = (px: number, py: number) => {
  const n = 2 ** ZOOM;
  return { lng: ((512 + px / EXTENT) / n) * 360 - 180, lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (512 + py / EXTENT)) / n))) * 180) / Math.PI };
};
const source = (tiles: Record<string, Fixture[]>): TileSource & { reads: string[] } => {
  const reads: string[] = [];
  return { zoom: ZOOM, reads, tile: async (x, y) => { reads.push(`${x}/${y}`); const t = tiles[`${x}/${y}`]; return t ? tile(t) : null; } };
};
const ask = (s: TileSource, px: number, py: number) => { const p = at(px, py); return reverse(s, p.lat, p.lng); };

describe("reverse", () => {
  it("returns the town around the point and reads one tile", async () => {
    const s = source({ "512/512": [{ name: "West", rank: 1, id: 7, boxes: [[0, 0, 2000, 4096]] }, { name: "East", rank: 1, boxes: [[2000, 0, 4096, 4096]] }] });
    expect(await ask(s, 1990, 2000)).toMatchObject({ how: "inside", town: { name: "West", geonamesId: 7, countryCode: "XX" } });
    expect(await ask(s, 2010, 2000)).toMatchObject({ how: "inside", town: { name: "East", geonamesId: null } });
    expect(s.reads).toEqual(["512/512", "512/512"]);
  });
  it("prefers the lowest rank, so a whole city beats its districts", async () => {
    const s = source({ "512/512": [{ name: "District", rank: 1, boxes: [[0, 0, 2000, 2000]] }, { name: "City", rank: 0, boxes: [[0, 0, 4096, 4096]] }] });
    expect((await ask(s, 1000, 1000))?.town.name).toBe("City");
  });
  it("leaves the name empty where GeoNames has none", async () => {
    const s = source({ "512/512": [{ name: null, rank: 1, boxes: [[0, 0, 4096, 4096]] }] });
    expect(await ask(s, 1000, 1000)).toEqual({ how: "inside", town: { geonamesId: null, name: null, nameEn: null, region: { name: null, code: null }, countryCode: "XX" } });
  });
  it("prefers any named border around the point to one without a name, but never a neighbour", async () => {
    const village: Fixture = { name: null, rank: 1, boxes: [[0, 0, 1000, 1000]] };
    const neighbour: Fixture = { name: "Next", rank: 1, boxes: [[1000, 0, 2000, 1000]] };
    const around = (rank: number): Fixture => ({ name: "Around", rank, boxes: [[0, 0, 4096, 4096]] });
    expect(await ask(source({ "512/512": [village, neighbour, around(2)] }), 990, 500)).toMatchObject({ how: "inside", town: { name: "Around" } });
    expect(await ask(source({ "512/512": [village, neighbour, around(10)] }), 990, 500)).toMatchObject({ how: "area", town: { name: "Around" } });
    expect(await ask(source({ "512/512": [village, neighbour] }), 990, 500)).toMatchObject({ how: "inside", town: { name: null } });
    expect(await ask(source({ "512/512": [village] }), 1010, 500)).toBeNull();
  });
  it("treats a hole as outside and an enclave as its own town", async () => {
    const s = source({ "512/512": [{ name: "Ring", rank: 1, boxes: [[0, 0, 4096, 4096], [1000, 1000, 3000, 3000]] }, { name: "Enclave", rank: 1, boxes: [[1000, 1000, 3000, 3000]] }] });
    expect((await ask(s, 2000, 2000))?.town.name).toBe("Enclave");
    expect((await ask(s, 500, 500))?.town.name).toBe("Ring");
  });
  it("takes the closest town at the shore, also from the next tile", async () => {
    // One tile unit is about 9.6 m here.
    const s = source({ "512/512": [{ name: "Far", rank: 1, boxes: [[3700, 0, 3800, 4096]] }], "511/512": [{ name: "Shore", rank: 1, boxes: [[0, 0, 4050, 4096]] }] });
    expect(await ask(s, 50, 2000)).toMatchObject({ how: "near", town: { name: "Shore" } });
    expect(await ask(s, 1500, 2000)).toBeNull();
  });
  it("uses a last resort area only when no town is near", async () => {
    const area: Fixture = { name: "County", rank: 10, boxes: [[0, 0, 4096, 4096]] };
    const s = source({ "512/512": [area, { name: "Town", rank: 1, boxes: [[0, 0, 100, 4096]] }] });
    expect(await ask(s, 200, 2000)).toMatchObject({ how: "near", town: { name: "Town" } });
    expect(await ask(s, 2000, 2000)).toMatchObject({ how: "area", town: { name: "County" } });
  });
  it("measures to the edge, not to the corner", () => {
    const square = [[{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 4 }, { x: 0, y: 4 }, { x: 0, y: 0 }]];
    expect(distance(square, 6, 2)).toBe(2);
    expect(contains(square, 2, 2)).toBe(true);
    expect(contains(square, 6, 2)).toBe(false);
  });
});

describe("outline", () => {
  /** Corners of a ring in tile units, counted from tile 512/512. */
  const corners = (path: number[]) => {
    const n = 2 ** ZOOM * EXTENT;
    return path.flatMap((lat, i) => {
      if (i % 2) return [];
      const s = Math.sin((lat * Math.PI) / 180);
      return [[Math.round(((path[i + 1]! + 180) / 360) * n - 512 * EXTENT), Math.round((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 512 * EXTENT)]];
    });
  };
  const extremes = (path: number[]) => { const c = corners(path); return [Math.min(...c.map((p) => p[0]!)), Math.min(...c.map((p) => p[1]!)), Math.max(...c.map((p) => p[0]!)), Math.max(...c.map((p) => p[1]!))]; };
  const ref = (id: number, px = 100, py = 100) => ({ id, ...at(px, py) });
  const box = (id: number, ...boxes: Box[]): Fixture => ({ name: "Town", rank: 1, id, boxes });

  it("joins the pieces of a town from several tiles", async () => {
    const s = source({ "512/512": [box(7, [3000, 1000, 4096, 2000])], "513/512": [box(7, [0, 1000, 500, 2000])] });
    const o = (await outline(s, [ref(7)]))!;
    expect(o.paths).toHaveLength(1);
    expect(corners(o.paths[0]!)).toHaveLength(5);
    const [x0, y0, x1, y1] = extremes(o.paths[0]!);
    [[x0, 3000], [y0, 1000], [x1, 4596], [y1, 2000]].forEach(([got, want]) => expect(Math.abs(got! - want!)).toBeLessThanOrEqual(1));
    expect(o.box.north).toBeGreaterThan(o.box.south);
    expect(o.box.east).toBeGreaterThan(o.box.west);
  });
  it("follows a town from island to island, and leaves out far parts and specks", async () => {
    // 5 km are about 520 tile units here. The third part is close to the second one only.
    const s = source({ "512/512": [box(7, [0, 0, 1000, 1000], [1400, 0, 1600, 200], [2000, 0, 2200, 200], [3000, 0, 3300, 300], [1100, 0, 1105, 5])] });
    expect((await outline(s, [ref(7)]))!.paths.map((p) => extremes(p)[0])).toEqual([0, 1400, 2000].map((v) => expect.closeTo(v, -0.5)));
  });
  it("keeps a large hole and closes a small one", async () => {
    const s = source({ "512/512": [box(7, [0, 0, 4000, 4000], [3000, 1000, 1000, 3000], [3900, 100, 3800, 200])] });
    expect((await outline(s, [ref(7)]))!.paths).toHaveLength(2);
  });
  it("draws towns that share a community as one shape", async () => {
    const enclave = source({ "512/512": [box(7, [0, 0, 4000, 4000], [3000, 1000, 1000, 3000]), box(8, [1000, 1000, 3000, 3000])] });
    expect((await outline(enclave, [ref(7), ref(8)]))!.paths.map(corners)).toEqual([[expect.anything(), expect.anything(), expect.anything(), expect.anything(), expect.anything()]]);
    const beside = (await outline(source({ "512/512": [box(7, [0, 0, 1000, 1000]), box(8, [1000, 0, 2000, 1000])] }), [ref(7), ref(8)]))!;
    expect(beside.paths).toHaveLength(1);
    expect(corners(beside.paths[0]!)).toHaveLength(5);
  });
  it("draws several borders with the same number as one shape, like the wards of Tokyo", async () => {
    // The last ward is more than 5 km away from the first one, but they are connected.
    const s = source({ "512/512": [box(7, [0, 0, 1000, 1000]), box(7, [1000, 0, 1800, 1000]), box(7, [1800, 0, 2500, 1000])] });
    const o = (await outline(s, [ref(7)]))!;
    expect(o.paths).toHaveLength(1);
    expect(extremes(o.paths[0]!)).toEqual([0, 0, 2500, 1000].map((v) => expect.closeTo(v, -0.5)));
  });
  it("keeps the main part of every town, also when they do not touch", async () => {
    const s = source({ "512/512": [box(7, [0, 0, 1000, 1000]), box(8, [2500, 0, 2800, 300], [3700, 0, 3800, 100])] });
    expect((await outline(s, [ref(7), ref(8)]))!.paths).toHaveLength(2);
  });
  it("keeps a village next to a large city, and an enclave in a small town", async () => {
    // The village has less than 0.05 % of the city, the hole more than 1 % of the small town only.
    const s = source({ "512/512": [box(7, [0, 0, 4000, 3000]), box(8, [0, 3100, 60, 3160]), box(9, [1000, 3100, 1500, 3600], [1200, 3200, 1100, 3300])] });
    expect((await outline(s, [ref(7), ref(8), ref(9)]))!.paths).toHaveLength(4);
  });
  it("reads each tile once, and only so many for one request", async () => {
    const beside = source({ "512/512": [box(7, [0, 0, 1000, 1000]), box(8, [1000, 0, 2000, 1000])] });
    await outline(beside, [ref(7), ref(8)]);
    expect(new Set(beside.reads).size).toBe(beside.reads.length);
    const reads: string[] = [];
    const endless = tile([box(7, [0, 0, EXTENT, EXTENT])]);
    await outline({ zoom: ZOOM, tile: async (x, y) => (reads.push(`${x}/${y}`), endless) }, [ref(7)]);
    expect(reads).toHaveLength(300);
  });
  it("names the sources of the borders it used, and no others", async () => {
    const s = source({ "512/512": [{ ...box(7, [0, 0, 1000, 1000]), from: "os" }, box(8, [1000, 0, 2000, 1000]), { ...box(9, [3000, 0, 4000, 1000]), from: "census" }] });
    expect((await outline(s, [ref(7)]))!.sources).toEqual(["os"]);
    expect((await outline(s, [ref(7), ref(8)]))!.sources).toEqual(["os", "osm"]);
  });
  it("leaves details out of a small picture, but never the town itself", async () => {
    // The second part is a strip of less than 1 % of the width.
    const s = source({ "512/512": [box(7, [0, 0, 4000, 4000], [4010, 0, 4040, 1000])] });
    const full = (await outline(s, [ref(7)]))!;
    const low = (await outline(s, [ref(7)], "low"))!;
    expect(full.paths).toHaveLength(2);
    expect(low.paths.map(corners)).toEqual([corners(full.paths[0]!)]);
    expect(low.box).toEqual(full.box);
  });
  it("keeps a long thin town that has no details of this size", async () => {
    const s = source({ "512/512": [box(7, [0, 0, 4000, 20])] });
    const low = (await outline(s, [ref(7, 100, 10)], "low"))!;
    expect(low.paths.map(extremes)).toEqual([[0, 0, 4000, 20]]);
  });
  it("does not take an area of last resort for a town", async () => {
    const s = source({ "512/512": [{ ...box(7, [0, 0, 1000, 1000]), rank: 10 }] });
    expect(await outline(s, [ref(7)])).toBeNull();
  });
  it("skips a town without a border", async () => {
    const s = source({ "512/512": [box(7, [0, 0, 1000, 1000])] });
    expect((await outline(s, [ref(7), ref(9)]))!.paths).toHaveLength(1);
    expect(await outline(s, [ref(9)])).toBeNull();
  });
});

describe("worker", () => {
  // The Worker remembers the index of a file by its name.
  let files = 0;
  const env = (get = vi.fn(async () => null), success = true) =>
    ({ GEO: { get }, TOWNS_FILE: "towns.pmtiles", COUNTRIES_FILE: `countries-${++files}.json`, APP_ORIGINS: "https://app.test capacitor://app.test", SERVER_KEY: "secret", LIMIT: { limit: vi.fn(async () => ({ success })) } }) as unknown as Environment;
  const post = (body: string, headers: Record<string, string> = { origin: "https://app.test" }) => new Request("https://geo.test/v1/reverse", { method: "POST", body, headers });
  const GOOD = '{"lat":12.345,"lng":54.321}';
  it("rejects bad input before it reads any data", async () => {
    const get = vi.fn(async () => null);
    for (const body of ["", "[]", "{", '{"lat":"1","lng":2}', '{"lat":91,"lng":2}', '{"lat":1,"lng":180.1}', '{"lat":null,"lng":1}', `{"lat":1,"lng":1,"x":"${"a".repeat(300)}"}`]) {
      expect((await worker.fetch(post(body), env(get))).status, body).toBe(400);
    }
    expect(get).not.toHaveBeenCalled();
  });
  it("knows its paths and methods", async () => {
    expect((await worker.fetch(new Request("https://geo.test/v1/reverse?lat=1&lng=1"), env())).status).toBe(405);
    expect((await worker.fetch(new Request("https://geo.test/v1/outline", { method: "POST" }), env())).status).toBe(405);
    expect((await worker.fetch(new Request("https://geo.test/"), env())).status).toBe(404);
  });
  it("looks up positions only for the app and our own server", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const status = async (headers: Record<string, string>) => (await worker.fetch(post(GOOD, headers), env())).status;
    // 503 means that it got as far as the missing file.
    expect(await status({ origin: "https://app.test" })).toBe(503);
    expect(await status({ origin: "capacitor://app.test" })).toBe(503);
    expect(await status({ authorization: "Bearer secret" })).toBe(503);
    expect(await status({})).toBe(403);
    expect(await status({ origin: "https://other.test" })).toBe(403);
    expect(await status({ authorization: "Bearer wrong" })).toBe(403);
    const { SERVER_KEY: _, ...without } = env();
    expect((await worker.fetch(post(GOOD, { authorization: "Bearer undefined" }), without as Environment)).status).toBe(403);
    vi.restoreAllMocks();
  });
  it("limits everybody except our own server", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const full = env(undefined, false);
    const limited = await worker.fetch(post(GOOD), full);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("access-control-allow-origin")).toBe("https://app.test");
    expect((await worker.fetch(new Request("https://geo.test/v1/outline?town=7,1,2"), full)).status).toBe(429);
    expect((await worker.fetch(new Request("https://geo.test/v1/towns.pmtiles"), full)).status).toBe(429);
    expect((await worker.fetch(post(GOOD, { authorization: "Bearer secret" }), full)).status).toBe(503);
    vi.restoreAllMocks();
  });
  it("lets browsers ask first, but only from the app", async () => {
    const ask = (origin: string) => worker.fetch(new Request("https://geo.test/v1/reverse", { method: "OPTIONS", headers: { origin } }), env());
    const yes = await ask("https://app.test");
    expect(yes.status).toBe(204);
    expect(yes.headers.get("access-control-allow-origin")).toBe("https://app.test");
    expect((await ask("https://other.test")).headers.get("access-control-allow-origin")).toBeNull();
  });
  it("rejects a bad list of towns before it reads any data", async () => {
    const get = vi.fn(async () => null);
    const good = "town=7,1.5,2.5";
    for (const query of ["", "town=", "town=7", "town=7,1", "town=7,1,2,3", "town=x,1,2", "town=1.5,1,2", "town=-7,1,2", "town=7,91,2", "town=7,,2", `${good}&town=8`, Array(26).fill(good).join("&")]) {
      expect((await worker.fetch(new Request(`https://geo.test/v1/outline?${query}`), env(get))).status, query).toBe(400);
    }
    expect(get).not.toHaveBeenCalled();
  });
  it("sends the lines of a country as they stand in the file", async () => {
    const lines = ['{"outline":"all of it"}\n', '{"outline":"the coarse one"}\n'];
    const file = Buffer.from(`${JSON.stringify({ licenses: ["©"], index: { CH: [0, lines[0]!.length], "CH.low": [lines[0]!.length, lines[1]!.length] } })}\n${lines.join("")}`);
    const get = vi.fn(async (_: string, options: { range: { offset: number; length: number } }) => ({ arrayBuffer: async () => new Uint8Array(file.subarray(options.range.offset, options.range.offset + options.range.length)).buffer }));
    const here = env(get as never);
    const ask = (query: string) => worker.fetch(new Request(`https://geo.test/v1/outline?${query}`), here);
    const fine = await ask("country=CH");
    expect(await fine.json()).toEqual({ outline: "all of it" });
    expect(fine.headers.get("access-control-allow-origin")).toBe("*");
    expect(fine.headers.get("cache-control")).toContain("max-age");
    expect(await (await ask("country=CH&detail=low")).json()).toEqual({ outline: "the coarse one" });
    expect(get).toHaveBeenCalledTimes(3);
    // Like a town without a border, and without another look at the file.
    expect(await (await ask("country=XX")).json()).toEqual({ outline: null });
    expect(get).toHaveBeenCalledTimes(3);
  });
  it("rejects anything that is no country code", async () => {
    const get = vi.fn(async () => null);
    for (const country of ["", "ch", "CHE", "CH.low", "__proto__"]) {
      expect((await worker.fetch(new Request(`https://geo.test/v1/outline?country=${country}`), env(get))).status, country).toBe(400);
    }
    expect(get).not.toHaveBeenCalled();
  });
  it("stops reading a body that is too long for a position", async () => {
    let sent = 0;
    const body = new ReadableStream({ pull: (c) => { sent++; c.enqueue(new Uint8Array(1000).fill(97)); } });
    const request = new Request("https://geo.test/v1/reverse", { method: "POST", body, headers: { origin: "https://app.test" }, duplex: "half" } as RequestInit);
    expect((await worker.fetch(request, env())).status).toBe(400);
    expect(sent).toBeLessThan(5);
  });
  it("offers the whole file to everybody", async () => {
    const get = vi.fn(async () => ({ etag: "abc", size: 3, body: new Blob(["map"]).stream() }));
    const response = await worker.fetch(new Request("https://geo.test/v1/towns.pmtiles"), env(get as never));
    expect(get).toHaveBeenCalledWith("towns.pmtiles");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.text()).toBe("map");
    expect((await worker.fetch(new Request("https://geo.test/v1/towns.pmtiles"), env())).status).toBe(503);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = env(vi.fn(async () => { throw new Error("r2 down"); }) as never);
    expect((await worker.fetch(new Request("https://geo.test/v1/towns.pmtiles"), broken)).status).toBe(503);
    log.mockRestore();
  });
  it("answers 503 without the position when the file is missing", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = await worker.fetch(post(GOOD), env());
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(log.mock.calls) + (await response.text())).not.toMatch(/12\.345|54\.321/);
    log.mockRestore();
  });
});
