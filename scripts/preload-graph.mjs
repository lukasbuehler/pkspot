// Builds the static import graph of the browser bundle from the esbuild
// metafile Angular writes with --stats-json. The renderer Worker uses it to
// add the modulepreload hints Angular leaves out (see src/ssr-preload-graph.ts).
import path from "node:path";

/** @param {{ outputs: Record<string, { imports?: { path: string, kind: string }[], entryPoint?: string }> }} metafile */
export function createPreloadGraph(metafile) {
  const scripts = Object.entries(metafile.outputs).filter(([file]) => file.endsWith(".js"));
  const files = scripts.map(([file]) => path.posix.basename(file));
  const indexByFile = new Map(files.map((file, index) => [file, index]));
  const imports = scripts.map(([, output]) =>
    (output.imports ?? [])
      .filter((entry) => entry.kind === "import-statement")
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
