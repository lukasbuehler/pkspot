import { PMTiles, ResolvedValueCache, type RangeResponse, type Source } from "pmtiles";
import { countryOutline } from "./countries";
import { outline, type Detail, type TownRef } from "./outline";
import { reverse, type TileSource } from "./reverse";

interface R2Object {
  etag: string;
  size: number;
  body: ReadableStream;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface Environment {
  GEO: { get(key: string, options?: { range: { offset: number; length: number } }): Promise<R2Object | null> };
  TOWNS_FILE: string;
  COUNTRIES_FILE: string;
  /** Addresses of the app, separated by spaces. Only pages from there may look up a position in a browser. */
  APP_ORIGINS: string;
  /** Lets our own server look up positions without a limit. A secret. */
  SERVER_KEY?: string;
  LIMIT: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

const MAX_BODY = 256;
const MAX_TOWNS = 25;

class BucketSource implements Source {
  constructor(
    private readonly env: Environment,
    private readonly file: string,
  ) {}
  getKey(): string {
    return this.file;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    const object = await this.env.GEO.get(this.file, { range: { offset, length } });
    if (!object) throw new Error("town file missing");
    return { data: await object.arrayBuffer(), etag: object.etag };
  }
}

// Header and directories stay in memory between requests. Tiles do not.
const directories = new ResolvedValueCache(64, false);

const townFile = (env: Environment) => new PMTiles(new BucketSource(env, env.TOWNS_FILE), directories);

async function open(env: Environment): Promise<TileSource> {
  const file = townFile(env);
  const { maxZoom } = await file.getHeader();
  const inside = (v: number) => v >= 0 && v < 2 ** maxZoom;
  return { zoom: maxZoom, tile: async (x, y) => (inside(x) && inside(y) ? (await file.getZxy(maxZoom, x, y))?.data : null) ?? null };
}

function position(body: unknown): { lat: number; lng: number } | null {
  if (typeof body !== "object" || body === null) return null;
  const { lat, lng } = body as Record<string, unknown>;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  // Web Mercator tiles end at 85 degrees.
  return Math.abs(lat) <= 85 && Math.abs(lng) <= 180 ? { lat, lng: lng === 180 ? -180 : lng } : null;
}

/** Reads "2618425,55.68,12.57" for every town, once each, or null if one of them is wrong. */
function towns(values: string[]): TownRef[] | null {
  if (!values.length || values.length > MAX_TOWNS) return null;
  const refs = values.map((value) => {
    const [id, lat, lng, more] = value.split(",").map((v) => (v.trim() ? Number(v) : NaN));
    const at = more === undefined && Number.isSafeInteger(id) && id! > 0 ? position({ lat, lng }) : null;
    return at && { id: id!, ...at };
  });
  return refs.every((r) => r !== null) ? [...new Map(refs.map((r) => [r.id, r])).values()] : null;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

/** Borders are public data, so any page may read them. Cloudflare answers repeated requests without the Worker. */
const PUBLIC = { "cache-control": "public, max-age=86400", "access-control-allow-origin": "*" };

/** Compares hashes, so that the time it takes says nothing about the key. */
async function isServer(request: Request, env: Environment): Promise<boolean> {
  const given = request.headers.get("authorization");
  if (!given || !env.SERVER_KEY) return false;
  const [a, b] = await Promise.all(
    [given, `Bearer ${env.SERVER_KEY}`].map(async (v) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))),
  );
  let diff = a!.length ^ b!.length;
  for (let i = 0; i < a!.length; i++) diff |= a![i]! ^ b![i]!;
  return diff === 0;
}

/**
 * A whole border file. Its borders are a changed copy of OpenStreetMap data, so
 * their licence (ODbL 1.0, section 4.6) asks us to offer them, free and without a
 * login. The licence of each part and the input files are in the file itself.
 */
async function download(env: Environment, file: string, type: string): Promise<Response> {
  try {
    const object = await env.GEO.get(file);
    if (!object) return json(503, { error: "unavailable" });
    return new Response(object.body, {
      headers: {
        "content-type": type,
        "content-length": String(object.size),
        "content-disposition": `attachment; filename="${file}"`,
        etag: `"${object.etag}"`,
        ...PUBLIC,
      },
    });
  } catch (error) {
    console.error("download failed", error instanceof Error ? error.message : "unknown");
    return json(503, { error: "unavailable" });
  }
}

/** The licences and inputs that stand in the town file, for people without a tool to open it. */
async function notice(env: Environment): Promise<Response> {
  try {
    const m = (await townFile(env).getMetadata()) as { description: string; built: string; licenses: string[]; build_script: string; sources: Record<"file" | "url" | "modified" | "sha256", string>[] };
    const inputs = m.sources.map((f) => `${f.file}  ${f.modified}  ${f.sha256}\n  ${f.url}`);
    const text = [m.description, `File: /v1/towns.pmtiles, built on ${m.built}. Build script: ${m.build_script}`, ...m.licenses, `Input files, with date and SHA-256:\n${inputs.join("\n")}`];
    return new Response(`${text.join("\n\n")}\n`, { headers: { ...PUBLIC, "content-type": "text/plain; charset=utf-8" } });
  } catch (error) {
    console.error("notice failed", error instanceof Error ? error.message : "unknown");
    return json(503, { error: "unavailable" });
  }
}

/** Of one country ("?country=CH") or of the towns of a community ("?town=…&town=…"). "&detail=low" is for small pictures of it. */
async function drawOutline(request: Request, env: Environment): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const detail: Detail = query.get("detail") === "low" ? "low" : "full";
  const country = query.get("country");
  const refs = country === null ? towns(query.getAll("town")) : null;
  if (country === null ? !refs : !/^[A-Z]{2}$/.test(country)) {
    return json(400, { error: country === null ? "invalid-town" : "invalid-country" }, { "access-control-allow-origin": "*" });
  }
  try {
    if (!refs) {
      const body = await countryOutline(env, country!, detail);
      return body ? new Response(body, { headers: { ...PUBLIC, "content-type": "application/json" } }) : json(200, { outline: null }, PUBLIC);
    }
    return json(200, { outline: await outline(await open(env), refs, detail) }, PUBLIC);
  } catch (error) {
    console.error("outline failed", error instanceof Error ? error.message : "unknown");
    return json(503, { error: "unavailable" }, { "access-control-allow-origin": "*" });
  }
}

