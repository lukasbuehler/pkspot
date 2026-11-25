#!/usr/bin/env node
// Records the App Preview's takes from the local store SSR build.
//
// Each take is one recording of the app, saved as
// output/store-video/takes/<locale>/<take>.mp4 (30 fps, device pixels) with a
// <take>.json that lists named markers: when a tap, sheet or banner happened,
// where on the screen, and the rectangles of elements the edit lifts out of
// the phone. The storyboard cuts by marker name, so a new capture with a
// changed UI re-times itself.
//
// Most of a take is a real-time screencast. Map camera moves are stepped
// instead: the map moves one frame at a time and each frame waits for its
// tiles, which a screencast cannot keep up with.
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
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { installSceneFixtures } from "../store-screenshots/fixtures.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const config = readJson(path.join(repoRoot, "scripts/store-screenshots/config.json"));
const firebase = readJson(path.join(repoRoot, "src/environments/firebase.production.json"));
const storyboard = readJson(path.join(scriptDir, "storyboard.json"));
const device = config.devices.find((item) => item.id === storyboard.device);
const world = storyboard.world;
const fps = storyboard.output.fps;
const takesRoot = path.join(repoRoot, "output/store-video/takes");

const { values: args } = parseArgs({
  options: {
    "base-url": { type: "string", default: process.env.STORE_SCREENSHOT_BASE_URL ?? "http://127.0.0.1:4310" },
    locale: { type: "string" },
    take: { type: "string" },
  },
});

