import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { currentTermsVersion, installSceneFixtures } from "./store-screenshots/fixtures.mjs";
import { drawNaturalEarth, mercatorY } from "./store-screenshots/natural-earth.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const configPath = path.join(repoRoot, "scripts/store-screenshots/config.json");
const config = JSON.parse(await readFile(configPath, "utf8"));
const args = parseArgs(process.argv.slice(2));

if (args.help) {
  printHelp();
  process.exit(0);
}

const outputMode = args.mode ?? config.outputMode ?? "composed";
if (!["composed", "device", "creative"].includes(outputMode)) {
  throw new Error(`Unknown output mode: ${outputMode}`);
}
const selectedLocales = filterByIds(
  config.locales,
  args.locales,
  "locale",
);
// Reference assets (kept for comparison, never uploaded) render only by id.
const selectedCreativeAssets = outputMode === "creative"
  ? filterByIds(config.creativeAssets ?? [], args.assets, "creative asset")
    .filter((asset) => args.assets || !asset.reference)
  : [];
const selectedDevices = filterByIds(
  config.devices,
  args.devices ?? (outputMode === "creative"
    ? getCreativeAssetDeviceIds(selectedCreativeAssets)
    : config.defaultDevices),
  "device",
);
const selectedScenes = filterByIds(
  config.scenes,
  args.scenes,
  "scene",
);
// Each device captures only the routes its outputs place, so a device with a
// desktop-sized viewport never renders the phone-only routes and vice versa.
const captureIdsByDevice = new Map(selectedDevices.map((device) => [device.id, new Set()]));
if (outputMode === "device") {
  for (const device of selectedDevices) {
    for (const screenshot of config.deviceScreenshots ?? []) {
      captureIdsByDevice.get(device.id).add(screenshot.capture);
    }
  }
} else if (outputMode === "creative") {
  for (const asset of selectedCreativeAssets) {
    for (const { device, capture } of getCreativeAssetCaptures(asset)) {
      captureIdsByDevice.get(device)?.add(capture);
    }
  }
} else {
  for (const scene of selectedScenes) {
    for (const device of selectedDevices) {
      const layout = getSceneLayout(scene, device);
      if (!layout) continue;
      for (const placement of layout.placements) {
        captureIdsByDevice.get(device.id).add(placement.capture);
      }
    }
  }
}
// Devices with "captureFrom" share another device's captures (same viewport,
// different output size), so their routes are captured once on that device.
for (const device of selectedDevices) {
  if (!device.captureFrom) continue;
  const source = config.devices.find((item) => item.id === device.captureFrom);
  if (!source) throw new Error(`${device.id}: unknown captureFrom device ${device.captureFrom}`);
  const sourceIds = captureIdsByDevice.get(source.id) ?? new Set();
  for (const id of captureIdsByDevice.get(device.id)) sourceIds.add(id);
  captureIdsByDevice.set(source.id, sourceIds);
  captureIdsByDevice.delete(device.id);
}
// iOS devices with "simulator" are captured by scripts/store-screenshots/simulator.mjs,
// which shows the native tab bar and status bar; this script only composes them.
const captureDevices = config.devices.filter((device) => !device.simulator && captureIdsByDevice.get(device.id)?.size);
const captureIds = new Set([...captureIdsByDevice.values()].flatMap((ids) => [...ids]));
const selectedCaptures = config.captures.filter((capture) =>
  captureIds.has(capture.id),
);
const baseUrl = args.baseUrl ?? process.env["STORE_SCREENSHOT_BASE_URL"] ?? config.baseUrl;
const outputRoot = path.resolve(repoRoot, args.outputRoot ?? config.outputRoot);
const captureRoot = path.resolve(repoRoot, args.captureRoot ?? config.captureRoot);
const deviceScreenshotRoot = path.resolve(
  repoRoot,
  args.deviceScreenshotRoot ?? config.deviceScreenshotRoot ?? config.captureRoot,
);

if (args.list) {
  printSelection();
  process.exit(0);
}

if (selectedCaptures.length === 0) {
  throw new Error("No captures selected. Check scene layouts in the screenshot config.");
}

await ensureDir(outputRoot);
await ensureDir(captureRoot);
await ensureDir(deviceScreenshotRoot);

const managedSsrServer = await maybeStartSsrServer();
let browser;
try {
  browser = await launchBrowser();

  if (!args.skipCapture) {
    await captureAppRoutes(browser);
  }

  if (args.captureOnly) {
    // Captures have already been written above.
  } else if (outputMode === "device") {
    await writeDeviceScreenshots();
  } else if (outputMode === "creative") {
    await composeCreativeAssets(browser);
  } else {
    await composeStoreScreenshots(browser);
  }
} finally {
  if (browser) {
    await closeBrowser(browser);
  }
  await stopManagedProcess(managedSsrServer);
}

async function writeDeviceScreenshots() {
  for (const locale of selectedLocales) {
    for (const device of selectedDevices) {
      for (const screenshot of config.deviceScreenshots ?? []) {
        const capture = config.captures.find((item) => item.id === screenshot.capture);
        if (!capture) {
          throw new Error(`Unknown device screenshot capture: ${screenshot.capture}`);
        }

        const capturePath = getDeviceScreenshotPath(locale, device, capture.id);
        if (!existsSync(capturePath)) {
          throw new Error(`Missing capture ${path.relative(repoRoot, capturePath)}.`);
        }

        const outputPath = getFinalScreenshotPath(locale, device, screenshot.index);
        await ensureDir(path.dirname(outputPath));
        await copyFile(capturePath, outputPath);
        console.log(`[store-screenshots] wrote ${path.relative(repoRoot, outputPath)}`);
      }
    }
  }
}

async function captureAppRoutes(browserInstance) {
  const jobs = selectedLocales.flatMap(locale => captureDevices.map(device => ({ locale, device })));
  // Bound simultaneous Maps loads, and finish every context before closing Chromium.
  while (jobs.length) {
    const results = await Promise.allSettled(jobs.splice(0, 3).map(async ({ locale, device }) => {
      const context = await browserInstance.newContext({
        viewport: {
          width: device.viewport.width,
          height: device.viewport.height,
        },
        deviceScaleFactor: device.viewport.deviceScaleFactor,
        isMobile: device.viewport.isMobile,
        hasTouch: device.viewport.hasTouch,
        colorScheme: "dark",
        // Google Maps picks its label and attribution language from the browser.
        locale: locale.androidLocale ?? locale.id,
      });

      try {
        const deviceCaptureIds = captureIdsByDevice.get(device.id);
        for (const capture of selectedCaptures.filter(item => deviceCaptureIds.has(item.id))) {
          // Two retries: the dev-mode SSR server occasionally fails a render (an
          // Angular i18n hydration assertion that production builds skip).
          for (let attempt = 1; ; attempt += 1) {
            const page = await context.newPage();
            try {
              logBrowserDiagnostics(page, locale, device, capture);
              await installFixedClock(page, getFixedTime(capture));
              await installNativeLikeEnvironment(
                page,
                device,
                getLocalStorageSeed(capture),
                getMockAuthUser(capture),
                getMockEventRsvps(capture),
              );
              await installSceneFixtures(page, capture, await loadLocaleCopy(locale), config);
              const url = routeUrl(capture.path, locale);
              const capturePath = getDeviceScreenshotPath(locale, device, capture.id);
              await ensureDir(path.dirname(capturePath));

              try {
                await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
              } catch (error) {
                throw new Error(
                  `Could not open ${url}. Run "npm run screenshots:store -- --build" ` +
                    "to rebuild and start the local screenshot SSR server, or pass --base-url / STORE_SCREENSHOT_BASE_URL.\n" +
                    `Original error: ${error.message}`,
                );
              }

              await applyCaptureStyles(page, device, capture);
              if (capture.waitForSelector) {
                await page.waitForSelector(capture.waitForSelector, {
                  state: "visible",
                  timeout: 30_000,
                });
              }
              // Layout changes such as hiding the side panel stop the map
              // from loading markers when they apply before the first load.
              if (capture.cssAfterLoad) await page.addStyleTag({ content: capture.cssAfterLoad });

              await page.waitForTimeout(capture.settleMs ?? 800);
              if (capture.expandSheet) {
                const handle = page.locator('app-bottom-sheet .handle-region');
                if (await handle.isVisible()) {
                  // Routes may already open their sheet; never blindly toggle it closed.
                  // A tap moves the sheet one stop up, and a sheet with a half
                  // stop needs two taps from its peek.
                  for (let tap = 0; tap < 2; tap += 1) {
                    const bounds = await handle.boundingBox();
                    if (bounds.y <= device.viewport.height * 0.4) break;
                    await handle.click();
                    await page.waitForTimeout(900);
                  }
                  await page.waitForFunction(() => {
                    const sheet = document.querySelector('app-bottom-sheet .handle-region');
                    return sheet.getBoundingClientRect().top < innerHeight * 0.4;
                  });
                  await page.waitForTimeout(500);
                }
              }
              // Opens collapsed parts the shot shows, such as an expansion panel.
              for (const selector of capture.openSelectors ?? []) {
                await page.locator(selector).first().click();
                await page.waitForTimeout(500);
              }
              if (capture.scrollToSelector) {
                const target = page.locator(capture.scrollToSelector).first();
                await target.evaluate((element, clearance) => {
                  element.scrollIntoView({ block: 'start', behavior: 'instant' });
                  let parent = element.parentElement;
                  while (parent) {
                    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
                      parent.scrollTop -= clearance;
                      return;
                    }
                    parent = parent.parentElement;
                  }
                  window.scrollBy({ top: -clearance, behavior: 'instant' });
                }, device.safeArea.top);
                await page.waitForTimeout(400);
              }
              for (const selector of capture.dismissSelectors ?? []) {
                const button = page.locator(selector).first();
                if (await button.isVisible()) await button.click();
              }
              await page.locator('mat-snack-bar-container').waitFor({ state: 'hidden', timeout: 15_000 });
              await page.evaluate(() => document.fonts.ready);
              if ((capture.excludeLinkedGooglePlaces ?? config.excludeLinkedGooglePlaces) &&
                  await page.locator('app-spot-details app-google-place-preview').count()) {
                throw new Error('Linked Google Place preview is still present. Rebuild the screenshot bundle with --build.');
              }
              if (capture.saveText) {
                await writeFile(getCaptureTextPath(capturePath), JSON.stringify(await page.evaluate((selectors) => Object.fromEntries(
                  Object.entries(selectors).map(([key, selector]) => [key,
                    [...document.querySelectorAll(selector)].map((element) => element.textContent.trim()).filter(Boolean)]),
                ), capture.saveText), null, 2));
              }
              if (capture.cssBeforeScreenshot) {
                await page.addStyleTag({ content: capture.cssBeforeScreenshot });
                await page.waitForTimeout(500);
              }
              await page.screenshot({
                path: capturePath,
                fullPage: false,
                animations: "disabled",
                omitBackground: capture.transparent === true,
              });
              await page.close();
              console.log(
                `[store-screenshots] captured ${locale.id}/${device.id}/${capture.id}`,
              );
              break;
            } catch (error) {
              if (attempt >= 3) throw error;
              console.warn(`[store-screenshots] retrying ${locale.id}/${device.id}/${capture.id}: ${error.message.split("\n")[0]}`);
              await page.close();
            }
          }
        }
      } catch (error) {
        const failedPage = context.pages().at(-1);
        if (failedPage) {
          const failureRoot = path.join(repoRoot, 'output/store-screenshots/failures');
          await ensureDir(failureRoot);
          const name = `${locale.id}-${device.id}`;
          await failedPage.screenshot({ path: path.join(failureRoot, `${name}.png`) });
          await writeFile(path.join(failureRoot, `${name}.txt`), await failedPage.locator('body').innerText());
        }
        throw error;
      } finally {
        await context.close();
      }
    }));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }
}

