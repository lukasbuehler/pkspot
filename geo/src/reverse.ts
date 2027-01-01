import { VectorTile, type VectorTileFeature } from "@mapbox/vector-tile";
import { PbfReader } from "pbf";

/** From this rank on, a border is only used when no town is close by. Same value as in build/rules.py. */
export const LAST_RESORT = 10;
const NEAR_METRES = 2500;
export const METRES_PER_DEGREE = 111_320;

/** Names and number come from GeoNames only. They are null where GeoNames has no place for the border. */
export interface Town {
  geonamesId: number | null;
  /** Local spelling. */
  name: string | null;
  nameEn: string | null;
  region: { name: string | null; code: string | null };
  countryCode: string;
}
export interface Match {
  town: Town;
  how: "inside" | "near" | "area";
}
export interface TileSource {
  zoom: number;
  tile(x: number, y: number): Promise<ArrayBuffer | null>;
}
export type Ring = { x: number; y: number }[];
interface Shape {
  town: Town;
  rank: number;
  rings: Ring[];
}

export const project = (lat: number, lng: number, zoom: number) => {
  const n = 2 ** zoom;
  const s = Math.sin((lat * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * n, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n };
};

export function contains(rings: Ring[], x: number, y: number): boolean {
  let odd = false;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
  }
  return odd;
}

export function distance(rings: Ring[], x: number, y: number): number {
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 1; i < ring.length; i++) {
      const a = ring[i - 1]!;
      const b = ring[i]!;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(a.x + t * dx - x, a.y + t * dy - y));
    }
  }
  return best;
}

function town(feature: VectorTileFeature): Town {
  const p = feature.properties;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  const name = text(p["n"]);
  return {
    geonamesId: typeof p["id"] === "number" ? p["id"] : null,
    name,
    nameEn: text(p["e"]) ?? name,
    region: { name: text(p["r"]), code: text(p["rc"]) },
    countryCode: text(p["c"]) ?? "",
  };
}

/** Shapes of one tile, with coordinates in fractions of a tile. */
function shapes(data: ArrayBuffer, x: number, y: number): Shape[] {
  const layer = new VectorTile(new PbfReader(new Uint8Array(data))).layers["towns"];
  if (!layer) return [];
  return Array.from({ length: layer.length }, (_, i) => {
    const feature = layer.feature(i);
    const rings = feature.loadGeometry().map((ring) =>
      ring.map((p) => ({ x: x + p.x / layer.extent, y: y + p.y / layer.extent })),
    );
    return { town: town(feature), rank: Number(feature.properties["k"]), rings };
  });
}

export async function reverse(source: TileSource, lat: number, lng: number): Promise<Match | null> {
  const p = project(lat, lng, source.zoom);
  const load = async (x: number, y: number) => {
    const data = await source.tile(x, y);
    return data ? shapes(data, x, y) : [];
  };
  const home = await load(Math.floor(p.x), Math.floor(p.y));
  const around = home.filter((s) => contains(s.rings, p.x, p.y)).sort((a, b) => a.rank - b.rank);
  const named = around.filter((s) => s.town.name);
  if (named[0] && named[0].rank < LAST_RESORT) return { town: named[0].town, how: "inside" };
  // In a town that GeoNames does not know: the area around it, but not a neighbour's name.
  const unnamed = around.find((s) => !s.town.name && s.rank < LAST_RESORT);
  if (unnamed) return named[0] ? { town: named[0].town, how: "area" } : { town: unnamed.town, how: "inside" };

  // At the shore, or between towns: the closest town within a short distance.
  const metres = (360 / 2 ** source.zoom) * METRES_PER_DEGREE * Math.cos((lat * Math.PI) / 180);
  const reach = NEAR_METRES / metres;
  const others: Promise<Shape[]>[] = [];
  for (let x = Math.floor(p.x - reach); x <= Math.floor(p.x + reach); x++) {
    for (let y = Math.floor(p.y - reach); y <= Math.floor(p.y + reach); y++) {
      if (x !== Math.floor(p.x) || y !== Math.floor(p.y)) others.push(load(x, y));
    }
  }
  let near: { town: Town; far: number } | null = null;
  for (const s of [home, ...(await Promise.all(others))].flat()) {
    if (s.rank >= LAST_RESORT || !s.town.name) continue;
    const far = distance(s.rings, p.x, p.y);
    if (far <= reach && (!near || far < near.far)) near = { town: s.town, far };
  }
  if (near) return { town: near.town, how: "near" };
  return named[0] ? { town: named[0].town, how: "area" } : null;
}
