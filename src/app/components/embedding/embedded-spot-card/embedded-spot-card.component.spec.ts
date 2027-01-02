import { Component, input, LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpotPreviewData } from "../../../../db/schemas/SpotPreviewData";
import { SpotSelectionDataService } from "../../../services/spot-selection-data.service";
import { SpotPreviewCardComponent } from "../../spot-preview-card/spot-preview-card.component";
import { EmbeddedSpotCardComponent } from "./embedded-spot-card.component";

@Component({ selector: "app-spot-preview-card", template: "{{ spotData()?.name }} {{ spotData()?.locality }}" })
class CardStubComponent {
  readonly spotData = input<SpotPreviewData | null>(null);
  readonly hasBorder = input(true);
  readonly layout = input<"card" | "row">("card");
  readonly loadingPriority = input(false);
}

const pin = { id: "spot 1", name: "Wall", locality: "Basel", imageSrc: "", isIconic: false } as SpotPreviewData;
const dot = { ...pin, locality: "" };
const spots = { resolve: vi.fn() };
let touch = true;
let open: ReturnType<typeof vi.spyOn>;

function render() {
  TestBed.configureTestingModule({
    imports: [EmbeddedSpotCardComponent],
    providers: [
      { provide: LOCALE_ID, useValue: "en" },
      { provide: SpotSelectionDataService, useValue: spots },
    ],
  }).overrideComponent(EmbeddedSpotCardComponent, {
    remove: { imports: [SpotPreviewCardComponent] },
    add: { imports: [CardStubComponent] },
  });
  const fixture = TestBed.createComponent(EmbeddedSpotCardComponent);
  const element = fixture.nativeElement as HTMLElement;
  return { fixture, card: fixture.componentInstance, element };
}

describe("EmbeddedSpotCardComponent", () => {
  beforeEach(() => {
    spots.resolve.mockReset();
    vi.stubGlobal("matchMedia", () => ({ matches: touch }));
    open = vi.spyOn(window, "open").mockReturnValue(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a tapped Spot first and links to it on PK Spot", async () => {
    touch = true;
    const { fixture, card, element } = render();
    card.open(pin);
    await fixture.whenStable();
    expect(open).not.toHaveBeenCalled();
    expect(spots.resolve).not.toHaveBeenCalled();
    expect(element.textContent).toContain("Wall Basel");
    const link = element.querySelector("a")!;
    expect(link.href).toMatch(/\/map\/spots\/spot%201$/u);
    expect(link.target).toBe("_blank");
  });

  it("closes, and only then says so", async () => {
    touch = true;
    const { fixture, card, element } = render();
    const closed = vi.fn();
    card.closed.subscribe(closed);
    card.close();
    expect(closed).not.toHaveBeenCalled();
    card.open(pin);
    await fixture.whenStable();
    element.querySelector("button")!.click();
    await fixture.whenStable();
    expect(closed).toHaveBeenCalledOnce();
    expect(element.textContent).not.toContain("Wall");
  });

  it("opens a clicked pin directly with a mouse, as it showed its card on hover", () => {
    touch = false;
    render().card.open(pin);
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/map\/spots\/spot%201$/u), "_blank", "noopener,noreferrer");
  });

  it("shows a dot with its loaded details, also with a mouse", async () => {
    touch = false;
    spots.resolve.mockResolvedValue({ makePreviewData: () => pin });
    const { fixture, card, element } = render();
    card.openDot(dot);
    card.open(dot);
    await fixture.whenStable();
    expect(open).not.toHaveBeenCalled();
    expect(spots.resolve).toHaveBeenCalledWith("spot 1", "en");
    expect(element.textContent).toContain("Wall Basel");
  });

  it("puts a dot's card away when a pin is clicked next", async () => {
    touch = false;
    spots.resolve.mockResolvedValue({ makePreviewData: () => pin });
    const { fixture, card, element } = render();
    card.openDot(dot);
    card.open(dot);
    await fixture.whenStable();
    card.open({ ...pin, id: "spot-2" } as SpotPreviewData);
    await fixture.whenStable();
    expect(open).toHaveBeenCalledOnce();
    expect(element.textContent).not.toContain("Wall");
  });

  it("keeps the name when the details do not load", async () => {
    touch = true;
    spots.resolve.mockRejectedValue(new Error("offline"));
    const { fixture, card, element } = render();
    card.open(dot);
    await fixture.whenStable();
    expect(element.textContent).toContain("Wall");
  });

  it("goes to PK Spot when only the ID is known", () => {
    touch = true;
    render().card.open("spot-2" as SpotPreviewData["id"]);
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/spot-2$/u), "_blank", "noopener,noreferrer");
  });
});
