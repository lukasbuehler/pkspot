import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { getCloudflareBuildProfile } from "./cloudflare-build-profiles.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const target = [...args].find(argument => argument.startsWith("--target="))?.slice("--target=".length);
const profile = getCloudflareBuildProfile(target);
if (!args.has("--skip-build")) {
  execFileSync(process.execPath, ["scripts/cloudflare-workers.mjs", "build", `--target=${target ?? "staging"}`], {
    cwd: root,
    stdio: "inherit",
  });
}

// These are public, read-only content fixtures, also used by the Express smoke suite.
// Use the same running isolate for every request to catch request-lifetime bugs.
const routes = [
  ["/en/map/spots/imax", /IMAX.*(?:London|Londres|Londra).*\| PK Spot/],
  ["/en/events", /Events \| PK Spot/],
  ["/en/events/swissjam25", /Swiss Jam 2025.*\| PK Spot/],
  ["/en/embedded/events/swissjam25", /Swiss Jam 2025.*\| PK Spot/],
  ["/en/about", /About \| PK Spot/],
  ["/en/privacy-policy", /Privacy Policy \| PK Spot/],
  ["/en/account", /Sign in \| PK Spot/],
  // Settings imports the image cropper, which needs blob URLs while loading.
  ["/en/settings", /Settings.*\| PK Spot/],
  ["/en/settings/account", /Settings.*\| PK Spot/],
];
const processes = [];
let checks = 0;

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function start(commandArgs, port, env = {}) {
  const child = spawn(process.execPath, commandArgs, {
    cwd: root,
    env: { ...process.env, ...env },
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const entry = { child, logs: "" };
  processes.push(entry);
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data) => {
      entry.logs = (entry.logs + data).slice(-50_000);
    });
  }
  child.on("error", (error) => {
    entry.logs += String(error);
  });
  const base = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null)
      throw new Error(`SSR process exited: ${entry.logs}`);
    try {
      const response = await fetch(`${base}/`, {
        redirect: "manual",
        signal: AbortSignal.timeout(1000),
      });
      await response.body?.cancel();
      return base;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`SSR server did not start: ${entry.logs}`);
}

async function request(base, route, options = {}) {
  return fetch(base + route, {
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
    ...options,
  });
}

async function page(base, route, title, status = 200) {
  const response = await request(base, route);
  assert.equal(response.status, status, `${base}${route}`);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  const html = await response.text();
  assert.doesNotMatch(html, /<div\b[^>]*id="app-splash-screen"/u,
    `SSR content must be visible before hydration: ${route}`);
  const activeHtml = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, "");
  assert.doesNotMatch(activeHtml, /<link\b[^>]*rel="modulepreload"/,
    `Route scripts must wait for browser startup scheduling: ${route}`);
  const stylesheets = [...activeHtml.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*>/g)];
  assert.ok(stylesheets.length, `Stylesheet missing: ${route}`);
  assert.ok(
    stylesheets.every(([stylesheet]) => /media="print"/.test(stylesheet)),
    `Global CSS must not block the first paint: ${route}`,
  );
  assert.match(
    html,
    /<noscript>\s*<link\b[^>]*rel="stylesheet"/,
    `Deferred CSS needs a no-JavaScript fallback: ${route}`,
  );
  for (const [stylesheet] of stylesheets) {
    // Angular activates deferred CSS after the inline critical styles paint.
    if (/media="print"/.test(stylesheet)) {
      const restoresMedia = /onload=/.test(stylesheet) || (
        /data-beasties-media=/.test(stylesheet) &&
        activeHtml.includes(
          "document.querySelectorAll('link[data-beasties-media]').forEach(function(l){" +
          "l.media=l.getAttribute('data-beasties-media');" +
          "l.removeAttribute('data-beasties-media')})",
        )
      );
      assert.ok(restoresMedia, `Stylesheet activation missing: ${route}`);
    }
  }
  assert.match(
    html,
    /<app-root[^>]*>[\s\S]+<\/app-root>/,
    `SSR content missing: ${route}`,
  );
  if (title)
    assert.match(html.match(/<title>(.*?)<\/title>/)?.[1] ?? "", title, route);
  // The title alone would still pass if the default Profile tab rendered.
  if (route === "/en/settings/account")
    assert.match(html, /Manage your account settings including email, password, and account\s+deletion\./u, route);
  if (route.includes("/map/spots/imax")) {
    assert.match(
      html,
      /<link rel="canonical" href="https:\/\/pkspot.app\/(?:en|de|fr|it|es|nl)\/map\/spots\/imax"/,
    );
    assert.match(html, /<meta property="og:title"[^>]*IMAX/);
  }
  checks++;
  return html;
}

