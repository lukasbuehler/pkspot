#!/usr/bin/env node
// Compares what is deployed with what the repo says, read-only:
//   - Firestore and Storage rules, Firestore indexes, Functions and the
//     secrets they declare, in the Firebase project;
//   - Worker secret names, staging against production;
//   - whether the production Worker was deployed after the latest `main` commit.
//
// It needs `gcloud` signed in with read access to the project and `wrangler`
// signed in to the Cloudflare account. It never deploys or changes anything.
//
//   npm run drift                       # backend against origin/development
//   npm run drift -- --ref origin/main  # what production web runs
//   npm run drift -- --skip-workers     # without Cloudflare
//
// Exit code 1 means drift (something is missing or differs); warnings alone
// exit 0.

import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  changedLineCount,
  definedSecretNames,
  diffFunctions,
  diffIndexes,
  diffSecretNames,
  matchingRefs,
  parseFunctionExports,
  relativeImports,
  resolveModule,
} from "./drift-compare.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// One entry per backend. When staging moves to its own Firebase project, add
// it here with `ref: "origin/development"` and point production at main.
const BACKENDS = [{ label: "Firebase", project: "parkour-base-project" }];

// Front and renderer Workers come in staging/production pairs.
const WORKER_PAIRS = [
  ["pkspot-web-staging", "pkspot-web-production"],
  ["pkspot-ssr-staging", "pkspot-ssr-production"],
];

// Differences that are known and on a checklist. Each needs a reason, and
// should be removed once the checklist item is done.
// Functions in the repo that are deliberately not deployed yet. Each needs a
// reason; remove the entry once it is deployed.
const EXPECTED_UNDEPLOYED_FUNCTIONS = [
  {
    name: "mintCloudflareSsrAppCheckToken",
    reason: "SSR App Check: deploy after the broker secret is replaced (docs/deployment/infrastructure.md)",
  },
];

// Deployed Functions that left the repo but must keep running, for example
// because released app builds still rely on them.
const EXPECTED_EXTRA_FUNCTIONS = [
  {
    name: "cleanupOnUserDelete",
    reason:
      "old app builds rely on it; delete only after cleanupOnUserDocumentDelete and cleanupDeletedAccounts are live (docs/deployment/backend.md)",
  },
];

const EXPECTED_SECRET_DIFFERENCES = [
  {
    worker: "pkspot-web-staging",
    secret: "PKSPOT_SSR_APP_CHECK_BROKER_SECRET",
    reason: "leftover from the Worker split, to delete (docs/deployment/infrastructure.md)",
  },
];

// The production Worker deploys from main through Workers Builds within
// minutes; allow for a slow build before warning.
const WEB_DEPLOY_GRACE_MS = 60 * 60 * 1000;

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};
const ref = option("--ref", "origin/development");
const skipWorkers = args.includes("--skip-workers");
const skipFirebase = args.includes("--skip-firebase");

const results = [];
const report = (status, area, message, details = []) => results.push({ status, area, message, details });

