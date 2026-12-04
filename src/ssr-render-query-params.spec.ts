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

describe("query parameters for server renders", () => {
  it("passes every query parameter the app reads to the render", () => {
    const missing = new Set<string>();
    for (const file of sourceFiles("src/app")) {
      for (const match of readFileSync(file, "utf8").matchAll(QUERY_PARAM_READ)) {
        const name = match[1] ?? match[2] ?? match[3];
        if (!RENDER_QUERY_PARAMS.has(name)) missing.add(`${name} (${file})`);
      }
    }
    expect([...missing], "add these to RENDER_QUERY_PARAMS in cloudflare-ssr-cache.ts").toEqual([]);
  });
});
