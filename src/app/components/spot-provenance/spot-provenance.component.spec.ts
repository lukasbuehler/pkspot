import {PLATFORM_ID, signal} from "@angular/core";
import {TestBed} from "@angular/core/testing";
import type {PublicImportProvenance} from "../../../db/schemas/PublicImportProvenance";
import {LocalSpot, Spot} from "../../../db/models/Spot";
import {SpotId} from "../../../db/schemas/SpotSchema";
import {AnalyticsService} from "../../services/analytics.service";
import {ImportsService} from "../../services/firebase/firestore/imports.service";
import {SpotProvenanceComponent} from "./spot-provenance.component";

const spot = (
  projection: PublicImportProvenance | null | undefined,
): LocalSpot => ({
  source: signal("import-1"),
  publicImportProvenance: signal(projection),
} as unknown as LocalSpot);

const render = async (
  platformId: "browser" | "server",
  projection: PublicImportProvenance | null | undefined,
  spotOverride?: Spot | LocalSpot,
) => {
  const imports = {
    getPublicProvenanceById: vi.fn().mockResolvedValue({
      source_name: "Fallback source",
      attribution_text: "Fallback attribution",
    }),
  };
  TestBed.configureTestingModule({
    providers: [
      {provide: PLATFORM_ID, useValue: platformId},
      {provide: ImportsService, useValue: imports},
      {provide: AnalyticsService, useValue: {trackEvent: vi.fn()}},
    ],
  });
  const fixture = TestBed.createComponent(SpotProvenanceComponent);
  fixture.componentRef.setInput("spot", spotOverride ?? spot(projection));
  await fixture.whenStable();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await fixture.whenStable();
  return {fixture, imports};
};

describe("SpotProvenanceComponent", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("never calls the compatibility Function during SSR", async () => {
    const {fixture, imports} = await render("server", undefined);
    expect(imports.getPublicProvenanceById).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).not.toContain("import-1");
  });

  it("does not render projected attribution during SSR", async () => {
    const {fixture, imports} = await render("server", {
      source_name: "Projected source",
      attribution_text: "Projected attribution",
    });
    expect(imports.getPublicProvenanceById).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).not.toContain("Projected source");
    expect(fixture.nativeElement.textContent).not.toContain(
      "Projected attribution",
    );
  });

  it("renders a projected value without a Function call", async () => {
    const {fixture, imports} = await render("browser", {
      source_name: "Projected source",
      attribution_text: "Projected attribution",
    });
    expect(imports.getPublicProvenanceById).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("Projected source");
    expect(fixture.nativeElement.textContent).toContain("Projected attribution");
  });

  it("treats explicit null as evaluated and does not fall back", async () => {
    const {fixture, imports} = await render("browser", null);
    expect(imports.getPublicProvenanceById).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("import-1");
  });

  it("falls back once for an unmigrated Spot in the browser", async () => {
    const {fixture, imports} = await render("browser", undefined);
    expect(imports.getPublicProvenanceById).toHaveBeenCalledOnce();
    expect(imports.getPublicProvenanceById).toHaveBeenCalledWith("import-1");
    expect(fixture.nativeElement.textContent).toContain("Fallback source");
  });

  it("does not claim CC BY-NC-SA for an imported Spot", async () => {
    for (const platform of ["server", "browser"] as const) {
      const {fixture} = await render(platform, {source_name: "Source map"});
      const text = fixture.nativeElement.textContent;
      expect(text).not.toContain("CC BY-NC-SA");
      expect(text).toContain("open data license does not cover it");
      TestBed.resetTestingModule();
    }
  });

  it("keeps CC BY-NC-SA for Spots created on PK Spot", async () => {
    for (const source of ["pkspot", ""]) {
      const {fixture, imports} = await render("browser", undefined, {
        source: signal(source),
        publicImportProvenance: signal(undefined),
      } as unknown as LocalSpot);
      expect(imports.getPublicProvenanceById).not.toHaveBeenCalled();
      expect(fixture.nativeElement.textContent).toContain("CC BY-NC-SA 4.0");
      TestBed.resetTestingModule();
    }
  });

  it("updates projected attribution when an existing Spot refreshes", async () => {
    const existingSpot = new Spot(
      "spot-1" as SpotId,
      {
        name: {en: "Imported Spot"},
        location_raw: {lat: 47, lng: 8},
        address: null,
        source: "import-1",
        public_import_provenance: {
          source_name: "Original source",
        },
      },
      "en",
    );
    const {fixture} = await render("browser", undefined, existingSpot);

    existingSpot.applyFromSchema({
      name: {en: "Imported Spot"},
      location_raw: {lat: 47, lng: 8},
      address: null,
      source: "import-1",
      public_import_provenance: {
        source_name: "Updated source",
        attribution_text: "Updated attribution",
      },
    });
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent).toContain("Updated source");
    expect(fixture.nativeElement.textContent).toContain("Updated attribution");
    expect(fixture.nativeElement.textContent).not.toContain("Original source");
  });

  it("shows the import source's post with the credit and other posts below", async () => {
    const importedSpot = new Spot(
      "spot-2" as SpotId,
      {
        name: {en: "Imported Spot"},
        location_raw: {lat: -33.8, lng: 151.2},
        address: null,
        source: "import-1",
        public_import_provenance: {source_name: "Example Spot Map"},
        source_posts: [
          {platform: "instagram", url: "https://www.instagram.com/reel/REEL123/", role: "import_source", import_id: "import-1"},
          {platform: "instagram", url: "https://www.instagram.com/p/OTHER456/", role: "related", account: "someone_else"},
        ],
      },
      "en",
    );
    const {fixture} = await render("browser", undefined, importedSpot);
    const links = Array.from(
      fixture.nativeElement.querySelectorAll("a") as NodeListOf<HTMLAnchorElement>,
    ).map((link) => [link.textContent?.trim(), link.href]);

    expect(links).toContainEqual([
      expect.stringContaining("View reel on Instagram"),
      "https://www.instagram.com/reel/REEL123/",
    ]);
    expect(links).toContainEqual(["@someone_else", "https://www.instagram.com/p/OTHER456/"]);
    expect(fixture.nativeElement.textContent).toContain("On Instagram");
  });

  it("numbers several posts by the import source", async () => {
    const importedSpot = new Spot(
      "spot-3" as SpotId,
      {
        name: {en: "Imported Spot"},
        location_raw: {lat: -33.8, lng: 151.2},
        address: null,
        source: "import-1",
        public_import_provenance: {source_name: "Example Spot Map"},
        source_posts: [
          {platform: "instagram", url: "https://www.instagram.com/p/FIRST1/", role: "import_source"},
          {platform: "instagram", url: "https://www.instagram.com/p/SECOND2/", role: "import_source"},
        ],
      },
      "en",
    );
    const {fixture} = await render("browser", undefined, importedSpot);
    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Instagram post 1");
    expect(text).toContain("Instagram post 2");
    expect(text).not.toContain("On Instagram");
  });
});
