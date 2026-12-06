// Builds the static import graph of the browser bundle from the esbuild
// metafile Angular writes with --stats-json. The renderer Worker uses it to
// add the modulepreload hints Angular leaves out (see src/ssr-preload-graph.ts).
import path from "node:path";

/**
 * Components inside `@defer (on immediate)` blocks. The page asks for them as
 * soon as it starts, so their chunks are hinted like static imports instead
 * of being found only after the app has started. Every other dynamic import
 * stays lazy.
 */
export const IMMEDIATE_DEFERRED_ENTRY_POINTS = [
  "src/app/components/spot-map/spot-map.component.ts",
];

/**
 * @param {{ outputs: Record<string, { imports?: { path: string, kind: string }[], entryPoint?: string }> }} metafile
 * @param {string[]} immediateEntryPoints
 */
export function createPreloadGraph(metafile, immediateEntryPoints = IMMEDIATE_DEFERRED_ENTRY_POINTS) {
  const scripts = Object.entries(metafile.outputs).filter(([file]) => file.endsWith(".js"));
  const files = scripts.map(([file]) => path.posix.basename(file));
  const indexByFile = new Map(files.map((file, index) => [file, index]));
  const immediate = new Set(
    scripts
      .filter(([, output]) =>
        immediateEntryPoints.some((entryPoint) =>
          (output.entryPoint ?? "").endsWith(entryPoint),
        ),
      )
      .map(([file]) => path.posix.basename(file)),
  );
  const imports = scripts.map(([, output]) =>
    (output.imports ?? [])
      .filter((entry) =>
        entry.kind === "import-statement" ||
        (entry.kind === "dynamic-import" && immediate.has(path.posix.basename(entry.path))),
      )
      .map((entry) => indexByFile.get(path.posix.basename(entry.path)))
      .filter((index) => index !== undefined),
  );
  const bootstrapIndex = scripts.findIndex(([, output]) =>
    /(^|\/)src\/main\.bootstrap\.ts$/u.test(output.entryPoint ?? ""),
  );
  if (bootstrapIndex < 0) {
    throw new Error("The browser stats have no src/main.bootstrap.ts entry.");
  }
  const bootstrap = [];
  const seen = new Set();
  const pending = [bootstrapIndex];
  while (pending.length) {
    const index = pending.pop();
    if (seen.has(index)) continue;
    seen.add(index);
    bootstrap.push(index);
    pending.push(...imports[index]);
  }
  return { files, imports, bootstrap: bootstrap.sort((a, b) => a - b) };
}
