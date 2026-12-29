import type { Frame, Page } from "@playwright/test";
import { googleMapsLaunchArgs } from "../fixtures/google-maps";
import { expect, test } from "../fixtures/test-base";
import { CURRENT_TERMS_VERSION } from "../../src/app/services/consent-version";

// A framed PK Spot page asks before it loads anything (src/app/shared/embed-consent.ts).
// The embedding site is faked with a routed origin, so its storage is its own.
const SITE = "http://club.localhost";
const LMB_PHONE = { width: 402, height: 874 };

test.use({
  viewport: LMB_PHONE,
  // The fake site is served by Playwright, so Chromium would treat it as a
  // public page and block its frame from loading the local server.
  launchOptions: {
    args: [...googleMapsLaunchArgs, "--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessForNavigations,PrivateNetworkAccessForIframes,LocalNetworkAccessChecks"],
  },
});
test.skip(({ browserName }) => browserName !== "chromium", "Uses Chromium flags for the local frame.");

async function openFramed(page: Page, path: string, baseURL: string): Promise<{ frame: Frame; external: string[] }> {
  const external: string[] = [];
  const own = new URL(baseURL).host;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol.startsWith("http") && url.host !== own && url.origin !== SITE) external.push(url.host);
  });
  await page.route(`${SITE}/`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><body style="margin:0"><iframe src="${baseURL}${path}" style="border:0;width:402px;height:874px"></iframe></body>`,
    }),
  );
  await page.goto(`${SITE}/`);
  const frame = page.frames().find((candidate) => candidate.url().startsWith(baseURL));
  if (!frame) throw new Error("PK Spot frame not found");
  return { frame, external };
}

/** main.js and everything it imports statically. */
async function entryBundles(page: Page, url: string): Promise<Set<string>> {
  const html = await (await page.request.get(url)).text();
  const found = new Set([/src="(main[\w-]*\.js)"/u.exec(html)![1]]);
  for (const name of found) {
    const code = await (await page.request.get(new URL(`/de/${name}`, url).href)).text();
    for (const [, imported] of code.matchAll(/(?:from|import)\s*"\.\/([\w-]+\.js)"/gu)) found.add(imported);
  }
  return found;
}

/** Names of everything the frame keeps on the device, without the values. */
function storedInFrame(frame: Frame): Promise<string[]> {
  return frame.evaluate(async () => [
    ...Object.keys(localStorage).map((key) => `localStorage: ${key}`),
    ...Object.keys(sessionStorage).map((key) => `sessionStorage: ${key}`),
    ...(await indexedDB.databases()).map(({ name }) => `IndexedDB: ${name}`),
    ...(await caches.keys()).map((key) => `Cache: ${key}`),
    ...document.cookie.split("; ").filter(Boolean).map((cookie) => `cookie: ${cookie.split("=")[0]}`),
  ]);
}

test("a framed map contacts nothing but PK Spot until the visitor loads it", async ({ page, baseURL }) => {
  const { frame, external } = await openFramed(page, "/de/embedded/map?safe-area=59,0,34,0", baseURL!);
  const gate = frame.locator("app-embed-consent-gate");
  await expect(gate.getByRole("heading", { name: "Parkour Spot Karte" })).toBeVisible();
  await expect(gate.getByText("Google", { exact: true })).toBeVisible();
  await expect(gate.getByText("Gespeichert", { exact: false })).toContainText("club.localhost");

  // The whole dialog fits the phone frame with its safe area, without scrolling.
  const fits = await frame.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight);
  expect(fits).toBe(true);
  const card = await gate.locator(".gate__card").boundingBox();
  const bar = await frame.locator(".embedded-promo").boundingBox();
  expect(card!.y).toBeGreaterThanOrEqual(59);
  expect(bar!.y + bar!.height).toBeLessThanOrEqual(LMB_PHONE.height - 34 + 1);

  await page.waitForTimeout(3000);
  expect(external).toEqual([]);
  // The Privacy Policy, section 4: the frame stores nothing until the visitor loads it.
  expect(await storedInFrame(frame)).toEqual([]);
  await expect(frame.locator("app-embedded-map-page")).toHaveCount(0);

  await gate.getByRole("button", { name: "Karte laden" }).click();
  await expect(frame.locator("app-embedded-map-page")).toBeAttached();
  await expect(gate).toHaveCount(0);

  // Now the map really loads, and it fills the frame above the bar.
  await expect.poll(() => external).toContain("maps.googleapis.com");
  const map = await frame.locator("app-embedded-map-page app-spot-map").boundingBox();
  const loadedBar = await frame.locator(".embedded-promo").boundingBox();
  expect(map!.height).toBeGreaterThan(LMB_PHONE.height / 2);
  expect(map!.y + map!.height).toBeLessThanOrEqual(loadedBar!.y + 1);
});

test("the choice is kept for that site and can be withdrawn under Privacy", async ({ page, baseURL }) => {
  const { frame, external } = await openFramed(page, "/de/embedded/events", baseURL!);
  await frame.getByRole("button", { name: "Events laden" }).click();
  await expect(frame.locator("app-embed-consent-gate")).toHaveCount(0);

  await page.reload();
  const reloaded = page.frames().find((candidate) => candidate.url().startsWith(baseURL!))!;
  await expect(reloaded.locator("app-embedded-events-page")).toBeAttached();
  await expect(reloaded.locator("app-embed-consent-gate")).toHaveCount(0);

  await reloaded.getByRole("button", { name: "Datenschutz" }).click();
  // The dialog can show before the frame reloads, and until then the loaded page
  // may still send requests. The reloaded page starts none, so count from the
  // navigation event itself: a later line could miss its first requests.
  let requestsBeforeReload: number | undefined;
  page.on("framenavigated", (navigated) => {
    if (navigated === reloaded) requestsBeforeReload ??= external.length;
  });
  await reloaded.getByRole("button", { name: "Externe Inhalte nicht mehr laden" }).click();
  await expect.poll(() => requestsBeforeReload).toBeDefined();
  await expect(reloaded.locator("app-embed-consent-gate")).toBeVisible();
  await expect(reloaded.locator("app-embedded-events-page")).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(external.slice(requestsBeforeReload)).toEqual([]);
});

test("another site framing a regular page sees the dialog over it first", async ({ page, baseURL }) => {
  const { frame, external } = await openFramed(page, "/de/map?safe-area=59,0,34,0", baseURL!);
  const gate = frame.locator("app-embed-consent-gate");
  await expect(gate.getByRole("button", { name: "Karte laden" })).toBeVisible();
  // The page underneath stays rendered but cannot be reached until the visitor loads it.
  await expect(frame.locator("app-nav-rail-container")).toHaveAttribute("inert", "");
  const card = await gate.locator(".gate__card").boundingBox();
  expect(card!.y).toBeGreaterThanOrEqual(59);

  await page.waitForTimeout(3000);
  expect(external).toEqual([]);
  expect(await storedInFrame(frame)).toEqual([]);

  await gate.getByRole("button", { name: "Karte laden" }).click();
  await expect(gate).toHaveCount(0);
  // The loaded page keeps the choice and its own data, which withdrawing removes.
  await expect.poll(() => storedInFrame(frame)).toContain("IndexedDB: firebase-heartbeat-database");
  expect(await storedInFrame(frame)).toContain(`localStorage: pkspot:embed-consent:${SITE}`);
  await expect(frame.locator("app-nav-rail-container")).not.toHaveAttribute("inert", "");

  // In the frame, the footer's policy link opens the Privacy dialog to withdraw.
  await frame.locator('a[role="button"]:visible', { hasText: "Datenschutz" }).first().click();
  await frame.getByRole("button", { name: "Externe Inhalte nicht mehr laden" }).click();
  await expect(frame.locator("app-embed-consent-gate")).toBeVisible();
  // The dialog shows before the frame reloads, and reading during the reload throws.
  await expect(async () => expect(await storedInFrame(frame)).toEqual([])).toPass({ timeout: 10_000 });
  await page.waitForTimeout(3000);
  expect(await storedInFrame(frame)).toEqual([]);
});

test("the server renders only the dialog for embedded pages", async ({ request }) => {
  const html = await (await request.get("/de/embedded/map")).text();
  expect(html).toContain("app-embed-consent-gate");
  expect(html).not.toContain("<app-embedded-map-page");
  expect(html).not.toContain("firebasestorage.googleapis.com\" />");
});

test("a framed event map lets the embedding page scroll", async ({ page, baseURL }) => {
  const overscroll = (target: Page | Frame) =>
    target.evaluate(() =>
      [document.documentElement, document.body].map((element) => getComputedStyle(element).overscrollBehaviorY));
  const { frame } = await openFramed(page, "/de/embedded/events/swissjam25/map", baseURL!);
  await frame.locator("app-embed-consent-gate button").first().click();
  await expect(frame.locator("html")).toHaveClass(/map-route-active/u);

  // Tests use a Google Maps stub (fixtures/google-maps.ts), which cannot show how
  // Google's map shares a swipe with the page. "none" on the document is what kept
  // a swipe over the map from the page.
  await expect.poll(() => overscroll(frame)).toEqual(["auto", "auto"]);

  // On PK Spot itself the map still keeps the page from bouncing.
  await page.goto("/de/events/swissjam25/map");
  await expect(page.locator("html")).toHaveClass(/map-route-active/u);
  await expect.poll(() => overscroll(page)).toEqual(["none", "none"]);
});

test("a page whose bundles were missing during a deploy recovers by itself", async ({ page, baseURL }) => {
  // The first visit gets the new page, but the app's bundles are not there yet.
  // What main.js itself is made of has to load, or no code could recover.
  const entry = await entryBundles(page, `${baseURL}/de/embedded/events/swissjam25/map`);
  let missing = 0;
  const bundles = (url: URL) =>
    /\/de\/chunk-[\w-]+\.js$/u.test(url.pathname) && !entry.has(url.pathname.split("/").at(-1)!);
  await page.route(bundles, (route) => {
    missing++;
    return route.fulfill({ status: 404, body: "" });
  });
  const { frame, external } = await openFramed(page, "/de/embedded/events/swissjam25/map", baseURL!);
  const load = frame.locator("app-embed-consent-gate button").first();
  await expect(load).toBeDisabled();
  await expect.poll(() => missing).toBeGreaterThan(0);

  await page.unroute(bundles);
  await expect(load).toBeEnabled({ timeout: 20_000 });
  // It reloaded without storing anything or contacting anyone else.
  expect(await storedInFrame(frame)).toEqual([]);
  expect(external).toEqual([]);
});

test("the event calendar embed shows a month when the snippet asks for it", async ({ page, baseURL }) => {
  await page.addInitScript((version) => {
    // Only for PK Spot itself: in the frame below, the visitor still decides.
    if (window.self === window.top) localStorage.setItem("acceptedVersion", version);
  }, CURRENT_TERMS_VERSION);
  await page.goto("/de/embed?embedType=events&view=calendar");
  await expect(page.locator(".embed-preview iframe")).toHaveAttribute("src", /\/embedded\/events\?view=calendar$/u);
  await expect(async () => {
    await page.locator("app-embed-page app-event-discovery-view-toggle").getByRole("radio", { name: "Listenansicht" }).click();
    await expect(page.locator(".embed-preview iframe")).toHaveAttribute("src", /\/embedded\/events$/u, { timeout: 1_000 });
  }).toPass();

  const start = Date.UTC(2031, 2, 8, 12) / 1000;
  await page.route("https://search.pkspot.app/collections/events_v1/documents/search?**", (route) =>
    route.fulfill({
      json: {
        found: 1, page: 1, facet_counts: [],
        hits: [{
          document: {
            id: "fixture-jam", slug: "fixture-jam", name: "Fixture Jam", published: true,
            venue_string: "Park", locality_string: "Basel, CH", community_keys: ["country:ch"],
            start_seconds: start, end_seconds: start + 3600, time_zone: "Europe/Zurich",
            listing_tier: "formal", event_categories: ["jam"], lifecycle_status: "planned",
          },
        }],
      },
    }));
  const { frame } = await openFramed(page, "/de/embedded/events?view=calendar", baseURL!);
  await frame.locator("app-embed-consent-gate button").first().click();
  const calendar = frame.locator("app-event-calendar");
  await expect(calendar).toBeVisible({ timeout: 20_000 });
  const month = calendar.locator(".calendar-toolbar h2");
  await expect(month).toHaveText("März 2031");
  await expect(calendar.locator('a[href$="/events/fixture-jam"]')).toHaveAttribute("target", "_blank");
  await calendar.getByRole("button", { name: "Nächster Monat" }).click();
  await expect(month).toHaveText("April 2031");
});

test("the frame bar opens PK Spot in a new tab and its Privacy dialog stays narrow", async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 1000, height: 700 });
  const { frame } = await openFramed(page, "/de/embedded/map", baseURL!);
  await page.locator("iframe").evaluate((iframe) => (iframe.style.width = "980px"));

  await expect(frame.locator('.embedded-promo a[href*="utm_content=bottom_banner"]')).toHaveAttribute("target", "_blank");
  await frame.getByRole("button", { name: "Datenschutz" }).click();
  await expect.poll(async () =>
    Math.round((await frame.locator("mat-dialog-container").boundingBox())?.width ?? 0)).toBe(440);
});

test("the embed page offers a map without options that have no effect", async ({ page }) => {
  await page.goto("/de/embed?embedType=map");
  await expect(page.locator(".embed-preview iframe")).toHaveAttribute("src", /\/embedded\/map$/u);
  await expect(page.locator("app-embed-page mat-slide-toggle")).toHaveCount(0);
});
