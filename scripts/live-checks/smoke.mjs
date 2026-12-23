#!/usr/bin/env node
// Read-only smoke test of a live site: a dozen requests that show whether a
// deploy works for visitors. It writes nothing, signs in as nobody, and picks
// the Spot and event it opens from the live sitemap instead of fixed IDs.
//
//   npm run smoke                        # production, https://pkspot.app
//   npm run smoke -- --target staging    # https://test.pkspot.app
//
// Run it from the branch that is deployed there (main for production,
// development for staging): the checks describe what that branch ships.
// Run it from a home or office connection, not from a CI runner: the
// firewall challenges requests from datacenters, and every page check then
// fails with status 403.

import { fileURLToPath } from "node:url";

export const TARGETS = {
  production: { origin: "https://pkspot.app", firebaseProject: "parkour-base-project" },
  staging: { origin: "https://test.pkspot.app", firebaseProject: "parkour-base-project" },
};
const SEARCH_HEALTH_URL = "https://search.pkspot.app/health";
const TIMEOUT_MS = 20_000;
// Sitemap files are tens of MB; the first few MB hold enough Spots and events.
const SITEMAP_READ_LIMIT = 6 * 1024 * 1024;
const USER_AGENT = "PKSpotSmokeTest/1.0 (+https://pkspot.app)";

export class CheckError extends Error {}

export function expect(condition, message) {
  if (!condition) throw new CheckError(message);
}

/** Sitemap URLs point at production; move them onto the target's origin. */
export function onOrigin(url, origin) {
  const parsed = new URL(url);
  return `${origin}${parsed.pathname}${parsed.search}`;
}

/** The files a sitemap index lists; empty for a plain sitemap. */
export function filesFromSitemapIndex(xml) {
  if (!/<sitemapindex[\s>]/u.test(xml)) return [];
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1].trim());
}

