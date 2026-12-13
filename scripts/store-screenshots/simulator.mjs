// Captures the iOS store screenshots in the iOS Simulator, so they show the
// real native tab bar, status bar and safe areas. The app loads the local
// screenshot SSR server instead of its bundled files; that server injects the
// same fixtures as the Playwright captures (see scenario-script.mjs). The
// captures land where render-store-screenshots.mjs reads them, so compose with
//   npm run screenshots:store -- --skip-capture
//
// Usage:
//   npm run screenshots:simulator -- [--devices iphone65,ipad129,iphoneDuoOuter,iphoneDuoInnerLandscape]
//     [--locales en-US,de-DE] [--captures map,spot] [--build-app] [--port 4310]
//
// Devices such as the iPhone Duo need a person at the Simulator window: the
// script pauses and asks you to fold, unfold or rotate, then checks the right
// display is lit before it continues.
import { spawn, execFile as execFileCallback } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { currentTermsVersion, getSceneFixtureGlobals } from "./fixtures.mjs";
import { buildScenarioScript } from "./scenario-script.mjs";

const execFile = promisify(execFileCallback);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const config = JSON.parse(await readFile(path.join(scriptDir, "config.json"), "utf8"));
const args = parseArgs(process.argv.slice(2));
const port = Number(args.port ?? 4310);
// 127.0.0.1, not localhost: the web view may try IPv6 first, and the server
// listens on IPv4 only. The app's screenshot fixtures accept both names.
const baseUrl = `http://127.0.0.1:${port}`;
const bundleId = "com.pkspot.app";
const buildRoot = path.join(repoRoot, "output/store-screenshots/simulator-build");
const builtApp = path.join(buildRoot, "Build/Products/Debug-iphonesimulator/PK Spot.app");
const screenshotApp = path.join(repoRoot, "output/store-screenshots/simulator-app/PK Spot.app");
const failureRoot = path.join(repoRoot, "output/store-screenshots/failures");
const sim = config.simulator;
// The Simulator cannot attest the app, so App Check needs a debug token that
// is registered for the iOS app in the Firebase console. Without it, Firestore
// reads such as events and communities fail. Never commit the token.
const appCheckDebugToken = process.env.STORE_SCREENSHOT_IOS_APP_CHECK_DEBUG_TOKEN ?? await readEnvLocal("STORE_SCREENSHOT_IOS_APP_CHECK_DEBUG_TOKEN");
if (!appCheckDebugToken) {
  console.warn("[simulator] STORE_SCREENSHOT_IOS_APP_CHECK_DEBUG_TOKEN is not set (environment or .env.local): Firestore reads will fail.");
}

const devices = pick(config.devices.filter((device) => device.simulator), args.devices, "device");
const locales = pick(config.locales, args.locales, "locale");
const capturesFor = (device) => {
  const ids = new Set(config.scenes.map((scene) => getSceneLayout(scene, device)?.placements.map((p) => p.capture) ?? []).flat());
  return pick(config.captures.filter((capture) => ids.has(capture.id)), args.captures, "capture", { allowMissing: true });
};

if (args["build-app"] || !existsSync(builtApp)) await buildApp();
await prepareScreenshotApp();
const server = await startServer();
const prompt = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
try {
  for (const device of devices) await captureDevice(device);
} finally {
  prompt?.close();
  server.kill("SIGTERM");
}
console.log("[simulator] done. Compose with: npm run screenshots:store -- --skip-capture");

async function captureDevice(device) {
  const udid = await bootSimulator(device.simulator.deviceType);
  // A fresh install starts without the web view's cache and storage.
  await run("xcrun", ["simctl", "uninstall", udid, bundleId]).catch(() => {});
  await run("xcrun", ["simctl", "install", udid, screenshotApp]);
  await run("xcrun", ["simctl", "ui", udid, "appearance", sim.appearance]);
  await run("xcrun", ["simctl", "status_bar", udid, "override", ...Object.entries(sim.statusBar).flatMap(([key, value]) => [`--${key}`, String(value)])]);
  await run("xcrun", ["simctl", "privacy", udid, "grant", "location", bundleId]).catch(() => {});
  await run("xcrun", ["simctl", "location", udid, "set", sim.location]).catch(() => {});
  if (device.simulator.posture) await askPosture(udid, device);

  for (const locale of locales) {
    // The app reads the time format (12 or 24 hour) and region from iOS.
    await run("xcrun", ["simctl", "spawn", udid, "defaults", "write", "-g", "AppleLanguages", "-array", locale.id]);
    await run("xcrun", ["simctl", "spawn", udid, "defaults", "write", "-g", "AppleLocale", locale.iosLocale ?? locale.id.replace("-", "_")]);
    const copy = JSON.parse(await readFile(path.join(scriptDir, "locales", `${locale.id}.json`), "utf8"));
    for (const capture of capturesFor(device)) {
      for (let attempt = 1; ; attempt += 1) {
        try {
          await captureScenario({ udid, device, locale, copy, capture });
          break;
        } catch (error) {
          if (attempt >= 2) throw error;
          console.warn(`[simulator] retrying ${locale.id}/${device.id}/${capture.id}: ${error.message.split("\n")[0]}`);
        }
      }
    }
  }
}

