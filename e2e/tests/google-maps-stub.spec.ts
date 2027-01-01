import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptCurrentTerms } from "../fixtures/consent";
import { GOOGLE_MAPS_HOSTS, isGoogleMapsUrl, liveGoogleMaps } from "../fixtures/google-maps";
import { expect, test } from "../fixtures/test-base";
import { unsharedTestSources } from "../fixtures/unshared-test";

// Google bills every map load, so these keep the other tests away from it
// (see ../fixtures/google-maps.ts).
test.skip(liveGoogleMaps, "PKSPOT_E2E_LIVE_MAPS=1 asks for the real map.");

test("the map runs on the stub: it shows, pans, zooms and remembers its place", async ({ page }) => {
  const answered: string[] = [];
  page.on("response", (response) => {
    if (isGoogleMapsUrl(new URL(response.url()))) answered.push(new URL(response.url()).pathname);
  });
  await acceptCurrentTerms(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem("lastLocationAndZoom")) {
      localStorage.setItem("lastLocationAndZoom", JSON.stringify({ location: { lat: 47.3769, lng: 8.5417 }, zoom: 13 }));
    }
  });
  await page.goto("/de/map");
  const map = page.locator("app-spot-map .gm-style");
  await expect(map).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => google.maps.version)).toBe("stub");
  expect([...new Set(answered)]).toEqual(["/maps/api/js"]);

  const saved = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("lastLocationAndZoom")!) as { location: { lat: number; lng: number }; zoom: number });
  const box = (await map.boundingBox())!;
  const x = box.x + box.width * 0.6;
  const y = box.y + box.height * 0.5;

  // Dragging the map left and up moves the view east and south.
  await expect(async () => {
    const before = await saved();
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 150, y - 100, { steps: 5 });
    await page.mouse.up();
    // Wait for the whole way: a slow drag also saves places in between.
    const dragged = 150 * 360 / (256 * 2 ** before.zoom);
    await expect.poll(async () => (await saved()).location.lng - before.location.lng, { timeout: 2_000 }).toBeCloseTo(dragged, 5);
    expect((await saved()).location.lat).toBeLessThan(before.location.lat);
  }).toPass({ timeout: 20_000 });

  // A press released outside the map leaves nothing behind to drag.
  const rested = await saved();
  await page.mouse.move(box.x + box.width - 2, y);
  await page.mouse.down();
  await map.dispatchEvent("pointermove", { pointerId: 1, buttons: 0, clientX: x, clientY: y });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect((await saved()).location).toEqual(rested.location);

  const { zoom } = await saved();
  await page.mouse.wheel(0, -600);
  await expect.poll(async () => (await saved()).zoom).toBeGreaterThan(zoom);
});

test("the stub's markers sit where their anchor puts them", async ({ page }) => {
  await acceptCurrentTerms(page);
  await page.goto("/de/map");
  await expect(page.locator("app-spot-map .gm-style")).toBeVisible({ timeout: 20_000 });
  const offsets = await page.evaluate(async () => {
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:400px";
    document.body.append(host);
    const center = { lat: 47, lng: 8 };
    const map = new google.maps.Map(host, { center, zoom: 10 });
    const content = document.createElement("div");
    content.style.cssText = "width:40px;height:20px";
    const marker = new google.maps.marker.AdvancedMarkerElement({ map, position: center, content });
    await new Promise<void>((resolve) => google.maps.event.addListenerOnce(map, "idle", () => resolve()));
    const middle = () => {
      const box = (marker as unknown as HTMLElement).getBoundingClientRect();
      return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)];
    };
    const byDefault = middle();
    Object.assign(marker, { anchorLeft: "-50%", anchorTop: "-50%" });
    const centered = middle();
    host.remove();
    return { byDefault, centered };
  });
  expect(offsets).toEqual({ byDefault: [200, 190], centered: [200, 200] });
});

