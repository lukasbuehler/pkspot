import { describe, expect, it } from "vitest";
import { createPreloadGraph } from "../scripts/preload-graph.mjs";
import { prepareSsrDocument } from "./ssr-document";
import { expandModulePreloads, PRELOAD_GRAPH_GLOBAL, type PreloadGraph } from "./ssr-preload-graph";

// main.bootstrap -> shared; map-route -> map-deep -> shared; analytics is a
// dynamic import only, so it must never be hinted.
const metafile = {
  outputs: {
    "main-A.js": { entryPoint: "src/main.ts", imports: [{ path: "bootstrap-B.js", kind: "dynamic-import" }] },
    "bootstrap-B.js": { entryPoint: "src/main.bootstrap.ts", imports: [{ path: "shared-C.js", kind: "import-statement" }] },
    "shared-C.js": { imports: [{ path: "analytics-F.js", kind: "dynamic-import" }] },
    "map-route-D.js": { entryPoint: "src/app/components/map-page/map-page.component.ts", imports: [{ path: "map-deep-E.js", kind: "import-statement" }] },
    "map-deep-E.js": { imports: [{ path: "shared-C.js", kind: "import-statement" }] },
    "analytics-F.js": { imports: [] },
    "styles-G.css": { imports: [] },
  },
};

const hints = (html: string) => [...html.matchAll(/<link rel="(?:pkspot-)?modulepreload" href="([^"]+)">/gu)].map((m) => m[1]);

describe("full modulepreload hints for SSR pages", () => {
  const graph = createPreloadGraph(metafile) as PreloadGraph;

  it("builds the static import graph and the bootstrap closure", () => {
    expect(graph.files).toEqual(["main-A.js", "bootstrap-B.js", "shared-C.js", "map-route-D.js", "map-deep-E.js", "analytics-F.js"]);
    expect(graph.bootstrap.map((index) => graph.files[index]).sort()).toEqual(["bootstrap-B.js", "shared-C.js"]);
  });

  it("adds every statically imported chunk of the hinted route and the bootstrap once", () => {
    const html = '<body><app-root><app-map-page _nghost-ng-c1=""></app-map-page></app-root><link rel="modulepreload" href="map-route-D.js">\n</body>';
    const expanded = expandModulePreloads(html, graph);
    expect(hints(expanded)).toEqual(["map-route-D.js", "bootstrap-B.js", "map-deep-E.js", "shared-C.js"]);
    // Dynamic imports, such as analytics, stay lazy.
    expect(expanded).not.toContain("analytics-F.js");
    expect(expanded.endsWith("\n</body>")).toBe(true);
  });

  it("hints a component the page defers but loads at once, and nothing else it loads lazily", () => {
    const withMap = {
      outputs: {
        ...metafile.outputs,
        "map-route-D.js": {
          entryPoint: "src/app/components/map-page/map-page.component.ts",
          imports: [
            { path: "map-deep-E.js", kind: "import-statement" },
            { path: "spot-map-H.js", kind: "dynamic-import" },
            { path: "stepper-J.js", kind: "dynamic-import" },
          ],
        },
        "spot-map-H.js": {
          entryPoint: "src/app/components/spot-map/spot-map.component.ts",
          imports: [{ path: "google-map-I.js", kind: "import-statement" }],
        },
        "google-map-I.js": { imports: [] },
        "stepper-J.js": { entryPoint: "src/app/components/spot-stepper/spot-stepper.component.ts", imports: [] },
      },
    };
    const expanded = expandModulePreloads(
      '<app-map-page></app-map-page><link rel="modulepreload" href="map-route-D.js">',
      createPreloadGraph(withMap) as PreloadGraph,
    );
    expect(hints(expanded)).toEqual(expect.arrayContaining(["spot-map-H.js", "google-map-I.js"]));
    expect(expanded).not.toContain("stepper-J.js");
    // A page whose hints do not include the map route gets no map hints.
    const other = expandModulePreloads(
      '<app-map-page></app-map-page><link rel="modulepreload" href="map-deep-E.js">',
      createPreloadGraph(withMap) as PreloadGraph,
    );
    expect(other).not.toContain("spot-map-H.js");
  });

  it("leaves pages without hints or without a graph unchanged", () => {
    const withoutHints = "<body><app-root><app-map-page></app-map-page></app-root></body>";
    expect(expandModulePreloads(withoutHints, graph)).toBe(withoutHints);
    const hinted = '<app-map-page></app-map-page><link rel="modulepreload" href="map-route-D.js">';
    expect(expandModulePreloads(hinted, undefined)).toBe(hinted);
  });

  it("keeps Angular's own hints on pages without the map", () => {
    // Their largest element is server-rendered; more hints only compete with it.
    const events = '<body><app-root><app-events-page></app-events-page></app-root><link rel="modulepreload" href="map-route-D.js">\n</body>';
    expect(expandModulePreloads(events, graph)).toBe(events);
  });

  it("keeps Angular's own hints on a map page whose first screen has a priority image", () => {
    // A Spot's first photo is the largest element there; more hints delay it.
    const spot =
      '<app-map-page><img alt="" loading="eager" fetchpriority="high" src="photo.jpg"></app-map-page>' +
      '<link rel="modulepreload" href="map-route-D.js">';
    expect(expandModulePreloads(spot, graph)).toBe(spot);

    // The navigation's logo, its preload link and a lazy image do not count.
    const noPhoto =
      '<link rel="preload" as="image" href="logo.webp" fetchpriority="high">' +
      '<app-nav-rail><img alt="" loading="eager" fetchpriority="high" src="logo.webp"></app-nav-rail>' +
      '<app-map-page><img alt="" loading="lazy" src="photo.jpg"></app-map-page>' +
      '<link rel="modulepreload" href="map-route-D.js">';
    expect(expandModulePreloads(noPhoto, graph)).not.toBe(noPhoto);
  });

  it("keeps all hints held back for the first-visit welcome", () => {
    const global = globalThis as Record<string, unknown>;
    global[PRELOAD_GRAPH_GLOBAL] = graph;
    try {
      const document = prepareSsrDocument('<app-map-page></app-map-page><link rel="modulepreload" href="map-route-D.js"></body>');
      expect(document).not.toContain('<link rel="modulepreload"');
      expect(hints(document)).toHaveLength(4);
    } finally {
      delete global[PRELOAD_GRAPH_GLOBAL];
    }
  });
});
