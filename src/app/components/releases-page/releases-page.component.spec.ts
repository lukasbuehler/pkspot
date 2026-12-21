import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MetaTagService } from "../../services/meta-tag.service";
import { PlatformService } from "../../services/platform.service";
import { RELEASES, releaseTier } from "../../releases/release-notes";
import { releaseView } from "../../releases/release-view";
import { ReleasesPageComponent, releaseListEntries } from "./releases-page.component";

function render(native: boolean) {
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      provideNoopAnimations(),
      { provide: MetaTagService, useValue: { setStaticPageMetaTags: vi.fn() } },
      { provide: PlatformService, useValue: { isNative: () => native } },
    ],
  });
  const fixture = TestBed.createComponent(ReleasesPageComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement };
}

const appReleases = RELEASES.filter((release) => releaseTier(release) !== "web");

describe("ReleasesPageComponent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows app releases as cards with banner and highlights, and web-only patches as one small row", () => {
    const observed: { element: Element; callback: IntersectionObserverCallback }[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe(element: Element) {
          observed.push({ element, callback: this.callback });
        }
        disconnect = vi.fn();
      },
    );
    const { element, fixture } = render(false);

    const cards = element.querySelectorAll("app-release-card");
    expect(cards.length).toBe(RELEASES.length);
    expect(element.querySelectorAll("app-release-hero").length).toBe(appReleases.length);
    expect(element.querySelectorAll("app-release-highlights").length).toBe(appReleases.length);
    expect(element.querySelector(".release-notes")).toBeNull();
    expect(element.querySelector("mat-expansion-panel")).toBeNull();

    // The name is the title, the version is below it.
    expect(cards[0].querySelector("h2")?.textContent).toContain(releaseView(RELEASES[0]).name);
    expect(cards[0].querySelector(".release-card__meta")?.textContent).toContain(`PK Spot ${RELEASES[0].version}`);
    expect(cards[0].textContent).toContain("Latest release");
    expect(cards[1].textContent).not.toContain("Latest release");
    expect(element.querySelector('app-release-card h2 a[href="/releases/1.2"]')).not.toBeNull();

    const cardOf = (version: string) => element.querySelector(`app-release-card:has(a[href="/releases/${version}"])`)!;
    expect(cardOf("1.2.2").querySelector(".release-card__row")).not.toBeNull();
    expect(cardOf("1.2.2").querySelector("app-release-hero")).toBeNull();
    expect(cardOf("1.2.2").textContent).toContain("Only on Web");
    expect(cardOf("1.2.1").querySelectorAll(".release-hero__float").length).toBe(4);
    expect(cardOf("1.2").querySelector("app-release-hero")?.classList).toContain("tier-major");
    expect(cardOf("1.2").querySelectorAll(".release-hero__float").length).toBe(6);

    // Each banner waits to play until it scrolls into view.
    const hero = element.querySelector("app-release-hero")!;
    expect(hero.classList).toContain("is-waiting");
    const entry = observed.find((item) => item.element === hero)!;
    entry.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    fixture.detectChanges();
    expect(hero.classList).not.toContain("is-waiting");
    expect(element.querySelectorAll("app-release-hero.is-waiting").length).toBe(appReleases.length - 1);
  });

  it("folds each run of web-only patches into one collapsed row in the apps", () => {
    vi.stubGlobal("IntersectionObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
    const { element } = render(true);

    const panels = element.querySelectorAll("mat-expansion-panel");
    expect(panels.length).toBeGreaterThan(0);
    expect(element.querySelectorAll(":scope .releases-page > app-release-card").length).toBe(appReleases.length);
    const runs = releaseListEntries(RELEASES.map(releaseView), true).flatMap((entry) =>
      entry.kind === "web-updates" ? [entry.views.length] : [],
    );
    expect([...panels].map((panel) => panel.querySelectorAll("app-release-card").length)).toEqual(runs);
    runs.forEach((count, index) =>
      expect(panels[index].textContent).toContain(count === 1 ? "1 web update" : `${count} web updates`),
    );
  });

  it("groups only neighbouring web-only patches", () => {
    const views = ["1.3", "1.2.3", "1.2.2", "1.2.1"].map((version) =>
      releaseView(RELEASES.find((release) => release.version === version)!),
    );
    const native = releaseListEntries(views, true);
    expect(native.map((entry) => (entry.kind === "release" ? entry.view.release.version : entry.views.map((view) => view.release.version)))).toEqual([
      "1.3",
      ["1.2.3", "1.2.2"],
      "1.2.1",
    ]);
    expect(releaseListEntries(views, false)).toHaveLength(4);
  });
});
