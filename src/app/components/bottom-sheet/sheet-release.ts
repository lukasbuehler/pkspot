/**
 * How a released bottom sheet decides where to rest.
 *
 * The speed of the finger at the moment of release counts, not the average
 * over the whole gesture: someone who drags slowly and then flicks means the
 * flick, and someone who flicks and then holds still means the position.
 */

/** Only movement this recent counts towards the release speed. */
const VELOCITY_WINDOW_MS = 100;
/** A finger that has not moved for this long was resting when it lifted. */
const REST_BEFORE_RELEASE_MS = 80;

/** Moves further apart than this mean dropped frames, not a slow screen. */
const SPARSE_MOVES_MS = 24;

/**
 * A change of direction shorter than this, in px, is the jitter of a lifting
 * finger and not a decision to go back.
 */
const REVERSAL_MIN_PX = 4;

/**
 * How far a released sheet would glide: its speed in px per ms times this
 * many ms. With 180, a normal flick (about 1 px per ms) reaches the next stop
 * and a hard fling carries the sheet past the half stop: on a phone from
 * about 1.9 px per ms after a short swipe, and from about 1.1 px per ms when
 * the finger has already brought the sheet most of the way to that stop.
 */
export const FLING_PROJECTION_MS = 180;

/**
 * A sheet glides at most this many times as far as the finger moved it, so
 * a twitch of a few px, however fast, moves one stop and not two.
 */
const GLIDE_PER_TRAVEL = 6;

/** Length of the snap after a slow drag, and the longest snap after a flick. */
export const SNAP_DURATION_MS = 500;
const SHORTEST_SNAP_MS = 200;

/** Below this speed, in px per ms, a release is a drag and not a flick. */
export const FLICK_VELOCITY_THRESHOLD = 0.5;

/**
 * When the finger did what `event` reports, on the performance.now() clock.
 *
 * Not the time the handler runs: while a Spot renders, events wait in line,
 * and a quick flick measured by its handlers looks like a slow drag or like
 * a finger that rested before it lifted.
 */
export function eventTime(event: Event): number {
  const now = performance.now();
  // A clock that disagrees by this much is not the same clock.
  const plausible = event.timeStamp > 0 && Math.abs(now - event.timeStamp) < 10_000;
  return plausible ? event.timeStamp : now;
}

/** Measures the vertical speed of a pointer just before it is released. */
export class ReleaseVelocityTracker {
  private samples: { time: number; y: number }[] = [];

  /** Starts a new measurement, forgetting all earlier movement. */
  reset(time: number, y: number): void {
    this.samples = [{ time, y }];
  }

  add(time: number, y: number): void {
    this.samples.push({ time, y });
    while (time - this.samples[0].time > VELOCITY_WINDOW_MS) this.samples.shift();
  }

  /** Speed in px per ms at `releaseTime`; positive is downwards. */
  velocityAt(releaseTime: number): number {
    const last = this.samples[this.samples.length - 1];
    if (!last || releaseTime - last.time > REST_BEFORE_RELEASE_MS) return 0;
    const samples = this.samples;
    let firstIndex = samples.findIndex(
      (sample) => releaseTime - sample.time <= VELOCITY_WINDOW_MS,
    );
    if (firstIndex < 0) return 0;

    // A finger that turned around means its last direction: measure from
    // the turning point, not across it.
    let runStart = samples.length - 1;
    let direction = 0;
    while (runStart > firstIndex) {
      const step = Math.sign(samples[runStart].y - samples[runStart - 1].y);
      if (step !== 0 && direction !== 0 && step !== direction) break;
      if (step !== 0) direction = step;
      runStart--;
    }
    if (Math.abs(last.y - samples[runStart].y) >= REVERSAL_MIN_PX) firstIndex = runStart;

    const first = samples[firstIndex];
    const elapsed = releaseTime - first.time;
    // The finger lifts somewhere between two moves, and that rest counts as a
    // short pause. With a move per frame it is small, and the glide below is
    // tuned with it. When a busy page gets only every other move, it is as
    // long as the movement itself: a steady swipe would measure at half its
    // speed and the sheet would fall back. Then the usual gap is no pause.
    const moved = last.time - first.time;
    const interval = moved / Math.max(samples.length - 1 - firstIndex, 1);
    const usualGap = interval > SPARSE_MOVES_MS ? Math.min(interval, releaseTime - last.time) : 0;
    return elapsed > 0 ? (last.y - first.y) / (elapsed - usualGap) : 0;
  }
}

function nearestStop(stops: readonly number[], offset: number): number {
  return stops.reduce((nearest, stop) =>
    Math.abs(stop - offset) < Math.abs(nearest - offset) ? stop : nearest,
  );
}

/**
 * The stop a sheet released at `offset` with `velocity` moves to.
 *
 * @param stops Offsets of the stops in ascending order, from fully open (0)
 *   down to the peek.
 * @param startOffset Where the sheet was when the drag began.
 */
export function restingOffsetAfterRelease(
  velocity: number,
  offset: number,
  stops: readonly number[],
  startOffset = offset,
): number {
  // A slow drag settles at the nearest stop.
  if (Math.abs(velocity) <= FLICK_VELOCITY_THRESHOLD) return nearestStop(stops, offset);

  // A flick glides on and rests at the stop nearest to where it would end.
  // It always leaves the stop it was dragged away from. That stop is counted
  // from where the drag began when the sheet has moved in the flick's
  // direction, so a stop the finger has just dragged past is not skipped by
  // a gentle flick.
  const glide = Math.min(
    Math.abs(velocity) * FLING_PROJECTION_MS,
    Math.abs(offset - startOffset) * GLIDE_PER_TRAVEL,
  );
  const landing = nearestStop(stops, offset + Math.sign(velocity) * glide);
  if (velocity > 0) {
    const from = Math.min(offset, startOffset);
    const next = stops.find((stop) => stop > from) ?? stops[stops.length - 1];
    return Math.max(landing, next);
  }
  const from = Math.max(offset, startOffset);
  const next = [...stops].reverse().find((stop) => stop < from) ?? stops[0];
  return Math.min(landing, next);
}

/**
 * How the snap to a stop continues the finger's movement: an ease-out
 * `1 - (1 - t) ^ power` over `durationMs` starts at `power x distance /
 * durationMs`. After a flick towards the stop, the duration (and, for a long
 * way, the power) is chosen so that this start speed is close to the release
 * speed, and the sheet neither brakes nor jumps ahead when the finger lifts.
 */
export function snapEasing(
  velocity: number,
  distance: number,
): { durationMs: number; power: number } {
  const towardsStop = velocity * distance > 0;
  if (!towardsStop || Math.abs(velocity) <= FLICK_VELOCITY_THRESHOLD) {
    return { durationMs: SNAP_DURATION_MS, power: 3 };
  }
  const matching = (3 * Math.abs(distance)) / Math.abs(velocity);
  if (matching <= SNAP_DURATION_MS) {
    return { durationMs: Math.max(matching, SHORTEST_SNAP_MS), power: 3 };
  }
  const power = (Math.abs(velocity) * SNAP_DURATION_MS) / Math.abs(distance);
  return { durationMs: SNAP_DURATION_MS, power: Math.max(power, 2) };
}
