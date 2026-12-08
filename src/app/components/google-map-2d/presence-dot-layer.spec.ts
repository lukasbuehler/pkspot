import { describe, expect, it } from "vitest";
import { toWorld } from "./presence-dot-layer";

describe("toWorld", () => {
  it("puts the equator and prime meridian at the world center", () => {
    const [x, y] = toWorld(0, 0);
    expect(x).toBeCloseTo(0.5, 10);
    expect(y).toBeCloseTo(0.5, 10);
  });

  it("spans the Web Mercator square", () => {
    expect(toWorld(0, -180)[0]).toBeCloseTo(0, 10);
    expect(toWorld(0, 180)[0]).toBeCloseTo(1, 10);
    // The latitude where Web Mercator tiles end.
    expect(toWorld(85.05112878, 0)[1]).toBeCloseTo(0, 6);
    expect(toWorld(-85.05112878, 0)[1]).toBeCloseTo(1, 6);
  });

  it("grows y towards the south", () => {
    expect(toWorld(47.37, 8.54)[1]).toBeLessThan(toWorld(47.36, 8.54)[1]);
  });
});
