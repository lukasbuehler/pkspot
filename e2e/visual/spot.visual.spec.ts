import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/test-base";
import { acceptCurrentTerms } from "../fixtures/consent";
import { guardProductionWrites } from "../fixtures/production-write-guard";

test.beforeEach(async ({ page }) => {
  // Never let a scripted click report, upload or save against production.
  await guardProductionWrites(page);
  // Visual fixtures must not depend on the external App Check challenge.
  await page.addInitScript(() => {
    (globalThis as typeof globalThis & { __PKSPOT_STORE_SCREENSHOT__?: boolean })
      .__PKSPOT_STORE_SCREENSHOT__ = true;
  });
});

type SpotFixtureState = "loaded" | "loading";

// Dialog screenshots include their transparent rounded corners. Use a fixed
// surface behind them so independently loading fixture photos cannot change pixels.
const dialogScreenshotStyle = ".cdk-global-overlay-wrapper { background: var(--mat-sys-surface) !important; }";

async function openSpotFixture(
  page: Page,
  viewport = { width: 390, height: 844 },
  state: SpotFixtureState = "loaded",
  extraQuery = "",
  title = "Riverside Training Walls",
) {
  await page.setViewportSize(viewport);
  await acceptCurrentTerms(page);
  const query = `?state=${state}${extraQuery}`;
  await page.goto(`/de/__visual/spot-bottom-sheet${query}`, {
    waitUntil: "domcontentloaded",
  });
  await page.addStyleTag({
    content: `
      app-nav-rail,
      mat-toolbar,
      #alainMenuButton,
      app-footer,
      footer,
      .terms-footer,
      .footer,
      .app-footer {
        visibility: hidden !important;
      }
    `,
  });
  await expect(page.locator("app-map-spot-details-panel")).toBeVisible();
  const details = page.locator("app-spot-details");
  await expect(details).toContainText(title);
  if (state === "loading") {
    await expect(details).toContainText(
      /Loading spot details|Spotdetails werden geladen/u,
    );
  }
  if (state === "loaded") {
    // Photo decoding updates the carousel's aspect ratios and schedules a resize.
    // Wait for both before comparing pixels, especially under full-suite load.
    await expect.poll(() => details.locator("app-img-carousel img").evaluateAll(images =>
      images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0),
    )).toBe(true);
    await details.locator("app-img-carousel img").evaluateAll(images =>
      Promise.all(images.map(image => (image as HTMLImageElement).decode())),
    );
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    ));
  }
  // The fixture opens its sheet once the browser has taken over the
  // server-rendered page. The text above is already in that HTML, so wait
  // for the sheet itself: measured while still rising, it is cut off-place.
  await expect(page.locator("app-bottom-sheet .sheet")).toHaveAttribute(
    "style",
    /translateY\(0px\)/u,
  );
  await page.waitForTimeout(700);
}

