/**
 * Decides which Firebase emulator suites a CI run needs and splits them into
 * parallel jobs. Used by the "Emulator Plan" job in .github/workflows/test.yml.
 * It has no dependencies, so that job needs no `npm ci`.
 *
 * Pushes, manual runs and PRs into `main` always run every suite. Only a PR
 * into another branch can run less, and only when every changed file is known
 * to be harmless:
 *
 * - `full`: a file the backend suites use, or any file no rule here knows.
 * - `browser`: only app files the backend suites do not load. The browser
 *   suite still runs, because it builds and drives the whole app.
 * - `none`: only files no emulator suite can load, such as docs.
 *
 * What the backend suites use is read from the code on every run, not from a
 * list that could go stale: see `collectUsedFiles`.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Runs the built app in Chromium; every other suite works without the app. */
export const BROWSER_SUITE = "test:emulator:profile-privacy";
export const BACKEND_SHARDS = 3;

/**
 * Seconds per suite on a GitHub runner (December 2026), only used to balance
 * the shards. A suite without an entry still runs, with the default weight.
 */
const SUITE_SECONDS = {
  "test:emulator:rules": 20,
  "test:emulator:training-logs": 35,
  "test:emulator:check-ins": 90,
  "test:emulator:training-summaries": 80,
  "test:emulator:spot-ranks": 20,
  "test:emulator:entity-localization": 20,
  "test:emulator:check-in-rollups": 20,
  "test:emulator:share-cards": 25,
  "test:share-cards": 20,
  "test:emulator:osm-amenities": 30,
  "test:emulator:event-rsvp": 105,
  "test:emulator:event-live-updates": 90,
  "test:emulator:event-communities": 50,
  "test:emulator:event-discovery": 20,
  "test:emulator:event-ownership-claims": 65,
  "test:emulator:event-registrations": 75,
  "test:emulator:notifications": 105,
  "test:emulator:follow-edges": 75,
  "test:emulator:media-reports": 80,
  "test:emulator:safety-cases": 65,
  "test:emulator:user-data-export": 85,
  "test:emulator:user-profiles": 50,
  "test:emulator:age-self-declaration": 20,
  "test:emulator:age-consent-revocation": 20,
  "test:emulator:community-edits": 105,
  "test:emulator:community-rebuild-queue": 20,
  "test:emulator:auth": 15,
  "test:emulator:account-deletion": 65,
  "test:emulator:storage": 15,
  "test:emulator:storage-images": 90,
  "test:emulator:user-flows": 50,
  "test:emulator:spot-edits": 65,
  "test:emulator:spot-edit-review": 20,
  "test:emulator:spot-saves": 85,
  "test:emulator:spot-creation": 90,
  "test:emulator:import-provenance": 55,
  "emulators:test:community": 70,
};
const DEFAULT_SUITE_SECONDS = 60;

/** Always count as used by the backend suites, whatever the code imports. */
const BACKEND_PATHS = [
  /^functions\//,
  /^firestore\.(rules|indexes\.json)$/,
  /^storage\.rules$/,
  /^firebase\.json$/,
  /^\.firebaserc$/,
  /^package(-lock)?\.json$/,
  /^\.github\/workflows\//,
  /^scripts\/(ci|share-cards)\//,
  /^src\/db\//,
  /^src\/app\/services\/firebase\//,
  /\.emulator\.spec\.ts$/,
];

/** No emulator suite can load these, unless the code names one of them. */
const UNRELATED_PATHS = [
  /\.md$/,
  /^(LICENSE|Gemfile|Gemfile\.lock|capacitor\.config\.ts)$/,
  /^\.(agents|githooks|vscode)\//,
  /^\.github\/ISSUE_TEMPLATE\//,
  /^\.(coderabbit\.yaml|editorconfig)$/,
  /^(android|ios|fastlane|architecture|asset-workspace|mcp)\//,
  /^scripts\/(architecture|icons|live-checks|store-screenshots|store-video)\//,
  // Native and Cloudflare builds, and the tests of the web build.
  /^scripts\/(build-mobile\.js|cloudflare-[\w.-]+|test-(build-pipeline|cloudflare-routes|crawler-render)\.mjs)$/,
  /^e2e\/(performance|visual)\//,
  /^e2e\/tests\//,
  // Emulator specs match BACKEND_PATHS first.
  /^(src|e2e)\/.*\.spec\.ts$/,
];

