// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isKnownUiLocalePrefix,
  normalizeUiLocale,
  SUPPORTED_UI_LOCALES,
} from "./ui-locales";
import { SUPPORTED_LOCALES as SITEMAP_LOCALES } from "../../../functions/src/sitemapXml";
import { createCloudflareRequestHandler } from "../../cloudflare-request-handler";
import { shareCardTargetFromPath } from "../../scripts/ShareCardHelpers";
import { supportedEmbedLanguageCodes } from "../components/embedding/embed-page/embed-page.helpers";

const repoRoot = path.resolve(__dirname, "../../..");
const readRepoFile = (relativePath: string): string =>
  readFileSync(path.join(repoRoot, relativePath), "utf8");
const sorted = (values: Iterable<string>): string[] =>
  Array.from(new Set(values)).sort();

function extractQuotedStrings(source: string): string[] {
  return [...source.matchAll(/["']([a-z]{2}(?:-[A-Z]{2})?)["']/gu)].map(
    (match) => match[1],
  );
}

describe("UI locales", () => {
  it("exposes only locales with application bundles", () => {
    expect(SUPPORTED_UI_LOCALES).toEqual([
      "en",
      "de",
      "fr",
      "it",
      "es",
      "nl",
    ]);
    expect(SUPPORTED_UI_LOCALES).not.toContain("de-CH");
  });

  it("normalizes retired and regional German locales to German", () => {
    expect(normalizeUiLocale("de-CH")).toBe("de");
    expect(normalizeUiLocale("de_CH")).toBe("de");
    expect(normalizeUiLocale("DE-ch")).toBe("de");
    expect(normalizeUiLocale("de-AT")).toBe("de");
  });

  it("recognizes retired URL prefixes without making them active locales", () => {
    expect(isKnownUiLocalePrefix("de-CH")).toBe(true);
    expect(isKnownUiLocalePrefix("de")).toBe(true);
    expect(isKnownUiLocalePrefix("de-CH-community")).toBe(false);
  });

  it("stays aligned across sitemap, Worker, share cards, build configs, functions, and native apps", async () => {
    const canonical = sorted(SUPPORTED_UI_LOCALES);

    // Sitemap generator shares the canonical locale list directly.
    expect(sorted(SITEMAP_LOCALES)).toEqual(canonical);

    // Embed widget supported languages.
    expect(sorted(supportedEmbedLanguageCodes)).toEqual(canonical);

    // ShareCardHelpers strips every supported locale prefix.
    for (const locale of SUPPORTED_UI_LOCALES) {
      expect(shareCardTargetFromPath(`/${locale}/map/spots/imax`)).toEqual({
        kind: "spot",
        id: "imax",
      });
    }

    // Cloudflare request handler redirects localized sitemap paths for every locale.
    const handler = createCloudflareRequestHandler(async () => new Response("ok"));
    const assets = { fetch: async () => new Response("asset") };
    for (const locale of SUPPORTED_UI_LOCALES) {
      for (const pathname of [`/${locale}/sitemap.xml`, `/${locale}/assets/sitemap.xml`]) {
        const response = await handler(new Request(`https://pkspot.app${pathname}`), {
          ASSETS: assets,
        });
        expect(response.status, pathname).toBe(301);
        expect(response.headers.get("Location"), pathname).toBe(
          "https://storage.googleapis.com/parkour-base-project.appspot.com/sitemap.xml",
        );
      }
    }

    // angular.json i18n definitions and build localize arrays.
    const angularJson = JSON.parse(readRepoFile("angular.json"));
    const project = angularJson.projects.pkspot;
    const sourceLocale =
      typeof project.i18n.sourceLocale === "string"
        ? project.i18n.sourceLocale
        : project.i18n.sourceLocale.code;
    const i18nLocales = [sourceLocale, ...Object.keys(project.i18n.locales)];
    expect(sorted(i18nLocales)).toEqual(canonical);
    expect(sorted(project.architect.build.options.localize)).toEqual(canonical);
    for (const [configName, config] of Object.entries<Record<string, unknown>>(
      project.architect.build.configurations,
    )) {
      if (Array.isArray(config["localize"])) {
        const configured = sorted(config["localize"] as string[]);
        if (configured.length > 1) {
          expect(
            configured,
            `angular.json build.configurations.${configName}.localize`,
          ).toEqual(canonical);
        } else {
          for (const locale of configured) {
            expect(
              canonical,
              `angular.json build.configurations.${configName}.localize`,
            ).toContain(locale);
          }
        }
      }
    }

    // Mobile build script and embedded native entry script.
    const buildMobile = readRepoFile("scripts/build-mobile.js");
    const buildMobileLanguages = buildMobile.match(
      /const\s+languages\s*=\s*\[([^\]]+)\]/u,
    )?.[1];
    expect(buildMobileLanguages, "scripts/build-mobile.js languages").toBeTruthy();
    expect(sorted(extractQuotedStrings(buildMobileLanguages!))).toEqual(canonical);
    const recoveryLinks = [
      ...buildMobile.matchAll(/href="\/([a-z]{2}(?:-[A-Z]{2})?)\/index\.html"/gu),
    ].map((match) => match[1]);
    expect(sorted(recoveryLinks), "scripts/build-mobile.js recovery links").toEqual(
      canonical,
    );

    const mobileEntry = readRepoFile("scripts/mobile-entry.cjs");
    const mobileEntryMatches = [
      ...mobileEntry.matchAll(/const\s+locales\s*=\s*\[([^\]]+)\]/gu),
    ];
    expect(mobileEntryMatches.length).toBeGreaterThanOrEqual(2);
    for (const match of mobileEntryMatches) {
      expect(sorted(extractQuotedStrings(match[1]))).toEqual(canonical);
    }

    // Native Android and iOS supported locale sets.
    const androidPlugin = readRepoFile(
      "android/app/src/main/java/com/pkspot/app/DateTimePreferencesPlugin.java",
    );
    const androidMatch = androidPlugin.match(
      /SUPPORTED_LOCALES\s*=\s*new HashSet<>\(Arrays\.asList\(([^)]+)\)\)/u,
    )?.[1];
    expect(androidMatch, "Android DateTimePreferencesPlugin.SUPPORTED_LOCALES").toBeTruthy();
    expect(sorted(extractQuotedStrings(androidMatch!))).toEqual(canonical);

    const iosPlugin = readRepoFile("ios/App/App/DateTimePreferencesPlugin.swift");
    const iosMatch = iosPlugin.match(
      /supportedLocales:\s*Set<String>\s*=\s*\[([^\]]+)\]/u,
    )?.[1];
    expect(iosMatch, "iOS DateTimePreferencesPlugin.supportedLocales").toBeTruthy();
    expect(sorted(extractQuotedStrings(iosMatch!))).toEqual(canonical);

    // Download page screenshot locales.
    const downloadPage = readRepoFile(
      "src/app/components/download-page/download-page.component.ts",
    );
    const screenshotLocales = downloadPage.match(
      /SCREENSHOT_LOCALES\s*=\s*new Set\(\[([^\]]+)\]\)/u,
    )?.[1];
    expect(screenshotLocales, "download-page SCREENSHOT_LOCALES").toBeTruthy();
    expect(sorted(extractQuotedStrings(screenshotLocales!))).toEqual(canonical);

    // Functions email and push notification language unions.
    const ageEmail = readRepoFile("functions/src/ageAccountEmail.ts");
    const ageEmailUnion = ageEmail.match(/type\s+AgeEmailLanguage\s*=\s*([^;]+);/u)?.[1];
    expect(ageEmailUnion, "functions/src/ageAccountEmail.ts AgeEmailLanguage").toBeTruthy();
    expect(sorted(extractQuotedStrings(ageEmailUnion!))).toEqual(canonical);

    const pushFunctions = readRepoFile("functions/src/notificationFunctions.ts");
    const pushUnion = pushFunctions.match(/type\s+PushLanguage\s*=\s*([^;]+);/u)?.[1];
    expect(pushUnion, "functions/src/notificationFunctions.ts PushLanguage").toBeTruthy();
    expect(sorted(extractQuotedStrings(pushUnion!))).toEqual(canonical);

    // Build and Cloudflare route test scripts.
    const cfRoutesTest = readRepoFile("scripts/test-cloudflare-routes.mjs");
    const cfLoopMatch = cfRoutesTest.match(
      /for\s*\(const\s+locale\s+of\s+\[([^\]]+)\]\)/u,
    )?.[1];
    expect(cfLoopMatch, "scripts/test-cloudflare-routes.mjs locale loop").toBeTruthy();
    expect(sorted(extractQuotedStrings(cfLoopMatch!))).toEqual(canonical);
    const cfCanonicalRegex = cfRoutesTest.match(
      /pkspot\\?\.app\\\/\(\?:([a-z|]+)\)\\\/map\\\/spots\\\/imax/u,
    )?.[1];
    expect(cfCanonicalRegex, "scripts/test-cloudflare-routes.mjs canonical regex").toBeTruthy();
    expect(sorted(cfCanonicalRegex!.split("|"))).toEqual(canonical);

    const buildPipelineTest = readRepoFile("scripts/test-build-pipeline.mjs");
    const buildPipelineRegex = buildPipelineTest.match(
      /\^\\\/\(\?:([a-z|]+)\)\(\?:\[\/\?#\]\|\$\)/u,
    )?.[1];
    expect(buildPipelineRegex, "scripts/test-build-pipeline.mjs locale regex").toBeTruthy();
    expect(sorted(buildPipelineRegex!.split("|"))).toEqual(canonical);
  });
});
