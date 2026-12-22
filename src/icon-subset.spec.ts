import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { iconsInTemplate, iconsInTypeScript, listedIcons, unlistedIcons } from "../scripts/icons/used-icons.mjs";

const root = resolve(__dirname, "..");
const names = (icons: { name: string }[]) => icons.map((icon) => icon.name);

describe("icon font subset", () => {
  it("lists every icon the app uses (fix: npm run icons:optimize)", () => {
    expect(unlistedIcons(root)).toEqual({ filled: {}, outlined: {} });
  });

  it.each([
    ["filled", "material-symbols-optimized.woff2"],
    ["outlined", "material-symbols-rounded-outline.woff2"],
  ] as const)("has a %s font built from the current list (fix: npm run icons:optimize)", (list, fontFile) => {
    const built = JSON.parse(readFileSync(resolve(root, "scripts/icons/built-icons.json"), "utf8"))[list];
    const font = readFileSync(resolve(root, "src/assets/fonts", fontFile));
    const hash = createHash("sha256").update(font).digest("hex");

    expect([...new Set(listedIcons(list, root))].sort()).toEqual([...built.icons].sort());
    expect(hash).toBe(built.sha256);
    expect(readFileSync(resolve(root, "src/index.html"), "utf8")).toContain(`${fontFile}?v=${hash.slice(0, 10)}`);
  });
});

describe("icon scanner", () => {
  it("reads static, computed and nested icons from templates", () => {
    const template = `
      @if (open) { <mat-icon> close </mat-icon> } @else { <mat-icon>{{ on ? "check" : other || "add" }}</mat-icon> }
      <app-chip icon="map" [icon]="kind === 'spot' ? 'flag' : iconFor('event')" label="home"></app-chip>
      <span class="menu-check material-symbols-rounded">done</span>
      <!-- <mat-icon>delete</mat-icon> --><span>search</span>`;
    expect(names(iconsInTemplate(template)).sort()).toEqual(["add", "check", "close", "done", "flag", "map"]);
  });

  it("marks icons drawn with the outlined font", () => {
    const template = `
      <mat-icon class="material-symbols-rounded-outline">notifications</mat-icon>
      <mat-icon [class.material-symbols-rounded-outline]="!saved()">bookmark</mat-icon>
      <mat-icon>star</mat-icon>`;
    expect(iconsInTemplate(template).filter((icon) => icon.outlined).map((icon) => icon.name)).toEqual(["notifications", "bookmark"]);
  });

  it("reads icons from fields, lookup tables and functions in TypeScript", () => {
    const source = `
      const button = { icon: "share", id: "share_button" };
      const typeIcons: Record<string, string> = { garage: "car_crash" };
      const hero = { icons: [{ icon: "event", tone: "live" }] };
      class Card {
        readonly statusIcon = computed(() => this.done() ? "task_alt" : "schedule");
        readonly usesIcon = level === "reminders";
        getIcon(kind: string) { if (kind === "a") return "wc"; return eventIcon("other"); }
        fill(icons: string[]) { icons.push("home"); this.icon = "lock"; }
      }`;
    expect(names(iconsInTypeScript(source))).toEqual([
      "share", "car_crash", "event", "task_alt", "schedule", "wc", "home", "lock",
    ]);
  });
});
