import type { BrowserContext, Page } from "@playwright/test";
import { join } from "node:path";

/**
 * Keeps tests off Google's paid Maps services. Every page load that reaches
 * them is billed, and a suite opens hundreds.
 *
 * Two layers: the shared `test` fixture (test-base.ts) answers the Maps script
 * with a stub and refuses every other Maps request, and Chromium is started so
 * that it cannot resolve the Maps hosts at all. The second layer also covers
 * what routes never see: preconnects, service workers, and contexts a test
 * opens itself.
 *
 * Set PKSPOT_E2E_LIVE_MAPS=1 for the few runs that need the real map, such as
 * UI review captures with tiles. It is billed, and it needs an API key that
 * allows Maps, unlike the CI key.
 */
export const liveGoogleMaps = process.env["PKSPOT_E2E_LIVE_MAPS"] === "1";

/**
 * For reports whose meaning depends on the map. Performance numbers from the
 * stub cover the app's own work only: it draws no tiles, hides no colliding
 * markers and moves them all at once in a pan. Compare like with like.
 */
export const googleMapsMode = liveGoogleMaps ? "live" : "stub";

/** Hosts of Google's Maps, Places, Routes and Street View services. `*` matches any characters. */
export const GOOGLE_MAPS_HOSTS: readonly string[] = [
  "maps.googleapis.com",
  "maps.google.com",
  "maps.gstatic.com",
  "mapsresources-pa.googleapis.com",
  "places.googleapis.com",
  "routes.googleapis.com",
  "geocode.googleapis.com",
  "tile.googleapis.com",
  "streetviewpixels-pa.googleapis.com",
  "khm*.googleapis.com",
  "khm*.google.com",
  "mt*.googleapis.com",
  "mt*.google.com",
  "cbk*.googleapis.com",
  "cbk*.google.com",
  "geo*.ggpht.com",
];

const HOST_PATTERNS = GOOGLE_MAPS_HOSTS.map(
  (host) => new RegExp(`^${host.replaceAll(".", "\\.").replaceAll("*", ".*")}$`, "u"),
);

export function isGoogleMapsUrl(url: URL): boolean {
  return HOST_PATTERNS.some((pattern) => pattern.test(url.hostname));
}

/**
 * Chromium arguments that make the Maps hosts unreachable. A spec that sets
 * its own `launchOptions` replaces the ones in playwright.config.ts, so it has
 * to include these.
 */
export const googleMapsLaunchArgs: readonly string[] = liveGoogleMaps
  ? []
  : [`--host-resolver-rules=${GOOGLE_MAPS_HOSTS.map((host) => `MAP ${host} ~NOTFOUND`).join(", ")}`];

const STUB_PATH = join(__dirname, "google-maps-stub.browser.js");

/**
 * Answers the Maps script with the stub, unless this run asked for live maps.
 * The `page` and `context` fixtures have this already; call it for a context a
 * test opens itself.
 */
export async function stubGoogleMaps(context: BrowserContext): Promise<void> {
  if (!liveGoogleMaps) await alwaysStubGoogleMaps(context);
}

/** For fixtures that expect the stub's answers, such as its locality, in a live run too. */
export async function alwaysStubGoogleMaps(target: BrowserContext | Page): Promise<void> {
  await target.route(isGoogleMapsUrl, async (route) => {
    const { hostname, pathname } = new URL(route.request().url());
    if (hostname === "maps.googleapis.com" && pathname === "/maps/api/js") {
      await route.fulfill({ contentType: "text/javascript; charset=utf-8", path: STUB_PATH });
    } else if (pathname === "/maps/api/streetview/metadata") {
      await route.fulfill({ json: { status: "ZERO_RESULTS" }, headers: { "access-control-allow-origin": "*" } });
    } else {
      await route.abort("blockedbyclient");
    }
  });
}
