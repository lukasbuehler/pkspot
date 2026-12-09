import { describe, expect, it } from "vitest";
import { stillCovers, toWorld, type PaintedArea, type WorldToDiv } from "./presence-dot-layer";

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

describe("stillCovers", () => {
  // Zoom 10: one world is 262,144 px wide.
  const scale = 256 * 2 ** 10;
  const at = (cx: number, cy: number, x0: number, y0: number, k = scale): WorldToDiv => ({
    cx, cy, x0, y0, ax: k, ay: 0, bx: 0, by: k,
  });
  const painted: PaintedArea = { left: -150, top: -300, right: 550, bottom: 1300, affine: at(0.5, 0.5, 200, 500) };
  const view = (cx: number, cy: number) => ({ left: cx - 200, top: cy - 500, right: cx + 200, bottom: cy + 500 });

  it("keeps the canvas while a flat pan stays inside the margin", () => {
    // The camera moved 100 px east: the world stays at the same div pixels.
    const affine = at(0.5 + 100 / scale, 0.5, 300, 500);
    expect(stillCovers(painted, affine, view(300, 500))).toBe(true);
  });

  it("repaints once the view leaves the painted area", () => {
    const affine = at(0.5 + 200 / scale, 0.5, 400, 500);
    expect(stillCovers(painted, affine, view(400, 500))).toBe(false);
  });

  it("repaints when the zoom changes", () => {
    expect(stillCovers(painted, at(0.5, 0.5, 200, 500, scale * 1.01), view(200, 500))).toBe(false);
  });

  it("repaints when the div pixels moved under the world", () => {
    // Same center, but Google re-based the pane by 40 px.
    expect(stillCovers(painted, at(0.5, 0.5, 240, 500), view(240, 500))).toBe(false);
  });

  it("repaints what was painted tilted", () => {
    expect(stillCovers({ ...painted, affine: null }, at(0.5, 0.5, 200, 500), view(200, 500))).toBe(false);
  });
});
