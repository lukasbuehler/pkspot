import { describe, expect, it } from "vitest";
import {
  ReleaseVelocityTracker,
  restingOffsetAfterRelease,
  snapEasing,
} from "./sheet-release";

describe("ReleaseVelocityTracker", () => {
  it("measures the speed over the last movement only", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(900, 480); // slow start
    tracker.add(950, 430);
    tracker.add(1000, 380); // 100 px in the last 100 ms
    expect(tracker.velocityAt(1000)).toBeCloseTo(-1);
  });

  describe("when the finger lifts between two moves", () => {
    /** The measured speed of a steady swipe of 0.6 px per ms. */
    const measured = (interval: number, rest = interval) => {
      const tracker = new ReleaseVelocityTracker();
      tracker.reset(0, 700);
      let time = 0;
      while (time < 165) tracker.add((time += interval), 700 - time * 0.6);
      return tracker.velocityAt(time + rest);
    };

    it("does not mistake the gap between sparse moves for a pause", () => {
      expect(measured(33)).toBeCloseTo(-0.6, 5);
    });

    it("still slows down for a real pause after sparse moves", () => {
      expect(measured(33, 66)).toBeGreaterThan(-0.4);
    });

    it("counts the short rest at a normal frame rate, as the glide is tuned for", () => {
      // 12 moves of 8 ms in the window, then 8 ms of rest: 11/12 of the speed.
      expect(measured(8)).toBeCloseTo(-0.6 * (88 / 96), 5);
    });
  });

  it("reports no speed when the finger rested before lifting", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(20, 400);
    expect(tracker.velocityAt(30)).toBeLessThan(-3);
    expect(tracker.velocityAt(200)).toBe(0);
  });

  it("measures from the turning point when the finger reverses", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(20, 440);
    tracker.add(40, 380);
    tracker.add(60, 320); // 180 px up
    tracker.add(80, 352); // then 32 px down
    expect(tracker.velocityAt(80)).toBeCloseTo(1.6);
  });

  it("ignores the small backward twitch of a lifting finger", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(20, 440);
    tracker.add(40, 380);
    tracker.add(50, 382);
    expect(tracker.velocityAt(50)).toBeCloseTo(-2.36);
  });

  it("forgets earlier movement when it is reset", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 100);
    tracker.add(10, 300);
    tracker.reset(20, 300);
    tracker.add(40, 310);
    expect(tracker.velocityAt(40)).toBeCloseTo(0.5);
  });
});

describe("restingOffsetAfterRelease", () => {
  const stops = [0, 270, 510];

  it("settles a slow release at the nearest stop", () => {
    expect(restingOffsetAfterRelease(0.3, 150, stops)).toBe(270);
    expect(restingOffsetAfterRelease(-0.3, 400, stops)).toBe(510);
  });

  it("moves a flick to the next stop, also when it started close to the last one", () => {
    expect(restingOffsetAfterRelease(-0.6, 500, stops)).toBe(270);
    expect(restingOffsetAfterRelease(0.6, 10, stops)).toBe(270);
    expect(restingOffsetAfterRelease(-1.2, 460, stops)).toBe(270);
  });

  it("carries a hard fling past the half stop in both directions", () => {
    expect(restingOffsetAfterRelease(-2, 440, stops, 510)).toBe(0);
    expect(restingOffsetAfterRelease(2, 70, stops, 0)).toBe(510);
  });

  it("moves a fast twitch of a few px only one stop", () => {
    expect(restingOffsetAfterRelease(-3, 480, stops, 510)).toBe(270);
    expect(restingOffsetAfterRelease(3, 30, stops, 0)).toBe(270);
  });

  it("does not skip a stop that a gentle flick has just been dragged past", () => {
    // Dragged up from the peek, released 1 px before and 1 px after the half stop.
    expect(restingOffsetAfterRelease(-0.6, 271, stops, 510)).toBe(270);
    expect(restingOffsetAfterRelease(-0.6, 269, stops, 510)).toBe(270);
    // The same from the top downwards.
    expect(restingOffsetAfterRelease(0.55, 269, stops, 0)).toBe(270);
    expect(restingOffsetAfterRelease(0.55, 271, stops, 0)).toBe(270);
    // A flick from the half stop itself still leaves it.
    expect(restingOffsetAfterRelease(-0.6, 250, stops, 270)).toBe(0);
  });

  it("follows a flick back against the drag", () => {
    // Dragged from the peek almost to the top, then flicked down.
    expect(restingOffsetAfterRelease(0.7, 100, stops, 510)).toBe(270);
  });

  it("works without a half stop", () => {
    expect(restingOffsetAfterRelease(-0.6, 500, [0, 510])).toBe(0);
    expect(restingOffsetAfterRelease(3, 500, [0, 510])).toBe(510);
  });
});

describe("snapEasing", () => {
  it("keeps the standard snap after a slow drag or a flick away from the stop", () => {
    expect(snapEasing(0, -200)).toEqual({ durationMs: 500, power: 3 });
    expect(snapEasing(0.3, 200)).toEqual({ durationMs: 500, power: 3 });
    expect(snapEasing(1, -200)).toEqual({ durationMs: 500, power: 3 });
  });

  it("starts at the release speed", () => {
    const startSpeed = (velocity: number, distance: number) => {
      const { durationMs, power } = snapEasing(velocity, distance);
      return (power * Math.abs(distance)) / durationMs;
    };
    expect(startSpeed(-0.9, -140)).toBeCloseTo(0.9);
    expect(startSpeed(1.5, 300)).toBeCloseTo(1.5);
    // A long way at a moderate speed: as close as a 500 ms snap allows.
    expect(snapEasing(-0.8, -340)).toEqual({ durationMs: 500, power: 2 });
    // A very fast flick over a short way is not cut shorter than 200 ms.
    expect(snapEasing(4, 100)).toEqual({ durationMs: 200, power: 3 });
  });
});