test("the stub's clickable markers work from the keyboard", async ({ page }) => {
  await acceptCurrentTerms(page);
  await page.goto("/de/map");
  await expect(page.locator("app-spot-map .gm-style")).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "marker-host";
    host.style.cssText = "position:fixed;left:0;top:0;width:400px;height:400px;z-index:10000";
    document.body.append(host);
    const center = { lat: 47, lng: 8 };
    const map = new google.maps.Map(host, { center, zoom: 10 });
    const content = document.createElement("div");
    content.innerHTML = "<button>inner</button>";
    const marker = new google.maps.marker.AdvancedMarkerElement({ map, position: center, content, gmpClickable: true });
    const log: string[] = [];
    marker.addEventListener("gmp-click", () => log.push("gmp-click"));
    marker.addListener("click", () => log.push("click"));
    // Runs after the marker's own handler, so it sees whether Space would scroll.
    marker.addEventListener("keydown", (event) => log.push(`${(event as KeyboardEvent).key} ${event.defaultPrevented}`));
    Object.assign(window, { stubMarker: marker, stubMarkerLog: log });
  });
  const marker = page.locator("#marker-host gmp-advanced-marker");
  const log = () => page.evaluate(() =>
    (window as unknown as { stubMarkerLog: string[] }).stubMarkerLog.splice(0));
  const setClickable = (clickable: boolean) => page.evaluate((value) => {
    (window as unknown as { stubMarker: { gmpClickable: boolean } }).stubMarker.gmpClickable = value;
  }, clickable);

  await expect(marker).toHaveAttribute("role", "button");
  await expect(marker).toHaveAttribute("tabindex", "0");
  await marker.focus();
  await page.keyboard.press("Enter");
  expect(await log()).toEqual(["gmp-click", "click", "Enter true"]);
  await page.keyboard.press("Space");
  expect(await log()).toEqual(["gmp-click", "click", "  true"]);
  await page.keyboard.press("a");
  expect(await log()).toEqual(["a false"]);
  await marker.click({ position: { x: 1, y: 1 } });
  expect(await log()).toEqual(["gmp-click", "click"]);

  // A key on a button inside the marker is that button's: its own click bubbles
  // up, as a pointer's does, and the marker must not add a second one.
  await marker.getByRole("button", { name: "inner" }).press("Enter");
  expect(await log()).toEqual(["Enter false", "gmp-click", "click"]);

  await setClickable(false);
  await expect(marker).not.toHaveAttribute("role");
  await expect(marker).not.toHaveAttribute("tabindex");
  await marker.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    (element as HTMLElement).click();
  });
  expect(await log()).toEqual(["Enter false"]);
  await setClickable(true);
  await expect(marker).toHaveAttribute("role", "button");
  await expect(marker).toHaveAttribute("tabindex", "0");
});

test("loading the map after the terms are accepted finishes at 100 percent", async ({ page }) => {
  await page.goto("/de/map");
  // Accepted only now, so the app adds the Maps script itself and reports its
  // progress from the script's load event as well as from the callback.
  // The button to accept replaces "read on" once the legal note is in view.
  const welcome = page.getByRole("dialog", { name: "Willkommen bei PK Spot" });
  await welcome.getByText("Mit jedem der beiden Buttons").scrollIntoViewIfNeeded({ timeout: 20_000 });
  await welcome.getByRole("button", { name: "Mit Analytics zustimmen" }).click();
  await expect(page.locator("app-spot-map .gm-style")).toBeVisible({ timeout: 20_000 });
  const progress = await page.evaluate(() => {
    const { ng } = window as unknown as {
      ng: { getComponent(element: Element): { mapsService: { loadingProgress$: { value: number } } } };
    };
    return ng.getComponent(document.querySelector("app-map-page")!).mapsService.loadingProgress$.value;
  });
  expect(progress).toBe(100);
});

