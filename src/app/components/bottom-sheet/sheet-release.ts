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

/**
 * How far a released sheet would glide: its speed in px per ms times this
 * many ms. With 250, a normal flick (about 1 px per ms) reaches the next stop
 * and a hard fling (about 1.7 px per ms and more on a phone) carries the
 * sheet past the half stop.
 */
export const FLING_PROJECTION_MS = 250;

/** Below this speed, in px per ms, a release is a drag and not a flick. */
export const FLICK_VELOCITY_THRESHOLD = 0.5;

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
    const first =
      this.samples.find((sample) => releaseTime - sample.time <= VELOCITY_WINDOW_MS) ?? last;
    const elapsed = releaseTime - first.time;
    return elapsed > 0 ? (last.y - first.y) / elapsed : 0;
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
 */
export function restingOffsetAfterRelease(
  velocity: number,
  offset: number,
  stops: readonly number[],
): number {
  // A slow drag settles at the nearest stop.
  if (Math.abs(velocity) <= FLICK_VELOCITY_THRESHOLD) return nearestStop(stops, offset);

  // A flick glides on and rests at the stop nearest to where it would end,
  // but never short of the next stop in its direction.
  const landing = nearestStop(stops, offset + velocity * FLING_PROJECTION_MS);
  if (velocity > 0) {
    const next = stops.find((stop) => stop > offset) ?? stops[stops.length - 1];
    return Math.max(landing, next);
  }
  const next = [...stops].reverse().find((stop) => stop < offset) ?? stops[0];
  return Math.min(landing, next);
}
