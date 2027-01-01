import { defineConfig, devices } from "@playwright/test";
import { dirname } from "node:path";
import { googleMapsLaunchArgs } from "./e2e/fixtures/google-maps";

const nodeBinDirectory =
  process.env["PKSPOT_HOST_NODE_BIN_DIRECTORY"] ?? dirname(process.execPath);
const webServerPath = `${nodeBinDirectory}:${process.env["PATH"] ?? ""}`;
// Matches test-server.mjs; set PKSPOT_TEST_PORT to run beside another worktree's server.
const testServerUrl = `http://localhost:${process.env["PKSPOT_TEST_PORT"] ?? 4000}`;

/**
 * Playwright configuration for pkspot E2E and visual regression tests.
 * Uses SSR server for proper locale handling (Express redirects to browser locale).
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  testDir: "./e2e",

  /*
   * Keep visual baselines portable between local macOS updates and the
   * Ubuntu GitHub Actions runner. The project name remains in the file name so
   * desktop and mobile snapshots stay separate.
   */
  snapshotPathTemplate:
    "{testDir}/{testFileDir}/{testFileName}-snapshots/{arg}-{projectName}{ext}",

  /* Run tests in files in parallel */
  fullyParallel: true,

  /* Fail the build on CI if you accidentally left test.only in the source code */
  forbidOnly: !!process.env["CI"],

  /* Retry on CI only */
  retries: process.env["CI"] ? 2 : 0,

  /* Opt out of parallel tests on CI for more consistent results */
  /* Limit workers locally to not overload SSR server */
  workers: process.env["CI"] ? 1 : 2,

  /* Reporter to use */
  reporter: [["html", { open: "never" }], ["list"]],

  /* Global test timeout */
  timeout: 60 * 1000,

  /* Shared settings for all projects */
  use: {
    /* Base URL for navigation - the SSR test server */
    baseURL: testServerUrl,

    /* Google Maps is billed per load; tests use a stub (e2e/fixtures/google-maps.ts). */
    launchOptions: { args: [...googleMapsLaunchArgs] },

    /*
     * Playwright emulates a light colour scheme unless told otherwise. The
     * visual baselines show the dark theme, so pin it; a test that checks the
     * light theme emulates it itself (see the `emulate` step in
     * routes.visual.spec.ts).
     */
    colorScheme: "dark",

    /* Collect trace when retrying the failed test */
    trace: "on-first-retry",

    /* Screenshot on failure */
    screenshot: "only-on-failure",

    /* Video on retry */
    video: "on-first-retry",

    /* Navigation timeout */
    navigationTimeout: 30 * 1000,

    /* Action timeout */
    actionTimeout: 15 * 1000,
  },

  /* Configure projects for major browsers */
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
    // Uncomment to add more browsers:
    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'] },
    // },
    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'] },
    // },

    /* Mobile viewports */
    {
      name: "mobile-chrome",
      grepInvert: /@visual/,
      use: { ...devices["Pixel 5"] },
    },
  ],

  /* Visual comparison settings */
  expect: {
    toHaveScreenshot: {
      /* Maximum allowed difference in pixels */
      maxDiffPixels: 100,

      /* Threshold for comparing colors (0-1) */
      threshold: 0.2,

      /* Animation tolerance */
      animations: "disabled",
    },
    toMatchSnapshot: {
      maxDiffPixelRatio: 0.05,
    },
  },

  /* Run SSR server before starting the tests.
   * This requires building first, so we use a combined command.
   * The test server only serves the 'de' locale (dev build).
   */
  webServer: {
    command: `export PATH="${webServerPath}"; npm run build:ci && npm run serve:test`,
    url: testServerUrl,
    reuseExistingServer: !process.env["CI"],
    timeout: 180 * 1000, // 3 minutes for build + server start
  },
});