/** Reach the emulator suites only through the app that the browser suite runs. */
const APP_PATHS = [
  /^src\//,
  /^e2e\//,
  /^(server\.ts|test-server\.mjs|playwright\.config\.ts)$/,
];

/**
 * Templates and styles of the few components the backend suites load only as a
 * side effect of an import. Those suites never render them; the Build job
 * compiles them and the browser suite runs them.
 */
const APP_MARKUP = /^src\/app\/.*\.(html|scss|css)$/;

const SCANNED_FILE = /\.(ts|mts|cts|js|mjs|cjs)$/;
const matchesAny = (patterns, file) => patterns.some((pattern) => pattern.test(file));

/** The suites of the `test:emulator` script, the one list of what CI runs. */
export function listSuites(scripts) {
  return scripts["test:emulator"].split("&&").map((step) => {
    const suite = /^\s*npm run ([\w:-]+)\s*$/.exec(step)?.[1];
    if (!suite || !scripts[suite]) {
      throw new Error(`test:emulator has a step that CI cannot split: "${step.trim()}"`);
    }
    return suite;
  });
}

/**
 * Every file reachable from `entries`. Any quoted string that names a file in
 * the repository counts as a use, relative to the file or to the root. That
 * covers imports, type imports, `require`, templates and files read at
 * runtime. It may include too much, which only means more tests run.
 *
 * `files` must include the files the PR deletes, so a file that something
 * still names counts as used.
 */
