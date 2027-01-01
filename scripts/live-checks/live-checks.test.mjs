import { test } from "node:test";
import assert from "node:assert/strict";
import {
  changedLineCount,
  definedSecretNames,
  diffFunctions,
  diffIndexes,
  diffSecretNames,
  indexKey,
  matchingRefs,
  parseFunctionExports,
  relativeImports,
  resolveModule,
} from "./drift-compare.mjs";
import { assertRenderedPage, CheckError, filesFromSitemapIndex, metaContent, onOrigin, pagesFromSitemap, runChecks } from "./smoke.mjs";

test("rules match ignores line endings and trailing whitespace only", () => {
  const live = "rules_version = '2';\nservice cloud.firestore {}\n";
  assert.deepEqual(
    matchingRefs(live, {
      "origin/development": "rules_version = '2';  \r\nservice cloud.firestore {}",
      "origin/main": "rules_version = '2';\nservice cloud.firestore { match /x {} }",
      missing: undefined,
    }),
    ["origin/development"],
  );
  assert.equal(changedLineCount("a\nb\nc", "a\nB\nc"), 2);
});

test("indexes compare the same in repo and API form, ignoring __name__", () => {
  const repo = {
    collectionGroup: "events",
    queryScope: "COLLECTION",
    fields: [
      { fieldPath: "published", order: "ASCENDING" },
      { fieldPath: "tags", arrayConfig: "CONTAINS" },
    ],
  };
  const live = {
    name: "projects/p/databases/(default)/collectionGroups/events/indexes/abc",
    queryScope: "COLLECTION",
    state: "READY",
    fields: [
      { fieldPath: "published", order: "ASCENDING" },
      { fieldPath: "tags", arrayConfig: "CONTAINS" },
      { fieldPath: "__name__", order: "ASCENDING" },
    ],
  };
  assert.equal(indexKey(repo), indexKey(live));
  const other = { ...repo, collectionGroup: "spots" };
  const building = { ...live, name: live.name.replace("events", "users"), state: "CREATING" };
  const diff = diffIndexes([repo, other, { ...repo, collectionGroup: "users" }], [live, building]);
  assert.deepEqual(diff.missing, [indexKey(other)]);
  assert.deepEqual(diff.extra, []);
  assert.deepEqual(diff.building, [`${indexKey(building)} [CREATING]`]);
});

test("Function exports are read from index.ts, without commented-out ones", () => {
  const { exports, unresolved } = parseFunctionExports(`
    export {
      countFollowersOnWrite,
      // retiredFunction,
      renamed as publicName,
    } from "./postFunctions";
    /* export { hidden } from "./hidden"; */
    export const inline = onCall(() => {});
    export * from "./everything";
  `);
  assert.deepEqual([...exports], [
    ["countFollowersOnWrite", "./postFunctions"],
    ["publicName", "./postFunctions"],
    ["inline", null],
  ]);
  assert.deepEqual(unresolved, ["./everything"]);
});

test("relative imports resolve to .ts files and index files", () => {
  const source = `
    import { a } from "./a";
    import type { B } from "../../src/db/schemas/B";
    export { c } from "./c/index.js";
    const lazy = await import("./lazy");
    import "./side-effect";
    import admin from "firebase-admin";
  `;
  assert.deepEqual(relativeImports(source).sort(), ["../../src/db/schemas/B", "./a", "./c/index.js", "./lazy", "./side-effect"]);
  const known = new Set(["functions/src/a.ts", "src/db/schemas/B.ts", "functions/src/c/index.ts"]);
  assert.equal(resolveModule("functions/src/x.ts", "./a", known), "functions/src/a.ts");
  assert.equal(resolveModule("functions/src/x.ts", "../../src/db/schemas/B", known), "src/db/schemas/B.ts");
  assert.equal(resolveModule("functions/src/x.ts", "./c/index.js", known), "functions/src/c/index.ts");
  assert.equal(resolveModule("functions/src/x.ts", "./missing", known), null);
});

