import { ComponentFixture, TestBed } from "@angular/core/testing";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventPlaceChipComponent } from "./event-place-chip.component";

describe("EventPlaceChipComponent", () => {
  let fixture: ComponentFixture<EventPlaceChipComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideNoopAnimations()] });
    fixture = TestBed.createComponent(EventPlaceChipComponent);
    fixture.componentRef.setInput("regions", [
      { id: "europe", label: "Europe", count: 23 },
      { id: "asia", label: "Asia", count: 0 },
    ]);
    fixture.componentRef.setInput("countries", [
      { id: "CH", label: "Switzerland", flag: "🇨🇭", count: 3 },
      { id: "BE", label: "Belgium", flag: "🇧🇪", count: 1 },
    ]);
    fixture.componentRef.setInput("total", 26);
    fixture.detectChanges();
  });

  const chip = (): HTMLElement => fixture.nativeElement.querySelector("mat-chip");
  const items = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>(".cdk-overlay-container [mat-menu-item]"),
  ];
  const open = (): void => {
    chip().click();
    fixture.detectChanges();
  };

  it("starts with everywhere and lists every region with its colour and count", () => {
    expect(chip().textContent).toContain("Everywhere");
    expect(chip().getAttribute("aria-label")).toBe("Location: Everywhere");
    expect(chip().getAttribute("aria-haspopup")).toBe("menu");
    open();
    const [everywhere, europe, asia, countries] = items();
    expect(everywhere.getAttribute("aria-checked")).toBe("true");
    expect(everywhere.textContent).toContain("26");
    expect(europe.textContent).toContain("23");
    expect(europe.querySelector<HTMLElement>(".menu-dot")?.style.getPropertyValue("--region-color"))
      .toBe("var(--event-region-europe)");
    expect(asia.classList).toContain("is-empty");
    expect(countries.textContent).toContain("Countries…");
  });

  it("shows the chosen place", () => {
    fixture.componentRef.setInput("selectedRegions", ["europe"]);
    fixture.detectChanges();
    expect(chip().textContent).toContain("Europe");
    expect(chip().querySelector(".chip-dot")).not.toBeNull();

    fixture.componentRef.setInput("selectedCountries", ["CH", "BE"]);
    fixture.detectChanges();
    expect(fixture.componentInstance.label()).toBe("🇨🇭 Switzerland +2");

    fixture.componentRef.setInput("selectedRegions", []);
    fixture.componentRef.setInput("selectedCountries", []);
    fixture.componentRef.setInput("communityLabel", "Basel");
    expect(fixture.componentInstance.label()).toBe("Basel");
  });

  it("emits one place, or none for everywhere", () => {
    const chosen = vi.fn();
    fixture.componentInstance.placeSelected.subscribe(chosen);
    open();
    items()[1].click();
    expect(chosen).toHaveBeenLastCalledWith({ region: "europe" });
    fixture.detectChanges();
    open();
    items()[0].click();
    expect(chosen).toHaveBeenLastCalledWith({});
  });

  it("opens from the keyboard", () => {
    chip().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    fixture.detectChanges();
    expect(items().length).toBeGreaterThan(0);
  });
});