export function collectUsedFiles(entries, files, read) {
  const used = new Set();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop();
    if (used.has(file) || !files.has(file)) continue;
    used.add(file);
    if (!SCANNED_FILE.test(file)) continue;
    const source = read(file);
    if (source === null) continue;
    for (const [, , name] of source.matchAll(/(["'`])([\w@./,+ ()[\]-]+)\1/g)) {
      const candidates = name.startsWith(".")
        ? moduleFiles(path.posix.join(path.posix.dirname(file), name))
        : // A bare name can be a file beside this one: `join(__dirname, "stub.js")`.
          [name, path.posix.join(path.posix.dirname(file), name)];
      queue.push(...candidates.filter((candidate) => files.has(candidate)));
    }
  }
  return used;
}

function moduleFiles(target) {
  const base = target.replace(/\/$/, "");
  const withoutJs = base.replace(/\.([cm]?)js$/, ".$1ts");
  return [
    base,
    withoutJs,
    ...["ts", "mts", "cts", "js", "mjs", "cjs", "json", "d.ts"].flatMap((extension) => [
      `${base}.${extension}`,
      `${base}/index.${extension}`,
    ]),
  ];
}

/** Files that the backend suites start from. */
export function backendEntries(scripts, files) {
  const commands = listSuites(scripts)
    .filter((suite) => suite !== BROWSER_SUITE)
    .map((suite) => scripts[suite])
    .join(" ");
  return [...files].filter(
    (file) =>
      /^(functions\/src|scripts\/share-cards)\//.test(file) ||
      ["src/test-setup.ts", "vite.config.mts", "tsconfig.json", "tsconfig.spec.json"].includes(file) ||
      commands.split(/[\s"]+/).includes(file)
  );
}

export function classify(file, { usedByBackend, usedByBrowserSuite }) {
  if (matchesAny(BACKEND_PATHS, file)) return "full";
  if (APP_MARKUP.test(file)) return "browser";
  if (usedByBackend.has(file)) return "full";
  if (usedByBrowserSuite.has(file)) return "browser";
  if (/^e2e\/tests\/profile-privacy-/.test(file)) return "browser";
  if (matchesAny(UNRELATED_PATHS, file)) return "none";
  if (matchesAny(APP_PATHS, file)) return "browser";
  return "full";
}

/** Splits suites into shards of similar length, longest suite first. */
export function shardSuites(suites, count) {
  const seconds = (suite) => SUITE_SECONDS[suite] ?? DEFAULT_SUITE_SECONDS;
  const shards = Array.from({ length: count }, () => ({ total: 0, suites: [] }));
  for (const suite of [...suites].sort((a, b) => seconds(b) - seconds(a))) {
    const shortest = shards.reduce((a, b) => (b.total < a.total ? b : a));
    shortest.total += seconds(suite);
    shortest.suites.push(suite);
  }
  return shards.filter((shard) => shard.suites.length > 0).map((shard) => shard.suites);
}

export function planShards(scope, suites) {
  const backend = suites.filter((suite) => suite !== BROWSER_SUITE);
  const shards = [];
  if (scope === "full") {
    shardSuites(backend, BACKEND_SHARDS).forEach((shard, index) =>
      shards.push({ name: `backend ${index + 1}`, browser: false, suites: shard.join(" ") })
    );
  }
  if (scope !== "none" && suites.includes(BROWSER_SUITE)) {
    shards.push({ name: "browser", browser: true, suites: BROWSER_SUITE });
  }
  return shards;
}

/** `changedFiles` is null when the run is not a PR that may be filtered. */
export function plan({ changedFiles, trackedFiles, scripts, read }) {
  const suites = listSuites(scripts);
  if (!changedFiles || changedFiles.length === 0) {
    return { scope: "full", files: [], shards: planShards("full", suites) };
  }
  const files = new Set([...trackedFiles, ...changedFiles]);
  const context = {
    usedByBackend: collectUsedFiles(backendEntries(scripts, files), files, read),
    usedByBrowserSuite: collectUsedFiles(
      scripts[BROWSER_SUITE]?.split(/[\s"]+/).filter((file) => files.has(file)) ?? [],
      files,
      read
    ),
  };
  const classified = changedFiles.map((file) => ({ file, scope: classify(file, context) }));
  const scope = ["full", "browser"].find((candidate) =>
    classified.some((entry) => entry.scope === candidate)
  ) ?? "none";
  return { scope, files: classified, shards: planShards(scope, suites) };
}

export function readOrNull(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null; // Deleted by the PR.
    throw error;
  }
}

const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);

function main() {
  // `--base <ref>` shows locally what a PR against that ref would run.
  const baseIndex = process.argv.indexOf("--base");
  const isFilteredPullRequest =
    process.env["GITHUB_EVENT_NAME"] === "pull_request" &&
    process.env["GITHUB_BASE_REF"] !== "main";
  // A PR run checks out GitHub's merge commit, whose first parent is the base.
  const range =
    baseIndex >= 0
      ? [`${process.argv[baseIndex + 1]}...HEAD`]
      : isFilteredPullRequest
        ? ["HEAD^1", "HEAD"]
        : null;

  const result = plan({
    // Without rename detection a moved file counts as both a deletion and an addition.
    changedFiles: range && git("diff", "--name-only", "--no-renames", "-z", ...range),
    trackedFiles: git("ls-files", "-z"),
    scripts: JSON.parse(readFileSync("package.json", "utf8")).scripts,
    read: readOrNull,
  });

  const lines = [
    `Emulator suites: ${result.scope}${range ? "" : " (this run is never filtered)"}`,
    ...result.shards.map((shard) => `- ${shard.name}: ${shard.suites}`),
    ...(range ? ["", "Changed files:"] : []),
    ...result.files.map(({ file, scope }) => `- ${scope}: ${file}`),
  ];
  console.log(lines.join("\n"));
  if (process.env["GITHUB_OUTPUT"]) {
    appendFileSync(process.env["GITHUB_OUTPUT"], `shards=${JSON.stringify(result.shards)}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
