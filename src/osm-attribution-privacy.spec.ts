// @vitest-environment node
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isAcceptanceFreePath } from "./app/startup/welcome-policy";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

describe("OSM attribution and privacy disclosure", () => {
  it("shows a linked map credit only while the amenity layer is displayable", () => {
    const spotMapTemplate = source(
      "src/app/components/spot-map/spot-map.component.html",
    );
    const mapTemplate = source(
      "src/app/components/google-map-2d/google-map-2d.component.html",
    );
    const mapStyles = source(
      "src/app/components/google-map-2d/google-map-2d.component.scss",
    );
    const mapPageStyles = source(
      "src/app/components/map-page/map-page.component.scss",
    );

    expect(spotMapTemplate).toContain(
      '[showOsmAttribution]="showAmenities() && mapZoom() >= 16"',
    );
    expect(mapTemplate).toContain('[href]="credit.href"');
    expect(mapTemplate).toContain('routerLink="/data-sources"');
    expect(mapStyles).toMatch(
      /\.data-attribution\s*\{[\s\S]*bottom:\s*calc\(var\(--map-attribution-bottom\) \+ 14px\)[\s\S]*right:\s*var\(--map-attribution-right/u,
    );
    expect(mapStyles).toContain("bottom: var(--map-attribution-bottom) !important;");
    // The page holds the sheet's resting height; the credits add the lift the
    // sheet writes to them while it moves.
    expect(mapPageStyles).toMatch(
      /:host\.map-with-bottom-sheet\s*\{[\s\S]*--map-sheet-rest-obstruction:\s*var\(--map-sheet-closed-height, 0px\)/u,
    );
    expect(mapStyles).toContain(
      "--map-bottom-obstruction: calc(var(--map-sheet-rest-obstruction, 0px) + var(--sheet-lift, 0px));",
    );
    expect(mapPageStyles).toMatch(
      /\.map-bottom-sheet\s*\{[\s\S]*bottom:\s*0;/u,
    );
  });

  it("discloses the server-side cache without claiming client anonymity from Firebase", () => {
    const privacyPolicy = source(
      "src/app/components/privacy-policy/privacy-policy.component.html",
    );

    expect(privacyPolicy).toMatch(/Last Updated: \d{1,2} [A-Za-z]+ \d{4}/u);
    expect(privacyPolicy).toContain("OpenStreetMap amenity markers");
    expect(privacyPolicy).toMatch(
      /your device sends\s+the requested coarse map tile to our Firebase backend/u,
    );
    expect(privacyPolicy).toContain(
      "We do not forward your IP address, browser",
    );
    expect(privacyPolicy).toMatch(
      /Cached records contain public OpenStreetMap content/u,
    );
  });

  it("names our own town lookup where a position leaves the device or the server", () => {
    const privacyPolicy = source(
      "src/app/components/privacy-policy/privacy-policy.component.html",
    ).replace(/\s+/gu, " ");

    expect(privacyPolicy).toContain("rounded to about 100 m, to our own town lookup");
    expect(privacyPolicy).toContain("This includes private and unlisted Spots.");
    // Without RouterLink the links in the page would be plain text.
    expect(source("src/app/components/privacy-policy/privacy-policy.component.ts"))
      .toContain("imports: [RouterLink]");
  });

  it("credits every source on the page that needs no accepted terms", () => {
    const page = source(
      "src/app/components/data-sources/data-sources.component.html",
    ).replace(/\s+/gu, " ");

    for (const credit of [
      "https://www.openstreetmap.org/copyright",
      "https://opendatacommons.org/licenses/odbl/1-0/",
      "https://creativecommons.org/licenses/by/4.0/",
      "Contains Ordnance Survey data © Crown copyright and database right",
      "U.S. Census Bureau, TIGER/Line Shapefiles",
      "https://geo.pkspot.app/v1/towns.pmtiles",
      "https://geo.pkspot.app/v1/notice.txt",
    ]) {
      expect(page).toContain(credit);
    }
    expect(isAcceptanceFreePath("/de/data-sources")).toBe(true);
  });
});

function source(path: string): string {
  return readFileSync(resolve(repoRoot, path), "utf8");
}