async function captureScenario({ udid, device, locale, copy, capture }) {
  const label = `${locale.id}/${device.id}/${capture.id}`;
  const id = `${label}/${Date.now()}`;
  const mockAuthUser = withAppleAgeResult(capture.mockAuthUser === null ? null : capture.mockAuthUser ?? config.mockAuthUser);
  const mockEventRsvps = capture.mockEventRsvps ?? null;
  const globals = {
    __PKSPOT_STORE_SCREENSHOT__: true,
    ...getSceneFixtureGlobals(capture, copy, config),
    ...(mockAuthUser ? { __PKSPOT_SCREENSHOT_AUTH_USER__: mockAuthUser } : {}),
    ...(mockEventRsvps ? { __PKSPOT_SCREENSHOT_EVENT_RSVPS__: mockEventRsvps } : {}),
  };
  const hidden = (capture.hideSelectors ?? []).join(",\n");
  const script = buildScenarioScript({
    id,
    globals,
    localStorage: { acceptedVersion: currentTermsVersion(), ...(config.localStorage ?? {}), ...(capture.localStorage ?? {}) },
    fixedTime: capture.fixedTime === null ? null : capture.fixedTime ?? config.fixedTime ?? null,
    css: [
      "#app-splash-screen, app-footer, footer, .terms-footer, .footer, .app-footer { display: none !important; }",
      hidden ? `${hidden} { visibility: hidden !important; }` : "",
      capture.css ?? "",
    ].join("\n"),
    capture,
  });
  await post("/__store-screenshot/scenario", { id, path: capture.path.replaceAll("{appLocale}", locale.appLocale), script });
  await run("xcrun", ["simctl", "terminate", udid, bundleId]).catch(() => {});
  // simctl passes SIMCTL_CHILD_* variables to the app; Firebase reads this one.
  await run("xcrun", ["simctl", "launch", udid, bundleId], {
    env: { ...process.env, ...(appCheckDebugToken ? { SIMCTL_CHILD_FIRAAppCheckDebugToken: appCheckDebugToken } : {}) },
  });

  const ready = await waitForReady(id, 120_000);
  for (const error of ready.errors ?? []) console.warn(`[simulator] ${label} console: ${error}`);
  const landscape = device.simulator.orientation === "landscape";
  if (ready.ok && (ready.width > ready.height) !== landscape) {
    throw new Error(`${label}: the app is ${ready.width}x${ready.height}; rotate the Simulator to ${landscape ? "landscape" : "portrait"}.`);
  }
  const capturePath = path.join(repoRoot, config.deviceScreenshotRoot, locale.id, device.id, `${capture.id}.png`);
  await mkdir(path.dirname(capturePath), { recursive: true });
  if (!ready.ok) {
    await mkdir(failureRoot, { recursive: true });
    const name = `${locale.id}-${device.id}-${capture.id}`;
    await screenshot(udid, device, path.join(failureRoot, `${name}.png`)).catch(() => {});
    await writeFile(path.join(failureRoot, `${name}.txt`), ready.text ?? "");
    throw new Error(`${label}: ${ready.error}`);
  }
  // The splash fades and the native tab bar settles after the page reports.
  await sleep(sim.settleMs);
  await screenshot(udid, device, capturePath);
  console.log(`[simulator] captured ${label}`);
}

/**
 * The Simulator reports that Apple's age rules apply, so the app asks for
 * Apple's age range at launch unless the account already holds Apple's
 * answer. The synthetic user gets one, the way a real 1.3 user who answered
 * has it, so the age dialog stays closed.
 */
function withAppleAgeResult(user) {
  if (!user) return user;
  const agePolicy = { ...user.data?.age_policy, source: "ios_declared_age_range", platform: "ios", age_band: "18_plus" };
  return { ...user, data: { ...user.data, age_policy: agePolicy } };
}

