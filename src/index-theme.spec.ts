import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  framedThemePreference,
  isThemePreference,
  resolveTheme,
  THEME_CHROME_COLORS,
  type Theme,
} from "./app/shared/theme";

const indexHtml = readFileSync(join(process.cwd(), "src/index.html"), "utf8");

interface Visit {
  systemIsLight: boolean;
  framed?: boolean;
  search?: string;
  /** The raw `pkspot_app_settings` value; "blocked" makes storage throw. */
  stored?: string | null;
}

/** Runs the theme script of index.html against a fresh copy of the page. */
function runThemeScript({ systemIsLight, framed = false, search = "", stored = null }: Visit) {
  const page = new DOMParser().parseFromString(indexHtml, "text/html");
  const script = [...page.querySelectorAll("script")].find((element) =>
    element.textContent?.includes("pkSplashLogo ="),
  );
  if (!script?.textContent) throw new Error("index.html has no theme script");

  const win: Record<string, unknown> = {
    matchMedia: () => ({ matches: systemIsLight }),
  };
  win["self"] = win;
  win["top"] = framed ? {} : win;
  const localStorage = {
    getItem: () => {
      if (stored === "blocked") throw new Error("Storage is blocked");
      return stored;
    },
  };
  new Function(
    "window",
    "document",
    "localStorage",
    "location",
    "matchMedia",
    script.textContent,
  )(win, page, localStorage, { search }, win["matchMedia"]);

  return {
    theme: page.documentElement.getAttribute("data-bs-theme") as Theme,
    chrome: page.querySelector('meta[name="theme-color"]')?.getAttribute("content"),
    logo: page.querySelector('link[rel="preload"][as="image"]')?.getAttribute("href"),
    splashLogo: win["pkSplashLogo"],
  };
}

describe("the theme script in index.html", () => {
  it("is dark without the script, for crawlers and blocked JavaScript", () => {
    const page = new DOMParser().parseFromString(indexHtml, "text/html");
    expect(page.documentElement.getAttribute("data-bs-theme")).toBe("dark");
    expect(page.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe(
      THEME_CHROME_COLORS.dark,
    );
  });

  const storedValues = [
    null,
    "blocked",
    "not json",
    "{}",
    ...["system", "light", "dark", "sepia", 1].map((theme) => JSON.stringify({ theme })),
  ];
  const storedPreference = (stored: string | null) => {
    try {
      const theme: unknown = JSON.parse(stored ?? "{}").theme;
      return isThemePreference(theme) ? theme : "system";
    } catch {
      return "system";
    }
  };

  it.each([true, false])("agrees with the app when the device is light: %s", (systemIsLight) => {
    for (const stored of storedValues) {
      const expected = resolveTheme(storedPreference(stored), systemIsLight);
      const result = runThemeScript({ systemIsLight, stored });
      expect(result.theme, String(stored)).toBe(expected);
      expect(result.chrome).toBe(THEME_CHROME_COLORS[expected]);
      expect(result.logo).toBe(`assets/logos/pkspot/pkspot_logo_stacked_${expected}.webp`);
      expect(result.splashLogo).toBe(result.logo);
    }
  });

  it.each([true, false])(
    "in a frame follows ?theme= or the device, never the stored setting (light device: %s)",
    (systemIsLight) => {
      for (const search of ["", "?theme=light", "?theme=dark", "?theme=auto", "?safe-area=1"]) {
        for (const stored of [null, '{"theme":"light"}', '{"theme":"dark"}', "blocked"]) {
          expect(
            runThemeScript({ systemIsLight, framed: true, search, stored }).theme,
            `${search} ${stored}`,
          ).toBe(resolveTheme(framedThemePreference(search), systemIsLight));
        }
      }
    },
  );

  it("ignores ?theme= outside a frame, so a shared link changes nothing", () => {
    expect(runThemeScript({ systemIsLight: false, search: "?theme=light" }).theme).toBe("dark");
  });

  it("paints the splash and the page in the same colours as the browser bar", () => {
    for (const color of Object.values(THEME_CHROME_COLORS)) {
      expect(indexHtml).toContain(`background-color: ${color};`);
    }
  });
});
