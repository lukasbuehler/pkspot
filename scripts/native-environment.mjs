import { existsSync } from "node:fs";
import path from "node:path";

// The iOS and Android production environments are git-ignored, so a change to
// the web production environment never shows up there in a diff, a review or
// CI. The apps called the old search host for three months that way. Native
// production builds therefore compare both files first and stop on any
// difference that is not listed here.
const EXPECTED_DIFFERENCES = new Set([
  "name",
  // Each app has its own restricted Firebase key.
  "keys.firebaseConfig.apiKey",
  // Browsers only; the apps use native push.
  "webPush.vapidKey",
  // Native only.
  "features.mapGlassBlur",
]);

const NATIVE_PLATFORMS = ["ios", "android"];

/** Bundles and evaluates one environment file. */
async function loadEnvironment(file) {
  if (!existsSync(file)) throw new Error(`Environment file not found: ${file}`);
  // Loaded here, so web builds do not depend on it.
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [file],
    bundle: true,
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  const source = Buffer.from(result.outputFiles[0].contents).toString("base64");
  return (await import(`data:text/javascript;base64,${source}`)).environment;
}

function flatten(value, prefix = "", entries = new Map()) {
  for (const [key, child] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (child && typeof child === "object") flatten(child, name, entries);
    else entries.set(name, child);
  }
  return entries;
}

/** Setting names, never values: some of them are keys. */
export function environmentDrift(native, web) {
  const nativeValues = flatten(native);
  const webValues = flatten(web);
  return [...new Set([...nativeValues.keys(), ...webValues.keys()])]
    .filter((name) => !EXPECTED_DIFFERENCES.has(name))
    // A feature flag that is missing is off.
    .filter((name) => (nativeValues.get(name) ?? false) !== (webValues.get(name) ?? false))
    .sort();
}

/** Throws when a native production build would ship settings the web no longer uses. */
export async function assertNativeEnvironments(repoRoot, configurations) {
  const directory = path.join(repoRoot, "src", "environments");
  for (const platform of NATIVE_PLATFORMS.filter((name) => configurations.includes(name))) {
    const file = path.join(directory, `environment.${platform}.ts`);
    const drift = environmentDrift(
      await loadEnvironment(file),
      await loadEnvironment(path.join(directory, "environment.production.ts")),
    );
    if (drift.length > 0) {
      throw new Error(
        `${file} differs from environment.production.ts in: ${drift.join(", ")}. ` +
          "Copy the production value, or list an intended difference in scripts/native-environment.mjs.",
      );
    }
  }
}