test("the stub's shapes keep the geometry they are created with", async ({ page }) => {
  await acceptCurrentTerms(page);
  await page.goto("/de/map");
  await expect(page.locator("app-spot-map .gm-style")).toBeVisible({ timeout: 20_000 });
  const shapes = await page.evaluate(() => {
    const corners = [{ lat: 1, lng: 1 }, { lat: 1, lng: 2 }, { lat: 2, lng: 2 }];
    const bounds = { north: 2, south: 1, east: 2, west: 1 };
    const lengths = (polygon: google.maps.Polygon) => polygon.getPaths().getArray().map((path) => path.getLength());
    return {
      onePath: lengths(new google.maps.Polygon({ paths: corners })),
      twoPaths: lengths(new google.maps.Polygon({ paths: [corners, corners] })),
      noPath: lengths(new google.maps.Polygon()),
      circle: new google.maps.Circle({ center: corners[0], radius: 5 }).getCenter()?.toJSON(),
      rectangle: new google.maps.Rectangle({ bounds }).getBounds()?.toJSON(),
      marker: new google.maps.Marker({ position: corners[1] }).getPosition()?.toJSON(),
    };
  });
  expect(shapes).toEqual({
    onePath: [3], twoPaths: [3, 3], noPath: [0],
    circle: { lat: 1, lng: 1 },
    rectangle: { north: 2, south: 1, east: 2, west: 1 },
    marker: { lat: 1, lng: 2 },
  });
});

test("no request reaches Google's Maps hosts, even without the stub's routes", async ({ context, page }) => {
  const urls = GOOGLE_MAPS_HOSTS.map((host) => `https://${host.replaceAll("*", "0")}/maps/api/js`);
  const failures = async () => {
    const reasons: (string | undefined)[] = [];
    for (const url of urls) {
      const failed = page.waitForEvent("requestfailed", (request) => request.url() === url);
      await page.evaluate((target) => fetch(target, { mode: "no-cors" }).catch(() => undefined), url);
      reasons.push((await failed).failure()?.errorText);
    }
    return [...new Set(reasons)];
  };
  await page.goto("/de/about");
  await context.unrouteAll();
  expect(await failures()).toEqual(["net::ERR_NAME_NOT_RESOLVED"]);
});

test("every spec takes its test function from the shared fixture", () => {
  const e2e = join(__dirname, "..");
  // Helpers count as well: a spec could take Playwright's `test` through one.
  // The extensions are the ones Playwright loads.
  const files = readdirSync(e2e, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.[cm]?[jt]sx?$/u.test(file) && file !== join("fixtures", "test-base.ts"));
  expect(files.filter((file) => file.includes(".spec.")).length).toBeGreaterThan(10);
  const bypassing = files.flatMap((file) =>
    unsharedTestSources(file, readFileSync(join(e2e, file), "utf8")).map((source) => `${file}: ${source}`));
  expect(bypassing).toEqual([]);
});

test("the shared fixture check sees every way to import Playwright's test", () => {
  const caught = [
    `import { test } from "@playwright/test";`,
    `import { expect, test as base } from "@playwright/test";`,
    `import {\n  type Page,\n  test,\n} from '@playwright/test';`,
    `import { test } /* comment */ from "@playwright/test";`,
    `import /* { expect } */ { test } from /* here */ "@playwright/test";`,
    `import * as pw from "@playwright/test";`,
    `import pw from "@playwright/test";`,
    `import pw, { expect } from "@playwright/test";`,
    `import { default as pw } from "@playwright/test";`,
    `import { test } from "playwright/test";`,
    `import pw = require("@playwright/test");`,
    `const { test } = require("@playwright/test");`,
    `const { test } = await import("@playwright/test");`,
    `export { test } from "@playwright/test";`,
    `export * from "@playwright/test";`,
  ];
  const allowed = [
    `import { expect, type Page } from "@playwright/test";`,
    `import type { test } from "@playwright/test";`,
    `import type * as pw from "@playwright/test";`,
    `import { type test, expect } from "@playwright/test";`,
    `import { expect as test } from "@playwright/test";`,
    `import { expect, test } from "../fixtures/test-base";`,
    `// import { test } from "@playwright/test";`,
    `const text = 'import { test } from "@playwright/test";';`,
  ];
  expect(caught.filter((source) => unsharedTestSources("a.spec.ts", source).length !== 1)).toEqual([]);
  for (const file of ["helper.js", "helper.mjs", "helper.cts", "a.spec.tsx", "a.spec.jsx"]) {
    expect(unsharedTestSources(file, `export { test } from "@playwright/test";`)).toHaveLength(1);
  }
  expect(allowed.filter((source) => unsharedTestSources("a.spec.ts", source).length !== 0)).toEqual([]);
});