function git(...gitArgs) {
  return execFileSync("git", gitArgs, { cwd: repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function gitShow(atRef, file) {
  try {
    return git("show", `${atRef}:${file}`);
  } catch {
    return undefined;
  }
}

/** Reads many files at one ref with a single `git cat-file --batch`. */
function readFilesAt(atRef, files) {
  if (files.length === 0) return new Map();
  const output = spawnSync("git", ["cat-file", "--batch"], {
    cwd: repoRoot,
    input: files.map((file) => `${atRef}:${file}`).join("\n") + "\n",
    maxBuffer: 256 * 1024 * 1024,
  }).stdout;
  const contents = new Map();
  let offset = 0;
  for (const file of files) {
    const headerEnd = output.indexOf(10, offset);
    const header = output.subarray(offset, headerEnd).toString();
    offset = headerEnd + 1;
    if (header.endsWith(" missing")) continue;
    const size = Number(header.split(" ")[2]);
    contents.set(file, output.subarray(offset, offset + size).toString());
    offset += size + 1;
  }
  return contents;
}

let cachedToken;
function gcloudToken() {
  cachedToken ??= execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8" }).trim();
  return cachedToken;
}

async function googleGet(url, project) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${gcloudToken()}`, "x-goog-user-project": project },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${response.status} ${body.error?.message ?? url}`);
  return body;
}

async function googleList(url, project, key) {
  const items = [];
  let pageToken;
  do {
    const pageUrl = new URL(url);
    if (pageToken) pageUrl.searchParams.set("pageToken", pageToken);
    const body = await googleGet(pageUrl, project);
    items.push(...(body[key] ?? []));
    pageToken = body.nextPageToken;
  } while (pageToken);
  return items;
}

async function checkRules(project) {
  const releases = await googleList(`https://firebaserules.googleapis.com/v1/projects/${project}/releases`, project, "releases");
  const targets = [
    { label: "Firestore rules", file: "firestore.rules", match: (name) => name.endsWith("/cloud.firestore") },
    { label: "Storage rules", file: "storage.rules", match: (name) => name.includes("/firebase.storage/") },
  ];
  for (const target of targets) {
    const release = releases.find((entry) => target.match(entry.name));
    if (!release) {
      report("drift", target.label, "no live release found");
      continue;
    }
    const ruleset = await googleGet(`https://firebaserules.googleapis.com/v1/${release.rulesetName}`, project);
    const live = ruleset.source?.files?.map((file) => file.content).join("\n") ?? "";
    const released = release.updateTime.slice(0, 10);
    const refs = { [ref]: gitShow(ref, target.file), "origin/main": gitShow("origin/main", target.file) };
    const matches = matchingRefs(live, refs);
    if (matches.includes(ref)) {
      report("ok", target.label, `match ${matches.join(" and ")} (released ${released})`);
    } else {
      const lines = changedLineCount(live, refs[ref]);
      const compared = [...new Set([ref, "origin/main"])].join(" nor ");
      const note = matches.length ? `match ${matches.join(", ")} but not ${ref}` : `match neither ${compared}`;
      report("drift", target.label, `${note}: ${lines} lines differ (released ${released})`, [
        `deploy: npx firebase deploy --only ${target.file === "firestore.rules" ? "firestore:rules" : "storage"}`,
      ]);
    }
  }
}

async function checkIndexes(project) {
  const repo = JSON.parse(gitShow(ref, "firestore.indexes.json") ?? "{}").indexes ?? [];
  const live = await googleList(
    `https://firestore.googleapis.com/v1/projects/${project}/databases/(default)/collectionGroups/-/indexes`,
    project,
    "indexes",
  );
  const diff = diffIndexes(repo, live);
  if (diff.missing.length) {
    report("drift", "Firestore indexes", `${diff.missing.length} in the repo are not deployed`, [
      ...diff.missing,
      "deploy: npx firebase deploy --only firestore:indexes",
    ]);
  } else {
    report("ok", "Firestore indexes", `all ${repo.length} are deployed`);
  }
  if (diff.building.length) report("warn", "Firestore indexes", `${diff.building.length} still building`, diff.building);
  if (diff.extra.length) {
    report("warn", "Firestore indexes", `${diff.extra.length} live indexes are not in the repo`, diff.extra);
  }
}

/**
 * The import graph of the exported Functions at `ref`: each Function's entry
 * module and every file it reaches through relative imports.
 */
function functionGraph(exportsByName) {
  const knownFiles = new Set(git("ls-tree", "-r", "--name-only", ref, "--", "functions/src", "src").split("\n").filter(Boolean));
  const entries = new Map();
  const imports = new Map();
  const sources = new Map();
  let frontier = new Set();
  for (const [name, module] of exportsByName) {
    const entry = module ? resolveModule("functions/src/index.ts", module, knownFiles) : null;
    entries.set(name, entry);
    if (entry) frontier.add(entry);
  }
  // Breadth-first, one batch read per level.
  while (frontier.size) {
    const read = readFilesAt(ref, [...frontier]);
    const next = new Set();
    for (const file of frontier) {
      const source = read.get(file) ?? "";
      sources.set(file, source);
      const resolved = relativeImports(source)
        .map((specifier) => resolveModule(file, specifier, knownFiles))
        .filter(Boolean);
      imports.set(file, resolved);
      for (const dependency of resolved) if (!imports.has(dependency)) next.add(dependency);
    }
    frontier = next;
  }
  const closureOf = (entry) => {
    const seen = new Set();
    const stack = [entry];
    while (stack.length) {
      const file = stack.pop();
      if (!file || seen.has(file)) continue;
      seen.add(file);
      stack.push(...(imports.get(file) ?? []));
    }
    return seen;
  };
  return { entries, sources, closureOf };
}

/** Newest commit at `ref` touching any file each Function imports. */
function functionLastChanges(graph, since) {
  // Newest change per file since the oldest deploy; older changes cannot be stale.
  const changes = new Map();
  let time = 0;
  for (const line of git("log", ref, `--since=${since}`, "--format=%x00%ct", "--name-only", "--", "functions/src", "functions/package.json", "src").split("\n")) {
    if (line.startsWith("\0")) time = Number(line.slice(1)) * 1000;
    else if (line && !changes.has(line)) changes.set(line, time);
  }
  // A dependency change in functions/package.json reaches every Function.
  const dependencyChange = changes.get("functions/package.json");
  const lastChange = new Map();
  for (const [name, entry] of graph.entries) {
    if (!entry) continue;
    let newest = dependencyChange ? { time: dependencyChange, file: "functions/package.json" } : undefined;
    for (const file of graph.closureOf(entry)) {
      const changed = changes.get(file);
      if (changed && (!newest || changed > newest.time)) newest = { time: changed, file };
    }
    if (newest) lastChange.set(name, newest);
  }
  return lastChange;
}

async function checkFunctions(project) {
  const indexSource = gitShow(ref, "functions/src/index.ts");
  if (!indexSource) {
    report("drift", "Functions", `functions/src/index.ts not found at ${ref}`);
    return;
  }
  const { exports, unresolved } = parseFunctionExports(indexSource);
  if (unresolved.length) report("warn", "Functions", "`export * from` cannot be checked", unresolved);
  const graph = functionGraph(exports);

  const live = (
    await googleList(`https://cloudfunctions.googleapis.com/v2/projects/${project}/locations/-/functions`, project, "functions")
  )
    .map((fn) => ({ name: fn.name.split("/").pop(), updateTime: fn.updateTime, state: fn.state }))
    // Firebase Extensions deploy and update their own `ext-*` Functions.
    .filter((fn) => !fn.name.startsWith("ext-"));
  const oldestDeploy = live.reduce((min, fn) => (fn.updateTime < min ? fn.updateTime : min), new Date().toISOString());
  const diff = diffFunctions([...exports.keys()], live, functionLastChanges(graph, oldestDeploy));

  const waiting = new Map(EXPECTED_UNDEPLOYED_FUNCTIONS.map((entry) => [entry.name, entry.reason]));
  for (const name of diff.missing.filter((fn) => waiting.has(fn))) {
    report("expected", "Functions", `${name} is not deployed: ${waiting.get(name)}`);
  }
  const missing = diff.missing.filter((fn) => !waiting.has(fn));
  if (missing.length) {
    report("drift", "Functions", `${missing.length} in the repo are not deployed`, [
      ...missing,
      `deploy: npx firebase deploy --only ${missing.map((name) => `functions:${name}`).join(",")}`,
    ]);
  } else {
    report("ok", "Functions", `all ${exports.size - waiting.size} expected are deployed`);
  }
  if (diff.stale.length) {
    // Grouped by the changed file: one shared schema often touches dozens.
    const byFile = new Map();
    for (const fn of diff.stale) byFile.set(fn.file, [...(byFile.get(fn.file) ?? []), fn]);
    report(
      "warn",
      "Functions",
      `${diff.stale.length} changed at ${ref} after their last deploy`,
      [...byFile]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([file, fns]) => {
          const changed = new Date(Math.max(...fns.map((fn) => fn.time))).toISOString().slice(0, 10);
          const names = fns.map((fn) => fn.name);
          return `${file} (changed ${changed}): ${names.length} Functions, e.g. ${names.slice(0, 4).join(", ")}`;
        }),
    );
  }
  if (diff.failed.length) report("drift", "Functions", `${diff.failed.length} are not active`, diff.failed);
  // Released app builds may still depend on a Function the repo dropped, so a
  // Function outside the repo is never "safe to delete" by itself.
  const keptOnPurpose = new Map(EXPECTED_EXTRA_FUNCTIONS.map((entry) => [entry.name, entry.reason]));
  for (const name of diff.extra.filter((fn) => keptOnPurpose.has(fn))) {
    report("expected", "Functions", `${name} is deployed but not in the repo: ${keptOnPurpose.get(name)}`);
  }
  const unexplained = diff.extra.filter((fn) => !keptOnPurpose.has(fn));
  if (unexplained.length) {
    report("warn", "Functions", `${unexplained.length} deployed Functions are not in the repo`, [
      ...unexplained,
      "check whether released app builds still call them before deleting; if they must stay, add them to EXPECTED_EXTRA_FUNCTIONS",
    ]);
  }

  await checkFunctionSecrets(project, graph, new Set(live.map((fn) => fn.name)));
}