async function expandSheetForFullContentSnapshot(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      app-nav-rail-content,
      app-nav-rail-content .main-content,
      .spot-bottom-sheet-visual-page,
      app-bottom-sheet.visual-bottom-sheet {
        height: auto !important;
        min-height: 0 !important;
        overflow: visible !important;
      }

      .spot-bottom-sheet-visual-page {
        padding: 0 !important;
      }

      .map-backdrop {
        display: none !important;
      }

      app-bottom-sheet.visual-bottom-sheet {
        position: static !important;
        display: block !important;
        inset: auto !important;
        width: 390px !important;
        background: transparent !important;
      }

      app-bottom-sheet.visual-bottom-sheet .sheet {
        position: static !important;
        transform: none !important;
        opacity: 1 !important;
        height: auto !important;
        min-height: 0 !important;
        overflow: visible !important;
        border-radius: 28px !important;
      }

      app-bottom-sheet.visual-bottom-sheet .content {
        height: auto !important;
        overflow: visible !important;
      }

      app-bottom-sheet.visual-bottom-sheet app-img-carousel {
        height: 220px !important;
        max-height: 220px !important;
      }
    `,
  });
  await page.waitForTimeout(200);
}

test.describe("Spot Details Visual Regression @visual", () => {
  test("should truncate the pending title and preserve carousel geometry", async ({
    page,
  }) => {
    await openSpotFixture(page, { width: 390, height: 844 }, "loading");

    const loadingTitle = page.locator(".spot-loading-name");
    await expect(loadingTitle).toHaveCSS("white-space", "nowrap");
    await expect(loadingTitle).toHaveCSS("text-overflow", "ellipsis");
    const loadingHeader = await page.locator("mat-card-header").first().boundingBox();
    const sheet = page.locator("app-bottom-sheet .sheet");
    const loadingMedia = page.getByTestId("spot-loading-media");
    const loadingBox = await loadingMedia.boundingBox();
    expect(loadingBox).not.toBeNull();
    if (!loadingBox) return;

    const sheetBox = await sheet.boundingBox();
    expect(sheetBox).not.toBeNull();
    if (!sheetBox) return;

    await expect(page).toHaveScreenshot("spot-details-bottom-sheet-loading.png", {
      clip: {
        x: sheetBox.x,
        y: sheetBox.y,
        width: sheetBox.width,
        height: Math.min(sheetBox.height, 510),
      },
      maxDiffPixels: 250,
      animations: "disabled",
    });

    await openSpotFixture(page, { width: 390, height: 844 });
    const resolvedMedia = page.locator(
      "app-img-carousel .spot-img-container[data-media-index='0']",
    );
    await expect(resolvedMedia).toBeVisible();
    const resolvedBox = await resolvedMedia.boundingBox();
    expect(resolvedBox).not.toBeNull();
    if (!resolvedBox) return;

    expect(Math.abs(loadingBox.x - resolvedBox.x)).toBeLessThanOrEqual(1);
    const resolvedHeader = await page.locator("mat-card-header").first().boundingBox();
    expect(loadingHeader).not.toBeNull();
    expect(resolvedHeader).not.toBeNull();
    // Loaded metadata can make the header taller. Keep the media immediately
    // below it, with the same crop and spacing as the compact loading header.
    expect(Math.abs((resolvedBox.y - loadingBox.y) -
      (resolvedHeader!.height - loadingHeader!.height))).toBeLessThanOrEqual(1);
    expect(Math.abs(loadingBox.width - resolvedBox.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(loadingBox.height - resolvedBox.height)).toBeLessThanOrEqual(1);
  });

  test("should ellipsize an overflowing loading title on narrow phones", async ({ page }) => {
    await openSpotFixture(page, { width: 320, height: 844 }, "loading");
    const title = page.locator(".spot-loading-name");
    // The fixture name fits at 320px now that the header has no "Spot" label,
    // so give it a name long enough to overflow.
    await title.evaluate(element => {
      element.textContent = "Riverside Training Walls and Rooftop Precision Line";
    });
    await expect(title).toHaveCSS("white-space", "nowrap");
    await expect(title).toHaveCSS("text-overflow", "ellipsis");
    const size = await title.evaluate(element => ({
      width: element.clientWidth,
      textWidth: element.scrollWidth,
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    }));
    expect(size.textWidth).toBeGreaterThan(size.width);
    expect(size.height).toBeCloseTo(size.lineHeight, 0);
  });

  test("should match full rich persisted spot details", async ({
    page,
  }) => {
    await openSpotFixture(page, { width: 390, height: 1800 });
    await expandSheetForFullContentSnapshot(page);

    const sheet = page.locator("app-bottom-sheet .sheet");
    const details = sheet.locator("app-spot-details");
    await expect(details.getByRole("button", { name: /In Karten öffnen|Open in Maps/ })).toHaveCount(1);
    await expect(details.getByRole("button", { name: /Open in (Google|Apple) Maps/ })).toHaveCount(0);

    const title = details.locator('.spot-title-text').first();
    await expect(title).toHaveText('Riverside Training Walls');
    await expect(title).toHaveCSS("white-space", "nowrap");
    await expect(title).toHaveCSS("text-overflow", "ellipsis");
    await expect(details).toContainText(/Details|Eigenschaften/u);
    await expect(details).toContainText(
      /Features and amenities|Eigenschaften und Annehmlichkeiten/u,
    );
    await expect(details).toContainText(
      /Rating and user reviews|Bewertungen und Rezensionen/u,
    );
    await expect(details).toContainText(/edits are waiting|Bearbeitungen warten/u);
    await expect(details).toContainText(/License|Lizenz/u);

    await expect(sheet).toHaveScreenshot("spot-details-bottom-sheet.png", {
      maxDiffPixels: 250,
      animations: "disabled",
    });
  });

  test("should keep the collapsed sheet header readable", async ({ page }) => {
    await openSpotFixture(page, { width: 390, height: 844 });

    const sheet = page.locator("app-bottom-sheet .sheet");
    await page.locator("app-bottom-sheet .handle-region").click();
    await page.waitForTimeout(400);
    await page.addStyleTag({
      content: `
        app-bottom-sheet.visual-bottom-sheet .sheet {
          transform: none !important;
        }
      `,
    });
    await page.waitForTimeout(100);

    await expect(sheet).toContainText("Riverside Training Walls");
    // Measure the crop only after the header's collapse transitions and fonts
    // settle. Screenshot animation disabling happens too late for a precomputed clip.
    await page.evaluate(() => document.fonts.ready);
    await sheet.evaluate(async element => {
      await Promise.all(element.getAnimations({subtree: true}).filter((animation) => animation.timeline instanceof DocumentTimeline).map(animation => animation.finished.catch(() => undefined)));
    });
    const box = await sheet.boundingBox();
    expect(box).not.toBeNull();
    if (!box) return;

    const headerBox = await sheet.locator("mat-card-header").first().boundingBox();
    expect(headerBox).not.toBeNull();
    if (!headerBox) return;
    // This assertion protects the collapsed header. Carousel imagery has separate
    // full-sheet coverage and should not make a header regression nondeterministic.
    await expect(page).toHaveScreenshot("spot-details-bottom-sheet-collapsed.png", {
      clip: {
        x: box.x,
        y: box.y,
        width: box.width,
        height: Math.ceil(headerBox.y + headerBox.height - box.y),
      },
      maxDiffPixels: 150,
      animations: "disabled",
    });
  });
});


test("shows an existing Spot report with localized edit and withdrawal actions @visual", async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await acceptCurrentTerms(page);
  await page.goto("/de/__visual/spot-bottom-sheet?report=edit");
  const dialog = page.locator("app-spot-report-dialog");
  await expect(dialog).toContainText("Meldung bearbeiten");
  await expect(dialog).toContainText("Meldung zurückziehen");
  await expect(dialog.locator("textarea")).toHaveValue("Die Trainingsmauer wurde entfernt.");
  await expect(page.locator("mat-dialog-container")).toHaveScreenshot("spot-report-edit-mobile.png", {animations: "disabled"});
  await page.keyboard.press("Escape");
  await expect(page.locator(".spot-access-warning")).toContainText("entfernt");
  await expect(page.locator(".spot-access-warning")).toHaveScreenshot("spot-report-warning.png", {animations: "disabled"});
});

for (const viewport of [{width: 390, height: 844}, {width: 844, height: 390}]) {
  test(`crop dialog stays within safe areas ${viewport.width} @visual`, async ({page}) => {
    await page.setViewportSize(viewport);
    await acceptCurrentTerms(page);
    await page.goto("/de/__visual/spot-bottom-sheet?crop=1");
    await page.evaluate(() => {
      const style = document.documentElement.style;
      style.setProperty("--safe-area-inset-top", "32px");
      style.setProperty("--safe-area-inset-bottom", "24px");
      style.setProperty("--safe-area-inset-left", "28px");
      style.setProperty("--safe-area-inset-right", "0px");
    });
    const dialog = page.locator("app-image-crop-dialog");
    const surface = page.locator(".image-crop-dialog-panel .mat-mdc-dialog-surface");
    await expect(dialog.locator("image-cropper img").first()).toBeVisible();
    const bounds = await surface.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(28);
    expect(bounds!.y).toBeGreaterThanOrEqual(32);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height - 24);
    expect(await surface.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(surface).toHaveScreenshot(`crop-safe-area-${viewport.width}.png`);
    const apply = dialog.locator(".crop-actions button").last();
    await apply.scrollIntoViewIfNeeded();
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(dialog).toHaveCount(0);
  });
}

for (const mode of ["target", "review"]) {
  test(`shared photo ${mode} @visual`, async ({page}) => {
    await page.setViewportSize({width: 390, height: 844});
    await acceptCurrentTerms(page);
    await page.goto(`/de/__visual/spot-bottom-sheet?photos=${mode}`);
    const dialog = page.locator(mode === "target" ? "app-shared-photo-target-dialog" : "app-media-upload-dialog");
    await expect(dialog).toBeVisible();
    if (mode === "target") await expect(dialog.locator("app-spot-picker")).toBeVisible();
    else await expect(dialog.locator("app-media-upload img").first()).toBeVisible();
    await page.addStyleTag({content: dialogScreenshotStyle});
    await expect(page.locator(".mat-mdc-dialog-surface")).toHaveScreenshot(`shared-photo-${mode}.png`);
  });
}

for (const width of [390, 1000]) {
  test(`shared map drafts ${width} @visual`, async ({page}) => {
    await page.setViewportSize({width, height: 844});
    await acceptCurrentTerms(page);
    await page.goto("/de/__visual/spot-bottom-sheet?mapdrafts=1");
    const dialog = page.locator("app-shared-map-drafts-dialog");
    await expect(dialog.locator("article")).toHaveCount(2);
    await expect(dialog.getByRole("button", {name: "Spot erstellen"})).toHaveCount(1);
    await page.addStyleTag({content: dialogScreenshotStyle});
    await expect(page.locator(".mat-mdc-dialog-surface")).toHaveScreenshot(`shared-map-drafts-${width}.png`);
    await dialog.getByRole("button", {name: "Entwurf entfernen"}).first().click();
    await expect(dialog.locator("article")).toHaveCount(1);
  });
}

for (const name of ["Lindenhof", "Riverside Training Walls"]) {
  test(`spot title and activity hierarchy ${name} @visual`, async ({page}) => {
    await openSpotFixture(page, undefined, 'loaded', `&activity=1${name === 'Lindenhof' ? '&shortTitle=1' : ''}`, name);
    const title = page.locator('.spot-title-text').first();
    const badge = page.locator('.spot-header-badges').first();
    const activity = page.locator('.spot-activity-reveal');
    await expect(activity).toContainText('2+');
    await expect(activity).not.toContainText('30');
    expect((await activity.boundingBox())!.height).toBeLessThan(60);
    const titleBox = await title.evaluate(element => {
      const text = document.createRange();
      text.selectNodeContents(element);
      const rect = text.getBoundingClientRect();
      return {y: rect.y, height: rect.height};
    });
    const badgeBox = (await badge.boundingBox())!;
    // The facts and actions row sits directly below the title.
    expect(badgeBox.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height - 2);
    const headerBox = (await page.locator('app-spot-details mat-card-subtitle').last().boundingBox())!;
    expect((await activity.boundingBox())!.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
    await expect(page.locator('app-spot-details')).toHaveScreenshot(`spot-header-${name === 'Lindenhof' ? 'short' : 'long'}.png`, {animations:'disabled'});
    await page.locator('app-bottom-sheet .handle-region').click();
    await expect(activity).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => (await activity.boundingBox())?.height).toBe(0);
  });
}

// Several verifying organizations share one shield; their logos overlap and a
// tap lists them all.
test("spot verified by several organizations @visual", async ({page}) => {
  await openSpotFixture(page, undefined, "loaded", "&stewards=1");
  const badge = page.locator("app-spot-verification-badge").getByRole("button");
  await expect(badge.locator("mat-icon")).toHaveCount(1);
  await expect(badge.locator(".logo")).toHaveCount(3);
  await expect(badge).toContainText("+1");
  await expect(badge)
    .toHaveScreenshot("spot-several-organizations.png", {animations: "disabled"});
  await badge.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    /PK Spot/u, /Riverside Club/u, /Riverside Gym/u, /Riverside Crew/u,
  ]);
});

// Your own record at a Spot comes from your check-ins and logged sessions. It is
// private: only the signed-in owner sees it, with the monthly rank only when
// they take part in Local Legend.
for (const legend of [true, false]) {
  test(`own visits at a Spot ${legend ? "with rank" : "without rank"} @visual`, async ({page}) => {
    await page.clock.setFixedTime(new Date("2026-08-20T12:00:00.000Z"));
    await page.addInitScript((localLegend) => {
      const august = (day: number, hour: number) => Date.UTC(2026, 7, day, hour);
      const spot = {spot_id: "visual-riverside-training-walls", spot_name: "Riverside Training Walls"};
      const session = (id: string, source: string, day: number, hours: number, checkIn?: string) => ({
        id,
        owner_id: "visual-spot-user",
        source,
        started_at_raw_ms: august(day, 16),
        ended_at_raw_ms: august(day, 16 + hours),
        last_activity_raw_ms: august(day, 16 + hours),
        time_zone: "Europe/Zurich",
        spot_visits: [{...spot, arrived_at_raw_ms: august(day, 16), ...(checkIn ? {check_in_id: checkIn} : {})}],
        people_present: [],
        time_created_raw_ms: august(day, 16 + hours),
        time_updated_raw_ms: august(day, 16 + hours),
      });
      const screenshotWindow = window as typeof window & Record<string, unknown>;
      screenshotWindow.__PKSPOT_SCREENSHOT_USER_AGE__ = {
        age_declaration: {
          band: "18_plus",
          source: "pkspot_self_declaration",
          declared_at_raw_ms: Date.UTC(2026, 0, 1),
          version: 1,
      },
      };
      screenshotWindow.__PKSPOT_SCREENSHOT_AUTH_USER__ = {
        uid: "visual-spot-user",
        email: "visual-spot-user@example.test",
        emailVerified: true,
        providerId: "password",
        data: {display_name: "Visual Spot User", verified_email: true, profile_visibility: "public"},
      };
      screenshotWindow.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ = [
        session("visual-spot-session-1", "check_in", 18, 2, "visual-spot-check-in-1"),
        session("visual-spot-session-2", "manual", 11, 1),
        session("visual-spot-session-3", "manual", 2, 1),
      ];
      screenshotWindow.__PKSPOT_SCREENSHOT_LOCAL_LEGEND__ = localLegend;
      if (localLegend) {
        screenshotWindow.__PKSPOT_SCREENSHOT_SPOT_RANKS__ = {
          version: 1,
          month: "2026-08",
          final: false,
          computed_at_raw_ms: august(20, 3),
          spots: {"visual-riverside-training-walls": {status: "ranked", verified_days: 1, rank: 3, tied_with: 0, legend: false}},
        };
      }
    }, legend);
    await openSpotFixture(page);

    const stats = page.locator("app-spot-personal-stats");
    await expect(stats.locator(".spot-visits")).toBeVisible();
    await expect(stats.locator(".spot-visits__numbers dd").first()).toHaveText("3");
    await expect(stats).toContainText(/Only you|Nur du/u);
    await expect(stats.locator(".spot-rank")).toHaveCount(legend ? 1 : 0);
    await expect(stats).toHaveScreenshot(`spot-own-visits-${legend ? "rank" : "no-rank"}.png`, {animations: "disabled"});
  });
}

test("own visits stay hidden when signed out @visual", async ({page}) => {
  await openSpotFixture(page);
  await expect(page.locator("app-spot-personal-stats .spot-visits")).toHaveCount(0);
});

// The server renders before any browser measurement, so compare its layout with
// the hydrated page instead of trusting either on its own. Geometry, not pixels:
// the two differ in fonts and images that are still loading.
test.describe("Spot details server rendering @visual", () => {
  const longTitle = /^Riverside Training Walls and Rooftop/u;
  const route = "/de/__visual/spot-bottom-sheet?state=loaded&longTitle";

  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
    test(`keeps the layout when hydrating at ${viewport.width}px`, async ({ browser, page }) => {
      const server = await browser.newContext({ javaScriptEnabled: false, viewport });
      const serverPage = await server.newPage();
      await serverPage.goto(route, { waitUntil: "domcontentloaded" });

      await page.setViewportSize(viewport);
      await acceptCurrentTerms(page);
      await page.goto(route, { waitUntil: "domcontentloaded" });
      await expect(page.locator("[ngh]")).toHaveCount(0);

      for (const current of [serverPage, page]) {
        const details = current.locator("app-spot-details");
        await expect(details.locator(".spot-title-text").first()).toHaveText(longTitle);
        await expect(details.locator("app-spot-rating").first()).toBeAttached();
        await expect(details.getByRole("button", { name: /Share|teilen/iu }).first()).toBeAttached();
      }

      const measure = async (selector: string) => {
        const [serverBox, hydratedBox] = await Promise.all([
          serverPage.locator("app-spot-details").locator(selector).first().boundingBox(),
          page.locator("app-spot-details").locator(selector).first().boundingBox(),
        ]);
        expect(serverBox, `${selector} on the server`).not.toBeNull();
        expect(hydratedBox, `${selector} after hydrating`).not.toBeNull();
        return { server: serverBox!, hydrated: hydratedBox! };
      };

      const title = await measure(".spot-title-text");
      expect(title.server.height).toBeCloseTo(title.hydrated.height, 0);
      expect(title.server.height).toBeLessThan(48);
      await expect(page.locator("app-spot-details .spot-title-text").first()).toHaveCSS(
        "text-overflow",
        "ellipsis",
      );

      const carousel = await measure("app-img-carousel");
      expect(Math.abs(carousel.server.height - carousel.hydrated.height)).toBeLessThanOrEqual(2);
      const photo = await measure("app-img-carousel .spot-img-container");
      expect(photo.server.width).toBeGreaterThanOrEqual(photo.server.height);

      await server.close();
    });
  }

  // Spot headers collapse with the sheet's progress, and the server assumes a
  // closed sheet. Only the phone layout may render its header collapsed.
  for (const [viewport, expected] of [
    [{ width: 390, height: 844 }, ""],
    [{ width: 1280, height: 800 }, "1"],
  ] as const) {
    test(`renders the map panel open state for ${viewport.width}px`, async ({ browser }) => {
      const context = await browser.newContext({ javaScriptEnabled: false, viewport });
      const page = await context.newPage();
      await page.goto("/de/map", { waitUntil: "domcontentloaded" });
      const progress = await page.locator(".map-panel-home__panel").evaluate(element =>
        getComputedStyle(element).getPropertyValue("--sheet-open-progress").trim(),
      );
      expect(progress).toBe(expected);
      await context.close();
    });
  }
});


/** UI review capture of the full rich Spot details sheet; runs only when UI_REVIEW_DIR is set. */
test("UI review capture spot-details-long mobile", async ({ page }) => {
  const dir = process.env["UI_REVIEW_DIR"];
  test.skip(!dir, "Set UI_REVIEW_DIR to capture review screenshots.");
  await openSpotFixture(page, { width: 390, height: 1800 });
  await expandSheetForFullContentSnapshot(page);
  await page.locator("app-bottom-sheet .sheet").screenshot({
    path: `${dir}/spot-details-long--mobile.png`,
    animations: "disabled",
  });
});