async function recordTake(locale, takeId, stats) {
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
      stats,
      // Seconds with fewer new frames than this look choppy; listed to check.
      slowSeconds: result.slowSeconds,
      markers: result.markers,
    }, null, 2));
    const slow = result.slowSeconds.length ? `, slow seconds ${result.slowSeconds.map((s) => `${s.second}s:${s.frames}`).join(" ")}` : "";
    console.log(`[store-video] ${locale.id}/${takeId}: ${result.duration.toFixed(1)} s, ${result.frames} frames${slow}`);
  } catch (error) {
    await page.screenshot({ path: path.join(outDir, `${takeId}-failure.png`) }).catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

// The takes. Each one ends with an "end" marker. Waits are generous: the
// storyboard trims, it never stretches.
const TAKES = {
  discover: {
    // The city loads first: the flight is recorded zooming out from it and
    // played backwards, so every frame of the fall shows a settled map with
    // its markers instead of markers popping in on arrival.
    setup: () => ({ mapView: world.discoverView }),
    prepare: (page) => waitForMap(page),
    async run(page, rec) {
      // Europe holds still for the Spot count, then the map falls to the city.
      rec.mark("europe");
      await flyMap(page, rec, world.flight.from, world.discoverView, world.flight.seconds, { reverse: true, hold: world.flight.hold });
      rec.mark("city");
      rec.markAt("zoom", rec.now() - world.flight.seconds);
      await rec.goLive();
      await page.waitForTimeout(world.overviewSeconds * 1000);
      // Selecting a Spot snaps the camera onto it. Fly there first, one frame
      // at a time, so the tap only lights up the pin and opens the sheet.
      await rec.pause();
      rec.mark("approach");
      await flyMap(page, rec, world.discoverView, await spotFocusCamera(page), world.approachSeconds);
      await rec.goLive();
      await page.waitForTimeout(400);
      const marker = await spotMarker(page);
      await rec.tap(page, marker, "tapSpot");
      await page.locator("app-spot-details img").first().waitFor({ timeout: 30_000 });
      rec.mark("sheet");
      await page.waitForTimeout(1200);
      const handle = page.locator("app-bottom-sheet .handle-region");
      if (await handle.isVisible()) {
        const bounds = await handle.boundingBox();
        // Routes may already open their sheet; never toggle it closed.
        if (bounds.y > device.viewport.height * 0.4) await rec.tap(page, handle, "expand");
      }
      await page.waitForTimeout(900);
      await rec.markRect("photoCard", page.locator("app-spot-details app-img-carousel img").first());
      await page.waitForTimeout(1300);
      const next = page.locator("app-spot-details app-img-carousel button").filter({ hasText: "chevron_right" }).first();
      if (await next.isVisible().catch(() => false)) await rec.tap(page, next, "nextPhoto");
      await page.waitForTimeout(2500);
      rec.mark("end");
    },
  },
  events: {
    setup: () => ({ path: "/events?view=calendar" }),
    prepare: (page) => page.locator("app-events-page app-continuous-event-calendar").waitFor({ timeout: 30_000 }).then(() => page.waitForTimeout(4000)),
    async run(page, rec) {
      await rec.goLive();
      await page.waitForTimeout(1200);
      // Open the storyboard's event day; its artwork is cleared for use.
      const day = await eventDay(page, world.event.slug);
      await rec.tap(page, page.locator(`app-continuous-event-calendar .day-cell[data-day="${day}"] time`), "tapDay");
      await page.locator("app-continuous-event-calendar .day-agenda app-event-discovery-list").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(300);
      rec.mark("scroll");
      await smoothScroll(page, 340, 1400);
      await page.waitForTimeout(2500);
      rec.mark("end");
    },
  },
  train: {
    setup: () => ({ path: "/train", geolocation: world.home }),
    prepare: (page) => page.locator("app-train-page .spot-preview-link").first().waitFor({ timeout: 45_000 }).then(() => page.waitForTimeout(3000)),
    async run(page, rec) {
      await rec.goLive();
      await page.waitForTimeout(1200);
      rec.mark("scroll");
      await smoothScroll(page, 600, 2600);
      await page.waitForTimeout(1200);
      rec.mark("end");
    },
  },
  checkin: {
    // The GPS starts far off screen. Its first fix at the Spot puts the dot
    // there at once, the way a phone does when you open the app on site.
    setup: () => ({ mapView: world.checkInView, geolocation: world.approachFrom }),
    // waitForMap takes longer than the app's proximity throttle, so the
    // first fix at the Spot is looked up straight away.
    prepare: (page) => waitForMap(page),
    async run(page, rec, context) {
      await rec.goLive();
      await page.waitForTimeout(1200);
      rec.mark("arrive");
      const banner = page.locator("app-map-check-in-banner .check-in-banner");
      await holdPosition(context, [world.spot.lat, world.spot.lng], () => banner.isVisible());
      rec.mark("banner");
      await page.waitForTimeout(700);
      await rec.markRect("bannerCard", banner);
      await rec.markRect("checkInButton", banner.locator("button[mat-flat-button]"));
      await page.waitForTimeout(1700);
      await rec.tap(page, banner.locator("button[mat-flat-button]"), "tapCheckIn");
      await page.locator("app-check-in-reward-sheet .reward__actions").waitFor({ timeout: 30_000 });
      rec.mark("reward");
      // The confirmed check-in opens today's session, which the log then lists.
      await page.evaluate(todaySession, { spot: world.spot, now: Date.parse(config.fixedTime), uid: config.mockAuthUser.uid });
      await page.waitForTimeout(1500);
      await rec.tap(page, page.locator("app-check-in-reward-sheet .reward__actions a"), "tapStats");
      await page.locator("app-training-log-page").waitFor({ timeout: 30_000 });
      await page.waitForTimeout(400);
      rec.mark("log");
      await page.waitForTimeout(1000);
      await rec.tap(page, page.locator("app-training-log-page mat-expansion-panel-header").first(), "tapCalendar");
      await page.locator("app-training-log-page app-training-activity-contribution-graph").waitFor({ timeout: 15_000 });
      await page.waitForTimeout(500);
      // Lift the graph clear of the floating "Log training" button.
      await smoothScroll(page, 200, 900);
      await page.waitForTimeout(300);
      await rec.markRect("graph", page.locator("app-training-log-page app-training-activity-contribution-graph"));
      await page.waitForTimeout(1900);
      // Back to the map for the end card.
      await rec.tap(page, page.locator(".floating-bottom-navigation a").first(), "tapMap");
      // The map starts again; the edit cuts to it once it is drawn.
      await waitForMap(page, 2500);
      rec.mark("mapReady");
      await page.waitForTimeout(300);
      // Out to the Europe view the preview opens on, so it can loop.
      await rec.pause();
      rec.mark("zoomOut");
      await flyMap(page, rec, await mapCamera(page), world.flight.from, world.outroSeconds);
      rec.mark("europe");
      await rec.still(Math.round(fps * 0.8));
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
  const spot = world.spot;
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
  // Months of earlier sessions, so the activity graph shows a habit.
  await page.addInitScript(appendHistory, {
    uid: config.mockAuthUser.uid,
    now: Date.parse(config.fixedTime),
    spots: world.historySpots,
    weeks: world.historyWeeks,
  });
  await page.goto(`${args["base-url"]}/${locale.appLocale}${routePath}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  return { context, page };
}

// Runs in the page after the screenshot fixtures. The pattern is fixed, so
// every capture shows the same history.
function appendHistory({ uid, now, spots, weeks }) {
  const sessions = globalThis.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ ?? [];
  const taken = new Set(sessions.map((session) => new Date(session.started_at_raw_ms).toISOString().slice(0, 10)));
  const today = new Date(now);
  for (let daysAgo = 1; daysAgo <= weeks * 7; daysAgo += 1) {
    // About three sessions a week, a little denser in recent weeks.
    if ((daysAgo * 37 + Math.floor(daysAgo / 9)) % 10 > (daysAgo < 35 ? 3 : 2)) continue;
    const start = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - daysAgo, 16);
    if (taken.has(new Date(start).toISOString().slice(0, 10))) continue;
    const spot = spots[daysAgo % spots.length];
    sessions.push({
      id: `store-history-${daysAgo}`,
      owner_id: uid,
      source: "check_in",
      started_at_raw_ms: start,
      ended_at_raw_ms: start + (60 + (daysAgo % 4) * 20) * 60_000,
      last_activity_raw_ms: start + 60 * 60_000,
      time_zone: "Europe/Zurich",
      // The activity graph counts a check-in session only with its check-in.
      spot_visits: [{ spot_id: spot.id, spot_name: spot.name, arrived_at_raw_ms: start, check_in_id: `store-history-check-${daysAgo}`, verified: true }],
      people_present: [],
      time_created_raw_ms: start,
      time_updated_raw_ms: start,
    });
  }
  globalThis.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ = sessions;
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

// The live Spot count, rounded down for the hook ("7,000+"). Read once per
// run from the public Spots collection, so the video never states a stale
// hard-coded number.
async function countSpots() {
  const url = `https://firestore.googleapis.com/v1/projects/${firebase.projectId}/databases/(default)/documents:runAggregationQuery`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      structuredAggregationQuery: {
        structuredQuery: { from: [{ collectionId: "spots" }] },
        aggregations: [{ alias: "spots", count: {} }],
      },
    }),
  });
  if (!response.ok) throw new Error(`Could not count Spots: HTTP ${response.status}`);
  const [row] = await response.json();
  const spots = Number(row?.result?.aggregateFields?.spots?.integerValue);
  if (!Number.isFinite(spots) || spots <= 0) throw new Error("The Spot count came back empty.");
  return { spots, countedAt: new Date().toISOString() };
}