test("Functions are missing, extra, failed or changed since their deploy", () => {
  const live = [
    { name: "kept", updateTime: "2026-12-01T00:00:00Z", state: "ACTIVE" },
    { name: "changedLater", updateTime: "2026-12-01T00:00:00Z", state: "ACTIVE" },
    { name: "retired", updateTime: "2026-01-01T00:00:00Z", state: "ACTIVE" },
    { name: "broken", updateTime: "2026-12-01T00:00:00Z", state: "FAILED" },
  ];
  const lastChange = new Map([
    ["kept", { time: Date.parse("2026-11-30T00:00:00Z"), file: "a.ts" }],
    ["changedLater", { time: Date.parse("2026-12-02T00:00:00Z"), file: "b.ts" }],
  ]);
  const diff = diffFunctions(["kept", "changedLater", "broken", "brandNew"], live, lastChange);
  assert.deepEqual(diff.missing, ["brandNew"]);
  assert.deepEqual(diff.extra, ["retired"]);
  assert.deepEqual(diff.failed, ["broken [FAILED]"]);
  assert.deepEqual(diff.stale.map((fn) => [fn.name, fn.file]), [["changedLater", "b.ts"]]);
});

test("Worker secret differences skip known ones but keep their reason", () => {
  const expected = [{ worker: "staging", secret: "OLD", reason: "to delete" }];
  assert.deepEqual(diffSecretNames(["A", "OLD", "NEW"], ["A"], "staging", expected), {
    unexpected: ["NEW"],
    expected: [{ name: "OLD", reason: "to delete" }],
  });
  assert.deepEqual(diffSecretNames(["A"], ["A", "OLD"], "production", expected), { unexpected: [], expected: [] });
});

test("declared secrets are found, commented-out ones are not", () => {
  assert.deepEqual(
    definedSecretNames([
      'const a = defineSecret("STRIPE_KEY");',
      '// const b = defineSecret("OLD_KEY");\nconst c = defineSecret( "RESEND_API_KEY" );',
    ]),
    ["RESEND_API_KEY", "STRIPE_KEY"],
  );
});

test("smoke test picks Spot and event pages from the sitemap and moves them to the target", () => {
  const xml = `<urlset>
    <url><loc>https://pkspot.app/en/map</loc></url>
    <url><loc>https://pkspot.app/de-CH/map/spots/josefhalle</loc></url>
    <url><loc>https://pkspot.app/en/events/swissjam25</loc></url>
    <url><loc>https://pkspot.app/en/map/communities/zuerich</loc></url>
    <url><loc>https://pkspot.app/en/map/spots/cut-off-in-the-midd`;
  assert.deepEqual(pagesFromSitemap(xml), {
    spots: ["https://pkspot.app/de-CH/map/spots/josefhalle"],
    events: ["https://pkspot.app/en/events/swissjam25"],
  });
  assert.equal(
    onOrigin("https://pkspot.app/en/events/swissjam25?x=1", "https://test.pkspot.app"),
    "https://test.pkspot.app/en/events/swissjam25?x=1",
  );
});

test("smoke test follows a sitemap index to its files", () => {
  const index = `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <sitemap><loc>https://pkspot.app/sitemap-pages-1.xml</loc></sitemap>
    <sitemap><loc>https://pkspot.app/sitemap-communities-1.xml</loc></sitemap>
    <sitemap><loc>https://pkspot.app/sitemap-events-1.xml</loc></sitemap>
    <sitemap><loc>https://pkspot.app/sitemap-spots-1.xml</loc></sitemap></sitemapindex>`;
  assert.deepEqual(filesFromSitemapIndex(index), [
    "https://pkspot.app/sitemap-pages-1.xml",
    "https://pkspot.app/sitemap-communities-1.xml",
    "https://pkspot.app/sitemap-events-1.xml",
    "https://pkspot.app/sitemap-spots-1.xml",
  ]);
  assert.deepEqual(filesFromSitemapIndex("<urlset><url><loc>https://pkspot.app/en/map</loc></url></urlset>"), []);
});

test("a rendered page needs a title, a heading and og:title", () => {
  const page = `<html><head><title>Josefhalle - PK Spot</title>
    <meta property="og:title" content="Josefhalle">
    <meta property="og:image" content="https://example.com/card?kind=spot&amp;id=1"></head>
    <body><app-root><h1>Josefhalle</h1></app-root></body></html>`;
  assert.equal(assertRenderedPage(page, "spot"), "Josefhalle - PK Spot");
  assert.equal(metaContent(page, "og:image"), "https://example.com/card?kind=spot&id=1");
  assert.throws(() => assertRenderedPage(page.replace(/<h1>.*<\/h1>/u, ""), "spot"), CheckError);
});

test("one failing check does not stop the others", async () => {
  const lines = [];
  const failures = await runChecks(
    [
      { name: "first", run: async () => { throw new CheckError("status 500"); } },
      { name: "second", run: async () => {} },
    ],
    (line) => lines.push(line),
  );
  assert.deepEqual(failures, ["first"]);
  assert.match(lines[0], /^✗ first: status 500$/u);
  assert.match(lines[1], /^✓ second/u);
});