/** The body as text, or null as soon as it is longer than any position. */
async function shortText(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const part = await reader?.read();
    if (!part?.value) return text;
    text += decoder.decode(part.value, { stream: true });
    if (text.length > MAX_BODY) {
      await reader?.cancel();
      return null;
    }
  }
}

async function lookUp(request: Request, env: Environment, headers: Record<string, string>): Promise<Response> {
  let point: ReturnType<typeof position> = null;
  try {
    point = position(JSON.parse((await shortText(request)) ?? "null"));
  } catch {
    // Handled below, like any other bad body.
  }
  if (!point) return json(400, { error: "invalid-position" }, headers);
  try {
    return json(200, { match: await reverse(await open(env), point.lat, point.lng) }, headers);
  } catch (error) {
    console.error("lookup failed", error instanceof Error ? error.message : "unknown");
    return json(503, { error: "unavailable" }, headers);
  }
}

export default {
  async fetch(request: Request, env: Environment): Promise<Response> {
    const { pathname } = new URL(request.url);
    const allowed = { "/v1/towns.pmtiles": "GET", "/v1/countries.json": "GET", "/v1/notice.txt": "GET", "/v1/outline": "GET", "/v1/reverse": "POST" }[pathname];
    if (!allowed) return json(404, { error: "not-found" });

    const origin = request.headers.get("origin");
    const ours = origin !== null && env.APP_ORIGINS.split(" ").includes(origin);
    const cors: Record<string, string> = ours ? { "access-control-allow-origin": origin, vary: "origin" } : { vary: "origin" };
    if (request.method === "OPTIONS" && allowed === "POST" && ours) {
      return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "POST", "access-control-allow-headers": "content-type", "access-control-max-age": "86400" } });
    }
    if (request.method !== allowed) return json(405, { error: "method-not-allowed" });

    const server = await isServer(request, env);
    // Without an account to go by, the address is all there is. It is only counted, never stored.
    if (!server && !(await env.LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "unknown" })).success) {
      return json(429, { error: "too-many-requests" }, { "retry-after": "60", ...(allowed === "GET" ? { "access-control-allow-origin": "*" } : cors) });
    }
    if (pathname === "/v1/towns.pmtiles") return download(env, env.TOWNS_FILE, "application/vnd.pmtiles");
    if (pathname === "/v1/countries.json") return download(env, env.COUNTRIES_FILE, "application/x-ndjson");
    if (pathname === "/v1/notice.txt") return notice(env);
    // Towns and countries are public places, so these positions may stand in the URL and the answer can be cached.
    if (pathname === "/v1/outline") return drawOutline(request, env);
    // The position of a person or Spot travels in the body, so that it never ends up in a URL or a log.
    return server || ours ? lookUp(request, env, cors) : json(403, { error: "forbidden" });
  },
};
