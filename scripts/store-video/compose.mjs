#!/usr/bin/env node
// Builds the App Preview from the storyboard and the recorded takes.
//
// For each locale it writes a HyperFrames project to
// output/store-video/build/<locale>/ (open it with `npx hyperframes preview`),
// renders it, and encodes the App Store file:
// output/store-video/renders/<locale>/app-preview.mp4
// (886x1920, 30 fps, H.264 High, with a silent stereo track, which App Store
// Connect expects).
//
// Usage: node scripts/store-video/compose.mjs [--locale en-US,de-DE] [--no-render]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { planTimeline } from "./timeline.mjs";

const HYPERFRAMES = "hyperframes@0.9.72";
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const config = readJson(path.join(repoRoot, "scripts/store-screenshots/config.json"));
const storyboard = readJson(path.join(scriptDir, "storyboard.json"));
const device = config.devices.find((item) => item.id === storyboard.device);
const frame = device.frame.asset;

const { values: args } = parseArgs({
  options: {
    locale: { type: "string" },
    "no-render": { type: "boolean", default: false },
  },
});
const locales = args.locale
  ? args.locale.split(",").map((id) => config.locales.find((locale) => locale.id === id) ?? fail(`Unknown locale "${id}".`))
  : config.locales;

for (const locale of locales) {
  const takesDir = path.join(repoRoot, "output/store-video/takes", locale.id);
  const takes = Object.fromEntries(Object.keys(storyboard.takes).map((id) => {
    const file = path.join(takesDir, `${id}.json`);
    if (!existsSync(file)) fail(`Missing take ${locale.id}/${id}. Run scripts/store-video/capture.mjs first.`);
    return [id, readJson(file)];
  }));
  const copy = readJson(path.join(repoRoot, `scripts/store-screenshots/locales/${locale.id}.json`));
  const plan = planTimeline(storyboard, takes, (key) => lookup(copy, key));

  const buildDir = path.join(repoRoot, "output/store-video/build", locale.id);
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(path.join(buildDir, "assets/takes"), { recursive: true });
  mkdirSync(path.join(buildDir, "assets/fonts"), { recursive: true });
  for (const id of Object.keys(takes)) {
    copyFileSync(path.join(takesDir, `${id}.mp4`), path.join(buildDir, `assets/takes/${id}.mp4`));
  }
  copyFileSync(realpathSync(path.join(repoRoot, frame.path)), path.join(buildDir, "assets/frame.png"));
  copyFileSync(path.join(repoRoot, "src/assets/brand/pkspot/pkspot_logo_oneline_dark.png"), path.join(buildDir, "assets/logo.png"));
  copyFileSync(path.join(repoRoot, "src/assets/fonts/Roboto/Roboto-VariableFont_wdth,wght.ttf"), path.join(buildDir, "assets/fonts/Roboto.ttf"));
  writeFileSync(path.join(buildDir, "hyperframes.json"), JSON.stringify({ paths: { assets: "assets" } }, null, 2));
  writeFileSync(path.join(buildDir, "index.html"), renderHtml(plan, locale, copy));
  writeFileSync(path.join(buildDir, "plan.json"), JSON.stringify(plan, null, 2));
  console.log(`[store-video] ${locale.id}: ${plan.duration.toFixed(2)} s, project ${path.relative(repoRoot, buildDir)}`);

  if (args["no-render"]) continue;
  const renderDir = path.join(repoRoot, "output/store-video/renders", locale.id);
  mkdirSync(renderDir, { recursive: true });
  const master = path.join(renderDir, "master.mp4");
  execFileSync("npx", ["--yes", HYPERFRAMES, "render", buildDir, "--quality", "delivery", "--fps", "30",
    "--video-frame-format", "png", "--quiet", "--output", master], { stdio: "inherit" });
  const preview = path.join(renderDir, "app-preview.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", master,
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-map", "0:v", "-map", "1:a", "-shortest",
    "-vf", `scale=${storyboard.output.width}:${storyboard.output.height}:flags=lanczos,fps=30,format=yuv420p`,
    "-c:v", "libx264", "-profile:v", "high", "-level", "4.0", "-b:v", "11M", "-maxrate", "12M", "-bufsize", "24M",
    "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", preview]);
  console.log(`[store-video] ${locale.id}: ${path.relative(repoRoot, preview)}`);
}

