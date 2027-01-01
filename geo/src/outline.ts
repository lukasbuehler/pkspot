import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";
import { contains, distance, LAST_RESORT, METRES_PER_DEGREE, project, type Ring, type TileSource } from "./reverse";

/** A town by its GeoNames number, and roughly where it is (to about 10 km), to know which tiles to read. */
export interface TownRef {
  id: number;
  lat: number;
  lng: number;
}
export interface Outline {
  box: { north: number; south: number; east: number; west: number };
  /** Every ring as [lat, lng, lat, lng, …]. Holes run the other way round. */
  paths: number[][];
  /** Where the borders come from (osm, os, census, abs). Whoever draws them has to credit these. */
  sources: string[];
}

/** For all towns of one request. A town that needs more ends at the last tile that was read. */
const MAX_TILES = 300;
/** A part of a town farther than this from all others is left out, like the North Sea island of Hamburg. */
const FAR_METRES = 5000;
/** So are specks, and holes that are only parks or gaps between houses. Both as a share of the main part. */
const SPECK = 0.0005;
const SMALL_HOLE = 0.01;
/** An outline keeps details down to this share of its size: on a whole screen, or in a small picture of it. */
const STEPS = { full: 1500, low: 100 };
export type Detail = keyof typeof STEPS;

type Point = Ring[number];
const key = (x: number, y: number) => `${x}/${y}`;

/** Pieces of the town in all tiles around the position that belong together. */
async function pieces(source: TileSource, ref: TownRef): Promise<{ rings: Ring[]; sources: Set<string>; extent: number }> {
  const start = project(ref.lat, ref.lng, source.zoom);
  const seen = new Set<string>();
  const byRank = new Map<number, { rings: Ring[]; sources: Set<string> }>();
  let extent = 1;
  let todo: Point[] = [{ x: Math.floor(start.x), y: Math.floor(start.y) }];
  const around = ({ x, y }: Point) => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ x: x + dx, y: y + dy })));
  for (let first = true; todo.length; first = false) {
    const batch = (first ? around(todo[0]!) : todo).filter((t) => !seen.has(key(t.x, t.y)) && seen.add(key(t.x, t.y)));
    const data = await Promise.all(batch.map((t) => source.tile(t.x, t.y)));
    const more = new Map<string, Point>();
    for (const [n, t] of batch.entries()) {
      const layer = data[n] && new VectorTile(new PbfReader(new Uint8Array(data[n]))).layers["towns"];
      if (!layer) continue;
      extent = layer.extent;
      for (let i = 0; i < layer.length; i++) {
        const feature = layer.feature(i);
        const rank = Number(feature.properties["k"]);
        // An area of last resort can carry the name of a town, but it is not the town's border.
        if (feature.properties["id"] !== ref.id || rank >= LAST_RESORT) continue;
        for (const next of around(t)) more.set(key(next.x, next.y), next);
        const found = byRank.get(rank) ?? { rings: [], sources: new Set() };
        byRank.set(rank, found);
        found.sources.add(String(feature.properties["s"]));
        for (const ring of feature.loadGeometry()) found.rings.push(ring.map((p) => ({ x: t.x * extent + p.x, y: t.y * extent + p.y })));
      }
    }
    todo = [...more.values()];
  }
  return { ...(byRank.get(Math.min(...byRank.keys())) ?? { rings: [], sources: new Set() }), extent };
}

/**
 * Joins pieces to one shape: those of several tiles, the wards of Tokyo, or the
 * towns of a merged community. Neighbours share the same line (the build simplifies
 * it once) but run along it in opposite directions, so it cancels out. On a tile
 * edge the pieces can start and end at different points, so there it is done by length.
 */
export function join(rings: Ring[], extent: number): Ring[] {
  const next = new Map<string, Point[]>();
  const add = (a: Point, b: Point) => {
    const back = next.get(key(b.x, b.y));
    const same = back?.findIndex((p) => p.x === a.x && p.y === a.y) ?? -1;
    if (same >= 0) {
      back!.splice(same, 1);
      return;
    }
    const list = next.get(key(a.x, a.y));
    if (list) list.push(b);
    else next.set(key(a.x, a.y), [b]);
  };
  const edges = new Map<string, Map<number, number>>();
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      const upright = a.x === b.x && a.x % extent === 0;
      if (!upright && !(a.y === b.y && a.y % extent === 0)) {
        add(a, b);
        continue;
      }
      const name = upright ? `x${a.x}` : `y${a.y}`;
      const sums = edges.get(name) ?? new Map<number, number>();
      edges.set(name, sums);
      const [from, to] = upright ? [a.y, b.y] : [a.x, b.x];
      sums.set(from, (sums.get(from) ?? 0) + 1);
      sums.set(to, (sums.get(to) ?? 0) - 1);
    }
  }
  for (const [name, sums] of edges) {
    const line = Number(name.slice(1));
    const at = (v: number): Point => (name[0] === "x" ? { x: line, y: v } : { x: v, y: line });
    const stops = [...sums.keys()].sort((a, b) => a - b);
    let net = 0;
    for (let i = 1; i < stops.length; i++) {
      net += sums.get(stops[i - 1]!)!;
      for (let n = 0; n < Math.abs(net); n++) add(at(stops[net > 0 ? i - 1 : i]!), at(stops[net > 0 ? i : i - 1]!));
    }
  }
  // Every point has as many lines in as out, so each walk ends where it began.
  const out: Ring[] = [];
  for (const [start, list] of next) {
    while (list.length) {
      const [x, y] = start.split("/").map(Number) as [number, number];
      const ring: Ring = [{ x, y }];
      do ring.push(next.get(key(ring.at(-1)!.x, ring.at(-1)!.y))!.pop()!);
      while (key(ring.at(-1)!.x, ring.at(-1)!.y) !== start);
      if (ring.length > 3) out.push(ring);
    }
  }
  return out;
}

