// Checks that every Spot of a community can be reached from its page through
// plain links in the HTML that the server sends, as a crawler without
// JavaScript sees it. Run it by hand against a local build, staging or the
// live site; no CI job may fetch the live sites.
//
//   node scripts/live-checks/community-spot-links.mjs http://localhost:4000 madrid united-kingdom
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

const [baseUrl, ...slugs] = process.argv.slice(2);
if (!baseUrl || !slugs.length) {
  console.error("Usage: community-spot-links.mjs <base URL> <community slug>…");
  process.exit(2);
}

const documents =
  "https://firestore.googleapis.com/v1/projects/parkour-base-project/databases/(default)/documents";

async function field(path, ...names) {
  const response = await fetch(`${documents}/${path}`);
  assert.equal(response.status, 200, `${path} should exist`);
  let value = { mapValue: await response.json() };
  for (const name of names) value = value?.mapValue?.fields?.[name];
  return value?.stringValue ?? Number(value?.integerValue ?? value?.doubleValue);
}

/** Links of real <a> elements; data inside scripts does not count. */
function linksOf(html) {
  const markup = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return [...markup.matchAll(/<a\b[^>]*?\shref="([^"]+)"/gi)].map(([, href]) =>
    new URL(href.replaceAll("&amp;", "&"), `${baseUrl}/en/`).pathname,
  );
}

let failed = false;
for (const slug of slugs) {
  try {
    const key = await field(`community_slugs/${slug}`, "communityKey");
    const expected = await field(`community_pages/${key}`, "counts", "totalSpots");
    const first = `/en/map/communities/${slug}`;
    const open = [first];
    const seen = new Set(open);
    const spots = new Map();
    const sizes = [];
    const times = [];
    for (let path; (path = open.shift()); ) {
      const start = performance.now();
      const response = await fetch(baseUrl + path, { redirect: "manual" });
      const html = await response.text();
      times.push(performance.now() - start);
      assert.equal(response.status, 200, `${path} should answer 200`);
      const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
      assert.equal(
        canonical && new URL(canonical).pathname,
        path,
        `${path} should be canonical to itself`,
      );
      assert.doesNotMatch(html, /<meta name="robots" content="[^"]*noindex/, path);
      sizes.push([html.length, gzipSync(html).length]);
      for (const link of linksOf(html)) {
        const spot = link.match(/^\/en\/map\/spots\/([^/]+)$/)?.[1];
        if (spot) spots.set(spot, path);
        if (link.startsWith(`${first}/page/`) && !seen.has(link)) {
          seen.add(link);
          open.push(link);
        }
      }
    }
    const kb = (index) => `${Math.round(Math.max(...sizes.map((size) => size[index])) / 1024)} KB`;
    console.log(
      `${slug}: ${spots.size} of ${expected} Spots linked on ${seen.size} page(s), ` +
        `largest page ${kb(0)} (${kb(1)} gzip), slowest ${Math.round(Math.max(...times))} ms`,
    );
    assert.ok(spots.size >= expected, `${slug}: ${expected - spots.size} Spots have no link`);
  } catch (error) {
    failed = true;
    console.error(`${slug}: ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