async function waitForMap(page, settleMs = 6000) {
  await page.waitForSelector(".gm-style app-marker", { timeout: 60_000 });
  await page.waitForFunction(() => document.querySelectorAll(".gm-style img").length > 10);
  await page.waitForTimeout(settleMs);
}

// Moves the real Google map from one view to another, one output frame at a
// time. Zoom is eased. The destination keeps its place on screen and glides
// to the centre as the eased time runs, like a camera falling towards it:
// its offset from the centre in pixels shrinks smoothly, so in degrees it
// shrinks with the zoom as well. With reverse, the camera
// starts at "to", records the way back to "from" and stores the frames in
// playback order, then returns to "to" for the live recording.
async function flyMap(page, rec, from, to, seconds, { reverse = false, hold = 0 } = {}) {
  await page.evaluate(() => {
    // The store build keeps Angular's debug API, which exposes the map.
    const host = document.querySelector("app-google-map-2d");
    const map = globalThis.ng?.getComponent(host)?.googleMap?.googleMap;
    if (!map) throw new Error("Could not reach the Google map instance.");
    map.setOptions({ isFractionalZoomEnabled: true });
    globalThis.__storeVideoMap = map;
  });
  // Waits for "idle" and, when new tiles load, for "tilesloaded" too: idle
  // can fire while tiles for the new view are still blank.
  const moveTo = (camera) => page.evaluate(({ center, zoom }) => new Promise((resolve) => {
    const { event } = globalThis.google.maps;
    const map = globalThis.__storeVideoMap;
    let idle = false;
    let tiles = false;
    let grace = null;
    const finish = () => { clearTimeout(timer); clearTimeout(grace); setTimeout(resolve, 80); };
    const timer = setTimeout(finish, 4000);
    event.addListenerOnce(map, "tilesloaded", () => { tiles = true; if (idle) finish(); });
    event.addListenerOnce(map, "idle", () => {
      idle = true;
      // Cached tiles fire no "tilesloaded"; give them a moment to paint.
      if (tiles) finish(); else grace = setTimeout(finish, 450);
    });
    map.moveCamera({ center, zoom });
  }), camera);
  // The path is always worked out as a fall from the wide view to the close
  // one; a zoom-out runs it backwards. The ease is symmetric, so both match.
  const zoomIn = to.zoom >= from.zoom;
  const wide = zoomIn ? from : to;
  const close = zoomIn ? to : from;
  const frames = Math.round(seconds * fps);
  for (let step = 0; step < frames; step += 1) {
    const index = reverse ? frames - 1 - step : step;
    const t = index / (frames - 1);
    const u = zoomIn ? t : 1 - t;
    const eased = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
    const zoom = wide.zoom + (close.zoom - wide.zoom) * eased;
    const offset = 2 ** (wide.zoom - zoom) * (1 - eased);
    await moveTo({
      center: { lat: close.lat + (wide.lat - close.lat) * offset, lng: close.lng + (wide.lng - close.lng) * offset },
      zoom,
    });
    // Markers for the new bounds render a moment after the camera settles.
    await page.waitForTimeout(index === frames - 1 ? 1500 : 140);
    await rec.still();
  }
  if (reverse) {
    // A still hold on "from" before the move, recorded last.
    const holdFrames = Math.round(hold * fps);
    if (holdFrames) await rec.still(holdFrames);
    rec.reverseStills(frames + holdFrames);
    await moveTo({ center: { lat: to.lat, lng: to.lng }, zoom: to.zoom });
    await page.waitForTimeout(3000);
  }
}

