// Turns the storyboard and the takes' markers into absolute times: which take
// plays when, where the camera is, which caption shows and where taps land.
// Pure, so the tests can check timing without a browser.

/** App Store Connect accepts App Previews from 15 to 30 seconds. */
export const PREVIEW_MIN_SECONDS = 15;
export const PREVIEW_MAX_SECONDS = 30;
/** Taps show a moment before the UI reacts, like a finger landing. */
const TAP_LEAD_SECONDS = 0.12;

export function planTimeline(storyboard, takes, caption) {
  const crossfade = storyboard.crossfade ?? 0;
  const shots = [];
  const segments = [];
  const camera = [];
  const captions = [];
  const themes = [];
  const popouts = [];
  let endCard = null;
  let count = null;
  let t = 0;

  storyboard.shots.forEach((shot, index) => {
    const take = takes[shot.take];
    if (!take) throw new Error(`Shot "${shot.id}" uses take "${shot.take}", which was not captured.`);
    const previous = shots.at(-1);
    let mediaIn;
    if (shot.in === "continue") {
      if (!previous || previous.take !== shot.take) {
        throw new Error(`Shot "${shot.id}" continues, but the shot before it is not from take "${shot.take}".`);
      }
      mediaIn = previous.mediaOut;
    } else {
      mediaIn = markerTime(take, shot.in, shot.id);
    }
    const mediaOut = shot.out !== undefined ? markerTime(take, shot.out, shot.id) : mediaIn + (shot.duration ?? NaN);
    const duration = mediaOut - mediaIn;
    if (!(duration > 0)) throw new Error(`Shot "${shot.id}" needs an "out" after its "in", or a positive "duration".`);
    if (mediaIn < 0 || mediaOut > take.duration + 1e-6) {
      throw new Error(`Shot "${shot.id}" runs outside take "${shot.take}" (0–${take.duration.toFixed(2)} s).`);
    }
    const planned = { id: shot.id, take: shot.take, start: t, duration, mediaIn, mediaOut };
    shots.push(planned);

    if (shot.in === "continue") {
      segments.at(-1).duration += duration;
    } else {
      const last = segments.at(-1);
      if (last && crossfade > 0) {
        // The outgoing take keeps playing under the incoming fade.
        last.duration += crossfade;
        if (last.mediaStart + last.duration > takes[last.take].duration + 1e-6) {
          throw new Error(`Take "${last.take}" ends before the crossfade into shot "${shot.id}" finishes. Record a longer take.`);
        }
      }
      segments.push({ take: shot.take, start: t, duration, mediaStart: mediaIn });
    }

    const at = (value) => typeof value === "number"
      ? t + value
      : t + markerTime(take, value, shot.id) - mediaIn;
    for (const key of shot.camera ?? []) {
      camera.push({ t: at(key.at), view: resolveView(key.view, take, shot.id), shot: shot.id });
    }
    for (const popout of shot.popouts ?? []) {
      const rect = take.markers[popout.rect]?.rect;
      if (!rect) throw new Error(`Shot "${shot.id}": take "${shot.take}" has no rect marker "${popout.rect}".`);
      const start = at(popout.from);
      const end = at(popout.to);
      if (!(end > start)) throw new Error(`Shot "${shot.id}": popout "${popout.rect}" ends before it starts.`);
      const highlight = popout.highlight ? take.markers[popout.highlight]?.rect : null;
      if (popout.highlight && !highlight) {
        throw new Error(`Shot "${shot.id}": take "${shot.take}" has no rect marker "${popout.highlight}" to highlight.`);
      }
      popouts.push({
        take: shot.take,
        start,
        duration: end - start,
        mediaStart: mediaIn + start - t,
        rect,
        scale: popout.scale ?? 1.2,
        highlight,
      });
    }
    if (shot.countUp) {
      const value = take.stats?.[shot.countUp.stat];
      if (!(value > 0)) throw new Error(`Shot "${shot.id}": take "${shot.take}" has no "${shot.countUp.stat}" stat to count.`);
      const step = shot.countUp.roundTo ?? 1;
      count = {
        start: t,
        duration,
        value: Math.floor(value / step) * step,
        label: caption(shot.countUp.label),
      };
    }
    if (index === 0 && camera.length === 0) camera.push({ t: 0, view: "framed", shot: shot.id });

    if (shot.caption) captions.push({ start: t + (shot.captionDelay ?? 0), key: shot.caption });
    for (const change of shot.captionChanges ?? []) {
      captions.push({ start: at(change.at), key: change.caption });
    }
    if (shot.endCard) {
      captions.push({ start: t, key: null });
      endCard = { start: t + (shot.endCardDelay ?? 0.5) };
    }
    if (!themes.length || themes.at(-1).theme !== shot.theme) themes.push({ start: t, theme: shot.theme });
    t += duration;
  });

  const duration = t;
  if (duration < PREVIEW_MIN_SECONDS || duration > PREVIEW_MAX_SECONDS) {
    throw new Error(`The preview runs ${duration.toFixed(2)} s; App Previews must run ${PREVIEW_MIN_SECONDS}–${PREVIEW_MAX_SECONDS} s.`);
  }
  if (endCard) endCard.duration = duration - endCard.start;

  camera.sort((a, b) => a.t - b.t);
  if (camera[0].t > 0) camera.unshift({ t: 0, view: camera[0].view, shot: camera[0].shot });

  // A caption lasts until the next one; identical neighbours merge.
  captions.sort((a, b) => a.start - b.start);
  const timedCaptions = [];
  captions.forEach((entry, index) => {
    const end = captions[index + 1]?.start ?? duration;
    const last = timedCaptions.at(-1);
    if (entry.key === null) return;
    if (last && last.key === entry.key && Math.abs(last.start + last.duration - entry.start) < 1e-6) {
      last.duration = end - last.start;
      return;
    }
    timedCaptions.push({ key: entry.key, text: caption(entry.key), start: entry.start, duration: end - entry.start });
  });

  const taps = [];
  for (const shot of shots) {
    for (const [name, marker] of Object.entries(takes[shot.take].markers)) {
      if (typeof marker.x !== "number" || marker.t < shot.mediaIn || marker.t >= shot.mediaOut) continue;
      taps.push({ name, start: Math.max(0, shot.start + marker.t - shot.mediaIn - TAP_LEAD_SECONDS), x: marker.x, y: marker.y });
    }
  }

  return { duration, shots, segments, camera, captions: timedCaptions, taps, themes, endCard, popouts, count };
}

/** A punch-in can aim at a marker's rect instead of a fixed screen height. */
function resolveView(view, take, shotId) {
  if (typeof view !== "object" || typeof view.focus !== "string") return view;
  const rect = take.markers[view.focus]?.rect;
  if (!rect) throw new Error(`Shot "${shotId}": take "${take.take}" has no rect marker "${view.focus}" to focus on.`);
  const { focus, ...rest } = view;
  return { ...rest, focusY: rect.y + rect.h / 2 };
}

/** "tapSpot", "tapSpot+1.2" or "start-0.3" → seconds into the take. */
export function markerTime(take, expression, shotId = "?") {
  const match = /^([A-Za-z][\w]*)\s*(?:([+-])\s*(\d+(?:\.\d+)?))?$/.exec(String(expression).trim());
  if (!match) throw new Error(`Shot "${shotId}": cannot read the time "${expression}".`);
  const [, name, sign, amount] = match;
  const marker = take.markers[name];
  if (!marker) {
    throw new Error(`Shot "${shotId}": take "${take.take}" has no marker "${name}". It has: ${Object.keys(take.markers).join(", ")}.`);
  }
  return marker.t + (sign ? (sign === "-" ? -1 : 1) * Number(amount) : 0);
}
