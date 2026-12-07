import { describe, expect, it } from "vitest";
import { ReleaseVelocityTracker, restingOffsetAfterRelease } from "./sheet-release";

describe("ReleaseVelocityTracker", () => {
  it("measures the speed over the last movement only", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(900, 480); // slow start
    tracker.add(950, 430);
    tracker.add(1000, 380); // 100 px in the last 100 ms
    expect(tracker.velocityAt(1000)).toBeCloseTo(-1);
  });

  it("reports no speed when the finger rested before lifting", () => {
    const tracker = new ReleaseVelocityTracker();
    tracker.reset(0, 500);
    tracker.add(20, 400);
    expect(tracker.velocityAt(30)).toBeLessThan(-3);
    expect(tracker.velocityAt(200)).toBe(0);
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
    expect(restingOffsetAfterRelease(-2, 460, stops)).toBe(0);
    expect(restingOffsetAfterRelease(2, 50, stops)).toBe(510);
  });

  it("works without a half stop", () => {
    expect(restingOffsetAfterRelease(-0.6, 500, [0, 510])).toBe(0);
    expect(restingOffsetAfterRelease(3, 500, [0, 510])).toBe(510);
  });
});