/**
 * Secrets the exported Functions declare must exist, or their next deploy
 * fails. Code that no exported Function imports is not checked.
 */
async function checkFunctionSecrets(project, graph, liveNames) {
  const usedBy = new Map();
  for (const [name, entry] of graph.entries) {
    if (!entry) continue;
    for (const file of graph.closureOf(entry)) {
      for (const secret of definedSecretNames([graph.sources.get(file) ?? ""])) {
        usedBy.set(secret, [...(usedBy.get(secret) ?? []), name]);
      }
    }
  }
  const existing = new Set(
    (await googleList(`https://secretmanager.googleapis.com/v1/projects/${project}/secrets`, project, "secrets")).map((secret) =>
      secret.name.split("/").pop(),
    ),
  );
  const missing = [...usedBy.keys()].filter((name) => !existing.has(name)).sort();
  if (missing.length) {
    report(
      "drift",
      "Function secrets",
      `${missing.length} used by exported Functions do not exist; their deploys fail`,
      missing.map((secret) => {
        const users = usedBy.get(secret);
        const live = users.filter((name) => liveNames.has(name)).length;
        return `${secret}: ${users.slice(0, 4).join(", ")}${users.length > 4 ? ", …" : ""} (${live} of ${users.length} deployed)`;
      }),
    );
  } else {
    report("ok", "Function secrets", `all ${usedBy.size} used by exported Functions exist`);
  }
}

