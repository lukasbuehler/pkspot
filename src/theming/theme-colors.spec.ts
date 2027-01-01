// @vitest-environment node
import { createRequire } from "node:module";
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

/** `$light-theme` in _app-colors.scss. */
const LIGHT = "*:is(html[data-bs-theme=light])";

const FIXED_COLOR = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/iu;

let css = "";

beforeAll(() => {
  css = compile("src/styles.scss", { loadPaths: ["node_modules"], style: "expanded" }).css;
});

function customProperties(source: string): [string, string][] {
  return [...source.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/giu)].map((match) => [
    match[1],
    // Sass keeps the line breaks of custom properties.
    match[2].trim().replace(/\s+/gu, " ").replace(/\( | \)/gu, (gap) => gap.trim()),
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

  it("defines on html the app variables that theme tokens on html read", () => {
    // A variable set on `body` is unknown on `html`: the token becomes invalid
    // and Material silently falls back to its own default.
    const onHtml = [...css.matchAll(/(?:^|\})\s*html\s*\{([^{}]*)\}/gu)].flatMap((match) =>
      customProperties(match[1]),
    );
    const defined = new Set(onHtml.map(([name]) => name));
    const used = onHtml
      .filter(([name]) => name.startsWith("--mat-"))
      .flatMap(([, value]) => [...value.matchAll(/var\((--app-[a-z0-9-]+)/gu)].map((m) => m[1]));
    expect(used).toContain("--app-card-radius");
    expect(used.filter((name) => !defined.has(name))).toEqual([]);
  });

  it("does not use light-dark(), which iOS 16 and 17.0 to 17.4 web views ignore", () => {
    expect(css).not.toContain("light-dark(");
  });

  /** The colour tokens a page in this theme sees, with every var() resolved. */
  function themeTokens(theme: "dark" | "light"): Map<string, string> {
    const tokens = new Map<string, string>();
    const selectors = ["html", "body"];
    if (theme === "light") {
      selectors.push(LIGHT, `${LIGHT} body`);
    }
    for (const selector of selectors) {
      for (const rule of css.matchAll(/(?:^|\n)([^\n{}@]+) \{([^{}]*)\}/gu)) {
        if (rule[1] !== selector) continue;
        for (const [name, value] of customProperties(rule[2])) tokens.set(name, value);
      }
    }
    return tokens;
  }

  function rgb(tokens: Map<string, string>, name: string): number[] {
    let value = tokens.get(name) ?? "";
    const mix = /^color-mix\(in srgb, var\((--[a-z0-9-]+)\) (\d+)%, var\((--[a-z0-9-]+)\)\)$/u.exec(
      value,
    );
    if (mix) {
      const [first, second] = [rgb(tokens, mix[1]), rgb(tokens, mix[3])];
      return first.map((part, at) => (part * +mix[2] + second[at] * (100 - +mix[2])) / 100);
    }
    for (let match; (match = /^var\((--[a-z0-9-]+)\)$/u.exec(value)); ) {
      value = tokens.get(match[1]) ?? "";
    }
    const named: Record<string, string> = { white: "#ffffff", black: "#000000" };
    const hex = /^#([0-9a-f]{6})$/iu.exec(named[value] ?? value)?.[1];
    if (hex) return [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
    const channels = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(value);
    if (!channels) throw new Error(`${name} is not a solid colour: "${value}"`);
    return channels.slice(1, 4).map(Number);
  }

  function contrast(tokens: Map<string, string>, front: string, back: string): number {
    const [light, dark] = [front, back]
      .map((name) => {
        const [r, g, b] = rgb(tokens, name).map((channel) => {
          const part = channel / 255;
          return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      })
      .sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  }

  it("redefines every Material colour in the light theme, and only app colours that exist", () => {
    const dark = themeTokens("dark");
    const light = themeTokens("light");
    expect([...light.keys()].filter((name) => !dark.has(name))).toEqual([
      "--bs-link-color-rgb",
      "--bs-link-hover-color-rgb",
      "--bs-code-color",
    ]);
    // Roles that Material keeps the same in both themes.
    const shared = /fixed|scrim|shadow|neutral/u;
    const unchanged = [...dark].filter(
      ([name, value]) =>
        name.startsWith("--mat-sys-") &&
        /^#[0-9a-f]{6}$/iu.test(value) &&
        !shared.test(name) &&
        light.get(name) === value,
    );
    expect(unchanged).toEqual([]);
  });

  it("gives map markers and floating buttons the dark theme's colours in the light theme", () => {
    const dark = themeTokens("dark");
    const kept = new Map<string, string>();
    for (const rule of css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)) {
      const selectors = rule[1].split(",").map((selector) => selector.trim());
      if (!selectors.includes(`${LIGHT} .pin-marker`)) continue;
      for (const [name, value] of customProperties(rule[2])) kept.set(name, value);
    }
    expect(kept.size).toBe(15);
    expect([...kept].filter(([name, value]) => dark.get(name) !== value)).toEqual([]);
  });

  // The tools that inline critical CSS, in the version that Angular brings.
  const require = createRequire(import.meta.url);
  const angularRequire = createRequire(require.resolve("@angular/ssr/package.json"));
  const load = (name: string) => import(angularRequire.resolve(name));
  const criticalCssTools: Record<string, (page: string) => Promise<string>> = {
    "Node server": async (page) => {
      const { default: Beasties } = await load("beasties");
      const beasties = new Beasties({ path: "/", publicPath: "/", logLevel: "silent" });
      beasties.readFile = () => Promise.resolve(css);
      return beasties.process(page);
    },
    Cloudflare: async (page) => {
      const { compileSheet } = await load("beasties/compiler");
      const { createProcessor } = await load("beasties/runtime");
      return createProcessor([compileSheet(css, { href: "styles.css" })]).process(page);
    },
  };

  it.each(Object.keys(criticalCssTools))(
    "keeps the light rules in the critical CSS of a page rendered dark (%s)",
    async (tool) => {
      const page = await criticalCssTools[tool](
        `<html data-bs-theme="dark"><head><link rel="stylesheet" href="styles.css"></head>
        <body><img class="dark-theme-only"><img class="light-theme-only white-glyph">
        <button class="mat-mdc-fab"></button></body></html>`,
      );
      const critical = /<style[^>]*>([\s\S]*?)<\/style>/u.exec(page)?.[1] ?? "";
      const inlined = critical
        .split(/[{},]/u)
        .map((part) => part.trim())
        .filter((part) => part.includes("data-bs-theme"));
      expect(inlined).toEqual(
        expect.arrayContaining([
          LIGHT,
          `${LIGHT} body`,
          `${LIGHT} .mat-mdc-fab`,
          `${LIGHT} .white-glyph`,
          `${LIGHT} .dark-theme-only`,
          "html:not([data-bs-theme=light]) .light-theme-only",
        ]),
      );
    },
  );

  // WCAG 2.2: 4.5:1 for text, 3:1 for icons and shapes that carry meaning.
  const TEXT = 4.5;
  const GRAPHIC = 3;
  const cardSurfaces = ["--app-card-background", "--mat-sys-surface-container-highest"];
  const pairs: [front: string, backs: string[], minimum: number][] = [
    ["--app-page-text", ["--app-page-background"], TEXT],
    ["--mat-sys-primary", ["--app-page-background", ...cardSurfaces], TEXT],
    ["--mat-sys-secondary", ["--app-page-background", ...cardSurfaces], TEXT],
    ["--mat-sys-error", ["--app-page-background", ...cardSurfaces], TEXT],
    ["--mat-sys-on-surface-variant", ["--app-page-background", ...cardSurfaces], TEXT],
    ["--app-notice-text", ["--app-notice-background"], TEXT],
    ["--app-event-cover-text", ["--app-event-cover-background"], TEXT],
    // Controls on photos, whose backing is a translucent shadow colour.
    ["--mat-sys-primary-fixed-dim", ["--mat-sys-shadow"], TEXT],
    ["--app-access-private", cardSurfaces, GRAPHIC],
    ["--app-access-off-limits", cardSurfaces, GRAPHIC],
    ["--app-rank-gold", cardSurfaces, GRAPHIC],
    ["--app-rank-silver", cardSurfaces, GRAPHIC],
    ["--app-rank-bronze", cardSurfaces, GRAPHIC],
  ];

  it.each(["dark", "light"] as const)("keeps text and icons readable in the %s theme", (theme) => {
    const tokens = themeTokens(theme);
    const tooWeak = pairs.flatMap(([front, backs, minimum]) =>
      backs
        .map((back) => ({ front, back, ratio: contrast(tokens, front, back) }))
        .filter(({ ratio }) => ratio < minimum)
        .map(({ ratio, ...pair }) => ({ ...pair, ratio: ratio.toFixed(2), minimum })),
    );
    expect(tooWeak).toEqual([]);
  });
});
