import { APP_BASE_HREF, NgTemplateOutlet } from "@angular/common";
import { NO_ERRORS_SCHEMA } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, RouterLink } from "@angular/router";
import { describe, it, expect, vi } from "vitest";
import { AppHrefPipe } from "../../pipes/app-href.pipe";
import { SpotListComponent } from "./spot-list.component";

describe("delegated spot card activation", () => {
  for (const button of [0, -1]) {
    it(`handles primary activation with button ${button} without a document navigation`, () => {
      TestBed.configureTestingModule({ providers: [provideRouter([])] });
      TestBed.overrideComponent(SpotListComponent, {
        set: { imports: [RouterLink, AppHrefPipe, NgTemplateOutlet], schemas: [NO_ERRORS_SCHEMA] },
      });
      const fixture = TestBed.createComponent(SpotListComponent);
      fixture.componentRef.setInput("withHrefLink", false);
      fixture.componentRef.setInput("highlightedSpots", [{ id: "example", name: "Example" }]);
      fixture.detectChanges();
      const selected = vi.fn();
      fixture.componentInstance.spotClick.subscribe(selected);
      const event = new MouseEvent("click", { button, bubbles: true, cancelable: true });
      fixture.nativeElement.querySelector("a").dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(selected).toHaveBeenCalledOnce();
      fixture.destroy();
    });
  }
});

describe("spot card hrefs", () => {
  it("renders locale-prefixed hrefs so crawlers skip the locale redirect", () => {
    TestBed.configureTestingModule({
      providers: [provideRouter([]), { provide: APP_BASE_HREF, useValue: "/de/" }],
    });
    TestBed.overrideComponent(SpotListComponent, {
      set: { imports: [RouterLink, AppHrefPipe, NgTemplateOutlet], schemas: [NO_ERRORS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(SpotListComponent);
    fixture.componentRef.setInput("withHrefLink", false);
    fixture.componentRef.setInput("highlightedSpots", [{ id: "example", name: "Example" }]);
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector("a").getAttribute("href")).toBe(
      "/de/map/spots/example",
    );
    fixture.destroy();
  });
});

describe("Spots with and without a photo", () => {
  it("shows the ones with a photo first and keeps the index of the input", () => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    TestBed.overrideComponent(SpotListComponent, {
      set: { imports: [RouterLink, AppHrefPipe, NgTemplateOutlet], schemas: [NO_ERRORS_SCHEMA] },
    });
    const fixture = TestBed.createComponent(SpotListComponent);
    fixture.componentRef.setInput("withHrefLink", false);
    fixture.componentRef.setInput("highlightedSpots", [
      { id: "plain", name: "Plain", imageSrc: "" },
      { id: "photo", name: "Photo", imageSrc: "https://example.com/photo.jpg" },
    ]);
    fixture.detectChanges();
    const element = fixture.nativeElement as HTMLElement;
    const hrefs = (selector: string) =>
      [...element.querySelectorAll(`${selector} a`)].map((link) => link.getAttribute("href"));
    const index = vi.fn();
    fixture.componentInstance.spotClickIndexEvent.subscribe(index);

    expect(hrefs(".spot-container")).toEqual(["/map/spots/photo"]);
    expect(hrefs(".flat-spots")).toEqual(["/map/spots/plain"]);
    element.querySelector<HTMLAnchorElement>(".flat-spots a")!.click();
    expect(index).toHaveBeenCalledWith(0);

    fixture.componentInstance.viewMode.set("compact");
    fixture.detectChanges();
    expect(hrefs(".spot-container")).toEqual(["/map/spots/plain", "/map/spots/photo"]);
    expect(element.querySelector(".flat-spots")).toBeNull();
    fixture.destroy();
  });
});