/** Saves the device's display, upright, and checks it has the store size. */
async function screenshot(udid, device, filePath) {
  const { default: sharp } = await import("sharp");
  const raw = `${filePath}.raw.png`;
  const display = device.simulator.display ? [`--display=${device.simulator.display}`] : [];
  await run("xcrun", ["simctl", "io", udid, "screenshot", ...display, "--type=png", raw]);
  const { width, height } = device.captureSize ?? device.output;
  // simctl saves the screen upright. Should a runtime save it as mounted
  // instead, a landscape screen comes out on its side: turn it back.
  const meta = await sharp(raw).metadata();
  const sideways = meta.width === height && meta.height === width && width !== height;
  const info = await sharp(raw).rotate(sideways ? device.simulator.rotate ?? 90 : 0).png().toFile(filePath);
  await rm(raw);
  if (info.width !== width || info.height !== height) {
    throw new Error(`${device.id}: Simulator screenshot is ${info.width}x${info.height}, expected ${width}x${height}. Check the posture and orientation.`);
  }
}

async function askPosture(udid, device) {
  const { posture, display } = device.simulator;
  if (!process.stdin.isTTY) {
    // Run from another tool: wait until the display lights up instead of asking.
    console.log(`\n[simulator] ${device.name}: put the Simulator in "${posture}". Waiting for display ${display}…`);
    // Up to 30 minutes: you may be away from the Simulator for a while.
    for (let index = 0; index < 900; index += 1) {
      if (await isDisplayLit(udid, display)) return;
      await sleep(2000);
    }
    throw new Error(`${device.name}: display ${display} stayed dark`);
  }
  for (;;) {
    await prompt.question(`\n[simulator] ${device.name}: put the Simulator in "${posture}" (Device menu in the Simulator window), then press Enter. `);
    if (!display || await isDisplayLit(udid, display)) return;
    console.log(`[simulator] display ${display} is dark. Check the posture and try again.`);
  }
}

async function isDisplayLit(udid, display) {
  const { default: sharp } = await import("sharp");
  const file = path.join(buildRoot, "posture-check.png");
  await run("xcrun", ["simctl", "io", udid, "screenshot", `--display=${display}`, "--type=png", file]);
  const { channels } = await sharp(file).stats();
  return channels.slice(0, 3).some((channel) => channel.max > 16);
}

async function bootSimulator(deviceType) {
  const { stdout } = await execFile("xcrun", ["simctl", "list", "devices", "available", "--json"]);
  const runtimes = Object.entries(JSON.parse(stdout).devices).filter(([runtime]) => runtime.includes("iOS")).sort().reverse();
  let device = runtimes.flatMap(([, list]) => list).find((item) => item.deviceTypeIdentifier === deviceType);
  if (!device) {
    const name = `PK Spot screenshots (${deviceType.split(".").at(-1)})`;
    const udid = (await execFile("xcrun", ["simctl", "create", name, deviceType, runtimes[0][0]])).stdout.trim();
    device = { udid, state: "Shutdown" };
    console.log(`[simulator] created ${name}`);
  }
  if (device.state !== "Booted") await run("xcrun", ["simctl", "boot", device.udid]);
  await run("xcrun", ["simctl", "bootstatus", device.udid, "-b"]);
  // Show the device, so you can fold or rotate it when asked.
  await run("open", ["-a", sim.app]).catch(() => {});
  return device.udid;
}

async function buildApp() {
  // Xcode needs the web folder and config that "cap copy" writes; the
  // screenshot app replaces both, so placeholders do when they are missing.
  const appDir = path.join(repoRoot, "ios/App/App");
  if (!existsSync(path.join(appDir, "public/index.html"))) {
    await mkdir(path.join(appDir, "public"), { recursive: true });
    await writeFile(path.join(appDir, "public/index.html"), "<!doctype html><title>PK Spot</title>\n");
  }
  if (!existsSync(path.join(appDir, "config.xml"))) {
    await writeFile(path.join(appDir, "config.xml"), `<?xml version='1.0' encoding='utf-8'?>
<widget version="1.0.0" xmlns="http://www.w3.org/ns/widgets" xmlns:cdv="http://cordova.apache.org/ns/1.0">
  <access origin="*" />
</widget>
`);
  }
  if (!existsSync(path.join(appDir, "capacitor.config.json"))) {
    await writeFile(path.join(appDir, "capacitor.config.json"), JSON.stringify(await capacitorConfig(), null, "\t"));
  }
  await run("xcodebuild", [
    "-project", "PK Spot.xcodeproj", "-scheme", "PK Spot", "-configuration", "Debug",
    "-sdk", "iphonesimulator", "-destination", "generic/platform=iOS Simulator",
    "-derivedDataPath", buildRoot, "build",
  ], { cwd: path.join(repoRoot, "ios/App"), stdio: "inherit" });
}

/**
 * Copies the built app and points it at the screenshot server. Only this copy
 * under output/ changes, so no real build can ever ship the local address.
 */