async function redirect(base, route, target, status, headers) {
  const response = await request(base, route, { headers });
  assert.equal(response.status, status, route);
  assert.equal(response.headers.get("location"), target, route);
  await response.body?.cancel();
  checks++;
}

async function asset(base, route, type, status = 200) {
  const response = await request(base, route);
  assert.equal(response.status, status, route);
  assert.match(response.headers.get("content-type") ?? "", type, route);
  if (status === 200)
    assert.ok((await response.arrayBuffer()).byteLength > 0, route);
  else await response.body?.cancel();
  checks++;
  return response;
}

try {
  const port = await freePort();
  const worker = await start(
    [
      "node_modules/wrangler/bin/wrangler.js",
      "dev",
      // The front Worker forwards page renders to the renderer Worker over a
      // service binding; wrangler dev runs both when given both configs.
      "--config",
      `${profile.outputDirectory}/wrangler.jsonc`,
      "--config",
      `${profile.outputDirectory}/wrangler.renderer.jsonc`,
      "--port",
      String(port),
      "--ip",
      "127.0.0.1",
      "--inspector-port",
      "0",
      "--log-level",
      "error",
    ],
    port,
    {
      WRANGLER_LOG_PATH: "/tmp/pkspot-cloudflare-smoke.log",
      WRANGLER_SEND_METRICS: "false",
    },
  );

  for (const route of [
    "/.env", "/backend/.env", "/de/.env.production", "/.git/logs/HEAD",
    "/wp-admin/", "/wp-content/debug.log", "/wp-login.php", "/xmlrpc.php",
  ]) {
    for (const method of ["GET", "HEAD", "POST"]) {
      const response = await request(worker, route, { method });
      assert.equal(response.status, 404, `${method} ${route}`);
      assert.equal(response.headers.get("location"), null, route);
      assert.equal(response.headers.get("cache-control"), "no-store", route);
      assert.equal(await response.text(), method === "HEAD" ? "" : "Not Found");
      checks++;
    }
  }
  console.log("PASS: secret-file and WordPress probes rejected before rendering");

  for (let round = 0; round < 2; round++) {
    for (const [route, title] of routes) await page(worker, route, title);
  }
  console.log(
    "PASS: repeated Spot, Events, embedded event, static, and account SSR",
  );
  for (const locale of ["en", "de", "fr", "it", "es", "nl"]) {
    await page(worker, `/${locale}`, /PK Spot/);
    await page(worker, `/${locale}/map/spots/imax`, /IMAX.*(?:London|Londres|Londra).*\| PK Spot/);
  }
  // Include both simultaneous duplicate URLs and different data queries.
  await Promise.all(
    [...routes.slice(0, 4), routes[0]].map(([route, title]) =>
      page(worker, route, title),
    ),
  );
  await page(worker, routes[0][0], routes[0][1]);
  console.log("PASS: all six locales and overlapping SSR requests");

  await redirect(worker, "/", "/en", 302);
  await redirect(
    worker,
    "/map/spots/imax?tab=photos",
    "/de/map/spots/imax?tab=photos",
    302,
    { "Accept-Language": "de-CH,de;q=0.9" },
  );
  await redirect(worker, "/en/map/imax", "/en/map/spots/imax", 301);
  await redirect(
    worker,
    "/en/map/events/swissjam25",
    "/en/events/swissjam25",
    301,
  );
  await redirect(worker, "/de-CH/map/spots/imax", "/de/map/spots/imax", 301);
  // Alternate URLs whose canonical points elsewhere are rendered by Angular
  // as permanent redirects so crawlers index only the canonical page: a Spot
  // ID URL goes to its slug, a merged community slug to its parent community.
  await redirect(
    worker,
    "/it/map/spots/ylmaaUmcvsmHPoU4blQI?tab=photos",
    "/it/map/spots/imax?tab=photos",
    301,
  );
  await redirect(
    worker,
    "/nl/map/communities/southbank",
    "/nl/map/communities/melbourne",
    301,
  );
  await page(worker, "/en/this-route-should-not-exist", null, 404);
  await asset(worker, "/assets/icons/favicon-16x16.png", /image\/png/);
  await asset(worker, "/en/assets/icons/favicon-16x16.png", /image\/png/);
  const messagingWorker = await asset(
    worker, "/firebase-messaging-sw.js", /javascript/,
  );
  assert.equal(
    messagingWorker.headers.get("cache-control"),
    "public, max-age=0, must-revalidate",
  );
  const localizedMessagingWorker = await asset(
    worker, "/en/firebase-messaging-sw.js", /javascript/,
  );
  assert.doesNotMatch(
    localizedMessagingWorker.headers.get("cache-control") ?? "", /immutable/,
  );
  await asset(worker, "/robots.txt", /text\/plain/);
  // The front Worker serves the iCal feed itself, from live search data.
  for (const query of ["", "?country=ch&lang=de", "?area=locality:ch:zh:zuerich&lang=de"]) {
    const feed = await request(worker, `/calendar/events.ics${query}`);
    assert.equal(feed.status, 200, `feed ${query}`);
    assert.match(feed.headers.get("content-type") ?? "", /text\/calendar/, `feed ${query}`);
    const body = await feed.text();
    assert.match(body, /^BEGIN:VCALENDAR\r\n[\s\S]*END:VCALENDAR\r\n$/u, `feed ${query}`);
    checks++;
  }
  await page(worker, "/en/embedded/events?country=ch", null);
  await page(worker, "/de/embedded/events?area=locality:ch:zh:zuerich", null);
  const missing = await request(worker, "/assets/not-a-real-file.png");
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("location"), null);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  await missing.body?.cancel();
  checks++;
  const missingBundle = await request(worker, "/en/chunk-NOTFOUND.js");
  assert.equal(missingBundle.status, 404);
  assert.equal(missingBundle.headers.get("cache-control"), "no-store");
  await missingBundle.body?.cancel();
  checks++;
  const html = await page(worker, "/en/about", /About/);
  const files = [...html.matchAll(/(?:src|href)="([^"\s]+\.(?:js|css))"/g)].map(
    (match) => match[1],
  );
  assert.ok(files.length, "SSR should reference browser bundles");
  for (const file of new Set(files)) {
    const url = new URL(file, `${worker}/en/`);
    if (url.origin === worker) {
      const response = await asset(worker, url.pathname, /javascript|text\/css/);
      if (!/^\/en\/(?:main|polyfills|chunk|styles)-[\w-]{8}\.(?:js|css)$/u.test(url.pathname)) {
        assert.doesNotMatch(response.headers.get("cache-control") ?? "", /immutable/);
        continue;
      }
      assert.equal(
        response.headers.get("cache-control"),
        "public, max-age=31536000, immutable",
        `Hashed bundle must be immutable: ${url.pathname}`,
      );
      // The Worker maps unprefixed asset requests to the English asset directory.
      const unprefixed = await asset(
        worker, url.pathname.slice(3), /javascript|text\/css/,
      );
      assert.equal(
        unprefixed.headers.get("cache-control"), response.headers.get("cache-control"),
      );
    }
  }
  console.log(
    "PASS: deep links, redirects, missing routes, icons, service worker, and browser bundles",
  );

  if (args.has("--compare-express")) {
    const expressPort = await freePort();
    const express = await start(
      ["dist/pkspot/server/server.mjs"],
      expressPort,
      { PORT: String(expressPort) },
    );
    for (const [route, title] of routes) await page(express, route, title);
    await page(express, "/en/this-route-should-not-exist", null, 404);
    await asset(express, "/assets/icons/favicon-16x16.png", /image\/png/);
    console.log("PASS: the same page and asset expectations against Express");
  }
  const workerLogs = processes[0].logs;
  assert.doesNotMatch(
    workerLogs,
    /Cannot perform I\/O|code had hung|XMLHttpRequest is not defined|client is offline|SSR cleanup failed|Firestore shutting down|is not implemented/i,
  );
  console.log(`Cloudflare route regression smoke passed (${checks} checks).`);
} catch (error) {
  console.error(error);
  for (const { logs } of processes) console.error(logs.slice(-10_000));
  process.exitCode = 1;
} finally {
  await Promise.all(
    processes.map(async ({ child }) => {
      if (child.exitCode !== null) return;
      const exited = once(child, "exit");
      const kill = (signal) => {
        try {
          process.platform === "win32"
            ? child.kill(signal)
            : process.kill(-child.pid, signal);
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      };
      kill("SIGTERM");
      const deadline = setTimeout(() => kill("SIGKILL"), 5000);
      await exited;
      clearTimeout(deadline);
    }),
  );
}
