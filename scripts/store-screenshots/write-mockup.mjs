// Writes output/store-screenshots/mockup.html: the App Store product page,
// search result and Mac App Store page as they would look with the current
// renders and App Store text, in every store language. Run it after
// `npm run screenshots:store` (and `-- --mode creative` for the header).
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const outputRoot = path.join(repoRoot, "output/store-screenshots");
const config = JSON.parse(await readFile(path.join(scriptDir, "config.json"), "utf8"));

// Paths are relative to the written page, so it opens straight from disk.
const href = (file) => (existsSync(file) ? encodeURI(path.relative(outputRoot, file).split(path.sep).join("/")) : null);
const render = (pattern, locale) => pattern.replaceAll("{locale}", locale.id).replaceAll("{androidLocale}", locale.androidLocale ?? locale.id);
const asset = (id) => config.creativeAssets.find((item) => item.id === id);
const screenshots = (deviceId, locale) => {
  const device = config.devices.find((item) => item.id === deviceId);
  const root = path.join(repoRoot, device.outputRoot ?? config.outputRoot);
  const pattern = device.outputPathPattern ?? `{locale}/${device.outputFilePattern}`;
  return config.scenes
    .map((scene) => href(path.join(root, render(pattern, locale).replaceAll("{index}", String(scene.index)))))
    .filter(Boolean);
};
const metadata = async (locale, field) => {
  const file = path.join(repoRoot, "fastlane/metadata/ios", locale.id, `${field}.txt`);
  return existsSync(file) ? (await readFile(file, "utf8")).trim() : "";
};

const locales = [];
for (const locale of config.locales) {
  const header = asset("appStoreHeader");
  const search = asset("appStoreSearchResults");
  locales.push({
    id: locale.id,
    name: await metadata(locale, "name"),
    subtitle: await metadata(locale, "subtitle"),
    header: href(path.join(repoRoot, render(header.videoPathPattern, locale))),
    searchVideo: search.videoPathPattern ? href(path.join(repoRoot, render(search.videoPathPattern, locale))) : null,
    searchImage: href(path.join(repoRoot, render(search.outputPathPattern, locale))),
    // The App Preview from scripts/store-video plays before the screenshots, as on the App Store.
    appPreview: href(path.join(repoRoot, "output/store-video/renders", locale.id, "app-preview.mp4")),
    iphone: screenshots("iphone63", locale),
    ipad: screenshots("ipad129", locale),
  });
}

const data = {
  developer: "Lukas Martin Buehler",
  icon: href(path.join(repoRoot, "ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png")),
  // Apple's device frames are not in Git; the page draws a plain bezel without one.
  iphoneFrame: href(path.join(repoRoot, config.devices.find((item) => item.id === "iphone63").frame.asset.path)),
  locales,
};

const template = await readFile(path.join(scriptDir, "mockup.html"), "utf8");
if (!template.includes("/*STORE_DATA*/null")) throw new Error("mockup.html lost its /*STORE_DATA*/ placeholder");
await mkdir(outputRoot, { recursive: true });
const outputPath = path.join(outputRoot, "mockup.html");
await writeFile(outputPath, template.replace("/*STORE_DATA*/null", JSON.stringify(data).replaceAll("<", "\\u003c")));
const missing = locales.filter((locale) => !locale.header).map((locale) => locale.id);
if (missing.length) console.warn(`[store-mockup] no header video for ${missing.join(", ")}; run npm run screenshots:store -- --mode creative`);
console.log(`[store-mockup] wrote ${path.relative(repoRoot, outputPath)}`);
