import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { acceptCurrentTerms } from "../fixtures/consent";
import { GOOGLE_MAPS_HOSTS, isGoogleMapsUrl, liveGoogleMaps } from "../fixtures/google-maps";
import { expect, test } from "../fixtures/test-base";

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
    await expect.poll(async () => (await saved()).location.lng, { timeout: 2_000 }).toBeGreaterThan(before.location.lng);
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
  const specs = readdirSync(e2e, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".spec.ts"));
  expect(specs.length).toBeGreaterThan(10);
  const bypassing = specs.filter((file) =>
    /import\s*\{[^}]*\btest\b[^}]*\}\s*from\s*["']@playwright\/test["']/u.test(readFileSync(join(e2e, file), "utf8")));
  expect(bypassing).toEqual([]);
});
