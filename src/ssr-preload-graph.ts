/**
 * Angular SSR adds at most 10 `modulepreload` hints per page
 * (`MODULE_PRELOAD_MAX` in @angular/ssr), but the map route needs about 130
 * chunks. Without hints the browser finds them in three waves: the hinted
 * chunks, then what the dynamically imported app bootstrap imports, then what
 * the route imports. On a phone on 4G that delayed the map by about a second.
 *
 * The Cloudflare build writes the static import graph of the browser bundle;
 * the renderer Worker hands it over in {@link PRELOAD_GRAPH_GLOBAL}, and
 * {@link expandModulePreloads} adds hints for everything the hinted chunks and
 * the app bootstrap import statically. Chunk names are the same in every
 * locale, so one graph serves all of them.
 *
 * Only pages that show the map without a priority image in it get the full set.
 * The map needs all of the app's code: on a throttled phone the full hints
 * brought a raster map tile 1.2 s earlier and the vector map 0.4 to 0.9 s.
 * Where the server rendered a priority image, that image is the page's
 * largest element and often comes from another host, and a hundred chunks
 * requested at once take the bandwidth it needs: the events page's first
 * banner came 1 s later, a Spot's first photo 3.5 s later (5.6 s instead of
 * 2.1 s). Those pages keep Angular's 10 hints.
 */
export interface PreloadGraph {
  /** Browser chunk file names, for example `chunk-ABC123.js`. */
  files: string[];
  /** For each file, the indexes of the files it imports statically. */
  imports: number[][];
  /** Indexes of `main.bootstrap` and its static imports. */
  bootstrap: number[];
}

export const PRELOAD_GRAPH_GLOBAL = "__PKSPOT_PRELOAD_GRAPH__";

/** The map page's host element, which the server renders on every map route. */
const MAP_PAGE = /<app-map-page[\s>]/u;

/** An image the server marked as the first screen's main one (NgOptimizedImage `priority`). */
const PRIORITY_IMAGE = /<img\b[^>]*\bfetchpriority="high"/u;

/** Angular writes hints exactly like this (see `appendPreloadHintsToHtml`). */
const ANGULAR_PRELOAD = /<link rel="modulepreload" href="([^"]+)">/gu;

export function readPreloadGraph(): PreloadGraph | undefined {
  const graph = (globalThis as Record<string, unknown>)[PRELOAD_GRAPH_GLOBAL];
  return isPreloadGraph(graph) ? graph : undefined;
}

export function expandModulePreloads(
  html: string,
  graph: PreloadGraph | undefined = readPreloadGraph(),
): string {
  if (!graph) return html;
  const mapPage = html.search(MAP_PAGE);
  // The navigation's logo before the page is a priority image too; only one
  // in the map page's own content competes as the largest element.
  if (mapPage < 0 || PRIORITY_IMAGE.test(html.slice(mapPage))) return html;
  const matches = [...html.matchAll(ANGULAR_PRELOAD)];
  // Pages without hints (errors, the bundled CSR index) stay as they are.
  if (!matches.length) return html;

  const indexByFile = new Map(graph.files.map((file, index) => [file, index]));
  const hinted = new Set(matches.map((match) => match[1]));
  const pending = [
    ...graph.bootstrap,
    ...[...hinted].flatMap((file) => {
      const index = indexByFile.get(file);
      return index === undefined ? [] : [index];
    }),
  ];
  const seen = new Set<number>();
  const added: string[] = [];
  while (pending.length) {
    const index = pending.pop()!;
    if (seen.has(index)) continue;
    seen.add(index);
    const file = graph.files[index];
    if (file && !hinted.has(file)) added.push(file);
    for (const dependency of graph.imports[index] ?? []) pending.push(dependency);
  }
  if (!added.length) return html;

  const last = matches[matches.length - 1];
  const insertAt = last.index! + last[0].length;
  const links = added
    .sort()
    .map((file) => `\n<link rel="modulepreload" href="${file}">`)
    .join("");
  return html.slice(0, insertAt) + links + html.slice(insertAt);
}

function isPreloadGraph(value: unknown): value is PreloadGraph {
  if (!value || typeof value !== "object") return false;
  const graph = value as Partial<PreloadGraph>;
  return Array.isArray(graph.files) && Array.isArray(graph.imports) && Array.isArray(graph.bootstrap);
}