// The first upcoming day of the event that is in view, from the calendar's
// own model.
function eventDay(page, slug) {
  return page.evaluate((slug) => {
    const host = document.querySelector("app-continuous-event-calendar");
    const calendar = globalThis.ng?.getComponent(host)?.calendar?.();
    if (!calendar) throw new Error("Could not read the event calendar.");
    // The weeks scroll inside their own box, which clips the cells.
    const frame = host.querySelector(".calendar-scroll").getBoundingClientRect();
    // The day number is the tap target; event bars cover the rest of a cell.
    const visible = (key) => {
      const label = host.querySelector(`.day-cell[data-day="${key}"] time`);
      const box = label?.getBoundingClientRect();
      if (!box || box.top < frame.top || box.bottom > frame.bottom) return false;
      // Nothing on top of it, like the tab bar or the floating "+" button.
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return !!hit && label.closest(".day-cell").contains(hit);
    };
    const days = calendar.days.filter((day) => day.events.some((event) => event.slug === slug || event.id === slug));
    const day = days.find((item) => !item.isPast && visible(item.key));
    if (!day) {
      throw new Error(`The event "${slug}" has no upcoming day in view (its days: ${days.map((item) => item.key).join(", ") || "none"}).`);
    }
    return day.key;
  }, slug);
}