async function composeStoreScreenshots(browserInstance) {
  const robotoUrl = await dataUrl(path.join(repoRoot, "src/assets/fonts/Roboto/Roboto-VariableFont_wdth,wght.ttf"), "font/ttf");

  for (const locale of selectedLocales) {
    const copy = await loadLocaleCopy(locale);

    for (const device of selectedDevices) {
      for (const scene of selectedScenes) {
        const layout = getSceneLayout(scene, device);
        if (!layout) continue;

        const outputPath = getFinalScreenshotPath(locale, device, sceneIndex(scene, device));
        await ensureDir(path.dirname(outputPath));

        const html = await buildSceneHtml({
          device,
          scene,
          layout,
          copy,
          locale,
          robotoUrl,
        });
        const page = await browserInstance.newPage({
          viewport: device.output,
          deviceScaleFactor: 1,
          colorScheme: "dark",
        });
        await page.setContent(html, { waitUntil: "load" });
        await page.evaluate(() => document.fonts?.ready);
        await validateComposition(page, `${locale.id}/${device.id}/${scene.id}`);
        await page.screenshot({ path: outputPath, fullPage: false, animations: "disabled" });
        await page.close();
        console.log(`[store-screenshots] wrote ${path.relative(repoRoot, outputPath)}`);
      }
    }
  }
  await writePreviewGallery();
}

/**
 * Renders store artwork that is not a device screenshot: the App Store product
 * page header and search result assets, and the Google Play feature graphic.
 * Each asset declares an art safe area; the headline must stay inside it and
 * at least one device must overlap it, so cropped placements keep their focus.
 */
async function composeCreativeAssets(browserInstance) {
  const robotoUrl = await dataUrl(path.join(repoRoot, "src/assets/fonts/Roboto/Roboto-VariableFont_wdth,wght.ttf"), "font/ttf");
  const markerUrl = await dataUrl(path.join(repoRoot, "src/assets/fonts/PermanentMarker-Regular.ttf"), "font/ttf");

  for (const locale of selectedLocales) {
    const copy = await loadLocaleCopy(locale);
    for (const asset of selectedCreativeAssets) {
      const outputPath = path.join(repoRoot, renderPathPattern(asset.outputPathPattern, locale, { id: asset.id }));
      await ensureDir(path.dirname(outputPath));
      if (asset.kind === "worldMap") {
        await composeWorldMapAsset(browserInstance, { asset, locale, copy, robotoUrl, outputPath });
        continue;
      }
      if (asset.kind === "spotPhoto") {
        await composeSpotPhotoAsset(browserInstance, { asset, locale, copy, robotoUrl, outputPath });
        continue;
      }
      const page = await browserInstance.newPage({
        viewport: asset.output,
        deviceScaleFactor: 1,
        colorScheme: "dark",
      });
      await page.setContent(await buildCreativeAssetHtml({ asset, locale, copy, robotoUrl, markerUrl }), { waitUntil: "load" });
      await page.evaluate(() => document.fonts?.ready);
      await validateCreativeAsset(page, `${locale.id}/${asset.id}`);
      await page.screenshot({ path: outputPath, fullPage: false, animations: "disabled" });
      await page.close();
      await assertOpaquePng(outputPath);
      console.log(`[store-screenshots] wrote ${path.relative(repoRoot, outputPath)}`);
    }
  }
}

/**
 * Logo and slogan over one world-wide map capture. Google Maps repeats
 * horizontally, so a capture exactly one world wide tiles seamlessly: the
 * header video pans across two copies side by side, and an integer step that
 * divides the world width makes the last frame lead straight back into the first.
 */
async function composeWorldMapAsset(browserInstance, { asset, locale, copy, robotoUrl, outputPath }) {
  const { default: sharp } = await import("sharp");
  const lines = copy[asset.copyKey]?.lines;
  if (!lines?.length) throw new Error(`Missing copy lines "${asset.copyKey}" for ${locale.id}`);

  const device = config.devices.find((item) => item.id === asset.backdrop.device);
  const capturePath = requireCapture(locale, device, asset.backdrop.capture);
  const worldWidth = device.viewport.width * device.viewport.deviceScaleFactor;
  const { width: captureWidth } = await sharp(capturePath).metadata();
  if (captureWidth !== worldWidth) {
    throw new Error(`${path.relative(repoRoot, capturePath)} is ${captureWidth}px wide, expected one world of ${worldWidth}px`);
  }
  let world = capturePath;
  let attribution = null;
  if (asset.basemap?.source === "naturalEarth") {
    // The capture holds only the app's own markers on transparency; draw the
    // public-domain map under them in the same projection. It needs no credit,
    // which matters because App Store art may not show copyright symbols.
    const { height: captureHeight } = await sharp(capturePath).metadata();
    const capture = config.captures.find((item) => item.id === asset.backdrop.capture);
    const centerLat = capture.localStorage.lastLocationAndZoom.location.lat;
    const top = mercatorY(centerLat, worldWidth) - (device.viewport.height * device.viewport.deviceScaleFactor) / 2;
    const basemap = await drawNaturalEarth(browserInstance, {
      width: worldWidth,
      height: captureHeight,
      top,
      colors: asset.basemap.colors,
    });
    world = await sharp(basemap).composite([{ input: capturePath }]).png().toBuffer();
  } else {
    // The map's own attribution is hidden in the capture because it would pan
    // with the map; it is shown again as a fixed overlay with Google's text.
    const savedText = JSON.parse(await readFile(getCaptureTextPath(capturePath), "utf8"));
    attribution = savedText.mapAttribution
      ?.filter((text) => text.includes("©"))
      .sort((a, b) => a.length - b.length)[0];
    if (!attribution) throw new Error(`${locale.id}/${asset.id}: no Google Maps attribution was saved with the capture`);
  }

  const page = await browserInstance.newPage({ viewport: asset.output, deviceScaleFactor: 1 });
  await page.setContent(await buildWorldMapOverlayHtml({ asset, lines, attribution, robotoUrl }), { waitUntil: "load" });
  await page.evaluate(() => document.fonts?.ready);
  await validateLogoAndSlogan(page, `${locale.id}/${asset.id}`, { inSafeArea: asset.safeAreaHolds });
  const overlay = await page.screenshot({ omitBackground: true, animations: "disabled" });
  await page.close();

  const { crop } = asset.backdrop;
  const band = await sharp(world)
    .extract({ left: 0, top: crop.y, width: worldWidth, height: crop.height })
    .png()
    .toBuffer();
  const tiled = await sharp({ create: { width: worldWidth * 2, height: crop.height, channels: 3, background: asset.background } })
    .composite([{ input: band, left: 0, top: 0 }, { input: band, left: worldWidth, top: 0 }])
    .png()
    .toBuffer();

  await sharp(tiled)
    .extract({ left: crop.x, top: 0, width: crop.width, height: crop.height })
    .resize(asset.output.width, asset.output.height, { kernel: "lanczos3" })
    .composite([{ input: overlay }])
    .png()
    .toFile(outputPath);
  await assertOpaquePng(outputPath);
  console.log(`[store-screenshots] wrote ${path.relative(repoRoot, outputPath)}`);

  if (!asset.videoPathPattern) return;
  const { fps, step } = asset.pan;
  if (worldWidth % step) throw new Error(`${asset.id}: pan step ${step} does not divide the world width ${worldWidth}`);
  const frames = worldWidth / step;
  const workRoot = path.join(captureRoot, "creative", locale.id, asset.id);
  await ensureDir(workRoot);
  const tiledPath = path.join(workRoot, "tiled.png");
  const overlayPath = path.join(workRoot, "overlay.png");
  await writeFile(tiledPath, tiled);
  await writeFile(overlayPath, overlay);
  const videoPath = path.join(repoRoot, renderPathPattern(asset.videoPathPattern, locale, { id: asset.id }));
  await ensureDir(path.dirname(videoPath));
  await runFfmpeg([
    "-y", "-loglevel", "error",
    "-loop", "1", "-framerate", String(fps), "-i", tiledPath,
    "-loop", "1", "-framerate", String(fps), "-i", overlayPath,
    "-filter_complex",
    `[0]crop=${crop.width}:${crop.height}:'mod(${crop.x}+n*${step},${worldWidth})':0,` +
      `scale=${asset.output.width}:${asset.output.height}:flags=lanczos[map];` +
      "[map][1]overlay=0:0:format=auto,format=yuv420p",
    "-frames:v", String(frames), "-r", String(fps),
    "-c:v", "libx264", "-profile:v", "high", "-preset", "slow", "-crf", "16",
    "-movflags", "+faststart",
    videoPath,
  ]);
  console.log(`[store-screenshots] wrote ${path.relative(repoRoot, videoPath)} (${frames} frames, ${(frames / fps).toFixed(2)}s loop)`);
}

