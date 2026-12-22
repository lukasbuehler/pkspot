import { expect, test, type Frame, type Page } from "@playwright/test";

// A framed PK Spot page asks before it loads anything (src/app/shared/embed-consent.ts).
// The embedding site is faked with a routed origin, so its storage is its own.
const SITE = "http://club.localhost";
const LMB_PHONE = { width: 402, height: 874 };

test.use({
  viewport: LMB_PHONE,
  // The fake site is served by Playwright, so Chromium would treat it as a
  // public page and block its frame from loading the local server.
  launchOptions: {
    args: ["--disable-features=BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessForNavigations,PrivateNetworkAccessForIframes,LocalNetworkAccessChecks"],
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
  // With production App Check on localhost, reCAPTCHA fails after loading.
  await page.addLocatorHandler(page.frameLocator("iframe").locator("app-app-check-error-dialog"), async (dialog) => {
    await dialog.locator("[mat-dialog-close]").first().click();
  });
  await page.goto(`${SITE}/`);
  const frame = page.frames().find((candidate) => candidate.url().startsWith(baseURL));
  if (!frame) throw new Error("PK Spot frame not found");
  return { frame, external };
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
  await reloaded.getByRole("button", { name: "Externe Inhalte nicht mehr laden" }).click();
  await expect(reloaded.locator("app-embed-consent-gate")).toBeVisible();
  await expect(reloaded.locator("app-embedded-events-page")).toHaveCount(0);
  // Requests the loaded page had in flight may still finish; the dialog page starts none.
  const requestsAtDialog = external.length;
  await page.waitForTimeout(3000);
  expect(external.slice(requestsAtDialog)).toEqual([]);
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
  await expect.poll(() => storedInFrame(frame)).toEqual([]);
  await page.waitForTimeout(3000);
  expect(await storedInFrame(frame)).toEqual([]);
});

test("the server renders only the dialog for embedded pages", async ({ request }) => {
  const html = await (await request.get("/de/embedded/map")).text();
  expect(html).toContain("app-embed-consent-gate");
  expect(html).not.toContain("<app-embedded-map-page");
  expect(html).not.toContain("firebasestorage.googleapis.com\" />");
});
