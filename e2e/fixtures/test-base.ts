import { test as base, expect } from "@playwright/test";
import { googleMapsLaunchArgs, stubGoogleMaps } from "./google-maps";

/**
 * Custom test fixtures for pkspot E2E tests.
 * Extends the base Playwright test with app-specific helpers. Every spec takes
 * `test` from here, not from "@playwright/test", so none of them loads the
 * billed Google Maps API (see google-maps.ts).
 */
export const test = base.extend<{
  /**
   * Wait for the Angular app to be fully loaded and stable.
   */
  waitForAppReady: () => Promise<void>;
}>({
  context: async ({ context, launchOptions }, use) => {
    if (!googleMapsLaunchArgs.every((arg) => launchOptions.args?.includes(arg))) {
      throw new Error("Add googleMapsLaunchArgs (e2e/fixtures/google-maps.ts) to this spec's launchOptions.args.");
    }
    await stubGoogleMaps(context);
    await use(context);
  },

  waitForAppReady: async ({ page }, use) => {
    const waitForAppReady = async () => {
      // Wait for Angular to be ready
      await page.waitForLoadState("networkidle");

      // Wait for the main app component to be present
      await page.waitForSelector("app-root", { state: "attached" });

      // Give Angular time to stabilize
      await page.waitForTimeout(500);
    };

    await use(waitForAppReady);
  },
});

export { expect };
