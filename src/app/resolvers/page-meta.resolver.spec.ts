import { TestBed } from "@angular/core/testing";
import { ActivatedRouteSnapshot } from "@angular/router";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MetaTagService } from "../services/meta-tag.service";
import { PAGE_META, PageMeta, pageMetaResolver } from "./page-meta.resolver";

function snapshot(pageMeta: () => PageMeta, path: string[]): ActivatedRouteSnapshot {
  const route = {
    data: { pageMeta },
    url: path.map((segment) => ({ path: segment })),
  } as unknown as ActivatedRouteSnapshot;
  Object.defineProperty(route, "pathFromRoot", { value: [route] });
  return route;
}

describe("pageMetaResolver", () => {
  function resolve(pageMeta: () => PageMeta, path: string[]) {
    const metaTags = { setStaticPageMetaTags: vi.fn(), setRobotsContent: vi.fn() };
    TestBed.configureTestingModule({
      providers: [{ provide: MetaTagService, useValue: metaTags }],
    });
    TestBed.runInInjectionContext(() =>
      pageMetaResolver(snapshot(pageMeta, path), {} as never),
    );
    return metaTags;
  }

  it("gives a private page its own title and keeps it out of the index", () => {
    const metaTags = resolve(PAGE_META.trainingLog, ["train", "log"]);
    expect(metaTags.setStaticPageMetaTags).toHaveBeenCalledWith(
      "Training log",
      expect.stringContaining("PK Spot"),
      undefined,
      "/train/log",
    );
    expect(metaTags.setRobotsContent).toHaveBeenCalledWith("noindex,nofollow");
  });

  it("leaves public pages indexable", () => {
    const metaTags = resolve(PAGE_META.embed, ["embed"]);
    expect(metaTags.setStaticPageMetaTags).toHaveBeenCalledWith(
      "Embed PK Spot",
      "Add a PK Spot map or event to your own website.",
      undefined,
      "/embed",
    );
    expect(metaTags.setRobotsContent).not.toHaveBeenCalled();
  });

  it("is attached wherever a route declares page metadata", () => {
    const routes = readFileSync(join(process.cwd(), "src/app/app.routes.ts"), "utf8");
    const declared = routes.match(/pageMeta: PAGE_META\./g)?.length ?? 0;
    const resolved = routes.match(/resolve: \{ pageMeta: pageMetaResolver \}/g)?.length ?? 0;
    expect(declared).toBeGreaterThan(20);
    expect(resolved).toBe(declared);
  });
});

