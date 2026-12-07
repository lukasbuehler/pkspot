import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = resolve(process.cwd(), "src/app");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

describe("LocalizedDatepickerIntl", () => {
  // MatDatepickerModule re-provides an English MatDatepickerIntl to every
  // component that imports it, so its labels ("Open calendar") would ignore
  // the translated provider.
  it("is not hidden by components importing MatDatepickerModule", () => {
    const offenders = sourceFiles(appRoot)
      .filter((path) =>
        /\bMatDatepickerModule\b/.test(
          readFileSync(path, "utf8").replace(/\/\/.*$/gm, "")
        )
      )
      .map((path) => relative(appRoot, path));
    expect(offenders).toEqual([]);
  });

  // The labels are provided per component, so the date picker does not load
  // with the app. A component that uses one without the provider would show
  // English screen-reader labels.
  it("is provided by every component that uses a date picker", () => {
    const missing = sourceFiles(appRoot)
      .filter((path) => {
        const source = readFileSync(path, "utf8").replace(/\/\/.*$/gm, "");
        return /\bMatDatepicker\b/.test(source) &&
          !/provideLocalizedDatepickerIntl\(\)/.test(source);
      })
      .map((path) => relative(appRoot, path));
    expect(missing).toEqual([]);
  });

  it("stays out of the app's root providers", () => {
    expect(readFileSync(join(appRoot, "app.config.ts"), "utf8")).not.toMatch(
      /material\/datepicker|material-datepicker-intl/,
    );
  });
});
