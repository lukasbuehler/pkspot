import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PlatformService } from "../../services/platform.service";
import {
  SpotVerificationBadgeComponent,
  type SpotBadgeOrganization,
} from "./spot-verification-badge.component";

const organization = (id: string, logo = true): SpotBadgeOrganization => ({
  organization_id: id,
  organization: {
    id, name: `Org ${id.toUpperCase()}`, slug: `org-${id}`,
    ...(logo ? { logo_url: `https://example.com/${id}.png` } : {}),
  },
});

describe("SpotVerificationBadgeComponent", () => {
  let fixture: ComponentFixture<SpotVerificationBadgeComponent>;
  const render = (organizations: SpotBadgeOrganization[]): HTMLElement => {
    fixture.componentRef.setInput("organizations", organizations);
    fixture.detectChanges();
    return fixture.nativeElement;
  };
  const menuLinks = (): HTMLAnchorElement[] => [
    ...document.querySelectorAll<HTMLAnchorElement>(".cdk-overlay-container a[mat-menu-item]"),
  ];

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([{ path: "**", children: [] }])] });
    fixture = TestBed.createComponent(SpotVerificationBadgeComponent);
  });

  it("links a single organization directly", () => {
    const element = render([organization("a")]);
    const link = element.querySelector("a.badge");
    expect(link?.getAttribute("href")).toBe("/organizations/org-a");
    expect(link?.getAttribute("aria-label")).toBe("Verified by Org A");
    expect(element.querySelector(".is-stacked")).toBeNull();

    fixture.componentRef.setInput("managed", true);
    fixture.detectChanges();
    expect(link?.getAttribute("aria-label")).toBe("Managed by Org A");
  });

  it("loads a bundled logo from the shared folder in the apps, in every language", () => {
    const bundled = organization("a");
    bundled.organization.logo_url = "assets/logos/a.png";
    const native = vi.spyOn(TestBed.inject(PlatformService), "isNative").mockReturnValue(true);
    expect(render([bundled]).querySelector(".logo img")?.getAttribute("src"))
      .toBe("/en/assets/logos/a.png");

    native.mockReturnValue(false);
    const web = organization("b");
    web.organization.logo_url = "assets/logos/b.png";
    expect(render([web]).querySelector(".logo img")?.getAttribute("src")).toBe("assets/logos/b.png");
  });

  it("stacks several logos behind one shield, the first on top", () => {
    const element = render([organization("a"), organization("b")]);
    const badge = element.querySelector<HTMLButtonElement>("button.badge")!;
    expect(badge.querySelectorAll("mat-icon")).toHaveLength(1);
    expect(badge.getAttribute("aria-label")).toBe("Verified by Org A and Org B");
    expect([...badge.querySelectorAll<HTMLElement>(".is-stacked .logo")].map((logo) => logo.style.zIndex))
      .toEqual(["2", "1"]);
    expect(badge.querySelector(".more")).toBeNull();
  });

  it("opens a list of every organization and reports the one that is opened", () => {
    const opened = vi.fn();
    fixture.componentInstance.organizationOpened.subscribe(opened);
    render([organization("a"), organization("b", false)])
      .querySelector<HTMLButtonElement>("button.badge")!.click();
    fixture.detectChanges();
    expect(menuLinks().map((link) => link.getAttribute("href")))
      .toEqual(["/organizations/org-a", "/organizations/org-b"]);
    expect(opened).not.toHaveBeenCalled();
    menuLinks()[1].click();
    expect(opened).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organization_id: "b" }));
  });

  it("counts the organizations no logo stands for", () => {
    const more = (organizations: SpotBadgeOrganization[]) =>
      render(organizations).querySelector(".more")?.textContent;
    expect(more(["a", "b", "c", "d", "e"].map((id) => organization(id)))).toBe("+2");
    expect(more([organization("a"), organization("b", false)])).toBe("+1");
    expect(more([organization("a", false), organization("b", false)])).toBe("+1");
    expect(more([organization("a", false)])).toBeUndefined();
  });
});
