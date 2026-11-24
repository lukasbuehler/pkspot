#!/usr/bin/env node
// Records the App Preview's takes from the local store SSR build.
//
// Each take is one continuous, real-time screen recording of the app, saved as
// output/store-video/takes/<locale>/<take>.mp4 (30 fps, device pixels) with a
// <take>.json that lists named markers: when a tap, sheet or banner happened,
// and where on the screen. The storyboard cuts by marker name, so a new
// capture with a changed UI re-times itself.
//
// The browser build is a placeholder for Simulator recordings. A Simulator
// take only has to land at the same path with the same marker names.
//
// Usage:
//   PORT=4310 node scripts/store-screenshots/ssr-server.mjs   # in another shell
//   node scripts/store-video/capture.mjs --base-url http://127.0.0.1:4310 \
//     [--locale en-US,de-DE] [--take discover,checkin]
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { installSceneFixtures } from "../store-screenshots/fixtures.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const config = readJson(path.join(repoRoot, "scripts/store-screenshots/config.json"));
const storyboard = readJson(path.join(scriptDir, "storyboard.json"));
const device = config.devices.find((item) => item.id === storyboard.device);
const takesRoot = path.join(repoRoot, "output/store-video/takes");

const { values: args } = parseArgs({
  options: {
    "base-url": { type: "string", default: process.env.STORE_SCREENSHOT_BASE_URL ?? "http://127.0.0.1:4310" },
    locale: { type: "string" },
    take: { type: "string" },
  },
});
async function recordTake(locale, takeId) {
  const outDir = path.join(takesRoot, locale.id);
  mkdirSync(outDir, { recursive: true });
  const take = TAKES[takeId];
  const { context, page } = await openApp(locale, take.setup?.() ?? {});
  try {
    await take.prepare?.(page);
    const recorder = await startRecording(page, path.join(outDir, `${takeId}-frames`));
    await take.run(page, recorder, context);
    const result = await recorder.stop(path.join(outDir, `${takeId}.mp4`));
    writeFileSync(path.join(outDir, `${takeId}.json`), JSON.stringify({
      take: takeId,
      locale: locale.id,
      source: "web",
      viewport: device.viewport,
      duration: result.duration,
      markers: result.markers,
    }, null, 2));
    console.log(`[store-video] ${locale.id}/${takeId}: ${result.duration.toFixed(1)} s, ${result.frames} frames, markers ${Object.keys(result.markers).join(", ")}`);
  } catch (error) {
    await page.screenshot({ path: path.join(outDir, `${takeId}-failure.png`) }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

// The takes. Each one starts after the page settled and ends with an "end"
// marker. Waits are generous: the storyboard trims, it never stretches.
const TAKES = {
  discover: {
    setup: () => ({ mapView: storyboard.world.discoverView }),
    prepare: (page) => waitForMap(page),
    async run(page, rec) {
      await page.waitForTimeout(4500);
      const marker = await spotMarker(page);
      await rec.tap(page, marker, "tapSpot");
      await page.locator("app-spot-details img").first().waitFor({ timeout: 30_000 });
      rec.mark("sheet");
      await page.waitForTimeout(1500);
      const handle = page.locator("app-bottom-sheet .handle-region");
      if (await handle.isVisible()) {
        const bounds = await handle.boundingBox();
        // Routes may already open their sheet; never toggle it closed.
        if (bounds.y > device.viewport.height * 0.4) await rec.tap(page, handle, "expand");
      }
      await page.waitForTimeout(1800);
      const next = page.locator("app-spot-details app-img-carousel button").filter({ hasText: "chevron_right" }).first();
      if (await next.isVisible().catch(() => false)) await rec.tap(page, next, "nextPhoto");
      await page.waitForTimeout(2500);
      rec.mark("end");
    },
  },
  events: {
    setup: () => ({ path: "/events" }),
    prepare: (page) => page.locator("app-events-page").waitFor({ timeout: 30_000 }).then(() => page.waitForTimeout(4000)),
    async run(page, rec) {
      await page.waitForTimeout(1200);
      rec.mark("scroll");
      await smoothScroll(page, 900, 3200);
      await page.waitForTimeout(1200);
      rec.mark("end");
    },
  },
  train: {
    setup: () => ({ path: "/train", geolocation: storyboard.world.walk[0] }),
    prepare: (page) => page.locator("app-train-page .spot-preview-link").first().waitFor({ timeout: 45_000 }).then(() => page.waitForTimeout(3000)),
    async run(page, rec) {
      await page.waitForTimeout(1200);
      rec.mark("scroll");
      await smoothScroll(page, 600, 2600);
      await page.waitForTimeout(1200);
      rec.mark("end");
    },
  },
  checkin: {
    setup: () => ({ mapView: storyboard.world.checkInView, geolocation: storyboard.world.walk[0] }),
    prepare: (page) => waitForMap(page),
    async run(page, rec, context) {
      await page.waitForTimeout(1000);
      rec.mark("walk");
      await walk(context, storyboard.world.walk, storyboard.world.walkSeconds * 1000);
      const banner = page.locator("app-map-check-in-banner .check-in-banner");
      await holdPosition(context, storyboard.world.walk.at(-1), () => banner.isVisible());
      rec.mark("banner");
      await page.waitForTimeout(1600);
      await rec.tap(page, banner.locator("button[mat-flat-button]"), "tapCheckIn");
      await page.locator("app-check-in-reward-sheet .reward__actions").waitFor({ timeout: 30_000 });
      rec.mark("reward");
      // The confirmed check-in opens today's session, which the log then lists.
      await page.evaluate(todaySession, { spot: storyboard.world.spot, now: Date.parse(config.fixedTime), uid: config.mockAuthUser.uid });
      await page.waitForTimeout(2200);
      await rec.tap(page, page.locator("app-check-in-reward-sheet .reward__actions a"), "tapStats");
      await page.locator("app-training-log-page").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(400);
      rec.mark("log");
      await page.waitForTimeout(1200);
      await smoothScroll(page, 500, 2200);
      // Room for the end card, which keeps the last screen on the phone.
      await page.waitForTimeout(3500);
      rec.mark("end");
    },
  },
};

async function openApp(locale, { path: routePath = "/map", mapView, geolocation }) {
  const context = await browser.newContext({
    viewport: { width: device.viewport.width, height: device.viewport.height },
    deviceScaleFactor: device.viewport.deviceScaleFactor,
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
    // Google Maps picks its label language from the browser.
    locale: locale.androidLocale ?? locale.id,
    ...(geolocation ? {
      geolocation: { latitude: geolocation[0], longitude: geolocation[1], accuracy: 8 },
      permissions: ["geolocation"],
    } : {}),
  });
  const page = await context.newPage();
  // The screenshot date, but running: a frozen Date.now() stalls the check-in
  // proximity throttle after its first lookup.
  await page.clock.setSystemTime(new Date(config.fixedTime));
  const spot = storyboard.world.spot;
  const now = new Date(config.fixedTime);
  const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  await page.addInitScript((seed) => {
    for (const [key, value] of Object.entries(seed.localStorage)) {
      localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
    }
    Object.assign(globalThis, seed.globals);
    const applySafeArea = () => {
      const root = document.documentElement;
      root.classList.add("native-platform", `platform-${seed.platform}`);
      const style = document.createElement("style");
      // Inline styles on <html> get replaced by the app; a style tag stays.
      style.textContent = `:root {
        --safe-area-inset-top: ${seed.safeArea.top}px !important;
        --safe-area-inset-bottom: ${seed.safeArea.bottom}px !important;
        --toolbar-native-extra: ${seed.safeArea.bottom}px !important;
      }
      #app-splash-screen, .dev-mode-banner, app-footer, .terms-footer { display: none !important; }`;
      document.head.appendChild(style);
    };
    document.addEventListener("DOMContentLoaded", applySafeArea, { once: true });
  }, {
    platform: device.nativePlatform,
    safeArea: device.safeArea,
    localStorage: {
      acceptedVersion: "7",
      ...config.localStorage,
      ...(mapView ? { lastLocationAndZoom: { location: { lat: mapView.lat, lng: mapView.lng }, zoom: mapView.zoom } } : {}),
      ...(geolocation ? { pkspot_location_access: { mode: "on" } } : {}),
    },
    globals: {
      __PKSPOT_STORE_SCREENSHOT__: true,
      __PKSPOT_SCREENSHOT_AUTH_USER__: config.mockAuthUser,
      __PKSPOT_SCREENSHOT_LOCAL_LEGEND__: true,
      __PKSPOT_SCREENSHOT_WEATHER__: weatherFixture(geolocation ?? [mapView?.lat ?? spot.lat, mapView?.lng ?? spot.lng]),
      __PKSPOT_SCREENSHOT_CHECK_IN_RESPONSE__: {
        checkInId: "store-video-check-in",
        sessionRecordId: "store-session-today",
        duplicate: false,
        spotVisitCount: 12,
        verified: true,
      },
      __PKSPOT_SCREENSHOT_SPOT_RANKS__: {
        version: 1,
        month,
        final: false,
        computed_at_raw_ms: 0,
        spots: { [spot.id]: { status: "ranked", verified_days: 6, rank: 2, tied_with: 0, legend: false } },
      },
    },
  });
  await installSceneFixtures(page, { fixture: "training" }, readJson(path.join(repoRoot, `scripts/store-screenshots/locales/${locale.id}.json`)), config);
  await page.goto(`${args["base-url"]}/${locale.appLocale}${routePath}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return { context, page };
}

// A dry August afternoon at the Spot. Weather comes from a Function that the
// local build cannot call, so the take uses the visual tests' fixture hook.
function weatherFixture([lat, lng]) {
  const now = new Date(config.fixedTime);
  now.setUTCMinutes(0, 0, 0);
  const hour = (offset) => new Date(now.getTime() + offset * 3_600_000).toISOString();
  return {
    provider: "open-meteo",
    mode: "current-and-near-future",
    location: { lat, lng },
    countryCode: "CH",
    generatedAt: now.toISOString(),
    expiresAt: "2099-01-01T00:00:00Z",
    timeZone: "Europe/Zurich",
    current: { time: hour(0), temperatureC: 24, condition: "clear", precipitationMm: 0, precipitationProbabilityPercent: 0, isDay: true },
    forecast: Array.from({ length: 12 }, (_, index) => ({
      time: hour(index + 1),
      temperatureC: 24 - Math.floor(index / 3),
      condition: index < 6 ? "clear" : "mostly-clear",
      precipitationMm: 0,
      precipitationProbabilityPercent: 0,
      isDay: index < 7,
    })),
    insights: {
      summary: "Dry all day",
      precipitationRisk: "low",
      sunExposure: "high",
      surfaceDrying: { status: "likely_dry", confidence: "high", factors: [] },
    },
  };
}

function todaySession({ spot, now, uid }) {
  const sessions = globalThis.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ ?? [];
  sessions.unshift({
    id: "store-session-today",
    owner_id: uid,
    source: "check_in",
    started_at_raw_ms: now,
    last_activity_raw_ms: now,
    time_zone: "Europe/Zurich",
    spot_visits: [{ spot_id: spot.id, spot_name: spot.name, arrived_at_raw_ms: now, check_in_id: "store-video-check-in", verified: true }],
    people_present: [],
    time_created_raw_ms: now,
    time_updated_raw_ms: now,
  });
  globalThis.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ = sessions;
}

async function waitForMap(page) {
  await page.waitForSelector(".gm-style app-marker", { timeout: 60_000 });
  await page.waitForFunction(() => document.querySelectorAll(".gm-style img").length > 10);
  await page.waitForTimeout(6000);
}

function spotMarker(page) {
  const { lat, lng } = storyboard.world.spot;
  return page.evaluateHandle(({ lat, lng }) => {
    for (const marker of document.querySelectorAll("gmp-advanced-marker[position]")) {
      const [markerLat, markerLng] = marker.getAttribute("position").split(",").map(Number);
      if (Math.abs(markerLat - lat) < 1e-6 && Math.abs(markerLng - lng) < 1e-6) {
        return marker.querySelector("app-marker") ?? marker;
      }
    }
    throw new Error("The storyboard Spot has no marker in view.");
  }, { lat, lng }).then((handle) => handle.asElement());
}

// Moves the emulated GPS along the waypoints at walking pace.
async function walk(context, waypoints, totalMs) {
  const steps = Math.round(totalMs / 120);
  const legs = waypoints.slice(1).map((point, index) => [waypoints[index], point]);
  for (let step = 0; step <= steps; step += 1) {
    const progress = (step / steps) * legs.length;
    const [from, to] = legs[Math.min(legs.length - 1, Math.floor(progress))];
    const t = Math.min(1, progress - Math.min(legs.length - 1, Math.floor(progress)));
    await context.setGeolocation({
      latitude: from[0] + (to[0] - from[0]) * t,
      longitude: from[1] + (to[1] - from[1]) * t,
      accuracy: 8,
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
}

// A phone standing still keeps reporting slightly different fixes. The app's
// proximity lookup is throttled, so it needs one of those later fixes.
async function holdPosition(context, [lat, lng], done, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  for (let index = 0; !(await done()); index += 1) {
    if (Date.now() > until) throw new Error("The check-in banner never appeared at the Spot.");
    const jitter = (index % 2 ? 1 : -1) * 0.000004;
    await context.setGeolocation({ latitude: lat + jitter, longitude: lng - jitter, accuracy: 6 });
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

// Scrolls the page's main scroller with an ease-in-out curve, like a calm
// thumb drag, so the recording stays readable.
function smoothScroll(page, distance, durationMs) {
  return page.evaluate(({ distance, durationMs }) => new Promise((resolve) => {
    const candidates = [...document.querySelectorAll("*")].filter((element) => {
      const style = getComputedStyle(element);
      return /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 50 &&
        element.clientHeight > innerHeight * 0.5;
    });
    const scroller = candidates.sort((a, b) => b.clientHeight - a.clientHeight)[0] ?? document.scrollingElement;
    const start = scroller.scrollTop;
    const began = performance.now();
    const frame = (now) => {
      const t = Math.min(1, (now - began) / durationMs);
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      scroller.scrollTop = start + distance * eased;
      if (t < 1) requestAnimationFrame(frame); else resolve();
    };
    requestAnimationFrame(frame);
  }), { distance, durationMs });
}

// Records CDP screencast frames with their timestamps, then resamples them to
// constant 30 fps. Markers share the screencast clock.
async function startRecording(page, framesDir) {
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const markers = {};
  let clockOffset = null;
  cdp.on("Page.screencastFrame", async (frame) => {
    const index = frames.length;
    writeFileSync(path.join(framesDir, `f_${String(index).padStart(5, "0")}.jpg`), Buffer.from(frame.data, "base64"));
    frames.push(frame.metadata.timestamp);
    clockOffset ??= frame.metadata.timestamp - Date.now() / 1000;
    await cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 94,
    maxWidth: device.viewport.width * device.viewport.deviceScaleFactor,
    maxHeight: device.viewport.height * device.viewport.deviceScaleFactor,
  });
  // A still page sends no frames; nudge one out so the clock starts now.
  await page.evaluate(() => document.body.style.setProperty("outline", "0 solid transparent"));
  while (!frames.length) await new Promise((resolve) => setTimeout(resolve, 20));
  const now = () => Date.now() / 1000 + clockOffset - frames[0];
  const recorder = {
    mark(name, point) {
      markers[name] = { t: Number(now().toFixed(3)), ...(point ?? {}) };
    },
    async tap(page, target, name) {
      const locator = typeof target.boundingBox === "function" ? target : null;
      const box = await (locator ?? target).boundingBox();
      if (!box) throw new Error(`Nothing to tap for "${name}".`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      // Screen coordinates in device pixels, as fractions too for the composer.
      recorder.mark(name, {
        x: Number((x / device.viewport.width).toFixed(4)),
        y: Number((y / device.viewport.height).toFixed(4)),
      });
      await page.touchscreen.tap(x, y);
    },
    async stop(outMp4) {
      await cdp.send("Page.stopScreencast");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await cdp.detach().catch(() => {});
      const end = now();
      const lines = ["ffconcat version 1.0"];
      for (let index = 0; index < frames.length; index += 1) {
        const next = index + 1 < frames.length ? frames[index + 1] : frames[0] + end;
        lines.push(`file f_${String(index).padStart(5, "0")}.jpg`, `duration ${Math.max(0.001, next - frames[index]).toFixed(5)}`);
      }
      // The concat demuxer drops the last duration unless the file repeats.
      lines.push(`file f_${String(frames.length - 1).padStart(5, "0")}.jpg`);
      writeFileSync(path.join(framesDir, "list.txt"), lines.join("\n"));
      const { width, height, deviceScaleFactor } = device.viewport;
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0",
        "-i", path.join(framesDir, "list.txt"),
        "-vf", `fps=30,scale=${width * deviceScaleFactor}:${height * deviceScaleFactor}:flags=lanczos,format=yuv420p`,
        "-c:v", "libx264", "-crf", "12", "-preset", "slow", "-g", "30", "-movflags", "+faststart", outMp4]);
      rmSync(framesDir, { recursive: true, force: true });
      markers.start = { t: 0 };
      return { duration: end, frames: frames.length, markers };
    },
  };
  return recorder;
}

let browser;
const locales = pick(config.locales, args.locale, "locale");
const takeIds = args.take ? args.take.split(",") : Object.keys(storyboard.takes);
for (const id of takeIds) {
  if (!TAKES[id]) throw new Error(`Unknown take "${id}". Known: ${Object.keys(TAKES).join(", ")}`);
}

browser = await chromium.launch();
try {
  for (const locale of locales) {
    for (const takeId of takeIds) {
      // One retry: Maps tiles or the SSR server occasionally stall one load.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await recordTake(locale, takeId);
          break;
        } catch (error) {
          if (attempt >= 2) throw error;
          console.warn(`[store-video] retrying ${locale.id}/${takeId}: ${error.message.split("\n")[0]}`);
        }
      }
    }
  }
} finally {
  await browser.close();
}

function pick(items, csv, label) {
  if (!csv) return items;
  return csv.split(",").map((id) => {
    const item = items.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Unknown ${label} "${id}".`);
    return item;
  });
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}
