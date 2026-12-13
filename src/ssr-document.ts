import { deferApplicationPreloads } from "./application-preloads";
import { expandModulePreloads } from "./ssr-preload-graph";

/** SSR already has content to paint; the bundled native/CSR index keeps its splash. */
export function prepareSsrDocument(html: string): string {
  // Expand first, so the deferral also holds the added hints back for the
  // first-visit welcome.
  return deferApplicationPreloads(expandModulePreloads(html)).replace(
    /<div id="app-splash-screen">\s*<img\b[^>]*>\s*<\/div>/u,
    "",
  );
}