function renderHtml(plan, locale, copy) {
  const { width: W, height: H } = storyboard.output;
  const views = viewTransforms(W, H);
  const screenScale = frame.screen.width / device.viewport.width;
  const theme = (id) => {
    const scene = config.scenes.find((item) => item.id === id);
    return scene ?? { background: "#0e0e11", foreground: "#ffffff", accent: "#c2ccff" };
  };
  const toView = (view) => (typeof view === "string" ? views[view] : views.zoom(view));
  const first = toView(plan.camera[0].view);

  const videos = plan.segments.map((segment, index) => `
        <video id="v${index}" class="clip screen-video" src="assets/takes/${segment.take}.mp4" muted playsinline
          data-start="${fmt(segment.start)}" data-duration="${fmt(segment.duration)}" data-media-start="${fmt(segment.mediaStart)}"
          data-track-index="${index % 2}" style="z-index:${index + 1}"></video>`).join("");
  const taps = plan.taps.map((tap, index) => `
        <div id="tap${index}" class="clip tap" data-start="${fmt(tap.start)}" data-duration="0.7" data-track-index="3"
          style="left:${fmt(tap.x * frame.screen.width - 66)}px; top:${fmt(tap.y * frame.screen.height - 66)}px"><i></i></div>`).join("");
  const captions = plan.captions.map((caption, index) => `
    <div id="cap${index}" class="clip caption" data-start="${fmt(caption.start)}" data-duration="${fmt(caption.duration)}" data-track-index="5">
      <span>${escapeHtml(caption.text)}</span>
    </div>`).join("");
  const endCard = plan.endCard ? `
    <div id="endcard" class="clip endcard" data-start="${fmt(plan.endCard.start)}" data-duration="${fmt(plan.endCard.duration)}" data-track-index="6">
      <div class="endcard-inner">
        <img src="assets/logo.png" alt="PK Spot" />
        <p>${copy.slogan.lines.map(escapeHtml).join("<br />")}</p>
      </div>
    </div>` : "";

  const tweens = [];
  for (let index = 1; index < plan.camera.length; index += 1) {
    const from = plan.camera[index - 1];
    const to = plan.camera[index];
    const view = toView(to.view);
    if (to.t - from.t < 0.01) {
      tweens.push(`tl.set("#phone", ${JSON.stringify(view.phone)}, ${fmt(to.t)});`);
      tweens.push(`tl.set("#scrim", { opacity: ${view.scrim} }, ${fmt(to.t)});`);
      continue;
    }
    tweens.push(`tl.to("#phone", { ...${JSON.stringify(view.phone)}, duration: ${fmt(to.t - from.t)}, ease: "power2.inOut" }, ${fmt(from.t)});`);
    tweens.push(`tl.to("#scrim", { opacity: ${view.scrim}, duration: ${fmt(to.t - from.t)}, ease: "power2.inOut" }, ${fmt(from.t)});`);
  }
  plan.segments.forEach((segment, index) => {
    if (index === 0) return;
    tweens.push(`tl.fromTo("#v${index}", { opacity: 0 }, { opacity: 1, duration: ${fmt(storyboard.crossfade)}, ease: "none" }, ${fmt(segment.start)});`);
  });
  plan.themes.forEach((change, index) => {
    const colors = theme(change.theme);
    const vars = `{ "--bg": "${colors.background}", "--fg": "${colors.foreground}", "--accent": "${colors.accent}" }`;
    tweens.push(index === 0
      ? `tl.set("#stage", ${vars}, 0);`
      : `tl.to("#stage", { ...${vars}, duration: 0.6, ease: "power1.inOut" }, ${fmt(change.start - 0.3)});`);
  });
  plan.captions.forEach((caption, index) => {
    tweens.push(`tl.fromTo("#cap${index} span", { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.4, ease: "power3.out" }, ${fmt(caption.start + 0.05)});`);
    tweens.push(`tl.to("#cap${index} span", { opacity: 0, y: -12, duration: 0.25, ease: "power2.in" }, ${fmt(caption.start + caption.duration - 0.3)});`);
  });
  plan.taps.forEach((tap, index) => {
    tweens.push(`tl.fromTo("#tap${index} i", { scale: 0.55, opacity: 0 }, { scale: 1, opacity: 0.9, duration: 0.18, ease: "power2.out" }, ${fmt(tap.start)});`);
    tweens.push(`tl.to("#tap${index} i", { scale: 1.25, opacity: 0, duration: 0.42, ease: "power2.out" }, ${fmt(tap.start + 0.22)});`);
  });
  if (storyboard.statusBar === "overlay") {
    for (const shot of plan.shots) {
      const background = storyboard.shots.find((item) => item.id === shot.id).statusBackground ?? "transparent";
      tweens.push(`tl.set("#statusbar", { "--status-bg": "${background}" }, ${fmt(shot.start)});`);
    }
  }
  if (plan.endCard) {
    tweens.push(`tl.fromTo("#endcard .endcard-inner", { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out" }, ${fmt(plan.endCard.start + 0.05)});`);
  }

  const statusBar = storyboard.statusBar === "overlay" ? `
        <div id="statusbar" aria-hidden="true" data-layout-ignore>
          <span>${escapeHtml(config.systemUi.time)}</span>
          <span class="icons"><span class="signal"><b></b><b></b><b></b><b></b></span><span class="battery"></span></span>
        </div>
        <div id="homebar" aria-hidden="true"></div>` : "";

  return `<!doctype html>
<html lang="${locale.appLocale}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=${W}, height=${H}" />
    <!-- Generated by scripts/store-video/compose.mjs from storyboard.json. Edit those, not this file. -->
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
    <style>
      @font-face { font-family: "Roboto Store"; src: url("assets/fonts/Roboto.ttf"); font-weight: 100 900; }
      * { margin: 0; padding: 0; box-sizing: border-box; }
      html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #0e0e11; }
      #stage { position: absolute; inset: 0; background: var(--bg); font-family: "Roboto Store", Roboto, sans-serif; }
      #phone { position: absolute; left: 0; top: 0; width: ${frame.width}px; height: ${frame.height}px; transform-origin: 0 0; }
      #screen {
        position: absolute; left: ${frame.screen.x}px; top: ${frame.screen.y}px;
        width: ${frame.screen.width}px; height: ${frame.screen.height}px;
        border-radius: ${frame.screenClipRadius}px; overflow: hidden; background: #000;
      }
      .screen-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      #frame { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 30; }
      #statusbar {
        position: absolute; z-index: 20; left: ${36 * screenScale}px; right: ${36 * screenScale}px; top: ${4 * screenScale}px;
        height: ${device.safeArea.top * screenScale}px; display: flex; align-items: center; justify-content: space-between;
        color: rgba(246, 248, 255, 0.94); font-size: ${15 * screenScale}px; font-weight: 700; padding: 0 ${14 * screenScale}px;
      }
      #statusbar::before {
        content: ""; position: absolute; z-index: -1; left: ${-36 * screenScale}px; right: ${-36 * screenScale}px;
        top: ${-4 * screenScale}px; bottom: 0; background: var(--status-bg, transparent);
      }
      #statusbar .icons { display: flex; align-items: center; gap: ${6 * screenScale}px; }
      .signal { width: ${16 * screenScale}px; height: ${12 * screenScale}px; display: inline-flex; align-items: flex-end; gap: ${1.6 * screenScale}px; }
      .signal b { flex: 1; background: currentColor; border-radius: 2px; }
      .signal b:nth-child(1) { height: 35%; } .signal b:nth-child(2) { height: 55%; }
      .signal b:nth-child(3) { height: 75%; } .signal b:nth-child(4) { height: 100%; }
      .battery {
        position: relative; width: ${24 * screenScale}px; height: ${12 * screenScale}px;
        border: ${1.3 * screenScale}px solid currentColor; border-radius: ${3.5 * screenScale}px; opacity: 0.95;
      }
      .battery::before { content: ""; position: absolute; inset: 12% 22% 12% 10%; border-radius: 2px; background: currentColor; }
      #homebar {
        position: absolute; z-index: 20; left: 50%; bottom: ${8 * screenScale}px; width: ${136 * screenScale}px; height: ${5 * screenScale}px;
        margin-left: ${-68 * screenScale}px; border-radius: 99px; background: rgba(246, 248, 255, 0.7);
      }
      .tap { position: absolute; z-index: 25; width: 132px; height: 132px; }
      .tap i {
        position: absolute; inset: 0; border-radius: 50%; display: block;
        background: rgba(255, 255, 255, 0.32); border: 6px solid rgba(255, 255, 255, 0.9);
        box-shadow: 0 0 0 10px rgba(0, 0, 0, 0.12);
      }
      #scrim {
        position: absolute; left: 0; right: 0; top: 0; height: ${Math.round(H * 0.27)}px; z-index: 40; pointer-events: none;
        background: linear-gradient(to bottom, var(--bg) 62%, transparent);
      }
      .caption {
        position: absolute; z-index: 50; left: ${Math.round(W * 0.08)}px; right: ${Math.round(W * 0.08)}px;
        top: ${Math.round(H * 0.06)}px; height: ${Math.round(H * 0.13)}px;
        display: flex; align-items: center; justify-content: center; text-align: center;
      }
      .caption span {
        display: block; color: var(--fg); font-weight: 800; font-size: ${Math.round(W * 0.078)}px;
        line-height: 1.06; letter-spacing: -0.01em; text-wrap: balance;
      }
      .endcard { position: absolute; z-index: 60; left: 0; right: 0; top: ${Math.round(H * 0.15)}px; height: ${Math.round(H * 0.3)}px; }
      .endcard-inner { display: flex; flex-direction: column; align-items: center; gap: ${Math.round(H * 0.035)}px; }
      .endcard img { width: ${Math.round(W * 0.7)}px; height: auto; }
      .endcard p {
        color: var(--fg); text-align: center; font-weight: 800; font-size: ${Math.round(W * 0.066)}px; line-height: 1.12;
      }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${fmt(plan.duration)}" data-width="${W}" data-height="${H}">
      <div id="stage" style="--bg: ${theme(plan.themes[0].theme).background}; --fg: ${theme(plan.themes[0].theme).foreground}; --accent: ${theme(plan.themes[0].theme).accent}">
        <div id="phone">
          <div id="screen">${videos}${statusBar}${taps}
          </div>
          <img id="frame" src="assets/frame.png" alt="" />
        </div>
        <div id="scrim" style="opacity: ${first.scrim}"></div>${captions}${endCard}
      </div>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      tl.set("#phone", ${JSON.stringify(first.phone)}, 0);
      ${tweens.join("\n      ")}
      window.__timelines["main"] = tl;
      tl.seek(0);
    </script>
  </body>
</html>
`;
}