/** Spot and event page URLs from (the start of) a sitemap. */
export function pagesFromSitemap(xml) {
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1].trim());
  return {
    spots: locs.filter((loc) => /\/[a-z]{2}(?:-[A-Z]{2})?\/map\/spots\/[^/?#]+$/u.test(loc)),
    events: locs.filter((loc) => /\/[a-z]{2}(?:-[A-Z]{2})?\/events\/[^/?#]+$/u.test(loc)),
  };
}

export function metaContent(html, property) {
  const tag = html.match(new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*>`, "iu"))?.[0];
  const content = tag?.match(/content=["']([^"']*)["']/iu)?.[1];
  return content
    ?.replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&");
}

/** A rendered page is real when it has a title, a heading and its own og:title. */
export function assertRenderedPage(html, label) {
  expect(/<app-root[\s>]/u.test(html), `${label}: no <app-root>`);
  const title = html.match(/<title>([^<]*)<\/title>/iu)?.[1]?.trim();
  expect(title, `${label}: empty <title>`);
  expect(/<h1[\s>]/iu.test(html), `${label}: no <h1>, the server render probably failed`);
  expect(metaContent(html, "og:title"), `${label}: no og:title`);
  return title;
}

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

async function request(url, options = {}) {
  return fetch(url, {
    redirect: "manual",
    ...options,
    headers: { "User-Agent": USER_AGENT, ...options.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

async function readStart(response, limit) {
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).toString("utf8");
}

export function smokeChecks(target) {
  const { origin, firebaseProject } = target;
  const state = {};
  return [
    {
      name: "Home redirects to a language",
      async run() {
        const response = await request(`${origin}/`);
        expect([301, 302, 307, 308].includes(response.status), `status ${response.status}`);
        const location = response.headers.get("location") ?? "";
        expect(/\/[a-z]{2}(?:-[A-Z]{2})?\/?$/u.test(location), `redirects to ${location}`);
      },
    },
    {
      name: "Start page renders",
      async run() {
        const response = await request(`${origin}/en/map`);
        expect(response.status === 200, `status ${response.status}`);
        state.startHtml = await response.text();
        expect(/<app-root[\s>]/u.test(state.startHtml), "no <app-root>");
      },
    },
    {
      name: "App bundle loads",
      async run() {
        const script = state.startHtml?.match(/<script[^>]+src=["']([^"']+\.js)["']/u)?.[1];
        expect(script, "no script tag on the start page");
        const response = await request(new URL(script, `${origin}/en/`).toString());
        expect(response.status === 200, `${script}: status ${response.status}`);
        expect(/javascript/u.test(response.headers.get("content-type") ?? ""), `${script}: not JavaScript`);
        await response.body?.cancel();
      },
    },
    {
      name: "robots.txt lists the sitemap",
      async run() {
        const response = await request(`${origin}/robots.txt`);
        expect(response.status === 200, `status ${response.status}`);
        state.sitemapUrl = (await response.text()).match(/^Sitemap:\s*(\S+)/imu)?.[1];
        expect(state.sitemapUrl, "no Sitemap line");
      },
    },
    {
      name: "Sitemap lists Spots and events",
      async run() {
        const response = await request(state.sitemapUrl, { redirect: "follow" });
        expect(response.status === 200, `status ${response.status}`);
        const xml = await readStart(response, SITEMAP_READ_LIMIT);
        state.pages = pagesFromSitemap(xml);
        for (const file of filesFromSitemapIndex(xml)) {
          const part = await request(file, { redirect: "follow" });
          expect(part.status === 200, `${file}: status ${part.status}`);
          const pages = pagesFromSitemap(await readStart(part, SITEMAP_READ_LIMIT));
          state.pages.spots.push(...pages.spots);
          state.pages.events.push(...pages.events);
        }
        expect(state.pages.spots.length > 0, "no Spot pages in the first part");
        expect(state.pages.events.length > 0, "no event pages in the first part");
      },
    },
    {
      name: "A Spot page renders",
      async run() {
        const url = onOrigin(pick(state.pages.spots), origin);
        const response = await request(url);
        expect(response.status === 200, `${url}: status ${response.status}`);
        const html = await response.text();
        assertRenderedPage(html, url);
        state.ogImage = metaContent(html, "og:image");
        state.detail = url;
      },
    },
    {
      name: "Its share image loads",
      async run() {
        expect(state.ogImage, `${state.detail}: no og:image`);
        const response = await request(state.ogImage, { redirect: "follow", headers: { Range: "bytes=0-1023" } });
        expect([200, 206].includes(response.status), `${state.ogImage}: status ${response.status}`);
        expect(/^image\//u.test(response.headers.get("content-type") ?? ""), `${state.ogImage}: not an image`);
        await response.body?.cancel();
      },
    },
    {
      name: "An event page renders",
      async run() {
        const url = onOrigin(pick(state.pages.events), origin);
        const response = await request(url);
        expect(response.status === 200, `${url}: status ${response.status}`);
        assertRenderedPage(await response.text(), url);
      },
    },
    {
      name: "The latest release page renders",
      async run() {
        const list = await request(`${origin}/en/releases`);
        expect(list.status === 200, `/en/releases: status ${list.status}`);
        const link = (await list.text()).match(/href=["']([^"']*\/releases\/[\d.]+)["']/u)?.[1];
        expect(link, "/en/releases: no link to a release");
        const url = new URL(link.replace(/^\/releases\//u, "/en/releases/"), origin).toString();
        const response = await request(url);
        expect(response.status === 200, `${url}: status ${response.status}`);
        assertRenderedPage(await response.text(), url);
      },
    },
    {
      name: "Unknown pages return 404",
      async run() {
        const response = await request(`${origin}/en/smoke-test-page-that-does-not-exist`);
        expect(response.status === 404, `status ${response.status}`);
        await response.body?.cancel();
      },
    },
    {
      name: "Calendar feed",
      async run() {
        const response = await request(`${origin}/calendar/events.ics?country=ch`);
        expect(response.status === 200, `status ${response.status}`);
        expect(/text\/calendar/u.test(response.headers.get("content-type") ?? ""), "not text/calendar");
        const body = await response.text();
        expect(body.startsWith("BEGIN:VCALENDAR") && body.trimEnd().endsWith("END:VCALENDAR"), "not a complete calendar");
      },
    },
    {
      name: "Geo region token",
      async run() {
        const response = await request(`${origin}/api/geo-token`);
        expect(response.status === 200, `status ${response.status}`);
        const body = await response.json();
        expect(typeof body.token === "string" && body.token.length > 20, "no token");
        expect(typeof body.country === "string", "no country");
      },
    },
    {
      name: "Push service worker",
      async run() {
        const response = await request(`${origin}/firebase-messaging-sw.js`);
        expect(response.status === 200, `status ${response.status}`);
        expect(/javascript/u.test(response.headers.get("content-type") ?? ""), "not JavaScript");
        await response.body?.cancel();
      },
    },
    {
      name: "Search is up",
      async run() {
        const response = await request(SEARCH_HEALTH_URL);
        expect(response.status === 200, `status ${response.status}`);
        expect((await response.json()).ok === true, "not ok");
      },
    },
    {
      name: "Firestore public read",
      async run() {
        const response = await request(
          `https://firestore.googleapis.com/v1/projects/${firebaseProject}/databases/(default)/documents/spots?pageSize=1&mask.fieldPaths=name`,
        );
        expect(response.status === 200, `status ${response.status}`);
        expect((await response.json()).documents?.length === 1, "no Spot returned");
      },
    },
  ];
}

export async function runChecks(checks, log = console.log) {
  const failures = [];
  for (const check of checks) {
    const started = Date.now();
    try {
      await check.run();
      log(`✓ ${check.name} (${Date.now() - started} ms)`);
    } catch (error) {
      failures.push(check.name);
      log(`✗ ${check.name}: ${error instanceof CheckError ? error.message : error.message ?? error}`);
    }
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const targetName = args[args.indexOf("--target") + 1] ?? "production";
  const target = TARGETS[args.includes("--target") ? targetName : "production"];
  if (!target) {
    console.error(`Unknown target. Use one of: ${Object.keys(TARGETS).join(", ")}`);
    process.exit(2);
  }
  console.log(`Smoke test: ${target.origin}\n`);
  const failures = await runChecks(smokeChecks(target));
  console.log(failures.length ? `\n${failures.length} check(s) failed.` : "\nAll checks passed.");
  process.exitCode = failures.length ? 1 : 0;
}