/** The stacked PK Spot logo above the localized slogan, as used by the header and search art. */
async function logoAndSlogan({ asset, lines }) {
  const { text } = asset;
  const logoFile = text.logo === "oneline" ? "pkspot_logo_oneline_dark.png" : "pkspot_logo_stacked_dark.png";
  const logoUrl = await dataUrl(path.join(repoRoot, "src/assets/brand/pkspot", logoFile), "image/png");
  const align = text.align === "left" ? "flex-start" : "center";
  return {
    css: `
    .copy {
      position: absolute;
      left: ${text.x}px;
      top: ${text.y}px;
      width: ${text.width}px;
      height: ${text.height}px;
      display: flex;
      flex-direction: column;
      align-items: ${align};
      justify-content: ${text.justify ?? "center"};
      gap: ${text.gap}px;
      z-index: 20;
    }
    .logo {
      display: block;
      height: ${text.logoHeight}px;
    }
    .slogan {
      margin: 0;
      color: ${asset.accent};
      font-size: ${text.fontSize}px;
      font-weight: 800;
      line-height: 1.08;
      text-align: ${text.align ?? "center"};
      white-space: nowrap;
      text-shadow: 0 ${Math.round(text.fontSize * 0.043)}px ${Math.round(text.fontSize * 0.39)}px rgba(0, 0, 0, 0.5);
    }
    .safe-area {
      position: absolute;
      left: ${asset.safeArea.x}px;
      top: ${asset.safeArea.y}px;
      width: ${asset.safeArea.width}px;
      height: ${asset.safeArea.height}px;
      pointer-events: none;
    }`,
    html: `<section class="copy">
    <img class="logo" src="${logoUrl}" alt="PK Spot">
    <h1 class="slogan">${lines.map(escapeHtml).join("<br>")}</h1>
  </section>
  <div class="safe-area"></div>`,
  };
}