async function prepareScreenshotApp() {
  await rm(screenshotApp, { recursive: true, force: true });
  await mkdir(path.dirname(screenshotApp), { recursive: true });
  await cp(builtApp, screenshotApp, { recursive: true });
  const capacitor = await capacitorConfig();
  capacitor.server = { ...capacitor.server, url: baseUrl, cleartext: true };
  delete capacitor.server.hostname;
  await writeFile(path.join(screenshotApp, "capacitor.config.json"), JSON.stringify(capacitor, null, "\t"));
  await run("plutil", ["-replace", "NSAppTransportSecurity.NSAllowsLocalNetworking", "-bool", "YES", path.join(screenshotApp, "Info.plist")])
    .catch(() => run("plutil", ["-insert", "NSAppTransportSecurity", "-json", '{"NSAllowsLocalNetworking":true}', path.join(screenshotApp, "Info.plist")]));
  await run("codesign", ["--force", "--sign", "-", "--preserve-metadata=entitlements", screenshotApp]);
}

/**
 * The config "cap copy" writes into the app: capacitor.config.ts plus the
 * plugin classes to register. Without that list, every npm plugin (App,
 * Keyboard, Firestore, …) reports "not implemented".
 */
async function capacitorConfig() {
  const require = createRequire(import.meta.url);
  const { loadConfig } = require("@capacitor/cli/dist/config");
  const { getPlugins } = require("@capacitor/cli/dist/plugin");
  const { getIOSPlugins } = require("@capacitor/cli/dist/ios/common");
  const { getPluginFiles, findPluginClasses } = require("@capacitor/cli/dist/util/iosplugin");
  const capacitor = await loadConfig();
  const plugins = await getIOSPlugins(await getPlugins(capacitor, "ios"));
  return {
    ...structuredClone(capacitor.app.extConfig),
    packageClassList: await findPluginClasses(await getPluginFiles(plugins)),
  };
}

async function startServer() {
  const child = spawn(process.execPath, [path.join(scriptDir, "ssr-server.mjs")], {
    cwd: repoRoot,
    env: { ...process.env, PORT: String(port), STORE_SCREENSHOT_SCENARIOS: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  for (let index = 0; index < 120; index += 1) {
    if (child.exitCode !== null) throw new Error(`The screenshot server exited. Is port ${port} in use, or the bundle missing ("npm run build:store-screenshots")?`);
    try {
      await fetch(`${baseUrl}/__store-screenshot/ready`);
      return child;
    } catch {
      await sleep(500);
    }
  }
  child.kill("SIGTERM");
  throw new Error("The screenshot server did not start");
}

async function waitForReady(id, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const ready = await (await fetch(`${baseUrl}/__store-screenshot/ready`)).json();
    if (ready.id === id) return ready;
    await sleep(500);
  }
  return { ok: false, error: `No report from the app within ${timeoutMs / 1000}s. Did it load ${baseUrl}?` };
}

async function post(route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
}

function getSceneLayout(scene, device) {
  if (scene.layouts?.[device.id]) return scene.layouts[device.id];
  const layout = config.layouts?.[device.id];
  return layout ? { ...layout, placements: layout.placements.map((placement) => ({ ...placement, capture: scene.capture })) } : null;
}

function run(command, commandArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, { stdio: ["ignore", "pipe", "pipe"], ...options });
    let output = "";
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0
      ? resolve(output)
      : reject(new Error(`${command} ${commandArgs.join(" ")} failed (${code}):\n${output.trim()}`)));
  });
}

function pick(items, ids, label, { allowMissing = false } = {}) {
  if (!ids) return items;
  const wanted = ids.split(",").map((value) => value.trim()).filter(Boolean);
  const missing = wanted.filter((id) => !items.some((item) => item.id === id));
  if (missing.length && !allowMissing) throw new Error(`Unknown ${label}: ${missing.join(", ")}`);
  return items.filter((item) => wanted.includes(item.id));
}

function parseArgs(rawArgs) {
  const parsed = {};
  for (let index = 0; index < rawArgs.length; index += 1) {
    const key = rawArgs[index].replace(/^--/, "");
    const next = rawArgs[index + 1];
    if (next && !next.startsWith("--")) {
      parsed[key] = next;
      index += 1;
    } else {
      parsed[key] = true;
    }
  }
  return parsed;
}

async function readEnvLocal(key) {
  const file = path.join(repoRoot, ".env.local");
  if (!existsSync(file)) return undefined;
  const line = (await readFile(file, "utf8")).split("\n").find((entry) => entry.startsWith(`${key}=`));
  return line?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "") || undefined;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
