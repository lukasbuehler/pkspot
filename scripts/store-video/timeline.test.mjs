import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { markerTime, planTimeline, PREVIEW_MAX_SECONDS, PREVIEW_MIN_SECONDS } from "./timeline.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const readJson = (file) => JSON.parse(readFileSync(path.join(repoRoot, file), "utf8"));
const storyboard = readJson("scripts/store-video/storyboard.json");
const config = readJson("scripts/store-screenshots/config.json");

function take(id, duration, markers) {
  return { take: id, duration, markers: { start: { t: 0 }, ...markers } };
}

const takes = {
  a: take("a", 12, { tap: { t: 5, x: 0.5, y: 0.5 }, end: { t: 11.5 } }),
  b: take("b", 12, { go: { t: 2 }, end: { t: 11.5 } }),
};
const words = (key) => key.toUpperCase();

test("markers resolve with offsets", () => {
  assert.equal(markerTime(takes.a, "tap"), 5);
  assert.equal(markerTime(takes.a, "tap+1.5"), 6.5);
  assert.equal(markerTime(takes.a, "tap - 0.5"), 4.5);
  assert.throws(() => markerTime(takes.a, "missing"), /no marker "missing"/);
});

test("continue shots share one video segment and crossfades overlap takes", () => {
  const plan = planTimeline({
    crossfade: 0.3,
    shots: [
      { id: "one", take: "a", in: "start+1", out: "tap", caption: "one", theme: "x" },
      { id: "two", take: "a", in: "continue", duration: 4, caption: "two", theme: "x" },
      { id: "three", take: "b", in: "go", duration: 8, caption: "three", theme: "y" },
    ],
  }, takes, words);

  assert.equal(plan.duration, 16);
  assert.deepEqual(plan.segments.map((segment) => [segment.take, segment.start, segment.mediaStart]), [["a", 0, 1], ["b", 8, 2]]);
  // The first segment keeps playing for the crossfade into the second.
  assert.equal(plan.segments[0].duration, 8.3);
  assert.deepEqual(plan.captions.map((caption) => [caption.text, caption.start, caption.duration]), [
    ["ONE", 0, 4], ["TWO", 4, 4], ["THREE", 8, 8],
  ]);
  // The tap sits on the shot clock, a moment before the UI reacts.
  assert.equal(plan.taps.length, 1);
  assert.ok(Math.abs(plan.taps[0].start - 3.88) < 1e-9);
  assert.deepEqual(plan.themes, [{ start: 0, theme: "x" }, { start: 8, theme: "y" }]);
});

test("pop-outs, focus views and the count read the take's markers and stats", () => {
  const withRects = {
    a: {
      ...takes.a,
      duration: 20,
      stats: { spots: 7220 },
      markers: {
        ...takes.a.markers,
        end: { t: 19.5 },
        card: { t: 4, rect: { x: 0.1, y: 0.5, w: 0.8, h: 0.2 } },
        button: { t: 4, rect: { x: 0.6, y: 0.55, w: 0.2, h: 0.05 } },
      },
    },
    b: takes.b,
  };
  const plan = planTimeline({
    shots: [
      { id: "hook", take: "a", in: "start", out: "card", theme: "x", countUp: { label: "count", stat: "spots", roundTo: 1000 } },
      {
        id: "lift", take: "a", in: "continue", out: "end", theme: "x",
        popouts: [{ rect: "card", from: "card+0.5", to: "card+2", scale: 1.3, highlight: "button" }],
        camera: [{ at: 0, view: "framed" }, { at: "card+1", view: { zoom: 1.2, focus: "card" } }],
      },
    ],
  }, withRects, words);
  assert.deepEqual(plan.count, { start: 0, duration: 4, value: 7000, label: "COUNT" });
  assert.equal(plan.popouts.length, 1);
  assert.equal(plan.popouts[0].start, 4.5);
  assert.equal(plan.popouts[0].duration, 1.5);
  assert.equal(plan.popouts[0].mediaStart, 4.5);
  assert.deepEqual(plan.popouts[0].highlight, { x: 0.6, y: 0.55, w: 0.2, h: 0.05 });
  const zoom = plan.camera.find((key) => typeof key.view === "object");
  assert.ok(Math.abs(zoom.view.focusY - 0.6) < 1e-9);
  assert.equal(zoom.view.focus, undefined);
});

test("the planner rejects previews outside App Store limits and broken shots", () => {
  assert.throws(() => planTimeline({ shots: [{ id: "short", take: "a", in: "start", duration: 5 }] }, takes, words),
    new RegExp(`${PREVIEW_MIN_SECONDS}–${PREVIEW_MAX_SECONDS} s`));
  assert.throws(() => planTimeline({ shots: [{ id: "late", take: "a", in: "tap", duration: 20 }] }, takes, words),
    /runs outside take/);
  assert.throws(() => planTimeline({ shots: [
    { id: "one", take: "a", in: "start", duration: 10 },
    { id: "two", take: "b", in: "continue", duration: 8 },
  ] }, takes, words), /continues/);
});

test("the storyboard's captions exist in every store locale", () => {
  const keys = storyboard.shots.flatMap((shot) => [
    shot.caption,
    shot.countUp?.label,
    ...(shot.captionChanges ?? []).map((change) => change.caption),
  ]).filter(Boolean);
  for (const locale of config.locales) {
    const copy = readJson(`scripts/store-screenshots/locales/${locale.id}.json`);
    for (const key of keys) {
      const value = key.split(".").reduce((node, part) => node?.[part], copy);
      assert.equal(typeof value, "string", `${locale.id} is missing "${key}"`);
      assert.ok(value.trim().length > 0, `${locale.id} has an empty "${key}"`);
    }
  }
});

test("the storyboard uses known takes, themes and views", () => {
  const views = new Set(["full", "framed", "aside"]);
  const themes = new Set([...config.scenes.map((scene) => scene.id), "end"]);
  assert.ok(config.devices.some((device) => device.id === storyboard.device));
  for (const shot of storyboard.shots) {
    assert.ok(storyboard.takes[shot.take], `${shot.id} uses an unknown take`);
    assert.ok(themes.has(shot.theme), `${shot.id} uses an unknown theme`);
    assert.ok(shot.out !== undefined || shot.duration > 0, `${shot.id} needs out or duration`);
    for (const key of shot.camera ?? []) {
      assert.ok(typeof key.view === "object" ? key.view.zoom > 0 : views.has(key.view), `${shot.id} has an unknown view`);
    }
    for (const popout of shot.popouts ?? []) {
      assert.ok(popout.rect && popout.from !== undefined && popout.to !== undefined, `${shot.id} has an incomplete popout`);
    }
  }
});