async function buildWorldMapOverlayHtml({ asset, lines, attribution, robotoUrl }) {
  const { output } = asset;
  const brand = await logoAndSlogan({ asset, lines });
  const googleLogoUrl = await dataUrl(
    path.join(repoRoot, "src/assets/third-party/google-maps/google-maps-logo-with-dark-outline.svg"),
    "image/svg+xml",
  );
  const credit = asset.attribution ?? { bottom: 0, fontSize: 0, logoHeight: 0 };
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    @font-face {
      font-family: "Roboto Store";
      src: url("${robotoUrl}") format("truetype");
      font-weight: 100 900;
      font-display: block;
    }
    * { box-sizing: border-box; }
    html, body {
      width: ${output.width}px;
      height: ${output.height}px;
      margin: 0;
      overflow: hidden;
      background: transparent;
      font-family: "Roboto Store", system-ui, sans-serif;
    }
    /* Darkens the centre so the copy reads over any part of the map. */
    .vignette {
      position: absolute;
      inset: 0;
      background: ${asset.vignette};
    }
    ${brand.css}
    .attribution {
      position: absolute;
      left: 50%;
      bottom: ${credit.bottom}px;
      transform: translateX(-50%);
      display: flex;
      align-items: center;
      gap: ${Math.round(credit.fontSize * 0.9)}px;
      padding: ${Math.round(credit.fontSize * 0.45)}px ${Math.round(credit.fontSize * 1.1)}px;
      border-radius: 999px;
      background: rgba(12, 13, 17, 0.8);
      color: rgba(255, 255, 255, 0.85);
      font-size: ${credit.fontSize}px;
      white-space: nowrap;
    }
    .attribution img {
      display: block;
      height: ${credit.logoHeight}px;
    }
  </style>
</head>
<body>
  <div class="vignette"></div>
  ${brand.html}
  ${attribution ? `<div class="attribution"><img src="${googleLogoUrl}" alt="Google Maps"><span>${escapeHtml(attribution)}</span></div>` : ""}
</body>
</html>`;
}

/**
 * `inSafeArea` lists what must stay inside Apple's art safe area; the rest only
 * has to stay on the canvas. Apple's own templates place copy outside it, and
 * on iPhone a centred header sits right under the Dynamic Island.
 */
async function validateLogoAndSlogan(page, label, { inSafeArea = ["logo", "slogan"] } = {}) {
  const errors = await page.evaluate(async (inSafeArea) => {
    await Promise.all([...document.images].map((image) => image.decode()));
    const copy = document.querySelector(".copy");
    const slogan = document.querySelector(".slogan");
    const originalSize = parseFloat(getComputedStyle(slogan).fontSize);
    // Longer localized slogans shrink a little before they are allowed to fail.
    for (let size = originalSize; size >= originalSize * 0.72 && slogan.scrollWidth > copy.clientWidth; size -= 1) {
      slogan.style.fontSize = `${size}px`;
    }
    const canvas = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const safeArea = document.querySelector(".safe-area").getBoundingClientRect();
    const areaFor = (part) => (inSafeArea.includes(part) ? safeArea : canvas);
    const inside = (box, area) => box.left >= area.left - 0.5 && box.right <= area.right + 0.5 &&
      box.top >= area.top - 0.5 && box.bottom <= area.bottom + 0.5;
    const failures = [];
    const logo = document.querySelector(".logo").getBoundingClientRect();
    if (!inside(logo, areaFor("logo"))) failures.push(`Logo leaves the ${inSafeArea.includes("logo") ? "art safe area" : "canvas"}`);
    const range = document.createRange();
    range.selectNodeContents(slogan);
    const textBox = range.getBoundingClientRect();
    const lineBox = slogan.getBoundingClientRect();
    if (!inside({ left: textBox.left, right: textBox.right, top: lineBox.top, bottom: lineBox.bottom }, areaFor("slogan"))) {
      failures.push(`"${slogan.textContent}" leaves the ${inSafeArea.includes("slogan") ? "art safe area" : "canvas"}`);
    }
    const attribution = document.querySelector(".attribution");
    if (attribution && !inside(attribution.getBoundingClientRect(), canvas)) {
      failures.push("Map attribution leaves the canvas");
    }
    if (!document.fonts.check('800 48px "Roboto Store"')) failures.push("Slogan font did not load");
    return failures;
  }, inSafeArea);
  if (errors.length) throw new Error(`${label}: ${errors.join("; ")}`);
}

/**
 * A photo of a real Spot behind a phone showing that Spot in the app, with the
 * logo and slogan. The photo is placed in output pixels (it may extend past
 * the canvas) so the phone can cover anything that must not show.
 */
async function composeSpotPhotoAsset(browserInstance, { asset, locale, copy, robotoUrl, outputPath }) {
  const lines = copy[asset.copyKey]?.lines;
  if (!lines?.length) throw new Error(`Missing copy lines "${asset.copyKey}" for ${locale.id}`);
  const device = config.devices.find((item) => item.id === asset.device);
  const frameDataUrl = await loadFrameAssetDataUrl(device);
  const phones = [];
  for (const placement of asset.placements) {
    phones.push(renderDeviceFrame({
      device,
      placement: { systemUi: config.captures.find((capture) => capture.id === placement.capture)?.systemUi, ...placement },
      imageDataUrl: await dataUrl(requireCapture(locale, device, placement.capture), "image/png"),
      frameDataUrl,
    }));
  }
  const { photo, output } = asset;
  const photoUrl = await dataUrl(path.join(repoRoot, photo.path), "image/jpeg");
  const brand = await logoAndSlogan({ asset, lines });

  const page = await browserInstance.newPage({ viewport: output, deviceScaleFactor: 1 });
  await page.setContent(`<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    @font-face {
      font-family: "Roboto Store";
      src: url("${robotoUrl}") format("truetype");
      font-weight: 100 900;
      font-display: block;
    }
    * { box-sizing: border-box; }
    html, body {
      width: ${output.width}px;
      height: ${output.height}px;
      margin: 0;
      overflow: hidden;
      background: ${asset.background};
      font-family: "Roboto Store", system-ui, sans-serif;
    }
    .photo {
      position: absolute;
      left: ${photo.x}px;
      top: ${photo.y}px;
      width: ${photo.width}px;
      filter: ${photo.filter ?? "none"};
    }
    .photo.edge {
      filter: ${photo.edge?.filter ?? "none"};
      mask-image: ${photo.edge?.mask ?? "none"};
    }
    .shade {
      position: absolute;
      inset: 0;
      background: ${asset.shade};
    }
    ${brand.css}
    ${deviceFrameCss(device)}
    .device { filter: drop-shadow(0 40px 80px rgba(0, 0, 0, 0.5)); }
  </style>
</head>
<body>
  <img class="photo" src="${photoUrl}" alt="">
  ${photo.edge ? `<img class="photo edge" src="${photoUrl}" alt="">` : ""}
  <div class="shade"></div>
  ${brand.html}
  ${phones.join("\n")}
</body>
</html>`, { waitUntil: "load" });
  await page.evaluate(() => document.fonts?.ready);
  await validateLogoAndSlogan(page, `${locale.id}/${asset.id}`, { inSafeArea: asset.safeAreaHolds });
  await page.screenshot({ path: outputPath, animations: "disabled" });
  await page.close();
  await assertOpaquePng(outputPath);
  console.log(`[store-screenshots] wrote ${path.relative(repoRoot, outputPath)}`);
}

async function runFfmpeg(ffmpegArgs) {
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("ffmpeg", ffmpegArgs, { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", (error) => rejectPromise(error.code === "ENOENT"
      ? new Error("ffmpeg is required for the App Store header video. Install it, for example with: brew install ffmpeg")
      : error));
    child.on("exit", (code) => code === 0 ? resolvePromise() : rejectPromise(new Error(`ffmpeg exited with ${code}`)));
  });
}

async function buildCreativeAssetHtml({ asset, locale, copy, robotoUrl, markerUrl }) {
  const assetCopy = copy[asset.copyKey];
  if (!assetCopy?.title) {
    throw new Error(`Missing copy key "${asset.copyKey}" for ${locale.id}`);
  }
  const device = config.devices.find((item) => item.id === asset.device);
  const frameDataUrl = await loadFrameAssetDataUrl(device);
  const placements = [];
  for (const placement of asset.placements) {
    placements.push(renderDeviceFrame({
      device,
      placement: { systemUi: config.captures.find(capture => capture.id === placement.capture)?.systemUi, ...placement },
      imageDataUrl: await dataUrl(requireCapture(locale, device, placement.capture), "image/png"),
      frameDataUrl,
    }));
  }

  let backdrop = "";
  if (asset.backdrop) {
    const backdropDevice = config.devices.find((item) => item.id === asset.backdrop.device);
    const backdropUrl = await dataUrl(requireCapture(locale, backdropDevice, asset.backdrop.capture), "image/png");
    backdrop = `<img class="backdrop" src="${backdropUrl}" alt="">`;
  }

  const { text, safeArea, output } = asset;
  const align = text.align ?? "left";
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    @font-face {
      font-family: "Roboto Store";
      src: url("${robotoUrl}") format("truetype");
      font-weight: 100 900;
      font-display: block;
    }
    @font-face {
      font-family: "Marker Store";
      src: url("${markerUrl}") format("truetype");
      font-display: block;
    }
    * { box-sizing: border-box; }
    html, body {
      width: ${output.width}px;
      height: ${output.height}px;
      margin: 0;
      overflow: hidden;
      background: ${asset.background};
    }
    body {
      font-family: "Roboto Store", system-ui, sans-serif;
      color: ${asset.foreground};
    }
    .canvas {
      position: relative;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: ${asset.background};
    }
    .backdrop {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: cover;
      opacity: ${asset.backdrop?.opacity ?? 1};
    }
    .shade {
      position: absolute;
      inset: 0;
      background: ${asset.shade ?? "none"};
      z-index: 1;
      ${asset.shadeClearBottom
        // Google requires its map attribution to stay legible, so the strip
        // that holds the logo and "Map data" notice is left unshaded.
        ? `mask-image: linear-gradient(to top, transparent ${asset.shadeClearBottom}px, #000 ${Math.round(asset.shadeClearBottom * 1.8)}px);`
        : ""}
    }
    .copy {
      position: absolute;
      left: ${text.x}px;
      top: ${text.y}px;
      width: ${text.width}px;
      height: ${text.height}px;
      display: flex;
      flex-direction: column;
      justify-content: ${text.verticalAlign ?? "center"};
      text-align: ${align};
      z-index: 20;
    }
    .brand {
      margin: 0 0 ${Math.round(text.fontSize * 0.28)}px;
      color: ${asset.brand ?? asset.accent};
      font-family: "Marker Store", "Roboto Store", sans-serif;
      font-size: ${Math.round(text.fontSize * 0.42)}px;
      line-height: 1;
    }
    .title {
      margin: 0;
      color: ${asset.accent};
      font-size: ${text.fontSize}px;
      font-weight: 800;
      line-height: 1.02;
      letter-spacing: 0;
      text-wrap: balance;
    }
    .subtitle {
      margin: ${Math.round(text.subtitleSize * 0.62)}px 0 0;
      color: ${asset.muted};
      font-size: ${text.subtitleSize}px;
      line-height: 1.3;
      font-weight: 450;
      text-wrap: balance;
    }
    .safe-area {
      position: absolute;
      left: ${safeArea.x}px;
      top: ${safeArea.y}px;
      width: ${safeArea.width}px;
      height: ${safeArea.height}px;
      pointer-events: none;
    }
    ${deviceFrameCss(device)}
    .device { z-index: var(--z, 10); }
  </style>
</head>
<body>
  <main class="canvas">
    ${backdrop}
    <div class="shade"></div>
    <section class="copy">
      ${asset.showBrand ? '<p class="brand">PK Spot</p>' : ""}
      <h1 class="title">${escapeHtml(assetCopy.title)}</h1>
      ${assetCopy.subtitle ? `<p class="subtitle">${escapeHtml(assetCopy.subtitle)}</p>` : ""}
    </section>
    ${placements.join("\n")}
    <div class="safe-area"></div>
  </main>