// Where the phone sits for each named view. The screen and the canvas share
// almost the same aspect ratio, so "full" fills the canvas with the screen.
function viewTransforms(W, H) {
  const fullScale = W / frame.screen.width;
  const at = (scale, screenX, screenY, canvasX, canvasY) => ({
    x: Number((canvasX - (frame.screen.x + screenX) * scale).toFixed(2)),
    y: Number((canvasY - (frame.screen.y + screenY) * scale).toFixed(2)),
    scale: Number(scale.toFixed(5)),
  });
  const framedScale = (H * 0.8) / frame.height;
  return {
    full: { phone: at(fullScale, frame.screen.width / 2, frame.screen.height / 2, W / 2, H / 2), scrim: 0 },
    framed: {
      phone: { x: Number(((W - frame.width * framedScale) / 2).toFixed(2)), y: Number((H - frame.height * framedScale).toFixed(2)), scale: Number(framedScale.toFixed(5)) },
      scrim: 0,
    },
    aside: {
      phone: { x: Number(((W - frame.width * 0.42) / 2).toFixed(2)), y: Number((H * 0.53).toFixed(2)), scale: 0.42 },
      scrim: 0,
    },
    zoom: ({ zoom, focusY, canvasY = 0.6 }) => ({
      phone: at(fullScale * zoom, frame.screen.width / 2, frame.screen.height * focusY, W / 2, H * canvasY),
      scrim: 1,
    }),
  };
}

function lookup(copy, key) {
  const value = key.split(".").reduce((node, part) => node?.[part], copy);
  if (typeof value !== "string") fail(`Missing caption "${key}" in the locale copy.`);
  return value;
}

function fmt(value) {
  return Number(value.toFixed(3)).toString();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function fail(message) {
  throw new Error(message);
}