function wrangler(...wranglerArgs) {
  return execFileSync("npx", ["--no-install", "wrangler", ...wranglerArgs], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseJsonOutput(output) {
  const start = output.search(/[[{]/u);
  return JSON.parse(output.slice(start));
}

function checkWorkers() {
  for (const [staging, production] of WORKER_PAIRS) {
    const names = {
      [staging]: parseJsonOutput(wrangler("secret", "list", "--name", staging, "--format", "json")).map((secret) => secret.name),
      [production]: parseJsonOutput(wrangler("secret", "list", "--name", production, "--format", "json")).map((secret) => secret.name),
    };
    for (const [worker, counterpart] of [
      [production, staging],
      [staging, production],
    ]) {
      const diff = diffSecretNames(names[worker], names[counterpart], worker, EXPECTED_SECRET_DIFFERENCES);
      if (diff.unexpected.length) {
        report("drift", "Worker secrets", `${worker} has secrets ${counterpart} lacks`, [
          ...diff.unexpected,
          `set with: npx wrangler secret put <NAME> --name ${counterpart}`,
        ]);
      }
      for (const known of diff.expected) report("expected", "Worker secrets", `${worker} has ${known.name}: ${known.reason}`);
    }
    report("ok", "Worker secrets", `${staging} and ${production}: ${names[production].length} secrets each side, compared`);
  }

  const versions = parseJsonOutput(wrangler("versions", "list", "--name", "pkspot-web-production", "--json"));
  const lastBuild = versions
    .filter((version) => version.annotations?.["workers/triggered_by"] !== "secret")
    .map((version) => version.metadata?.created_on)
    .sort()
    .pop();
  const mainCommit = Number(git("log", "-1", "--format=%ct", "origin/main").trim()) * 1000;
  if (lastBuild && Date.parse(lastBuild) + WEB_DEPLOY_GRACE_MS < mainCommit) {
    report("warn", "Production web", `origin/main has commits newer than the last production Worker build (${lastBuild.slice(0, 16)})`, [
      "check Workers Builds for a failed build",
    ]);
  } else {
    report("ok", "Production web", `last production Worker build ${lastBuild?.slice(0, 16) ?? "unknown"} is not behind origin/main`);
  }
}

async function guarded(area, run) {
  try {
    await run();
  } catch (error) {
    report("error", area, `could not check: ${error.message.split("\n")[0]}`);
  }
}

if (!args.includes("--no-fetch")) {
  try {
    git("fetch", "--quiet", "origin", "main", "development");
  } catch {
    report("warn", "git", "fetch failed; comparing with local remote-tracking refs");
  }
}

for (const backend of BACKENDS) {
  if (skipFirebase) break;
  await guarded("Rules", () => checkRules(backend.project));
  await guarded("Firestore indexes", () => checkIndexes(backend.project));
  await guarded("Functions", () => checkFunctions(backend.project));
}
if (!skipWorkers) await guarded("Workers", async () => checkWorkers());

const symbols = { ok: "✓", warn: "!", drift: "✗", error: "?", expected: "–" };
console.log(`Drift check: ${BACKENDS.map((backend) => backend.project).join(", ")} against ${ref}\n`);
for (const result of results) {
  console.log(`${symbols[result.status]} ${result.area.padEnd(18)} ${result.message}`);
  for (const detail of result.details.slice(0, 25)) console.log(`    ${detail}`);
  if (result.details.length > 25) console.log(`    … and ${result.details.length - 25} more`);
}
const failed = results.filter((result) => result.status === "drift" || result.status === "error");
console.log(failed.length ? `\n${failed.length} problem(s) found.` : "\nNo drift found.");
process.exitCode = failed.length ? 1 : 0;