</body>
</html>`;
}

async function validateCreativeAsset(page, label) {
  const errors = await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode()));
    const copy = document.querySelector('.copy');
    const title = copy.querySelector('.title');
    const fits = () => copy.scrollHeight <= copy.clientHeight && copy.scrollWidth <= copy.clientWidth &&
      [...copy.children].every(child => child.scrollWidth <= child.clientWidth);
    const originalSize = parseFloat(getComputedStyle(title).fontSize);
    // Longer localized headlines shrink a little before they are allowed to fail.
    for (let size = originalSize; size >= originalSize * 0.72 && !fits(); size -= 1) {
      title.style.fontSize = `${size}px`;
    }
    const safe = document.querySelector('.safe-area').getBoundingClientRect();
    const inside = (box) => box.left >= safe.left - 0.5 && box.right <= safe.right + 0.5 &&
      box.top >= safe.top - 0.5 && box.bottom <= safe.bottom + 0.5;
    const failures = [];
    if (!fits()) failures.push('Text overflows its box');
    for (const element of copy.children) {
      // Horizontal extent from the text itself (block elements span the box),
      // vertical extent from the line boxes (glyph boxes overhang tight lines).
      const range = document.createRange();
      range.selectNodeContents(element);
      const text = range.getBoundingClientRect();
      const lines = element.getBoundingClientRect();
      if (!inside({ left: text.left, right: text.right, top: lines.top, bottom: lines.bottom })) {
        failures.push(`"${element.textContent}" leaves the art safe area`);
      }
    }
    const devices = [...document.querySelectorAll('.device')].map(device => device.getBoundingClientRect());
    if (devices.length && !devices.some(box => box.right > safe.left && box.left < safe.right && box.bottom > safe.top && box.top < safe.bottom)) {
      failures.push('No device overlaps the art safe area');
    }
    if (!document.fonts.check('800 96px "Roboto Store"')) failures.push('Headline font did not load');
    return failures;
  });
  if (errors.length) throw new Error(`${label}: ${errors.join('; ')}`);
}

/** Apple and Google reject artwork with an alpha channel, so flatten it here. */
async function assertOpaquePng(filePath) {
  const { default: sharp } = await import("sharp");
  const metadata = await sharp(filePath).metadata();
  if (!metadata.hasAlpha) return;
  const flattened = await sharp(filePath).flatten({ background: "#000000" }).png().toBuffer();
  await writeFile(filePath, flattened);
}

function requireCapture(locale, device, captureId) {
  const capturePath = getDeviceScreenshotPath(locale, device, captureId);
  if (!existsSync(capturePath)) {
    throw new Error(
      `Missing capture ${path.relative(repoRoot, capturePath)}. Run without --skip-capture first.`,
    );
  }
  return capturePath;
}

function getCreativeAssetCaptures(asset) {
  return [
    ...(asset.placements ?? []).map((placement) => ({ device: asset.device, capture: placement.capture })),
    ...(asset.backdrop ? [asset.backdrop] : []),
  ];
}

function getCreativeAssetDeviceIds(assets) {
  return [...new Set(assets.flatMap((asset) => getCreativeAssetCaptures(asset).map((item) => item.device)))];
}

/** The scene's place in a device's set: "sceneOrder" lets one device lead with another scene. */
function sceneIndex(scene, device) {
  const position = device.sceneOrder?.indexOf(scene.id) ?? -1;
  return position >= 0 ? position + 1 : scene.index;
}

function getSceneLayout(scene, device) {
  if (scene.layouts?.[device.id]) return scene.layouts[device.id];
  const layout = config.layouts?.[device.id];
  return layout ? { ...layout, placements: layout.placements.map(placement => ({ ...placement, capture: scene.capture })) } : null;
}

async function validateComposition(page, label) {
  const errors = await page.evaluate(async () => {
    await Promise.all([...document.images].map(image => image.decode()));
    const copy = document.querySelector('.copy');
    const title = copy.querySelector('.title');
    const originalSize = parseFloat(getComputedStyle(title).fontSize);
    // Localized headlines may need a third line; keep them within the same band.
    for (let size = originalSize; size >= originalSize * 0.72; size -= 1) {
      title.style.fontSize = `${size}px`;
      if (copy.getBoundingClientRect().bottom <= Number(copy.dataset.maxBottom)) break;
    }
    const bounds = copy.getBoundingClientRect();
    const devices = [...document.querySelectorAll('.device')].map(device => device.getBoundingClientRect());
    const failures = [];
    if (bounds.bottom > Number(copy.dataset.maxBottom)) failures.push('Text exceeds its reserved space');
    if (copy.scrollWidth > copy.clientWidth) failures.push('Text overflows horizontally');
    if (devices.some(device => device.top < bounds.bottom + 32)) failures.push('Text overlaps a device');
    if (devices.some(device => device.left < 0 || device.right > innerWidth || device.bottom > innerHeight)) failures.push('Device extends outside the canvas');
    if (!document.fonts.check('800 96px "Roboto Store"')) failures.push('Headline font did not load');
    return failures;
  });
  if (errors.length) throw new Error(`${label}: ${errors.join('; ')}`);
}

async function writePreviewGallery() {
  const previewRoot = path.join(repoRoot, 'output/store-screenshots');
  await ensureDir(previewRoot);
  const galleryDevices = config.devices.filter(device => config.defaultDevices.includes(device.id));
  const sections = config.locales.flatMap(locale => galleryDevices.map(device => {
    const figures = config.scenes.filter(scene => getSceneLayout(scene, device) && existsSync(getFinalScreenshotPath(locale, device, sceneIndex(scene, device)))).sort((a, b) => sceneIndex(a, device) - sceneIndex(b, device)).map(scene => {
      const src = path.relative(previewRoot, getFinalScreenshotPath(locale, device, sceneIndex(scene, device)));
      return `<figure><a href="${escapeHtml(src)}" target="_blank"><img src="${escapeHtml(src)}" alt="${escapeHtml(scene.id)}" loading="lazy"></a><figcaption>${sceneIndex(scene, device)}. ${escapeHtml(scene.id)}</figcaption></figure>`;
    }).join('');
    if (!figures) return '';
    return `<section><h2>${escapeHtml(locale.id)} / ${escapeHtml(device.name)}</h2><div class="screenshots">${figures}</div></section>`;
  })).join('');
  await writeFile(path.join(previewRoot, 'index.html'), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>PK Spot store screenshots</title><style>body{margin:0;padding:32px;background:#e8ebef;color:#202329;font:16px system-ui}h1{font-size:28px}h2{font-size:18px;margin:32px 0 16px}.screenshots{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:16px}figure{margin:0}img{display:block;width:100%;height:auto}figcaption{margin-top:8px;color:#535a65}@media(max-width:900px){.screenshots{grid-template-columns:repeat(2,minmax(0,1fr))}}</style><h1>PK Spot store screenshots</h1>${sections}</html>`);
  console.log('[store-screenshots] Preview: output/store-screenshots/index.html');
}

