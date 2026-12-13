// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { RENDER_QUERY_PARAMS } from "./cloudflare-ssr-cache";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

/** `queryParamMap.get("x")`, `.getAll`, `.has`, `queryParams["x"]` and `queryParams.x`. */
const QUERY_PARAM_READ =
  /queryParamMap\.(?:get|getAll|has)\(\s*["']([A-Za-z_]\w*)["']|queryParams\??\.?\[\s*["']([A-Za-z_]\w*)["']\s*\]|queryParams\??\.(?!subscribe\b|pipe\b)([A-Za-z_]\w*)\b(?!\s*\()/gu;

/**
 * Names a query parameter object is stored under: `const params =
 * route.snapshot.queryParamMap;`, `queryParams.subscribe((params) => ...)` and
 * `queryParamMap.pipe(map((params) => ...))`.
 */
const QUERY_PARAM_ALIASES = [
  /(?:const|let|var)\s+(\w+)\s*=\s*[\w.?!]*\.queryParam(?:Map|s)\s*;/gu,
  /queryParam(?:Map|s)\s*\.subscribe\(\s*\(?\s*(\w+)/gu,
  /queryParam(?:Map|s)\s*\.pipe\([\s\S]{0,200}?map\(\s*\(?\s*(\w+)/gu,
];

/**
 * Read only in the browser, on purpose: a campaign tag that must not split
 * the cache, and record IDs on signed-in pages the server renders without
 * user data.
 */
const CLIENT_ONLY_QUERY_PARAMS = new Set(["utm_source", "plannedSession", "sessionRecord"]);

function queryParamReads(source: string): string[] {
  const names = [...source.matchAll(QUERY_PARAM_READ)].map((match) => match[1] ?? match[2] ?? match[3]);
  const aliases = new Set(QUERY_PARAM_ALIASES.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1])));
  for (const alias of aliases) {
    const read = new RegExp(
      `\\b${alias}\\??\\.(?:get|getAll|has)\\(\\s*["']([A-Za-z_]\\w*)["']|\\b${alias}\\??\\.?\\[\\s*["']([A-Za-z_]\\w*)["']\\s*\\]`,
      "gu",
    );
    names.push(...[...source.matchAll(read)].map((match) => match[1] ?? match[2]));
  }
  return names;
}

describe("query parameters for server renders", () => {
  it("passes every query parameter the app reads to the render", () => {
    const missing = new Set<string>();
    for (const file of sourceFiles("src/app")) {
      for (const name of queryParamReads(readFileSync(file, "utf8"))) {
        if (!RENDER_QUERY_PARAMS.has(name) && !CLIENT_ONLY_QUERY_PARAMS.has(name)) {
          missing.add(`${name} (${file})`);
        }
      }
    }
    expect([...missing], "add these to RENDER_QUERY_PARAMS in cloudflare-ssr-cache.ts").toEqual([]);
  });

  it("finds parameters read through a stored query parameter object", () => {
    expect(queryParamReads(`
      const query = this.route.snapshot.queryParamMap;
      query.get("first");
      this.route.queryParams.subscribe((params) => params["second"]);
      this.route.queryParamMap.pipe(map((values) => values.has("third")));
    `)).toEqual(expect.arrayContaining(["first", "second", "third"]));
  });
});
