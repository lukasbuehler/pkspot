// Pure comparison helpers for `drift.mjs`. They take what is live and what the
// repo says, and return the differences; all network and git access stays in
// the CLI so these can be unit tested.

/** Line endings and trailing whitespace never count as drift. */
export function normalizeRules(source) {
  return String(source ?? "")
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

/** Returns the refs whose rules file matches the live ruleset. */
export function matchingRefs(liveSource, sourcesByRef) {
  const live = normalizeRules(liveSource);
  return Object.entries(sourcesByRef)
    .filter(([, source]) => source !== undefined && normalizeRules(source) === live)
    .map(([ref]) => ref);
}

/** Counts lines that differ, so a report can say how far apart two files are. */
export function changedLineCount(a, b) {
  const left = normalizeRules(a).split("\n");
  const right = normalizeRules(b).split("\n");
  const counts = new Map();
  for (const line of left) counts.set(line, (counts.get(line) ?? 0) + 1);
  let shared = 0;
  for (const line of right) {
    const n = counts.get(line) ?? 0;
    if (n > 0) {
      shared += 1;
      counts.set(line, n - 1);
    }
  }
  return left.length + right.length - 2 * shared;
}

function fieldKey(field) {
  if (field.order) return `${field.fieldPath}:${field.order}`;
  if (field.arrayConfig) return `${field.fieldPath}:array-${field.arrayConfig}`;
  if (field.vectorConfig) return `${field.fieldPath}:vector-${field.vectorConfig.dimension}`;
  return `${field.fieldPath}:?`;
}

/**
 * One key for an index in either `firestore.indexes.json` or Firestore Admin
 * API form. The API appends the implicit `__name__` field; the repo leaves it
 * out, so it is dropped here.
 */
export function indexKey(index) {
  const collectionGroup =
    index.collectionGroup ?? /\/collectionGroups\/([^/]+)\//u.exec(index.name ?? "")?.[1] ?? "?";
  const fields = (index.fields ?? []).filter((field) => field.fieldPath !== "__name__");
  return `${collectionGroup} (${index.queryScope ?? "COLLECTION"}) ${fields.map(fieldKey).join(", ")}`;
}

export function diffIndexes(repoIndexes, liveIndexes) {
  const repo = new Set(repoIndexes.map(indexKey));
  const live = new Map(liveIndexes.map((index) => [indexKey(index), index]));
  return {
    missing: [...repo].filter((key) => !live.has(key)).sort(),
    // `firebase deploy` keeps indexes that left the repo unless run with --force.
    extra: [...live.keys()].filter((key) => !repo.has(key)).sort(),
    building: [...live]
      .filter(([key, index]) => repo.has(key) && index.state && index.state !== "READY")
      .map(([key, index]) => `${key} [${index.state}]`)
      .sort(),
  };
}

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/(^|[^:])\/\/.*$/gmu, "$1");
}

/**
 * Exported Function names and the module each comes from, read from
 * `functions/src/index.ts`. `export * from` cannot be resolved without the
 * compiler, so it is reported instead of guessed.
 */
export function parseFunctionExports(indexSource) {
  const source = stripComments(indexSource);
  const exports = new Map();
  const unresolved = [];
  for (const match of source.matchAll(/export\s*\{([^}]*)\}\s*(?:from\s*["']([^"']+)["'])?/gu)) {
    for (const part of match[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/u).pop()?.trim();
      if (name) exports.set(name, match[2] ?? null);
    }
  }
  for (const match of source.matchAll(/export\s+(?:const|function|let)\s+([A-Za-z_$][\w$]*)/gu)) {
    exports.set(match[1], null);
  }
  for (const match of source.matchAll(/export\s*\*\s*from\s*["']([^"']+)["']/gu)) {
    unresolved.push(match[1]);
  }
  return { exports, unresolved };
}

/** Relative module specifiers a TypeScript file imports or re-exports. */
export function relativeImports(source) {
  const specifiers = new Set();
  const patterns = [
    /(?:import|export)\s[^;]*?from\s*["'](\.{1,2}\/[^"']+)["']/gu,
    /import\s*\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/gu,
    /import\s*["'](\.{1,2}\/[^"']+)["']/gu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[1]);
  }
  return [...specifiers];
}

/** Resolves a relative specifier the way `tsc` does for this repo's files. */
export function resolveModule(fromFile, specifier, knownFiles) {
  const base = fromFile.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "..") base.pop();
    else if (part !== ".") base.push(part);
  }
  const path = base.join("/");
  const stem = path.replace(/\.(js|mjs|cjs)$/u, "");
  for (const candidate of [path, `${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`, `${stem}.json`]) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

/**
 * Compares repo Functions with deployed ones. `lastChange` maps a Function
 * name to the newest commit that touched any file it imports.
 */
export function diffFunctions(repoNames, liveFunctions, lastChange = new Map()) {
  const live = new Map(liveFunctions.map((fn) => [fn.name, fn]));
  const repo = new Set(repoNames);
  const stale = [];
  for (const name of repo) {
    const deployed = live.get(name);
    const change = lastChange.get(name);
    if (!deployed || !change) continue;
    if (change.time > Date.parse(deployed.updateTime)) {
      stale.push({ name, deployed: deployed.updateTime, ...change });
    }
  }
  return {
    missing: [...repo].filter((name) => !live.has(name)).sort(),
    extra: [...live.keys()].filter((name) => !repo.has(name)).sort(),
    failed: liveFunctions.filter((fn) => fn.state && fn.state !== "ACTIVE").map((fn) => `${fn.name} [${fn.state}]`),
    stale: stale.sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Secret names one Worker has and its counterpart lacks, minus known differences. */
export function diffSecretNames(names, counterpartNames, worker, expected = []) {
  const counterpart = new Set(counterpartNames);
  const known = new Map(
    expected.filter((entry) => entry.worker === worker).map((entry) => [entry.secret, entry.reason]),
  );
  const onlyHere = names.filter((name) => !counterpart.has(name)).sort();
  return {
    unexpected: onlyHere.filter((name) => !known.has(name)),
    expected: onlyHere.filter((name) => known.has(name)).map((name) => ({ name, reason: known.get(name) })),
  };
}

/** `defineSecret("NAME")` calls in Functions source. */
export function definedSecretNames(sources) {
  const names = new Set();
  for (const source of sources) {
    for (const match of stripComments(source).matchAll(/defineSecret\(\s*["']([A-Z0-9_]+)["']/gu)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}
