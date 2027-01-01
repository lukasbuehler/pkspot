import { expect, test } from "../fixtures/test-base";
import { HomePage } from "../pages/home.page";

/**
 * Visual regression tests for the Home page.
 * Tag with @visual for selective test runs.
 * Note: Uses 'de' locale for SSR dev build compatibility.
 */
test.describe("Home Page Visual Regression @visual", () => {
  let homePage: HomePage;

  test.beforeEach(async ({ page }) => {
    homePage = new HomePage(page);
  });

  test("should match home page screenshot - desktop", async ({ page }) => {
    // Set desktop viewport
    await page.setViewportSize({ width: 1920, height: 1080 });

    await homePage.goto("de");

    // Wait for any animations to complete
    await page.waitForTimeout(2000);

    // The shared viewport clamp must not stretch the welcome dialog on desktop.
    const welcome = page.locator("mat-dialog-container");
    await expect(welcome).toBeVisible();
    expect((await welcome.boundingBox())!.width).toBeLessThanOrEqual(680);

    const dynamicMap = page.locator(
      "app-google-map-2d canvas, .gm-style, google-map"
    );

    // Take full page screenshot
    await expect(page).toHaveScreenshot("home-page-desktop.png", {
      maxDiffPixels: 12_000,
      fullPage: true,
      animations: "disabled",
      mask: [dynamicMap],
    });
  });

  test("should match home page screenshot - tablet", async ({ page }) => {
    // Set tablet viewport
    await page.setViewportSize({ width: 768, height: 1024 });

    await homePage.goto("de");
    await page.waitForTimeout(2000);
    const dynamicMap = page.locator(
      "app-google-map-2d canvas, .gm-style, google-map"
    );

    await expect(page).toHaveScreenshot("home-page-tablet.png", {
      maxDiffPixels: 2_000,
      fullPage: true,
      animations: "disabled",
      mask: [dynamicMap],
    });
  });

  test("should match home page screenshot - mobile", async ({ page }) => {
    // Set mobile viewport
    await page.setViewportSize({ width: 375, height: 667 });

    await homePage.goto("de");
    await page.waitForTimeout(2000);
    const dynamicMap = page.locator(
      "app-google-map-2d canvas, .gm-style, google-map"
    );

    await expect(page).toHaveScreenshot("home-page-mobile.png", {
      maxDiffPixels: 500,
      fullPage: true,
      animations: "disabled",
      mask: [dynamicMap],
    });
  });

  test("should match navigation area screenshot", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });

    await homePage.goto("de");
    await page.waitForTimeout(1000);

    // Capture just the navigation area
    const nav = page.locator("app-nav-rail, mat-toolbar, header, nav").first();

    if (await nav.isVisible()) {
      await expect(nav).toHaveScreenshot("home-navigation.png", {
        maxDiffPixels: 100,
        animations: "disabled",
      });
    }
  });
});

test.describe("Home Page - Dark Mode Visual @visual", () => {
  test("should match home page in dark mode", async ({ page }) => {
    // Emulate dark color scheme
    await page.emulateMedia({ colorScheme: "dark" });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/de/");
    await page.waitForSelector("app-root", {
      state: "attached",
      timeout: 15000,
    });
    await page.waitForTimeout(2000);
    const dynamicMap = page.locator(
      "app-google-map-2d canvas, .gm-style, google-map"
    );

    await expect(page).toHaveScreenshot("home-page-dark-mode.png", {
      maxDiffPixels: 12_000,
      fullPage: true,
      animations: "disabled",
      mask: [dynamicMap],
    });
  });
});
