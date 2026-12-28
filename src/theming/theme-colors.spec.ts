// @vitest-environment node
import { compile } from "sass";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * Guards the colour contract of the global stylesheet: every component colour
 * goes through a `--mat-sys-*` token or an app variable, so redefining those
 * tokens recolours the whole app (as a light theme does).
 */

// Material keeps these on fixed palette values in its light and dark themes
// alike: shadows are black, the native select popup is always light, and the
// sidenav scrim uses neutral-variant 20.
const FIXED_MATERIAL_TOKENS = [
  /elevation|shadow/u,
  /^--mat-form-field-select-(disabled-)?option-text-color$/u,
  /^--mat-sidenav-scrim-color$/u,
];

const FIXED_COLOR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/iu;

let css = "";

beforeAll(() => {
  css = compile("src/styles.scss", { loadPaths: ["node_modules"], style: "expanded" }).css;
});

function customProperties(source: string): [string, string][] {
  return [...source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/giu)].map((match) => [
    match[1],
    match[2].trim(),
  ]);
}

describe("global theme colours", () => {
  it("gives Material component tokens system variables, not fixed colours", () => {
    const fixed = customProperties(css).filter(
      ([name, value]) =>
        name.startsWith("--mat-") &&
        !name.startsWith("--mat-sys-") &&
        FIXED_COLOR.test(value) &&
        !FIXED_MATERIAL_TOKENS.some((pattern) => pattern.test(name)),
    );
    expect(fixed).toEqual([]);
  });

  it("defines every system variable it uses", () => {
    const defined = new Set(
      customProperties(css)
        .map(([name]) => name)
        .filter((name) => name.startsWith("--mat-sys-")),
    );
    const used = new Set([...css.matchAll(/var\((--mat-sys-[a-z0-9-]+)/gu)].map((m) => m[1]));
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });

  it("does not use light-dark(), which iOS 16 and 17.0 to 17.4 web views ignore", () => {
    expect(css).not.toContain("light-dark(");
  });
});
