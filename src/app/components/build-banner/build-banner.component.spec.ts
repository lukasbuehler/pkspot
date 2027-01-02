import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it } from "vitest";
import { buildBanner } from "./build-banner";
import { BuildBannerComponent } from "./build-banner.component";

describe("buildBanner", () => {
  it.each(["Production", "iOS", "Android", "CI", "Default"])(
    "stays away from the %s build",
    (name) => expect(buildBanner(name, false)).toBeNull(),
  );

  it.each(["Staging", "Development", "iOS Development", "Android Development"])(
    "says that the %s build changes real data",
    (name) => {
      const banner = buildBanner(name, false);
      expect(banner?.title).toContain(name);
      expect(banner?.message).toContain("Real data");
    },
  );

  it("goes by the database in use, not by the name of the build", () => {
    expect(buildBanner("Emulators", false)?.message).toContain("Real data");
    expect(
      buildBanner("Emulators", true)?.message,
    ).toBe("Test data only.");
  });
});

describe("BuildBannerComponent", () => {
  const body = document.body.classList;
  afterEach(() => TestBed.resetTestingModule());

  it("shows nothing and moves nothing in the build for tests", () => {
    const fixture = TestBed.createComponent(BuildBannerComponent);
    fixture.componentInstance.banner.set(null);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent.trim()).toBe("");
  });

  it("gives its room back when it closes", () => {
    const fixture = TestBed.createComponent(BuildBannerComponent);
    fixture.componentInstance.banner.set(buildBanner("Staging", false));
    body.add("has-build-banner");
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector(".build-banner")).not.toBeNull();

    element.querySelector("button")!.click();
    fixture.detectChanges();
    expect(element.querySelector(".build-banner")).toBeNull();
    expect(body.contains("has-build-banner")).toBe(false);
  });
});
