import { LOCALE_ID } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { MapsApiService } from "../../services/maps-api.service";
import { SpotActivityService } from "../../services/firebase/firestore/spot-activity.service";
import { StorageService } from "../../services/firebase/storage.service";
import { SpotPreviewCardComponent } from "./spot-preview-card.component";

type LegacyIconicSpotPreviewData = Omit<SpotPreviewData, "isIconic"> & {
  is_iconic: boolean;
};

const mapsApiService = {
  isStreetViewPreviewEnabled: vi.fn(() => false),
  isStreetViewPreviewAllowedAtZoom: vi.fn(() => false),
  getCachedStreetViewPanoramaAvailability: vi.fn(() => null),
  getStaticStreetViewImageForLocation: vi.fn(() => ""),
  hasStreetViewPanoramaForLocation: vi.fn().mockResolvedValue(false),
};

describe("SpotPreviewCardComponent", () => {
  let fixture: ComponentFixture<SpotPreviewCardComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SpotPreviewCardComponent],
      providers: [
        provideRouter([]),
        provideNoopAnimations(),
        { provide: MapsApiService, useValue: mapsApiService },
        { provide: StorageService, useValue: {} },
        { provide: SpotActivityService, useValue: {displayMin: (_id: string, value: number | null) => value ?? null} },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(SpotPreviewCardComponent);
  });

  it("shows one paid icon for commercial access while preserving fee indicators for public access", () => {
    const spot = { id: "paid" as SpotId, name: "Paid Spot", locality: "Zurich", imageSrc: "", access: "commercial", amenities: { entry_fee: true } };
    fixture.componentRef.setInput("spotData", spot);
    fixture.detectChanges();
    const paidIcons = () => fixture.debugElement.queryAll(By.css("mat-icon"))
      .filter(icon => icon.nativeElement.textContent.trim() === "paid");
    expect(paidIcons()).toHaveLength(1);
    expect(fixture.componentInstance.spotAmenitiesArray().some(amenity => amenity.icon === "paid")).toBe(false);
    fixture.componentRef.setInput("spotData", { ...spot, access: "public" });
    fixture.detectChanges();
    expect(paidIcons()).toHaveLength(1);
    expect(fixture.componentInstance.spotAmenitiesArray().some(amenity => amenity.icon === "paid")).toBe(true);
  });

  it("uses the shared card border unless borders are disabled", () => {
    fixture.detectChanges();

    const card = fixture.debugElement.query(By.css("mat-card"));
    expect(card.nativeElement.classList.contains("app-card")).toBe(true);
    expect(card.nativeElement.classList.contains("border")).toBe(false);
    expect(card.nativeElement.classList.contains("rounded")).toBe(false);

    fixture.componentRef.setInput("hasBorder", false);
    fixture.detectChanges();

    expect(card.nativeElement.classList.contains("app-card")).toBe(false);
  });

  it("is a card with the photo on top, or a row with a tile in front", () => {
    const spot = { id: "gym" as SpotId, name: "Gym", locality: "London", countryCode: "GB", imageSrc: "", isIconic: false, type: "parkour gym" };
    const withPhoto = { ...spot, imageSrc: "https://example.com/gym.jpg" };
    const element = fixture.nativeElement as HTMLElement;
    const card = () => element.querySelector("mat-card")!;
    const show = (inputs: Record<string, unknown>) => {
      Object.entries(inputs).forEach(([name, value]) => fixture.componentRef.setInput(name, value));
      fixture.detectChanges();
    };

    // Without a photo it is always a row, so there is no empty image slot.
    show({ spotData: spot });
    expect(card().classList).toContain("row-layout");
    expect(element.querySelector(".tile--icon")!.textContent).toContain("fitness_center");
    expect(element.querySelector(".photo")).toBeNull();
    expect(element.textContent).toContain("Parkour Gym");
    expect(element.textContent).toContain("London");

    show({ place: "London" });
    expect(element.textContent).not.toContain("London");

    show({ spotData: withPhoto });
    expect(card().classList).not.toContain("row-layout");
    expect(element.querySelector(".photo")).not.toBeNull();
    expect(element.querySelector(".tile")).toBeNull();

    show({ layout: "row" });
    expect(card().classList).toContain("row-layout");
    expect(element.querySelector(".tile")).not.toBeNull();
    expect(element.querySelector(".tile--icon")).toBeNull();
    expect(element.querySelector(".photo")).toBeNull();
  });

  it("names a restriction instead of the type", () => {
    const spot = { id: "roof" as SpotId, name: "Roof", locality: "London", imageSrc: "", isIconic: false, type: "parkour gym" };
    const element = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput("spotData", { ...spot, access: "off-limits" });
    fixture.detectChanges();
    expect(element.querySelector(".access-off-limits .access-label")!.textContent).toBe("Off-Limits");
    expect(element.textContent).not.toContain("Parkour Gym");

    fixture.componentRef.setInput("spotData", { ...spot, access: "public" });
    fixture.detectChanges();
    expect(element.querySelector(".access-label")).toBeNull();
    expect(element.textContent).toContain("Parkour Gym");
  });

  it("becomes a row when its photo cannot be loaded", () => {
    fixture.componentRef.setInput("spotData", { id: "gym" as SpotId, name: "Gym", locality: "London", imageSrc: "https://example.com/gone.jpg", isIconic: false });
    fixture.detectChanges();
    const card = (fixture.nativeElement as HTMLElement).querySelector("mat-card")!;
    expect(card.classList).not.toContain("row-layout");

    fixture.componentInstance.onImageError("https://example.com/gone.jpg");
    fixture.detectChanges();
    expect(card.classList).toContain("row-layout");
  });

  it("shows the iconic icon for legacy is_iconic preview data", () => {
    const spot = {
      id: "main" as SpotId,
      name: "Main Spot",
      locality: "Zurich, CH",
      imageSrc: "",
      is_iconic: true,
    } satisfies LegacyIconicSpotPreviewData;

    fixture.componentRef.setInput("spotData", spot);
    fixture.detectChanges();

    const icons = fixture.debugElement.queryAll(By.css("mat-icon"));

    expect(
      icons.some((icon) => icon.nativeElement.textContent.trim() === "stars"),
    ).toBe(true);
  });

  it("shows city and country flag without the country code", () => {
    const spot = {
      id: "main" as SpotId,
      name: "Main Spot",
      locality: "Kreis 5, Zurich, CH",
      countryCode: "CH",
      countryName: "Switzerland",
      imageSrc: "",
      isIconic: false,
    } satisfies SpotPreviewData;

    fixture.componentRef.setInput("spotData", spot);
    fixture.detectChanges();

    expect(fixture.componentInstance.displayLocality()).toBe("Zurich");
    expect(fixture.componentInstance.countryFlagEmoji()).toBe("🇨🇭");
    expect(fixture.componentInstance.countryTooltip()).toBe("Switzerland");
  });

  it("uses a standalone locality country code as a flag", () => {
    const spot = {
      id: "main" as SpotId,
      name: "OMFG FlowPark",
      locality: "NO",
      imageSrc: "",
      isIconic: false,
    } satisfies SpotPreviewData;

    fixture.componentRef.setInput("spotData", spot);
    fixture.detectChanges();

    expect(fixture.componentInstance.displayLocality()).toBe("");
    expect(fixture.componentInstance.displayLocation()).toBe("Norway");
    expect(fixture.componentInstance.countryFlagEmoji()).toBe("🇳🇴");
    expect(
      fixture.debugElement.query(By.css(".flag-emoji")).nativeElement
        .textContent,
    ).toContain("🇳🇴");
  });

  it("shows only the localized reported badge for a Typesense preview", async () => {
    const spot = {
      id: "reported" as SpotId,
      name: "Reported Spot",
      locality: "Zurich",
      imageSrc: "",
      isIconic: false,
      isReported: true,
    } satisfies SpotPreviewData;

    fixture.componentRef.setInput("spotData", spot);
    await fixture.whenStable();

    const badge = fixture.debugElement.query(By.css(".reported-chip"));
    expect(badge.nativeElement.textContent).toContain("Reported");
  });
});

describe("SpotPreviewCardComponent in German", () => {
  it("shows the town and country in the app language from server-copied names", async () => {
    await TestBed.configureTestingModule({
      imports: [SpotPreviewCardComponent],
      providers: [
        provideRouter([]),
        provideNoopAnimations(),
        { provide: LOCALE_ID, useValue: "de" },
        { provide: MapsApiService, useValue: mapsApiService },
        { provide: StorageService, useValue: {} },
        { provide: SpotActivityService, useValue: { displayMin: () => null } },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(SpotPreviewCardComponent);
    fixture.componentRef.setInput("spotData", {
      id: "liege" as SpotId,
      name: "Steps",
      locality: "Liège, BE",
      localityNames: { de: "Lüttich", fr: "Liège" },
      countryCode: "BE",
      countryName: "Belgium",
      imageSrc: "",
      isIconic: false,
    } satisfies SpotPreviewData);
    fixture.detectChanges();

    expect(fixture.componentInstance.displayLocality()).toBe("Lüttich");
    expect(fixture.componentInstance.countryTooltip()).toBe("Belgien");
  });
});
