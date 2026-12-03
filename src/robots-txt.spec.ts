// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("robots.txt", () => {
  it("disallows every private path under each locale prefix too", () => {
    const robots = readFileSync(join(process.cwd(), "src/robots.txt"), "utf8");
    const angular = JSON.parse(readFileSync(join(process.cwd(), "angular.json"), "utf8"));
    const i18n = (Object.values(angular.projects)[0] as {
      i18n: { sourceLocale: { code: string }; locales: Record<string, unknown> };
    }).i18n;
    const locales = [i18n.sourceLocale.code, ...Object.keys(i18n.locales)];
    const firstGroup = robots.split(/\n\s*\n/)[0];
    const disallowed = [...firstGroup.matchAll(/^Disallow: (\S+)$/gm)].map((match) => match[1]);
    const unprefixed = disallowed.filter(
      (path) => !path.includes("*") && !path.startsWith("/__") &&
        !locales.some((locale) => path.startsWith(`/${locale}/`)),
    );

    expect(unprefixed.length).toBeGreaterThan(0);
    for (const path of unprefixed) {
      for (const locale of locales) {
        expect(disallowed, `/${locale}${path}`).toContain(`/${locale}${path}`);
      }
    }
  });
});