async function buildSceneHtml({
  device,
  scene,
  layout,
  copy,
  locale,
  robotoUrl,
}) {
  const sceneCopy = copy[scene.copyKey];
  if (!sceneCopy) {
    throw new Error(`Missing copy key "${scene.copyKey}" for ${locale.id}`);
  }

  const placements = [];
  for (const placement of layout.placements) {
    const capturePath = getDeviceScreenshotPath(locale, device, placement.capture);
    if (!existsSync(capturePath)) {
      throw new Error(
        device.simulator
          ? `Missing capture ${path.relative(repoRoot, capturePath)}. Capture it with "npm run screenshots:simulator -- --devices ${device.id}".`
          : `Missing capture ${path.relative(repoRoot, capturePath)}. Run without --skip-capture first.`,
      );
    }

    placements.push(
      renderDeviceFrame({
        device,
        placement: { systemUi: config.captures.find(capture => capture.id === placement.capture)?.systemUi, ...placement },
        imageDataUrl: await dataUrl(capturePath, "image/png"),
        frameDataUrl: await loadFrameAssetDataUrl(device),
      }),
    );
  }

  const text = layout.text;
  const textAlign = text.align ?? "left";
  // A scene may override its colours per device, for example over a photo.
  scene = { ...scene, ...(layout.colors ?? {}) };
  const photo = layout.photo
    ? `<img class="photo" src="${await dataUrl(path.join(repoRoot, layout.photo.path), "image/jpeg")}" alt="">`
    : "";
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    @font-face {
      font-family: "Roboto Store";
      src: url("${robotoUrl}") format("truetype");
      font-weight: 100 900;
      font-display: block;
    }
    * { box-sizing: border-box; }
    html, body {
      width: ${device.output.width}px;
      height: ${device.output.height}px;
      margin: 0;
      overflow: hidden;
      background: ${scene.background};
    }
    body {
      font-family: "Roboto Store", system-ui, sans-serif;
      color: ${scene.foreground};
    }
    .canvas {
      position: relative;
      width: ${device.output.width}px;
      height: ${device.output.height}px;
      overflow: hidden;
      background: ${scene.background};
    }
    .copy {
      position: absolute;
      left: ${text.x}px;
      top: ${text.y}px;
      width: ${text.width}px;
      text-align: ${textAlign};
      z-index: 20;
    }
    .title {
      margin: 0;
      color: ${scene.accent ?? "#a9b7ff"};
      font-family: "Roboto Store", system-ui, sans-serif;
      font-size: ${text.fontSize}px;
      font-weight: 800;
      line-height: 1.02;
      letter-spacing: 0;
      text-wrap: balance;
    }
    .subtitle {
      max-width: 100%;
      margin: 32px ${textAlign === "center" ? "auto" : "0"} 0;
      color: ${scene.muted};
      font-size: ${text.subtitleSize}px;
      line-height: 1.3;
      font-weight: 450;
      letter-spacing: 0;
      text-wrap: balance;
    }
    .photo {
      position: absolute;
      left: ${layout.photo?.x ?? 0}px;
      top: ${layout.photo?.y ?? 0}px;
      width: ${layout.photo?.width ?? 0}px;
      filter: ${layout.photo?.filter ?? "none"};
    }
    ${deviceFrameCss(device)}
  </style>
</head>
<body>
  <main class="canvas">
    ${photo}
    <section class="copy" data-max-bottom="${text.y + text.maxHeight}">
      <h1 class="title">${escapeHtml(sceneCopy.title)}</h1>
      <p class="subtitle">${escapeHtml(sceneCopy.subtitle)}</p>
    </section>
    ${placements.join("\n")}
  </main>
</body>
</html>`;
}

/** Styles for phone and tablet frames, shared by screenshots and creative assets. */
function deviceFrameCss(device) {
  return `
    .device {
      position: absolute;
      left: var(--x);
      top: var(--y);
      width: var(--w);
      aspect-ratio: ${getDeviceFrameAspectRatio(device)};
      transform: rotate(var(--rotate));
      transform-origin: center;
      z-index: var(--z, 10);
      filter: drop-shadow(0 24px 36px rgba(0, 0, 0, 0.22));
    }
    .device.frame-asset {
      aspect-ratio: var(--frame-w) / var(--frame-h);
      overflow: hidden;
      border-radius: var(--frame-clip-radius, 0);
    }
    .frame-screen {
      position: absolute;
      left: calc(var(--screen-x) / var(--frame-w) * 100%);
      top: calc(var(--screen-y) / var(--frame-h) * 100%);
      width: calc(var(--screen-w) / var(--frame-w) * 100%);
      height: calc(var(--screen-h) / var(--frame-h) * 100%);
      overflow: hidden;
      border-radius: var(--screen-clip-radius, 0);
      z-index: 1;
      isolation: isolate;
    }
    .frame-capture {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: fill;
      transform: scale(var(--image-scale, 1));
      transform-origin: center;
    }
    .frame-overlay {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      object-fit: contain;
      z-index: 2;
      pointer-events: none;
    }
    .shell {
      position: absolute;
      inset: 0;
      padding: ${device.frame.border}px;
      border-radius: ${device.frame.radius}px;
      background:
        linear-gradient(145deg, #353946 0%, #0b0d13 46%, #2c303b 100%);
      box-shadow:
        inset 0 0 0 2px rgba(255, 255, 255, 0.08),
        inset 0 0 0 7px rgba(0, 0, 0, 0.74);
    }
    /* Tablets have no frame asset; keep the bezel darker than its rim. */
    .device.android-tablet .shell {
      background: linear-gradient(145deg, #0c0d11 0%, #030304 50%, #0a0b0e 100%);
      box-shadow: inset 0 0 0 3px #3a3e48;
    }
    .screen {
      position: relative;
      width: 100%;
      height: 100%;
      aspect-ratio: ${device.viewport.width} / ${device.viewport.height};
      overflow: hidden;
      border-radius: ${Math.max(18, device.frame.radius - device.frame.border * 1.75)}px;
      background: #070910;
      isolation: isolate;
    }
    .screen img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: cover;
      transform: scale(var(--image-scale, 1));
      transform-origin: center;
    }
    .device.iphone .dynamic-island {
      position: absolute;
      left: 50%;
      top: ${Math.max(12, device.safeArea.top * 0.42)}px;
      width: 32%;
      height: 3.4%;
      transform: translateX(-50%);
      border-radius: 999px;
      background: #020308;
      z-index: 2;
      box-shadow: 0 2px 8px rgba(255, 255, 255, 0.12);
    }
    .device.iphone .home-indicator {
      position: absolute;
      left: 35%;
      right: 35%;
      bottom: ${Math.max(9, device.safeArea.bottom * 0.34)}px;
      height: 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.72);
      z-index: 2;
    }
    .device-system-ui {
      position: absolute;
      inset: 0;
      z-index: 3;
      pointer-events: none;
      color: rgba(246, 248, 255, 0.92);
      text-shadow: 0 1px 7px rgba(0, 0, 0, 0.5);
    }
    .device-status-bar {
      position: absolute;
      left: var(--status-x);
      right: var(--status-x);
      top: var(--status-top);
      height: var(--status-height);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: var(--status-font);
      line-height: 1;
      font-weight: 800;
      letter-spacing: 0;
    }
    .device-system-ui::before {
      content: "";
      position: absolute;
      inset: 0 0 auto;
      height: var(--status-height);
      background: var(--status-background, transparent);
    }
    .device-status-time {
      min-width: 4.8em;
    }
    .device-status-icons {
      display: flex;
      align-items: center;
      gap: var(--status-icon-gap);
    }
    .device-signal-icon {
      width: var(--status-icon-size);
      height: var(--status-icon-size);
      display: inline-flex;
      align-items: flex-end;
      gap: var(--status-bar-gap);
    }
    .device-signal-icon span {
      width: 18%;
      border-radius: 999px 999px 1px 1px;
      background: currentColor;
    }
    .device-signal-icon span:nth-child(1) { height: 34%; opacity: 0.74; }
    .device-signal-icon span:nth-child(2) { height: 54%; opacity: 0.82; }
    .device-signal-icon span:nth-child(3) { height: 74%; opacity: 0.9; }
    .device-signal-icon span:nth-child(4) { height: 96%; }
    .device-battery-icon {
      position: relative;
      width: calc(var(--status-icon-size) * 1.34);
      height: calc(var(--status-icon-size) * 0.72);
      border: var(--battery-stroke) solid currentColor;
      border-radius: calc(var(--status-icon-size) * 0.17);
    }
    .device-battery-icon::before {
      content: "";
      position: absolute;
      inset: 18% 20% 18% 16%;
      border-radius: 999px;
      background: currentColor;
    }
    .device-battery-icon::after {
      content: "";
      position: absolute;
      right: calc(var(--battery-stroke) * -2.25);
      top: 28%;
      width: calc(var(--battery-stroke) * 1.2);
      height: 44%;
      border-radius: 0 999px 999px 0;
      background: currentColor;
    }
    .device-gesture-bar {
      position: absolute;
      left: 50%;
      bottom: var(--gesture-bottom);
      width: var(--gesture-width);
      height: var(--gesture-height);
      transform: translateX(-50%);
      border-radius: 999px;
      background: rgba(246, 248, 255, 0.68);
      box-shadow: 0 1px 8px rgba(0, 0, 0, 0.42);
    }
`;
}

async function loadFrameAssetDataUrl(device) {
  if (!device.frame.asset?.path) return null;

  return dataUrl(path.join(repoRoot, device.frame.asset.path), "image/png");
}

function renderDeviceFrame({ device, placement, imageDataUrl, frameDataUrl }) {
  const rotate = placement.rotate ?? 0;
  const z = placement.z ?? 10;
  if (frameDataUrl) {
    const asset = device.frame.asset;
    const clipRadius = asset.clipRadius
      ? `${placement.width * asset.clipRadius / asset.width}px`
      : "0";
    // A list sets [top-left, top-right, bottom-right, bottom-left], for
    // displays such as the iPhone Duo outer screen with a square hinge side.
    const screenClipRadius = [asset.screenClipRadius ?? 0].flat()
      .map((radius) => `${placement.width * radius / asset.width}px`)
      .join(" ");
    return `<div class="device frame-asset ${escapeHtml(device.frame.kind)}" style="--x: ${placement.x}px; --y: ${placement.y}px; --w: ${placement.width}px; --rotate: ${rotate}deg; --z: ${z}; --frame-w: ${asset.width}; --frame-h: ${asset.height}; --frame-clip-radius: ${clipRadius}; --screen-clip-radius: ${screenClipRadius}; --screen-x: ${asset.screen.x}; --screen-y: ${asset.screen.y}; --screen-w: ${asset.screen.width}; --screen-h: ${asset.screen.height};">
  <div class="frame-screen">
    <img class="frame-capture" src="${imageDataUrl}" alt="" style="--image-scale: ${placement.imageScale ?? 1};">
    ${renderSystemUiOverlay({ device, placement, asset })}
  </div>
  <img class="frame-overlay" src="${frameDataUrl}" alt="">
</div>`;
  }

  return `<div class="device ${escapeHtml(device.frame.kind)}" style="--x: ${placement.x}px; --y: ${placement.y}px; --w: ${placement.width}px; --rotate: ${rotate}deg; --z: ${z};">
  <div class="shell">
    <div class="screen" style="--image-scale: ${placement.imageScale ?? 1};">
      <img src="${imageDataUrl}" alt="">
      ${renderSystemUiOverlay({ device, placement })}
      ${device.frame.kind === "iphone" ? '<div class="dynamic-island"></div><div class="home-indicator"></div>' : ""}
    </div>
  </div>
</div>`;
}

function renderSystemUiOverlay({ device, placement, asset }) {
  const systemUi = getSystemUi(device, placement);
  if (!systemUi.statusBar && !systemUi.gestureBar) {
    return "";
  }

  const style = getSystemUiStyle(device, placement, asset, systemUi);
  const statusBar = systemUi.statusBar
    ? `<div class="device-status-bar">
        <span class="device-status-time">${escapeHtml(systemUi.time ?? "9:41")}</span>
        <span class="device-status-icons">
          <span class="device-signal-icon"><span></span><span></span><span></span><span></span></span>
          <span class="device-battery-icon"></span>
        </span>
      </div>`
    : "";
  const gestureBar = systemUi.gestureBar
    ? '<div class="device-gesture-bar"></div>'
    : "";

  return `<div class="device-system-ui" style="${style}" aria-hidden="true">${statusBar}${gestureBar}</div>`;
}

function getSystemUi(device, placement) {
  // Simulator captures already show the real status bar and home indicator.
  if (device.simulator || config.systemUi === false || device.systemUi === false || placement.systemUi === false) {
    return { statusBar: false, gestureBar: false };
  }

  return {
    time: "9:41",
    statusBar: true,
    gestureBar: true,
    ...(config.systemUi ?? {}),
    ...(device.systemUi ?? {}),
    ...(placement.systemUi ?? {}),
  };
}

function getSystemUiStyle(device, placement, asset, systemUi) {
  const screenWidth = asset
    ? placement.width * asset.screen.width / asset.width
    : Math.max(1, placement.width - device.frame.border * 2);
  const screenHeight = asset
    ? placement.width * asset.screen.height / asset.width
    : screenWidth * device.viewport.height / device.viewport.width;
  const scaleX = screenWidth / device.viewport.width;
  const scaleY = screenHeight / device.viewport.height;
  const safeTop = device.safeArea?.top ?? 0;
  const safeBottom = device.safeArea?.bottom ?? 0;
  const isTablet = isTabletDevice(device);

  const statusHeight = Math.max(18 * scaleY, safeTop * scaleY);
  const statusFont = Math.max(9, (isTablet ? 14 : 13) * scaleX);
  const statusInsetX = typeof systemUi.statusInsetX === "number"
    ? systemUi.statusInsetX
    : isTablet
      ? 22
      : 16;
  const statusTopOffset = typeof systemUi.statusTopOffset === "number"
    ? systemUi.statusTopOffset
    : 0;
  const statusX = Math.max(10, statusInsetX * scaleX);
  const statusTop = statusTopOffset * scaleY;
  const statusIconSize = Math.max(11, (isTablet ? 16 : 15) * scaleX);
  const statusIconGap = Math.max(3, 4 * scaleX);
  const statusBarGap = Math.max(1.2, 1.6 * scaleX);
  const batteryStroke = Math.max(1.1, 1.35 * scaleX);
  const gestureWidth = (device.nativePlatform === "ios" ? 132 : 108) * scaleX;
  const gestureHeight = Math.max(3, (device.nativePlatform === "ios" ? 5 : 4) * scaleY);
  const gestureBottom = Math.max(5, safeBottom * 0.42 * scaleY);

  return [
    `--status-x: ${formatCssPx(statusX)}`,
    `--status-top: ${formatCssPx(statusTop)}`,
    `--status-height: ${formatCssPx(statusHeight)}`,
    `--status-background: ${systemUi.statusBackground ?? 'transparent'}`,
    `--status-font: ${formatCssPx(statusFont)}`,
    `--status-icon-size: ${formatCssPx(statusIconSize)}`,
    `--status-icon-gap: ${formatCssPx(statusIconGap)}`,
    `--status-bar-gap: ${formatCssPx(statusBarGap)}`,
    `--battery-stroke: ${formatCssPx(batteryStroke)}`,
    `--gesture-width: ${formatCssPx(gestureWidth)}`,
    `--gesture-height: ${formatCssPx(gestureHeight)}`,
    `--gesture-bottom: ${formatCssPx(gestureBottom)}`,
  ].join("; ");
}

function getDeviceFrameAspectRatio(device) {
  if (device.frame.asset) {
    return `${device.frame.asset.width} / ${device.frame.asset.height}`;
  }

  return `${device.viewport.width + device.frame.border * 2} / ${device.viewport.height + device.frame.border * 2}`;
}

async function installFixedClock(page, fixedTime) {
  if (!fixedTime) return;

  const fixedDate = new Date(fixedTime);
  if (Number.isNaN(fixedDate.getTime())) {
    throw new Error(`Invalid store screenshot fixedTime: ${fixedTime}`);
  }

  if (page.clock?.setFixedTime) {
    await page.clock.setFixedTime(fixedDate);
    return;
  }

  await page.addInitScript(({ now }) => {
    const RealDate = Date;

    function FixedDate(...args) {
      if (this instanceof FixedDate) {
        return args.length > 0 ? new RealDate(...args) : new RealDate(now);
      }

      return new RealDate(now).toString();
    }

    Object.setPrototypeOf(FixedDate, RealDate);
    FixedDate.prototype = RealDate.prototype;
    FixedDate.now = () => now;
    FixedDate.parse = RealDate.parse;
    FixedDate.UTC = RealDate.UTC;
    globalThis.Date = FixedDate;
  }, { now: fixedDate.getTime() });
}

async function installNativeLikeEnvironment(
  page,
  device,
  localStorageSeed,
  mockAuthUser,
  mockEventRsvps,
) {
  await page.addInitScript(({
    localStorageSeed,
    mockAuthUser,
    mockEventRsvps,
    nativePlatform,
    safeArea,
  }) => {
    for (const [key, value] of Object.entries(localStorageSeed)) {
      localStorage.setItem(
        key,
        typeof value === "string" ? value : JSON.stringify(value),
      );
    }

    if (mockAuthUser) {
      globalThis.__PKSPOT_SCREENSHOT_AUTH_USER__ = mockAuthUser;
    }

    if (mockEventRsvps) {
      globalThis.__PKSPOT_SCREENSHOT_EVENT_RSVPS__ = mockEventRsvps;
    }

    globalThis.__PKSPOT_STORE_SCREENSHOT__ = true;

    const applySafeArea = () => {
      const root = document.documentElement;
      if (!root) return;
      // "web" devices (for example the wide map backdrop) render the browser layout.
      if (nativePlatform !== "web") {
        root.classList.add("native-platform", `platform-${nativePlatform}`);
      }
      root.style.setProperty("--safe-area-inset-top", `${safeArea.top}px`);
      root.style.setProperty("--safe-area-inset-right", `${safeArea.right}px`);
      root.style.setProperty("--safe-area-inset-bottom", `${safeArea.bottom}px`);
      root.style.setProperty("--safe-area-inset-left", `${safeArea.left}px`);
      root.style.setProperty("--toolbar-native-extra", `${safeArea.bottom}px`);
    };
    applySafeArea();
    document.addEventListener("DOMContentLoaded", applySafeArea, { once: true });
  }, {
    localStorageSeed,
    mockAuthUser,
    mockEventRsvps,
    nativePlatform: device.nativePlatform ?? "ios",
    safeArea: device.safeArea,
  });
}

async function applyCaptureStyles(page, device, capture) {
  const hiddenSelectors = (capture.hideSelectors ?? []).join(",\n");
  await page.addStyleTag({
    content: `
      :root {
        --safe-area-inset-top: ${device.safeArea.top}px !important;
        --safe-area-inset-right: ${device.safeArea.right}px !important;
        --safe-area-inset-bottom: ${device.safeArea.bottom}px !important;
        --safe-area-inset-left: ${device.safeArea.left}px !important;
        --toolbar-native-extra: ${device.safeArea.bottom}px !important;
      }

      #app-splash-screen {
        display: none !important;
      }

      app-footer,
      footer,
      .terms-footer,
      .footer,
      .app-footer {
        display: none !important;
      }

      ${hiddenSelectors ? `${hiddenSelectors} { visibility: hidden !important; }` : ""}

      ${capture.css ?? ""}
    `,
  });
}

function getLocalStorageSeed(capture) {
  return {
    acceptedVersion: currentTermsVersion(),
    ...(config.localStorage ?? {}),
    ...(capture.localStorage ?? {}),
  };
}

function getFixedTime(capture) {
  // null opts a capture out, like mockAuthUser: a frozen clock stalls the
  // world map's marker loading.
  return capture.fixedTime === null
    ? null
    : capture.fixedTime ?? config.fixedTime ?? null;
}

function getMockAuthUser(capture) {
  return capture.mockAuthUser === null
    ? null
    : capture.mockAuthUser ?? config.mockAuthUser ?? null;
}

function getMockEventRsvps(capture) {
  return capture.mockEventRsvps === null
    ? null
    : capture.mockEventRsvps ?? config.mockEventRsvps ?? null;
}

function logBrowserDiagnostics(page, locale, device, capture) {
  const prefix = `[store-screenshots:${locale.id}/${device.id}/${capture.id}]`;

  page.on("console", (message) => {
    if (!["error", "warning"].includes(message.type())) return;
    console.warn(`${prefix} console ${message.type()}: ${message.text()}`);
  });

  page.on("pageerror", (error) => {
    console.warn(`${prefix} page error: ${error.message}`);
  });

  page.on("requestfailed", (request) => {
    const url = request.url();
    if (!url.includes("maps.googleapis.com") && !url.includes("gstatic.com")) {
      return;
    }

    console.warn(
      `${prefix} request failed: ${url} (${request.failure()?.errorText ?? "unknown error"})`,
    );
  });
}

function routeUrl(routeTemplate, locale) {
  const routePath = routeTemplate.replaceAll("{appLocale}", locale.appLocale);
  return new URL(routePath, baseUrl).href;
}

function getDeviceScreenshotPath(locale, device, captureId) {
  const root = path.resolve(
    repoRoot,
    args.deviceScreenshotRoot ?? device.deviceScreenshotRoot ?? config.deviceScreenshotRoot ?? config.captureRoot,
  );
  return path.join(root, locale.id, device.captureFrom ?? device.id, `${captureId}.png`);
}

/** Text a capture saved with "saveText", next to its image. */
function getCaptureTextPath(capturePath) {
  return capturePath.replace(/\.png$/, ".json");
}

function getFinalScreenshotPath(locale, device, index) {
  const root = path.resolve(repoRoot, args.outputRoot ?? device.outputRoot ?? config.outputRoot);
  const pattern = device.outputPathPattern ?? path.join("{locale}", device.outputFilePattern);
  return path.join(
    root,
    renderPathPattern(pattern, locale, device).replaceAll("{index}", String(index)),
  );
}

function renderPathPattern(pattern, locale, device) {
  return pattern
    .replaceAll("{locale}", locale.id)
    .replaceAll("{iosLocale}", locale.iosLocale ?? locale.id)
    .replaceAll("{androidLocale}", locale.androidLocale ?? locale.id)
    .replaceAll("{device}", device.id);
}

function isTabletDevice(device) {
  return device.viewport.width >= 700 || device.frame.kind.includes("tablet") || device.frame.kind === "ipad";
}

async function loadLocaleCopy(locale) {
  const localePath = path.join(
    repoRoot,
    "scripts/store-screenshots/locales",
    `${locale.id}.json`,
  );
  if (existsSync(localePath)) {
    return JSON.parse(await readFile(localePath, "utf8"));
  }

  const fallbackPath = path.join(
    repoRoot,
    "scripts/store-screenshots/locales",
    `${config.defaultLocale}.json`,
  );
  return JSON.parse(await readFile(fallbackPath, "utf8"));
}

function parseArgs(rawArgs) {
  const result = {};
  for (let index = 0; index < rawArgs.length; index += 1) {
    const arg = rawArgs[index];
    if (arg === "--help" || arg === "-h") result.help = true;
    else if (arg === "--list") result.list = true;
    else if (arg === "--build") result.build = true;
    else if (arg === "--no-ssr-server") result.noSsrServer = true;
    else if (arg === "--mode") result.mode = rawArgs[++index];
    else if (arg === "--skip-capture") result.skipCapture = true;
    else if (arg === "--capture-only") result.captureOnly = true;
    else if (arg === "--base-url") result.baseUrl = rawArgs[++index];
    else if (arg === "--output-root") result.outputRoot = rawArgs[++index];
    else if (arg === "--capture-root") result.captureRoot = rawArgs[++index];
    else if (arg === "--device-screenshot-root") result.deviceScreenshotRoot = rawArgs[++index];
    else if (arg === "--locales") result.locales = rawArgs[++index]?.split(",");
    else if (arg === "--devices") result.devices = rawArgs[++index]?.split(",");
    else if (arg === "--scenes") result.scenes = rawArgs[++index]?.split(",");
    else if (arg === "--assets") result.assets = rawArgs[++index]?.split(",");
    else throw new Error(`Unknown option: ${arg}`);
  }
  return result;
}

function filterByIds(items, ids, label) {
  if (!ids?.length) return items;

  const selected = items.filter((item) => ids.includes(item.id));
  const selectedIds = new Set(selected.map((item) => item.id));
  const missing = ids.filter((id) => !selectedIds.has(id));
  if (missing.length) {
    throw new Error(`Unknown ${label} id(s): ${missing.join(", ")}`);
  }
  return selected;
}

async function dataUrl(filePath, mimeType) {
  const buffer = await readFile(filePath);
  return `data:${mimeType};base64,${buffer.toString("base64")}`;
}

async function ensureDir(dirPath) {
  await mkdir(dirPath, { recursive: true });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatCssPx(value) {
  return `${Number(value).toFixed(2)}px`;
}

function printSelection() {
  console.log("Store screenshot renderer");
  console.log(`Base URL: ${baseUrl}`);
  console.log(`Locales: ${selectedLocales.map((locale) => locale.id).join(", ")}`);
  console.log(`Devices: ${selectedDevices.map((device) => device.id).join(", ")}`);
  console.log(`Scenes: ${selectedScenes.map((scene) => scene.id).join(", ")}`);
  if (outputMode === "creative") {
    console.log(`Creative assets: ${selectedCreativeAssets.map((asset) => asset.id).join(", ")}`);
  }
  console.log(`Captures: ${selectedCaptures.map((capture) => capture.id).join(", ")}`);
  console.log("Outputs:");
  for (const device of selectedDevices) {
    const outputExample = getFinalScreenshotPath(selectedLocales[0], device, 1);
    const captureExample = getDeviceScreenshotPath(selectedLocales[0], device, "map");
    console.log(`  ${device.id}: ${path.relative(repoRoot, outputExample)}`);
    console.log(`  ${device.id} device capture: ${path.relative(repoRoot, captureExample)}`);
  }
  console.log(`Output mode: ${outputMode}`);
  console.log(
    `SSR server: ${shouldManageSsrServer() ? `managed from ${config.ssr.distRoot}` : "external"}`,
  );
}

function printHelp() {
  console.log(`Usage: node scripts/render-store-screenshots.mjs [options]

