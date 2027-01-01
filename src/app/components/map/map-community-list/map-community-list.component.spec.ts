import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { describe, expect, it } from "vitest";
import { CommunitySearchPreview } from "../../../services/search.service";
import { MapCommunityListComponent } from "./map-community-list.component";

const community = (
  overrides: Partial<CommunitySearchPreview>
): CommunitySearchPreview => ({
  id: "community-1",
  communityKey: "country:ch",
  slug: "switzerland",
  displayName: "Switzerland",
  scope: "country",
  countryCode: "CH",
  countryName: "Switzerland",
  totalSpots: 492,
  ...overrides,
});

describe("MapCommunityListComponent", () => {
  let fixture: ComponentFixture<MapCommunityListComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [MapCommunityListComponent],
    });

    fixture = TestBed.createComponent(MapCommunityListComponent);
  });

  it("uses the shared card border for community previews", () => {
    fixture.componentRef.setInput("communities", [community({})]);
    fixture.detectChanges();

    expect(
      fixture.debugElement
        .query(By.css(".community-row"))
        .nativeElement.classList.contains("app-card"),
    ).toBe(true);
  });

  it("says how far away a community is when it knows", () => {
    fixture.componentRef.setInput("communities", [
      { ...community({}), distanceKm: 14 },
      { ...community({ communityKey: "b" }), distanceKm: 0 },
      community({ communityKey: "c" }),
    ]);
    fixture.detectChanges();

    expect(
      fixture.debugElement
        .queryAll(By.css(".community-meta"))
        .map(({ nativeElement }) => nativeElement.textContent.replace(/\s+/gu, " ").trim()),
    ).toEqual(["492 spots · 14 km", "492 spots · 1 km", "492 spots"]);
  });

  it("uses flag avatars and no repeated subtitle for country communities", () => {
    fixture.componentRef.setInput("communities", [
      community({ countryCode: "CH" }),
    ]);

    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.css(".community-flag")).nativeElement
        .textContent,
    ).toContain("🇨🇭");
    expect(fixture.debugElement.query(By.css(".community-subtitle"))).toBeNull();
  });

  it("uses locality icon and parent-place subtitle with its country flag", () => {
    fixture.componentRef.setInput("communities", [
      community({
        communityKey: "locality:ch:ag:zofingen",
        slug: "zofingen",
        displayName: "Zofingen",
        scope: "locality",
        localityName: "Zofingen",
        imageUrl: "assets/community-banner.png",
        regionName: "Aargau",
        totalSpots: 5,
      }),
    ]);

    fixture.detectChanges();

    expect(
      fixture.debugElement.query(By.css(".community-avatar mat-icon"))
        .nativeElement.textContent,
    ).toContain("location_city");
    expect(
      fixture.debugElement.query(By.css(".community-avatar img")),
    ).toBeNull();
    expect(
      fixture.debugElement.query(By.css(".community-subtitle")).nativeElement
        .textContent,
    ).toContain("Aargau, Switzerland");
    expect(
      fixture.debugElement.query(By.css(".community-country-flag"))
        .nativeElement.textContent,
    ).toContain("🇨🇭");
  });
});