/** Twice the area; positive for an outer ring, negative for a hole. */
const area = (ring: Ring) => ring.reduce((sum, b, i) => (i ? sum + ring[i - 1]!.x * b.y - b.x * ring[i - 1]!.y : 0), 0);

const largest = (rings: Ring[]) => rings.reduce((best, ring) => (area(ring) > area(best) ? ring : best), rings[0]!);

type Box = [number, number, number, number];
const boxOf = (points: Ring): Box => points.reduce<Box>((b, p) => [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x), Math.max(b[3], p.y)], [Infinity, Infinity, -Infinity, -Infinity]);
const gap = (a: Box, b: Box) => Math.max(a[0] - b[2], b[0] - a[2], a[1] - b[3], b[1] - a[3]);

/** Without the specks around it. Holes stay, because another town of the community may fill them. */
function withoutSpecks(rings: Ring[]): Ring[] {
  const size = area(largest(rings));
  return rings.filter((ring) => area(ring) < 0 || area(ring) >= size * SPECK);
}

/** The main part of every town, what lies close to it from island to island, and the large holes in there. */
function nearby(rings: Ring[], mains: Ring[], far: number): Ring[] {
  const smallest = Math.min(...mains.map(area));
  // Joining can split off new specks where a border touches itself.
  let left = rings.filter((ring) => area(ring) >= smallest * SPECK).map((ring) => ({ ring, box: boxOf(ring) }));
  const outer: Ring[] = [];
  for (let edge = mains.map(boxOf); edge.length; ) {
    const close = left.filter((part) => edge.some((box) => gap(part.box, box) <= far));
    left = left.filter((part) => !close.includes(part));
    outer.push(...close.map((part) => part.ring));
    edge = close.map((part) => part.box);
  }
  const holes = rings.filter((ring) => -area(ring) >= smallest * SMALL_HOLE && outer.some((o) => contains([o], ring[0]!.x, ring[0]!.y)));
  return [...outer, ...holes];
}

/** Douglas and Peucker. Starts at the westernmost point, which is always a corner. */
function simplify(ring: Ring, tolerance: number): Ring {
  const first = ring.reduce((best, p, i) => (p.x < ring[best]!.x || (p.x === ring[best]!.x && p.y < ring[best]!.y) ? i : best), 0);
  const line = [...ring.slice(first, -1), ...ring.slice(0, first + 1)];
  const keep = new Set([0, line.length - 1]);
  const todo: [number, number][] = [[0, line.length - 1]];
  for (let span = todo.pop(); span; span = todo.pop()) {
    const [from, to] = span;
    let far = tolerance;
    let at = -1;
    for (let i = from + 1; i < to; i++) {
      const d = distance([[line[from]!, line[to]!]], line[i]!.x, line[i]!.y);
      if (d > far) [far, at] = [d, i];
    }
    if (at > 0) {
      keep.add(at);
      todo.push([from, at], [at, to]);
    }
  }
  return line.filter((_, i) => keep.has(i));
}

/** The border of one town, or of several towns that share a community. Null if none of them has a border. */
export async function outline(source: TileSource, refs: TownRef[], detail: Detail = "full"): Promise<Outline | null> {
  // Neighbours lie in the same tiles.
  const tiles = new Map<string, Promise<ArrayBuffer | null>>();
  const shared: TileSource = {
    zoom: source.zoom,
    tile: (x, y) => {
      const known = tiles.get(key(x, y));
      if (known) return known;
      if (tiles.size >= MAX_TILES) return Promise.resolve(null);
      const tile = source.tile(x, y);
      tiles.set(key(x, y), tile);
      return tile;
    },
  };
  const found = (await Promise.all(refs.map((ref) => pieces(shared, ref))))
    .map((f) => ({ ...f, joined: join(f.rings, f.extent) }))
    .filter((f) => f.joined.length)
    .map((f) => ({ ...f, joined: withoutSpecks(f.joined) }));
  if (!found.length) return null;
  const { extent } = found[0]!;
  const metre = (2 ** source.zoom * extent) / (360 * METRES_PER_DEGREE * Math.cos((refs[0]!.lat * Math.PI) / 180));
  const mains = found.map((f) => largest(f.joined));
  const rings = nearby(join(found.flatMap((f) => f.joined), extent), mains, FAR_METRES * metre);

  const [x0, y0, x1, y1] = boxOf(rings.flat());
  const world = 2 ** source.zoom * extent;
  const lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / world))) * 180) / Math.PI;
  const lng = (x: number) => (x / world) * 360 - 180;
  const round = (v: number) => Math.round(v * 1e5) / 1e5;
  const tolerance = Math.max(x1 - x0, y1 - y0) / STEPS[detail];
  // A part that is smaller than the details collapses to a line. If all of them do, the border is long and thin.
  const lines = rings.map((ring) => simplify(ring, tolerance)).filter((ring) => ring.length > 3);
  const shown = lines.length ? lines : [largest(rings)];
  return {
    box: { north: round(lat(y0)), south: round(lat(y1)), east: round(lng(x1)), west: round(lng(x0)) },
    paths: shown.map((ring) => ring.flatMap((p) => [round(lat(p.y)), round(lng(p.x))])),
    sources: [...new Set(found.flatMap((f) => [...f.sources]))].sort(),
  };
}