Options:
  --build                Rebuild the localized screenshot SSR bundle before rendering.
  --base-url <url>       App server URL. Defaults to config or STORE_SCREENSHOT_BASE_URL.
  --mode <mode>          Output mode: composed (default), device, or creative
                         (App Store header video/search results, Play feature
                         graphic; the header video needs ffmpeg on PATH).
  --locales <ids>        Comma-separated locale ids, for example en-US,de-DE.
  --devices <ids>        Comma-separated device ids, for example iphone65,ipad129.
  --scenes <ids>         Comma-separated scene ids, for example discover,details.
  --assets <ids>         Creative mode only: comma-separated creative asset ids.
  --no-ssr-server        Do not auto-start the local screenshot SSR server.
  --skip-capture         Recompose from fastlane/generated/device-screenshots.
  --capture-only         Capture app routes without composing final store screenshots.
  --output-root <path>   Override final screenshot output folder.
  --capture-root <path>  Override raw route capture output folder.
  --list                 Print selected locales, devices, scenes, and captures.
  --help                 Show this help text.

Render from the local localized SSR build:
  npm run screenshots:store -- --locales en-US --devices iphone65

Rebuild that SSR bundle first:
  npm run screenshots:store -- --build

Render the iPhone Duo screenshots and the creative assets:
  npm run screenshots:store -- --devices iphoneDuoOuter,iphoneDuoInner
  npm run screenshots:store -- --mode creative
