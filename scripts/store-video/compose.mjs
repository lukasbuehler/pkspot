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
// Usage: node scripts/store-video/compose.mjs [--locale en-US,de-DE] [--no-render] [--clear-render-cache]
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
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
    // HyperFrames keeps every extracted source frame (several GB per run).
    "clear-render-cache": { type: "boolean", default: false },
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
  for (const dir of ["assets/takes", "assets/ambient", "assets/fonts"]) mkdirSync(path.join(buildDir, dir), { recursive: true });
  for (const id of Object.keys(takes)) {
    const source = path.join(takesDir, `${id}.mp4`);
    copyFileSync(source, path.join(buildDir, `assets/takes/${id}.mp4`));
    // The backdrop: a small, blurred, darker copy of the take. Blur is baked
    // in here because HyperFrames renders CSS filters inconsistently.
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", source,
      "-vf", "scale=200:-2,gblur=sigma=7,eq=brightness=-0.1:saturation=1.5,format=yuv420p",
      "-c:v", "libx264", "-crf", "24", "-g", "30", "-an", path.join(buildDir, `assets/ambient/${id}.mp4`)]);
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
  // HyperFrames keeps GBs of extracted frames and refuses to start below
  // 1 GB free. Clear them before each render too: a failed render leaves its
  // cache behind.
  const renderCache = path.join(os.tmpdir(), `hyperframes-extract-cache-${process.getuid()}`);
  if (args["clear-render-cache"]) rmSync(renderCache, { recursive: true, force: true });
  execFileSync("npx", ["--yes", HYPERFRAMES, "render", buildDir, "--quality", "delivery", "--fps", String(storyboard.output.fps),
    "--video-frame-format", "png", "--quiet", "--output", master], { stdio: "inherit" });
  if (args["clear-render-cache"]) rmSync(renderCache, { recursive: true, force: true });
  const preview = path.join(renderDir, "app-preview.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", master,
    "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
    "-map", "0:v", "-map", "1:a", "-shortest",
    "-vf", `scale=${storyboard.output.width}:${storyboard.output.height}:flags=lanczos,fps=${storyboard.output.fps},format=yuv420p`,
    "-c:v", "libx264", "-profile:v", "high", "-level", "4.0", "-b:v", "11M", "-maxrate", "12M", "-bufsize", "24M",
    "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", preview]);
  // The master is only an intermediate; the preview is the deliverable.
  rmSync(master, { force: true });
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
  const xfade = storyboard.crossfade;

  const videoTag = (id, className, segment, extra = "") => `
          <video id="${id}" class="clip ${className}" src="${segment.src}" muted playsinline
            data-start="${fmt(segment.start)}" data-duration="${fmt(segment.duration)}" data-media-start="${fmt(segment.mediaStart)}"${extra}></video>`;
  const videos = plan.segments.map((segment, index) => videoTag(`v${index}`, "screen-video",
    { ...segment, src: `assets/takes/${segment.take}.mp4` }, ` data-track-index="${index % 2}" style="z-index:${index + 1}"`)).join("");
  const ambient = plan.segments.map((segment, index) => videoTag(`a${index}`, "ambient-video",
    { ...segment, src: `assets/ambient/${segment.take}.mp4` }, ` data-track-index="${2 + (index % 2)}" style="z-index:${index + 1}"`)).join("");
  const taps = plan.taps.map((tap, index) => `
          <div id="tap${index}" class="clip tap" data-start="${fmt(tap.start)}" data-duration="0.7" data-track-index="5"
            style="left:${fmt(tap.x * frame.screen.width - 66)}px; top:${fmt(tap.y * frame.screen.height - 66)}px"><i></i></div>`).join("");
  // A pop-out is a cropped copy of the same take, laid exactly over the
  // element, then lifted. The copy plays in sync, so the element stays live.
  const popouts = plan.popouts.map((popout, index) => {
    const left = frame.screen.x + popout.rect.x * frame.screen.width;
    const top = frame.screen.y + popout.rect.y * frame.screen.height;
    return `
          <div id="pop${index}" class="popout" style="left:${fmt(left)}px; top:${fmt(top)}px; width:${fmt(popout.rect.w * frame.screen.width)}px; height:${fmt(popout.rect.h * frame.screen.height)}px">
            <video id="pop${index}v" class="clip" src="assets/takes/${popout.take}.mp4" muted playsinline
              data-start="${fmt(popout.start)}" data-duration="${fmt(popout.duration)}" data-media-start="${fmt(popout.mediaStart)}" data-track-index="6"
              style="left:${fmt(-popout.rect.x * frame.screen.width)}px; top:${fmt(-popout.rect.y * frame.screen.height)}px"></video>${popout.highlight ? `
            <div id="pop${index}ring" class="popout-ring" style="left:${fmt((popout.highlight.x - popout.rect.x) * frame.screen.width)}px; top:${fmt((popout.highlight.y - popout.rect.y) * frame.screen.height)}px; width:${fmt(popout.highlight.w * frame.screen.width)}px; height:${fmt(popout.highlight.h * frame.screen.height)}px"></div>` : ""}
          </div>`;
  }).join("");
  const captions = plan.captions.map((caption, index) => `
    <div id="cap${index}" class="clip caption" data-start="${fmt(caption.start)}" data-duration="${fmt(caption.duration)}" data-track-index="8">
      <span>${highlight(caption.text)}</span>
    </div>`).join("");
  const countFormat = new Intl.NumberFormat(locale.id);
  const count = plan.count ? `
    <div id="count" class="clip count" data-start="${fmt(plan.count.start)}" data-duration="${fmt(plan.count.duration)}" data-track-index="9">
      <div class="count-inner">
        <strong><span id="count-value">${countFormat.format(0)}</span><em>+</em></strong>
        <span>${escapeHtml(plan.count.label)}</span>
      </div>
    </div>` : "";
  // A looping preview ends on its first frame, so the end card also opens
  // it and fades out: the loop shows no jump.
  const introSeconds = storyboard.loop && plan.endCard ? 0.45 : 0;
  const endCardTag = (id, start, duration) => `
    <div id="${id}" class="clip endcard" data-start="${fmt(start)}" data-duration="${fmt(duration)}" data-track-index="10">
      <div class="endcard-inner">
        <img src="assets/logo.png" alt="PK Spot" />
        <p>${copy.slogan.lines.map(escapeHtml).join("<br />")}</p>
      </div>
    </div>`;
  const endCard = plan.endCard
    ? endCardTag("endcard", plan.endCard.start, plan.endCard.duration) + (introSeconds ? endCardTag("introcard", 0, introSeconds) : "")
    : "";

  const tweens = [];
  // Camera: where the phone sits.
  for (let index = 1; index < plan.camera.length; index += 1) {
    const from = plan.camera[index - 1];
    const to = plan.camera[index];
    const view = toView(to.view);
    const duration = to.t - from.t;
    if (duration < 0.01) {
      tweens.push(`tl.set("#phone", ${JSON.stringify(view.phone)}, ${fmt(to.t)});`);
      tweens.push(`tl.set("#scrim", { opacity: ${view.scrim} }, ${fmt(to.t)});`);
      continue;
    }
    tweens.push(`tl.to("#phone", { ...${JSON.stringify(view.phone)}, duration: ${fmt(duration)}, ease: "power3.inOut" }, ${fmt(from.t)});`);
    tweens.push(`tl.to("#scrim", { opacity: ${view.scrim}, duration: ${fmt(duration)}, ease: "power2.inOut" }, ${fmt(from.t)});`);
  }
  // A slow drift and a slight tilt per shot, alternating, so the phone never
  // sits dead still. Kept under 3 degrees. Each shot starts exactly where the
  // previous one ended, so a cut inside one take never makes the phone jump.
  const drift = (side) => ({ rotationY: -2.4 * side, rotationX: 1.2 * side, y: -6 * side });
  plan.shots.forEach((shot, index) => {
    const side = index % 2 ? 1 : -1;
    // A loop's last drift ends where the first one starts.
    const to = storyboard.loop && index === plan.shots.length - 1 ? drift(-1) : drift(-side);
    tweens.push(`tl.fromTo("#rig", ${JSON.stringify(drift(side))}, { ...${JSON.stringify(to)}, duration: ${fmt(shot.duration)}, ease: "sine.inOut", immediateRender: false }, ${fmt(shot.start)});`);
  });
  plan.segments.forEach((segment, index) => {
    if (index === 0) return;
    tweens.push(`tl.fromTo(["#v${index}", "#a${index}"], { opacity: 0 }, { opacity: 1, duration: ${fmt(xfade)}, ease: "none", immediateRender: false }, ${fmt(segment.start)});`);
  });
  plan.themes.forEach((change, index) => {
    const colors = theme(change.theme);
    const vars = `{ "--bg": "${colors.background}", "--fg": "${colors.foreground}", "--accent": "${colors.accent}" }`;
    tweens.push(index === 0
      ? `tl.set("#stage", ${vars}, 0);`
      : `tl.to("#stage", { ...${vars}, duration: 0.6, ease: "power1.inOut" }, ${fmt(change.start - 0.3)});`);
  });
  plan.captions.forEach((caption, index) => {
    tweens.push(`tl.fromTo("#cap${index} span", { opacity: 0, y: 28 }, { opacity: 1, y: 0, duration: 0.45, ease: "power3.out", immediateRender: false }, ${fmt(caption.start + 0.05)});`);
    tweens.push(`tl.to("#cap${index} span", { opacity: 0, y: -14, duration: 0.25, ease: "power2.in" }, ${fmt(caption.start + caption.duration - 0.3)});`);
  });
  plan.taps.forEach((tap, index) => {
    tweens.push(`tl.fromTo("#tap${index} i", { scale: 0.55, opacity: 0 }, { scale: 1, opacity: 0.9, duration: 0.18, ease: "power2.out", immediateRender: false }, ${fmt(tap.start)});`);
    tweens.push(`tl.to("#tap${index} i", { scale: 1.25, opacity: 0, duration: 0.42, ease: "power2.out" }, ${fmt(tap.start + 0.22)});`);
  });
  plan.popouts.forEach((popout, index) => {
    const lift = Math.min(0.45, popout.duration / 3);
    const end = popout.start + popout.duration;
    tweens.push(`tl.set("#pop${index}", { opacity: 1 }, ${fmt(popout.start)});`);
    tweens.push(`tl.fromTo("#pop${index}", { scale: 1, boxShadow: "0 0 0 rgba(0,0,0,0)" }, { scale: ${popout.scale}, boxShadow: "0 60px 120px rgba(0,0,0,0.55)", duration: ${fmt(lift)}, ease: "back.out(1.6)", immediateRender: false }, ${fmt(popout.start)});`);
    tweens.push(`tl.fromTo("#dim", { opacity: 0 }, { opacity: ${popout.highlight ? 0.65 : 0.5}, duration: ${fmt(lift)}, ease: "power2.out", immediateRender: false }, ${fmt(popout.start)});`);
    if (popout.highlight) {
      // A ring that pulses outward from the button, twice, while it is lifted.
      const pulse = Math.max(0.5, (popout.duration - lift * 1.7) / 2);
      for (let beat = 0; beat < 2; beat += 1) {
        tweens.push(`tl.fromTo("#pop${index}ring", { opacity: 0.95, scale: 1 }, { opacity: 0, scale: 1.18, duration: ${fmt(pulse * 0.9)}, ease: "power2.out", immediateRender: false }, ${fmt(popout.start + lift + beat * pulse)});`);
      }
    }
    tweens.push(`tl.to("#pop${index}", { scale: 1, boxShadow: "0 0 0 rgba(0,0,0,0)", duration: ${fmt(lift * 0.7)}, ease: "power2.in" }, ${fmt(end - lift * 0.7)});`);
    tweens.push(`tl.to("#dim", { opacity: 0, duration: ${fmt(lift * 0.7)}, ease: "power2.in" }, ${fmt(end - lift * 0.7)});`);
    tweens.push(`tl.set("#pop${index}", { opacity: 0 }, ${fmt(end)});`);
  });
  if (plan.count) {
    // Counts up quickly, then holds so the number can be read.
    const countStart = plan.count.start + 0.15 + introSeconds;
    const countUp = Math.min(1.5, (plan.count.duration - introSeconds) * 0.6);
    tweens.push(`tl.fromTo("#count .count-inner", { opacity: 0, y: 30, scale: 0.92 }, { opacity: 1, y: 0, scale: 1, duration: 0.5, ease: "power3.out", immediateRender: false }, ${fmt(countStart)});`);
    tweens.push(`const counter = { value: 0 };
      const countText = document.getElementById("count-value");
      const countFormat = new Intl.NumberFormat(${JSON.stringify(locale.id)});
      tl.fromTo(counter, { value: 0 }, { value: ${plan.count.value}, duration: ${fmt(countUp)}, ease: "power2.out", immediateRender: false,
        onUpdate: () => { countText.textContent = countFormat.format(Math.round(counter.value / 10) * 10); } }, ${fmt(countStart)});`);
    tweens.push(`tl.to("#count .count-inner", { opacity: 0, y: -20, duration: 0.3, ease: "power2.in" }, ${fmt(plan.count.start + plan.count.duration - 0.3)});`);
  }
  if (storyboard.statusBar === "overlay") {
    for (const shot of plan.shots) {
      const background = storyboard.shots.find((item) => item.id === shot.id).statusBackground ?? "transparent";
      tweens.push(`tl.set("#statusbar", { "--status-bg": "${background}" }, ${fmt(shot.start)});`);
    }
  }
  if (plan.endCard) {
    tweens.push(`tl.fromTo("#endcard .endcard-inner", { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.6, ease: "power3.out", immediateRender: false }, ${fmt(plan.endCard.start + 0.05)});`);
    if (introSeconds) {
      tweens.push(`tl.fromTo("#introcard .endcard-inner", { opacity: 1 }, { opacity: 0, duration: ${fmt(introSeconds - 0.1)}, ease: "power1.in", immediateRender: true }, 0.1);`);
    }
  }

  const statusBar = storyboard.statusBar === "overlay" ? `
          <div id="statusbar" aria-hidden="true" data-layout-ignore>
            <span>${escapeHtml(config.systemUi.time)}</span>
            <span class="icons"><span class="signal"><b></b><b></b><b></b><b></b></span><span class="battery"></span></span>
          </div>
          <div id="homebar" aria-hidden="true"></div>` : "";
  const firstTheme = theme(plan.themes[0].theme);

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
      #stage { position: absolute; inset: 0; background: var(--bg); font-family: "Roboto Store", Roboto, sans-serif; overflow: hidden; }
      #ambient { position: absolute; inset: -4%; opacity: 0.6; }
      .ambient-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      #tint { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 40%, transparent 0%, var(--bg) 88%); opacity: 0.85; }
      #rig { position: absolute; inset: 0; transform-origin: 50% 60%; transform-style: preserve-3d; }
      #phone { position: absolute; left: 0; top: 0; width: ${frame.width}px; height: ${frame.height}px; transform-origin: 0 0; }
      #screen {
        position: absolute; left: ${frame.screen.x}px; top: ${frame.screen.y}px;
        width: ${frame.screen.width}px; height: ${frame.screen.height}px;
        border-radius: ${frame.screenClipRadius}px; overflow: hidden; background: #000;
      }
      .screen-video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
      #dim { position: absolute; inset: 0; z-index: 18; background: #000; opacity: 0; }
      #frame { position: absolute; inset: 0; width: 100%; height: 100%; z-index: 30; }
      .popout {
        position: absolute; z-index: 35; overflow: hidden; opacity: 0; border-radius: ${12 * screenScale}px;
        transform-origin: 50% 50%;
      }
      .popout-ring {
        position: absolute; z-index: 1; opacity: 0; border-radius: 999px; transform-origin: 50% 50%;
        box-shadow: 0 0 0 ${fmt(3 * screenScale)}px #fff, 0 0 ${fmt(14 * screenScale)}px ${fmt(4 * screenScale)}px rgba(255, 255, 255, 0.55);
      }
      .popout video { position: absolute; width: ${frame.screen.width}px; height: ${frame.screen.height}px; object-fit: cover; }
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
        position: absolute; left: 0; right: 0; top: 0; height: ${Math.round(H * 0.3)}px; z-index: 40; pointer-events: none;
        background: linear-gradient(to bottom, var(--bg) 60%, transparent);
      }
      .caption {
        position: absolute; z-index: 50; left: ${Math.round(W * 0.07)}px; right: ${Math.round(W * 0.07)}px;
        top: ${Math.round(H * 0.045)}px; height: ${Math.round(H * 0.15)}px;
        display: flex; align-items: center; justify-content: center; text-align: center;
      }
      .caption span {
        display: block; color: var(--fg); font-weight: 800; font-size: ${Math.round(W * 0.088)}px;
        line-height: 1.04; letter-spacing: -0.015em; text-wrap: balance;
      }
      .caption em, .count em { font-style: normal; color: var(--accent); }
      .count {
        position: absolute; z-index: 55; left: 0; right: 0; top: ${Math.round(H * 0.3)}px; height: ${Math.round(H * 0.24)}px;
        display: flex; align-items: center; justify-content: center;
      }
      .count-inner {
        /* Hidden until its fade-in, which starts a moment into the clip. */
        opacity: 0;
        display: flex; flex-direction: column; align-items: center; gap: ${Math.round(H * 0.006)}px;
        padding: ${Math.round(H * 0.02)}px ${Math.round(W * 0.08)}px; border-radius: 48px;
        background: radial-gradient(ellipse at center, rgba(14, 14, 17, 0.78) 30%, rgba(14, 14, 17, 0) 72%);
      }
      .count strong { color: #fff; font-weight: 900; font-size: ${Math.round(W * 0.2)}px; line-height: 1; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
      .count span:last-child { color: #fff; font-weight: 800; font-size: ${Math.round(W * 0.062)}px; }
      /* Over the full-screen map, where the count sits at the start. */
      .endcard {
        position: absolute; z-index: 60; left: 0; right: 0; top: ${Math.round(H * 0.26)}px; height: ${Math.round(H * 0.32)}px;
        display: flex; align-items: center; justify-content: center;
      }
      .endcard-inner {
        position: relative;
        display: flex; flex-direction: column; align-items: center; gap: ${Math.round(H * 0.03)}px;
        padding: ${Math.round(H * 0.05)}px ${Math.round(W * 0.1)}px;
      }
      /* A wide, dark backing that fades with the card, so the logo and slogan
         read over any part of the map. */
      .endcard-inner::before {
        content: ""; position: absolute; z-index: -1; inset: -${Math.round(H * 0.1)}px -${Math.round(W * 0.2)}px;
        background: radial-gradient(closest-side, rgba(8, 8, 10, 0.92) 0%, rgba(8, 8, 10, 0.82) 50%, rgba(8, 8, 10, 0) 100%);
      }
      .endcard img {
        width: ${Math.round(W * 0.7)}px; height: auto;
        filter: drop-shadow(0 4px 10px rgba(0, 0, 0, 0.9)) drop-shadow(0 8px 36px rgba(0, 0, 0, 0.8));
      }
      .endcard p {
        color: #fff; text-align: center; font-weight: 800; font-size: ${Math.round(W * 0.066)}px; line-height: 1.12;
        text-shadow: 0 2px 4px rgba(0, 0, 0, 0.95), 0 4px 18px rgba(0, 0, 0, 0.9), 0 8px 40px rgba(0, 0, 0, 0.8);
      }
    </style>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${fmt(plan.duration)}" data-width="${W}" data-height="${H}">
      <div id="stage" style="--bg: ${firstTheme.background}; --fg: ${firstTheme.foreground}; --accent: ${firstTheme.accent}">
        <div id="ambient" data-layout-ignore>${ambient}
        </div>
        <div id="tint"></div>
        <div id="rig">
          <div id="phone">
            <div id="screen">${videos}
              <div id="dim"></div>${statusBar}${taps}
            </div>
            <img id="frame" src="assets/frame.png" alt="" />${popouts}
          </div>
        </div>
        <div id="scrim" style="opacity: ${first.scrim}"></div>${captions}${count}${endCard}
      </div>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      gsap.set("#rig", { transformPerspective: 2600 });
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
  const framedScale = (H * 0.79) / frame.height;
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

// "Check in at the **Spot**" → the marked words in the accent colour.
function highlight(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<em>$1</em>");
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
