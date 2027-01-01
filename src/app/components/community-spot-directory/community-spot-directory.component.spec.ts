import { APP_BASE_HREF } from "@angular/common";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildSpotDirectory } from "../../../scripts/CommunityDirectoryHelpers";
import { CommunitySpotDirectoryComponent } from "./community-spot-directory.component";

const spots = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `id-${index}`,
    name: `${"ABC"[index % 3]} ${index}`,
  }));

describe("CommunitySpotDirectoryComponent", () => {
  let fixture: ComponentFixture<CommunitySpotDirectoryComponent>;
  let element: HTMLElement;
  const hrefs = (selector: string) =>
    [...element.querySelectorAll(`${selector} a`)].map((link) => link.getAttribute("href"));
  const isOpen = () => !!element.querySelector(".mat-expansion-panel.mat-expanded");
  const show = (list: Parameters<typeof buildSpotDirectory>[0], page = 1) => {
    fixture.componentRef.setInput("directory", buildSpotDirectory(list)[page - 1]);
    fixture.detectChanges();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [CommunitySpotDirectoryComponent],
      providers: [{ provide: APP_BASE_HREF, useValue: "/de/" }],
    });
    fixture = TestBed.createComponent(CommunitySpotDirectoryComponent);
    element = fixture.nativeElement;
    fixture.componentRef.setInput("heading", "All Spots in London");
    fixture.componentRef.setInput("communityPath", "/map/communities/london");
  });

  it("links every Spot by its name, also while the panel is closed", () => {
    show(spots(30));

    expect(isOpen()).toBe(false);
    expect(hrefs(".spots")).toHaveLength(30);
    expect(hrefs(".spots")[0]).toBe("/de/map/spots/id-0");
    expect(element.querySelector(".spots a")!.textContent).toBe("A 0");
    expect(element.querySelector("nav")).toBeNull();
  });

  it("shows the letter once, the type, the rating and the town", () => {
    show([
      { id: "1", slug: "albert", name: "Albert", type: "parkour gym", rating: 4.5, locality: "Leeds" },
      { id: "2", name: "Äpfel", type: "other" },
      { id: "3", name: "Brücke" },
    ]);

    expect(isOpen()).toBe(true);
    const rows = [...element.querySelectorAll(".spot")].map((row) =>
      row.textContent!.replace(/\s+/gu, " ").trim(),
    );
    expect(rows[0]).toMatch(/^AAlbert Leeds 4\.5 star fitness_centerParkour Gym$/u);
    expect(rows[1]).toBe("Äpfel");
    expect(rows[2]).toBe("BBrücke");
    expect(hrefs(".spots")[0]).toBe("/de/map/spots/albert");
  });

  it("links all pages, the first one under the address of the community", () => {
    show(spots(250), 2);

    expect(isOpen()).toBe(true);
    expect(element.querySelector(".range")!.textContent).toBe("101–200 of 250");
    expect(hrefs("nav")).toEqual([
      "/de/map/communities/london",
      "/de/map/communities/london",
      "/de/map/communities/london/page/2",
      "/de/map/communities/london/page/3",
      "/de/map/communities/london/page/3",
    ]);
    expect(element.querySelector("nav [aria-current=page]")!.textContent!.trim()).toBe("2");
  });

  it("keeps plain clicks in the app and leaves the others to the browser", () => {
    const spot = vi.fn();
    const page = vi.fn();
    fixture.componentInstance.selectSpot.subscribe(spot);
    fixture.componentInstance.openPage.subscribe(page);
    show(spots(150));
    const click = (selector: string, init: MouseEventInit = {}) => {
      const event = new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
      // jsdom cannot open links.
      element.addEventListener("click", (last) => last.preventDefault(), { once: true });
      element.querySelector(selector)!.dispatchEvent(event);
    };

    click(".spots a", { metaKey: true });
    click("nav a[rel=next]", { ctrlKey: true });
    expect(spot).not.toHaveBeenCalled();
    expect(page).not.toHaveBeenCalled();

    click(".spots a");
    click("nav a[rel=next]");
    expect(spot).toHaveBeenCalledWith({ id: "id-0", name: "A 0" });
    expect(page).toHaveBeenCalledWith("/map/communities/london/page/2");
  });
});