`);
}

async function maybeStartSsrServer() {
  if (args.skipCapture || !shouldManageSsrServer()) {
    return null;
  }

  if (args.build) {
    await runCommand(config.ssr.buildCommand, "Building localized screenshot SSR bundle");
  }

  if (await isUrlReachable(baseUrl)) {
    console.log(`[store-screenshots] using existing server at ${baseUrl}`);
    return null;
  }

  const serverScript = path.join(repoRoot, config.ssr.script);
  if (!existsSync(serverScript)) {
    throw new Error(`Missing screenshot SSR server: ${path.relative(repoRoot, serverScript)}`);
  }

  assertSelectedLocaleBuildsExist();

  const port = new URL(baseUrl).port || String(config.ssr.port);
  const appLocales = [...new Set(selectedLocales.map((locale) => locale.appLocale))];
  const child = spawn(process.execPath, [serverScript], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: port,
      STORE_SCREENSHOT_SSR_LOCALES: appLocales.join(","),
      STORE_SCREENSHOT_DIST_ROOT: config.ssr.distRoot,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  child.stdout.on("data", (chunk) => {
    process.stdout.write(prefixLines(chunk, "[store-screenshots:ssr] "));
  });
  child.stderr.on("data", (chunk) => {
    process.stderr.write(prefixLines(chunk, "[store-screenshots:ssr] "));
  });

  await waitForManagedServer(child, baseUrl);
  return child;
}

function shouldManageSsrServer() {
  return (
    !args.noSsrServer &&
    !args.baseUrl &&
    !process.env["STORE_SCREENSHOT_BASE_URL"] &&
    Boolean(config.ssr?.script)
  );
}

function assertSelectedLocaleBuildsExist() {
  const missing = selectedLocales
    .map((locale) => locale.appLocale)
    .filter((locale) => {
      return (
        !existsSync(path.join(repoRoot, config.ssr.distRoot, "browser", locale)) ||
        !existsSync(path.join(repoRoot, config.ssr.distRoot, "server", locale, "server.mjs"))
      );
    });

  if (missing.length) {
    throw new Error(
      `Missing built locale(s): ${[...new Set(missing)].join(", ")}. ` +
        `Run "npm run screenshots:store -- --build" first.`,
    );
  }
}

async function runCommand(command, label) {
  if (!Array.isArray(command) || command.length === 0) {
    throw new Error("Invalid screenshot build command in config.");
  }

  console.log(`[store-screenshots] ${label}...`);
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: repoRoot,
      stdio: "inherit",
    });
    child.on("error", rejectPromise);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else rejectPromise(new Error(`${command.join(" ")} exited with ${code}`));
    });
  });
}

async function waitForManagedServer(child, url) {
  const startedAt = Date.now();
  const timeoutMs = 20_000;

  while (Date.now() - startedAt < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`Screenshot SSR server exited with ${child.exitCode}`);
    }
    if (await isUrlReachable(url)) {
      return;
    }
    await sleep(250);
  }

  throw new Error(`Timed out waiting for screenshot SSR server at ${url}`);
}

async function isUrlReachable(url) {
  return new Promise((resolvePromise) => {
    const req = http.get(url, (res) => {
      res.resume();
      res.on("end", () => resolvePromise(true));
    });
    req.setTimeout(1000, () => {
      req.destroy();
      resolvePromise(false);
    });
    req.on("error", () => resolvePromise(false));
  });
}

async function stopManagedProcess(child) {
  if (!child) return;

  await new Promise((resolvePromise) => {
    child.once("exit", resolvePromise);
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
      resolvePromise();
    }, 2000);
  });
}

async function closeBrowser(browserInstance) {
  await Promise.race([
    browserInstance.close(),
    sleep(5000),
  ]);
}

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function prefixLines(chunk, prefix) {
  return String(chunk)
    .split("\n")
    .map((line, index, lines) => {
      if (line.length === 0 && index === lines.length - 1) return "";
      return `${prefix}${line}`;
    })
    .join("\n");
}

async function launchBrowser() {
  const requestedChannel = process.env["STORE_SCREENSHOT_BROWSER_CHANNEL"];

  if (requestedChannel) {
    return chromium.launch({ channel: requestedChannel });
  }

  try {
    return await chromium.launch();
  } catch (managedBrowserError) {
    try {
      return await chromium.launch({ channel: "chrome" });
    } catch (channelError) {
      throw new Error(
        `Could not start Playwright Chromium. Tried the managed Playwright browser first, then system Chrome.\n\n` +
          `Managed browser error: ${managedBrowserError.message}\n\n` +
          `System Chrome error: ${channelError.message}\n\n` +
          `Install Playwright's browser with "npx playwright install chromium", or set STORE_SCREENSHOT_BROWSER_CHANNEL to an installed Chromium channel.`,
      );
    }
  }
}
