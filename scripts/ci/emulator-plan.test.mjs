import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import {
  BROWSER_SUITE,
  backendEntries,
  collectUsedFiles,
  listSuites,
  plan,
  planShards,
  readOrNull,
} from "./emulator-plan.mjs";

const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter(Boolean);
const scopeOf = (...changedFiles) =>
  plan({ changedFiles, trackedFiles, scripts, read: readOrNull }).scope;
const suitesOf = (shards) => shards.flatMap((shard) => shard.suites.split(" "));

test("a full run covers every suite of test:emulator exactly once", () => {
  const suites = listSuites(scripts);
  assert.ok(suites.length > 30);
  assert.deepEqual(suitesOf(planShards("full", suites)).sort(), [...suites].sort());
});

test("a new suite without a known duration still runs", () => {
  assert.ok(suitesOf(planShards("full", ["test:emulator:new", BROWSER_SUITE])).includes("test:emulator:new"));
});

test("a test:emulator step that cannot be split is an error, not a skipped suite", () => {
  assert.throws(() => listSuites({ "test:emulator": "npm run a && node b.js", a: "x" }));
  assert.throws(() => listSuites({ "test:emulator": "npm run missing" }));
});

test("runs that are not filtered, and empty diffs, run everything", () => {
  for (const changedFiles of [null, []]) {
    assert.equal(plan({ changedFiles, trackedFiles, scripts, read: readOrNull }).scope, "full");
  }
});

test("backend files run everything", () => {
  for (const file of [
    "functions/src/index.ts",
    "functions/package-lock.json",
    "firestore.rules",
    "firestore.indexes.json",
    "storage.rules",
    "firebase.json",
    "package.json",
    "package-lock.json",
    ".github/workflows/test.yml",
    "scripts/ci/emulator-plan.mjs",
    "scripts/run_firebase_with_local_java.js",
    "scripts/emulator_run_firestore_rules_security.js",
    // Imported by an emulator script, not named in package.json.
    "scripts/backfill_spot_time_updated.cjs",
    "scripts/testing/apple-jws-fixture.cjs",
    "scripts/share-cards/bundle.mjs",
    "src/db/schemas/SpotSchema.ts",
    "src/app/services/firebase/firestore/spots.service.ts",
    // Client code outside services/firebase that an emulator suite imports.
    "src/app/components/spot-map/SpotMapDataManager.ts",
    "src/app/services/consent.service.ts",
    "src/app/services/firebase/firestore/events.service.emulator.spec.ts",
    // Read from disk by the share card and image processing suites.
    "src/assets/banner_1200x630.png",
    "src/assets/events/swissjam/swissjam0.jpg",
    "src/test-setup.ts",
    "tsconfig.json",
  ]) {
    assert.equal(scopeOf(file), "full", file);
  }
});

test("a file no rule knows runs everything", () => {
  assert.equal(scopeOf("brand-new-folder/thing.txt"), "full");
  assert.equal(scopeOf("scripts/brand-new-script.mjs"), "full");
  assert.equal(scopeOf("README.md", "brand-new-folder/thing.txt"), "full");
});

test("app-only changes run the browser suite and nothing else", () => {
  for (const file of [
    "src/styles.scss",
    "src/theming/m3-theme.scss",
    "src/app/app.component.ts",
    "src/app/app.component.html",
    "src/app/components/marker/marker.component.scss",
    "src/locale/messages.de.xlf",
    "e2e/tests/profile-privacy-follow-requests.spec.ts",
    "e2e/fixtures/firebase-emulators.ts",
    "e2e/fixtures/google-maps-stub.browser.js",
    "playwright.config.ts",
  ]) {
    assert.equal(scopeOf(file), "browser", file);
  }
  const { shards } = plan({ changedFiles: ["src/styles.scss"], trackedFiles, scripts, read: readOrNull });
  assert.deepEqual(suitesOf(shards), [BROWSER_SUITE]);
});

test("one backend file among app and docs files runs everything", () => {
  assert.equal(scopeOf("README.md", "src/styles.scss", "firestore.rules"), "full");
});

test("docs, native projects and plain unit specs run no emulator suite", () => {
  const { scope, shards } = plan({
    changedFiles: [
      "README.md",
      ".agents/ui.md",
      "android/app/build.gradle",
      "ios/App/App/Info.plist",
      "fastlane/Fastfile",
      "mcp/package-lock.json",
      "Gemfile.lock",
      "scripts/build-mobile.js",
      "scripts/test-build-pipeline.mjs",
      "e2e/tests/home.spec.ts",
      "src/robots-txt.spec.ts",
    ],
    trackedFiles,
    scripts,
    read: readOrNull,
  });
  assert.equal(scope, "none");
  assert.deepEqual(shards, []);
});

test("a deleted file that something still names counts as used", () => {
  const sources = { "functions/src/a.ts": 'import "../../src/shared/gone";' };
  const files = new Set(["functions/src/a.ts", "src/shared/gone.ts"]);
  const used = collectUsedFiles(["functions/src/a.ts"], files, (file) => sources[file] ?? null);
  assert.ok(used.has("src/shared/gone.ts"));
});

test("a file loaded by its bare name from the same folder counts as used", () => {
  const files = new Set(trackedFiles);
  const used = collectUsedFiles(["e2e/fixtures/google-maps.ts"], files, readOrNull);
  assert.ok(used.has("e2e/fixtures/google-maps-stub.browser.js"));
});

test("the scan finds every file TypeScript resolves for the backend suites", () => {
  const files = new Set(trackedFiles);
  const entries = backendEntries(scripts, files);
  const used = collectUsedFiles(entries, files, readOrNull);
  const program = ts.createProgram(
    entries.filter((file) => /\.([cm]?[jt]s)$/.test(file)).map((file) => path.resolve(file)),
    {
      allowJs: true,
      allowImportingTsExtensions: true,
      maxNodeModuleJsDepth: 0,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noEmit: true,
      resolveJsonModule: true,
      types: [],
    }
  );
  const resolved = program
    .getSourceFiles()
    .map((source) => path.relative(process.cwd(), source.fileName).split(path.sep).join("/"))
    .filter((file) => files.has(file));
  assert.ok(resolved.length > 300);
  assert.deepEqual(resolved.filter((file) => !used.has(file)), []);
});