// The map's camera right now.
function mapCamera(page) {
  return page.evaluate(() => {
    const host = document.querySelector("app-google-map-2d");
    const map = globalThis.ng?.getComponent(host)?.googleMap?.googleMap;
    if (!map) throw new Error("Could not reach the Google map instance.");
    const center = map.getCenter();
    return { lat: center.lat(), lng: center.lng(), zoom: map.getZoom() };
  });
}

// Where the app puts the camera when the Spot is selected: on the Spot, at
// the map's focus zoom or closer.
function spotFocusCamera(page) {
  const { lat, lng } = world.spot;
  return page.evaluate(({ lat, lng }) => {
    const spotMap = globalThis.ng?.getComponent(document.querySelector("app-spot-map"));
    const focusZoom = spotMap?.focusZoom?.();
    if (!Number.isFinite(focusZoom)) throw new Error("Could not read the map's focus zoom.");
    return { lat, lng, zoom: Math.max(globalThis.__storeVideoMap.getZoom(), focusZoom) };
  }, { lat, lng });
}

function spotMarker(page) {
  const { lat, lng } = world.spot;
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

// A phone standing still keeps reporting slightly different fixes. The app's
// proximity lookup is throttled, so it may need one of those later fixes.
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

// Records frames on one take clock. Live mode keeps CDP screencast frames
// with their timestamps; still() adds one stepped frame of exactly 1/fps.
// Markers share the clock. Encoding resamples everything to constant fps.
async function startRecording(page, framesDir) {
  rmSync(framesDir, { recursive: true, force: true });
  mkdirSync(framesDir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  const writes = [];
  const markers = {};
  const wall = () => Date.now() / 1000;
  let base = 0;
  let liveSince = null;
  let screencastToWall = null;
  const now = () => (liveSince === null ? base : base + wall() - liveSince);
  const save = (data) => {
    const file = `f_${String(frames.length).padStart(5, "0")}.jpg`;
    writes.push(writeFile(path.join(framesDir, file), data));
    return file;
  };
  cdp.on("Page.screencastFrame", (frame) => {
    // Acknowledge first: Chrome sends the next frame only after the ack.
    cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
    if (liveSince === null) return;
    screencastToWall ??= wall() - frame.metadata.timestamp;
    const t = base + frame.metadata.timestamp + screencastToWall - liveSince;
    frames.push({ file: save(Buffer.from(frame.data, "base64")), t: Math.max(t, frames.at(-1)?.t ?? 0) });
  });
  const recorder = {
    now,
    mark(name, extra) {
      recorder.markAt(name, now(), extra);
    },
    markAt(name, t, extra) {
      markers[name] = { t: Number(t.toFixed(3)), ...(extra ?? {}) };
    },
    async markRect(name, locator) {
      const box = await locator.boundingBox();
      if (!box) throw new Error(`Nothing to measure for "${name}".`);
      const { width, height } = device.viewport;
      recorder.mark(name, {
        rect: {
          x: Number((box.x / width).toFixed(4)),
          y: Number((box.y / height).toFixed(4)),
          w: Number((box.width / width).toFixed(4)),
          h: Number((box.height / height).toFixed(4)),
        },
      });
    },
    async tap(page, target, name) {
      const box = await target.boundingBox();
      if (!box) throw new Error(`Nothing to tap for "${name}".`);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      // An overlay (an island, a sheet) can sit on top of the target; tapping
      // through it would record the wrong story, so stop instead.
      const reachable = await target.evaluate((element, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return !!hit && (element.contains(hit) || hit.contains(element));
      }, { x, y });
      if (!reachable) throw new Error(`Something covers the tap target "${name}". Adjust the storyboard view.`);
      recorder.mark(name, {
        x: Number((x / device.viewport.width).toFixed(4)),
        y: Number((y / device.viewport.height).toFixed(4)),
      });
      await page.touchscreen.tap(x, y);
    },
    /** One screenshot, held for `count` frames. */
    async still(count = 1) {
      if (liveSince !== null) throw new Error("still() needs a paused recorder.");
      const file = save(await page.screenshot({ type: "jpeg", quality: 94 }));
      for (let index = 0; index < count; index += 1) {
        frames.push({ file, t: base });
        base += 1 / fps;
      }
    },
    /** Stops the live recording so stepped stills can follow. */
    async pause() {
      if (liveSince === null) return;
      base = now();
      liveSince = null;
      await cdp.send("Page.stopScreencast");
    },
    /** Plays the last `count` stills backwards; their times stay put. */
    reverseStills(count) {
      const tail = frames.slice(-count);
      if (tail.length !== count || liveSince !== null) throw new Error("reverseStills() needs that many stills.");
      const files = tail.map((frame) => frame.file).reverse();
      tail.forEach((frame, index) => { frame.file = files[index]; });
    },
    async goLive() {
      liveSince = wall();
      await cdp.send("Page.startScreencast", {
        format: "jpeg",
        quality: 94,
        maxWidth: device.viewport.width * device.viewport.deviceScaleFactor,
        maxHeight: device.viewport.height * device.viewport.deviceScaleFactor,
      });
      // A still page sends no frames; nudge one out so the clock is anchored.
      await page.evaluate(() => document.body.style.setProperty("outline", "0 solid transparent"));
    },
    async stop(outMp4) {
      const end = now();
      if (liveSince !== null) await cdp.send("Page.stopScreencast");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await cdp.detach().catch(() => {});
      await Promise.all(writes);
      const lines = ["ffconcat version 1.0"];
      frames.forEach((frame, index) => {
        const next = frames[index + 1]?.t ?? end;
        lines.push(`file ${frame.file}`, `duration ${Math.max(0.001, next - frame.t).toFixed(5)}`);
      });
      // The concat demuxer drops the last duration unless the file repeats.
      lines.push(`file ${frames.at(-1).file}`);
      writeFileSync(path.join(framesDir, "list.txt"), lines.join("\n"));
      const { width, height, deviceScaleFactor } = device.viewport;
      execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0",
        "-i", path.join(framesDir, "list.txt"),
        "-vf", `fps=${fps},scale=${width * deviceScaleFactor}:${height * deviceScaleFactor}:flags=lanczos,format=yuv420p`,
        "-c:v", "libx264", "-crf", "12", "-preset", "slow", "-g", String(fps), "-movflags", "+faststart", outMp4]);
      rmSync(framesDir, { recursive: true, force: true });
      markers.start = { t: 0 };
      const perSecond = new Map();
      for (const frame of frames) perSecond.set(Math.floor(frame.t), (perSecond.get(Math.floor(frame.t)) ?? 0) + 1);
      const slowSeconds = [...perSecond].filter(([, count]) => count < fps * 0.6).map(([second, count]) => ({ second, frames: count }));
      return { duration: end, frames: frames.length, markers, slowSeconds };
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

const stats = await countSpots();
browser = await chromium.launch();
try {
  for (const locale of locales) {
    for (const takeId of takeIds) {
      // One retry: Maps tiles or the SSR server occasionally stall one load.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await recordTake(locale, takeId, stats);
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
