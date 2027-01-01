import {
  CUSTOM_ELEMENTS_SCHEMA,
  LOCALE_ID,
  PLATFORM_ID,
  signal,
} from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { By } from "@angular/platform-browser";
import { provideNoopAnimations } from "@angular/platform-browser/animations";
import { provideRouter } from "@angular/router";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatSlideToggle } from "@angular/material/slide-toggle";
import { of, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ExternalImage } from "../../../db/models/Media";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import type { SpotId, SpotSchema } from "../../../db/schemas/SpotSchema";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AnalyticsService } from "../../services/analytics.service";
import { ConsentService } from "../../services/consent.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { MediaUploadStatusService } from "../../services/firebase/firestore/media-upload-status.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { PostsService } from "../../services/firebase/firestore/posts.service";
import { SlugsService } from "../../services/firebase/firestore/slugs.service";
import { SpotChallengesService } from "../../services/firebase/firestore/spot-challenges.service";
import { SpotEditsService } from "../../services/firebase/firestore/spot-edits.service";
import { SpotReportsService } from "../../services/firebase/firestore/spot-reports.service";
import { SpotReviewsService } from "../../services/firebase/firestore/spot-reviews.service";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { StorageService } from "../../services/firebase/storage.service";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { MapsApiService } from "../../services/maps-api.service";
import { MetaTagService } from "../../services/meta-tag.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import { ShareCardService } from "../../services/share-card.service";
import { StructuredDataService } from "../../services/structured-data.service";
import { VisitorInteractionService } from "../../services/visitor-interaction.service";
import { WeatherService } from "../../weather/weather.service";
import { SpotAccessPickerComponent } from "../spot-access-picker/spot-access-picker.component";
import { SpotTypePickerComponent } from "../spot-type-picker/spot-type-picker.component";
import { LocaleMapEditFieldComponent } from "../locale-map-edit-field/locale-map-edit-field.component";
import { CommunityLinksComponent } from "../community-links/community-links.component";
import { EventCardComponent } from "../event-card/event-card.component";
import { ImgCarouselComponent } from "../img-carousel/img-carousel.component";
import { SpotActivitySummaryComponent } from "../spot-activity-summary/spot-activity-summary.component";
import { SpotPersonalStatsComponent } from "../spot-personal-stats/spot-personal-stats.component";
import { SpotProvenanceComponent } from "../spot-provenance/spot-provenance.component";
import { SpotRatingComponent } from "../spot-rating/spot-rating.component";
import { WeatherIconButtonComponent } from "../weather-icon-button/weather-icon-button.component";
import { SpotDetailsComponent } from "./spot-details.component";

/**
 * Pins what the Spot editor does from the outside, through the host that the
 * map embeds (`app-spot-details` in edit mode): which controls exist, what
 * each one writes into the Spot, and which outputs fire on save, discard and
 * "add bounds". The 1.2.2 editor extraction must keep every case passing
 * without editing the assertions, so the tests only use the DOM, child
 * components and the host's public inputs and outputs.
 */

const START = { lat: 47.3769, lng: 8.5417 };

function spotData(overrides: Partial<SpotSchema> = {}): SpotSchema {
  return {
    name: { en: { text: "Pinned Spot", provider: "user" } },
    description: { en: { text: "A wall and some rails.", provider: "user" } },
    location_raw: START,
    type: SpotTypes.Park,
    access: SpotAccess.Public,
    amenities: { outdoor: true, indoor: false },
    media: [],
    ...overrides,
  } as SpotSchema;
}

function existingSpot(overrides: Partial<SpotSchema> = {}): Spot {
  return new Spot("spot-1" as SpotId, spotData(overrides), "en");
}

interface Harness {
  fixture: ComponentFixture<SpotDetailsComponent>;
  host: HTMLElement;
  saved: Array<Spot | LocalSpot>;
  discarded: number;
  addBounds: number;
  dismissed: number;
  editing: boolean[];
}

const organizations = {
  getOrganizations: vi.fn(async () => [
    { id: "org-a", name: "Org A" },
    { id: "org-b", name: "Org B" },
  ]),
  setSpotManagement: vi.fn(async () => undefined),
  setSpotStewardship: vi.fn(async (_spotId: string, _organizationId: string, _enabled: boolean) => undefined),
};
const analytics = { trackEvent: vi.fn(), reportError: vi.fn() };
const snackbar = { open: vi.fn() };
const dialog = { open: vi.fn(), closeAll: vi.fn() };
let isAdmin = false;
let liveSpot$ = new Subject<Spot>();
let hasConsent = false;
/** Extra or replaced members of the Maps API stub, per test. */
let mapsApi: Record<string, unknown> = {};
/** Whether the visitor has used the page; see VisitorInteractionService. */
const interacted = signal(false);

async function render(
  spot: Spot | LocalSpot,
  inputs: Record<string, unknown> = {},
): Promise<Harness> {
  TestBed.configureTestingModule({
    imports: [SpotDetailsComponent],
    providers: [
      provideNoopAnimations(),
      provideRouter([]),
      { provide: LOCALE_ID, useValue: "en" },
      { provide: PLATFORM_ID, useValue: "browser" },
      {
        provide: AuthenticationService,
        useValue: {
          get isSignedIn() {
            return true;
          },
          get user() {
            return { uid: "user-1", data: { isAdmin } };
          },
          authState$: of(null),
        },
      },
      { provide: MatDialog, useValue: dialog },
      { provide: MatSnackBar, useValue: snackbar },
      { provide: AnalyticsService, useValue: analytics },
      { provide: OrganizationsService, useValue: organizations },
      {
        provide: AgeAssuranceService,
        useValue: {
          canParticipatePublicly: () => true,
          getRestrictionMessage: () => "",
        },
      },
      { provide: ConsentService, useValue: { hasConsent: () => hasConsent } },
      {
        provide: MapsApiService,
        useValue: {
          isApiLoaded: () => false,
          loadGoogleMapsApi: vi.fn(),
          getNearbyPlacesByDistance: vi.fn(async () => []),
          autocompletePlaceSearch: vi.fn(async () => []),
          ...mapsApi,
        },
      },
      {
        provide: VisitorInteractionService,
        useValue: { hasInteracted: interacted.asReadonly() },
      },
      {
        provide: MediaUploadStatusService,
        useValue: {
          watchTarget: vi.fn(),
          processingMediaForTarget: () => [],
          failedLocalUploadsForTarget: () => [],
        },
      },
      {
        provide: SlugsService,
        useValue: {
          getAllSlugsForASpot: vi.fn(async () => []),
          addSpotSlug: vi.fn(),
        },
      },
      {
        provide: UsersService,
        useValue: { getPrivateData: () => of(null) },
      },
      {
        provide: StructuredDataService,
        useValue: {
          addStructuredData: vi.fn(),
          removeStructuredData: vi.fn(),
          generateSpotPlaceData: vi.fn(() => ({})),
        },
      },
      { provide: MetaTagService, useValue: { setSpotMetaTags: vi.fn() } },
      {
        provide: SpotReportsService,
        useValue: {
          getSpotReportsBySpotId: vi.fn(async () => []),
          getOwnSpotReport: vi.fn(async () => null),
        },
      },
      {
        provide: WeatherService,
        useValue: { getCurrentAndNearFutureForTileAt: vi.fn(async () => null) },
      },
      {
        provide: FeatureTelemetryService,
        useValue: { failure: vi.fn(), success: vi.fn() },
      },
      {
        provide: SpotsService,
        useValue: { getSpotById$: () => liveSpot$.asObservable() },
      },
      { provide: SpotEditsService, useValue: {} },
      { provide: SpotReviewsService, useValue: {} },
      { provide: SpotChallengesService, useValue: {} },
      { provide: PostsService, useValue: {} },
      { provide: StorageService, useValue: {} },
      { provide: NotificationOptInService, useValue: {} },
      { provide: ShareCardService, useValue: { preparing: () => false } },
    ],
  });

  // The read-only view renders after a discard and before "Edit Spot". Its
  // data-loading children are out of scope here, so they render as inert tags.
  TestBed.overrideComponent(SpotDetailsComponent, {
    remove: {
      imports: [
        CommunityLinksComponent,
        EventCardComponent,
        ImgCarouselComponent,
        SpotActivitySummaryComponent,
        SpotPersonalStatsComponent,
        SpotProvenanceComponent,
        SpotRatingComponent,
        WeatherIconButtonComponent,
      ],
    },
    add: { schemas: [CUSTOM_ELEMENTS_SCHEMA] },
  });

  const fixture = TestBed.createComponent(SpotDetailsComponent);
  const harness: Harness = {
    fixture,
    host: fixture.nativeElement as HTMLElement,
    saved: [],
    discarded: 0,
    addBounds: 0,
    dismissed: 0,
    editing: [],
  };
  const component = fixture.componentInstance;
  component.saveClick.subscribe((value) => harness.saved.push(value));
  component.discardClick.subscribe(() => harness.discarded++);
  component.addBoundsClick.subscribe(() => harness.addBounds++);
  component.dismiss.subscribe(() => harness.dismissed++);
  component.isEditing.subscribe((value) => harness.editing.push(value));

  fixture.componentRef.setInput("spot", spot);
  fixture.componentRef.setInput("editable", true);
  fixture.componentRef.setInput("isEditing", true);
  fixture.componentRef.setInput("liveUpdates", false);
  for (const [name, value] of Object.entries(inputs)) {
    fixture.componentRef.setInput(name, value);
  }
  await fixture.whenStable();
  await editorLoaded(harness);
  return harness;
}

/**
 * The editor sits in a `@defer` block, so it loads with the first edit
 * instead of with every Spot page. Wait until it has loaded and rendered.
 */
async function editorLoaded(harness: Harness): Promise<void> {
  if (!harness.fixture.componentInstance.isEditing()) return;
  await vi.waitFor(() => {
    harness.fixture.detectChanges();
    expect(harness.host.querySelector("app-spot-editor")).not.toBeNull();
  });
  await harness.fixture.whenStable();
}

function buttons(harness: Harness, label: string): HTMLButtonElement[] {
  return Array.from(
    harness.host.querySelectorAll<HTMLButtonElement>("button"),
  ).filter((button) => button.textContent?.trim().includes(label));
}

async function click(harness: Harness, label: string): Promise<void> {
  const [button] = buttons(harness, label);
  expect(button, `button "${label}"`).toBeTruthy();
  button.click();
  await harness.fixture.whenStable();
  await editorLoaded(harness);
}

/** Lets pending promises (organization saves) settle, then re-renders. */
async function settle(harness: Harness): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
  await harness.fixture.whenStable();
}

describe("Spot editor behaviour (through app-spot-details)", () => {
  beforeEach(() => {
    isAdmin = false;
    hasConsent = false;
    mapsApi = {};
    interacted.set(false);
    liveSpot$ = new Subject<Spot>();
    vi.clearAllMocks();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it("shows the edit sections and save actions for an existing Spot", async () => {
    const harness = await render(existingSpot());
    const text = harness.host.textContent ?? "";

    expect(text).toContain("Spot Name");
    expect(text).toContain("Media");
    expect(text).toContain("Description");
    expect(text).toContain("Access and Type");
    expect(text).toContain("Features and amenities");
    expect(text).toContain("Spot URL");
    expect(text).toContain("Google Places");
    expect(text).toContain("Add bounds");
    expect(buttons(harness, "Save changes").length).toBe(2);
    expect(buttons(harness, "Discard changes").length).toBe(2);
    expect(text).not.toContain("Organization settings");
    expect(text).not.toContain("Iconic Spot");
  });

  it("writes name and description edits into the Spot", async () => {
    const spot = existingSpot();
    const harness = await render(spot);
    const [nameField, descriptionField] = harness.fixture.debugElement
      .queryAll(By.directive(LocaleMapEditFieldComponent))
      .map((debug) => debug.componentInstance as LocaleMapEditFieldComponent);

    nameField.localeMap.set({ en: { text: "Renamed Spot", provider: "user" } });
    descriptionField.localeMap.set({
      en: { text: "Now with a bar.", provider: "user" },
    });
    await harness.fixture.whenStable();

    expect(spot.names()["en"]?.text).toBe("Renamed Spot");
    expect(spot.descriptions()?.["en"]?.text).toBe("Now with a bar.");
  });

  it("writes type and access picks into the Spot", async () => {
    const spot = existingSpot();
    const harness = await render(spot);
    const access = harness.fixture.debugElement.query(
      By.directive(SpotAccessPickerComponent),
    ).componentInstance as SpotAccessPickerComponent;
    const type = harness.fixture.debugElement.query(
      By.directive(SpotTypePickerComponent),
    ).componentInstance as SpotTypePickerComponent;

    expect(access.value()).toBe(SpotAccess.Public);
    expect(type.value()).toBe(SpotTypes.Park);

    access.value.set(SpotAccess.Residential);
    type.value.set(SpotTypes.Playground);
    await harness.fixture.whenStable();

    expect(spot.access()).toBe(SpotAccess.Residential);
    expect(spot.type()).toBe(SpotTypes.Playground);
  });

  it("answers the next amenity question into the Spot", async () => {
    const spot = existingSpot({ amenities: {} });
    const harness = await render(spot);

    expect(harness.host.textContent).toContain(
      "Is this an indoor or outdoor spot?",
    );
    await click(harness, "Indoor");

    expect(spot.amenities()).toMatchObject({ indoor: true, outdoor: false });
  });

  it("toggles Street View hiding on the Spot", async () => {
    const spot = existingSpot();
    const harness = await render(spot);
    const toggle = harness.fixture.debugElement
      .queryAll(By.directive(MatSlideToggle))
      .find((debug) =>
        (debug.nativeElement as HTMLElement).textContent?.includes(
          "Hide Streetview",
        ),
      );
    expect(toggle).toBeTruthy();

    const before = spot.hideStreetview;
    (toggle!.nativeElement as HTMLElement)
      .querySelector<HTMLButtonElement>("button")!
      .click();
    await harness.fixture.whenStable();

    expect(spot.hideStreetview).toBe(!before);
  });

  it("emits the same Spot instance when saving", async () => {
    const spot = existingSpot();
    const harness = await render(spot);

    await click(harness, "Save changes");
    await settle(harness);

    expect(harness.saved).toEqual([spot]);
    expect(harness.saved[0]).toBe(spot);
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      "spot_edit_save_clicked",
      expect.objectContaining({ spot_id: "spot-1", is_new_spot: false }),
    );
  });

  it("disables saving while the parent is saving", async () => {
    const harness = await render(existingSpot(), { isSaving: true });

    const [save] = buttons(harness, "Saving…");
    expect(save).toBeTruthy();
    expect(save.disabled).toBe(true);
    save.click();
    await settle(harness);
    expect(harness.saved).toEqual([]);
  });

  it("discards by emitting discardClick and leaving edit mode", async () => {
    const harness = await render(existingSpot());

    await click(harness, "Discard changes");

    expect(harness.discarded).toBe(1);
    expect(harness.editing.at(-1)).toBe(false);
    expect(harness.dismissed).toBe(0);
  });

  it("asks the map to add bounds", async () => {
    const harness = await render(existingSpot());

    await click(harness, "Add bounds");

    expect(harness.addBounds).toBe(1);
  });

  it("does not offer Add bounds when the Spot already has an outline", async () => {
    const harness = await render(
      existingSpot({
        bounds_raw: [
          { lat: 47.3768, lng: 8.5416 },
          { lat: 47.3768, lng: 8.5419 },
          { lat: 47.3771, lng: 8.5419 },
        ],
      } as Partial<SpotSchema>),
    );

    expect(buttons(harness, "Add bounds")).toEqual([]);
  });

  describe("live Spot updates", () => {
    beforeEach(() => {
      hasConsent = true;
    });

    it("keeps editing the Spot the map handed over when a snapshot arrives", async () => {
      // A server write (presence, activity counters, someone else's edit)
      // must not swap the draft for a fresh copy: the map moved the pin on
      // the original instance and saves whichever instance this emits.
      const spot = existingSpot();
      const harness = await render(spot, { liveUpdates: true });
      spot.location.set({ lat: 47.37755, lng: 8.54301 });
      spot.type.set(SpotTypes.Playground);

      liveSpot$.next(existingSpot({ recent_activity_min_30d: 3 } as Partial<SpotSchema>));
      await harness.fixture.whenStable();
      await click(harness, "Save changes");
      await settle(harness);

      expect(harness.saved).toHaveLength(1);
      expect(harness.saved[0]).toBe(spot);
      expect(harness.saved[0].location()).toEqual({ lat: 47.37755, lng: 8.54301 });
      expect(harness.saved[0].type()).toBe(SpotTypes.Playground);
    });

    it("adds a photo published mid-edit to the draft without restoring removed ones", async () => {
      // Saving a changed media list overwrites it on the server, which
      // deletes the files of media missing from the list.
      const photo = (name: string) => ({
        type: "image",
        isInStorage: true,
        src: `https://firebasestorage.googleapis.com/v0/b/demo/o/spot_pictures%2F${name}.jpg?alt=media`,
      });
      const spot = existingSpot({ media: [photo("a"), photo("b")] } as Partial<SpotSchema>);
      const harness = await render(spot, { liveUpdates: true });
      spot.userMedia.update((media) => media.slice(1));

      liveSpot$.next(
        existingSpot({ media: [photo("a"), photo("b"), photo("new")] } as Partial<SpotSchema>),
      );
      await harness.fixture.whenStable();
      await click(harness, "Save changes");
      await settle(harness);

      expect(harness.saved[0]).toBe(spot);
      const names = harness.saved[0]
        .userMedia()
        .map((media) => media.baseSrc.match(/spot_pictures%2F(\w+)/)?.[1]);
      expect(names).toEqual(["b", "new"]);
    });

    it("follows a Google Place linked or unlinked mid-edit", async () => {
      const linked = { external_references: { google_maps_place_id: "place-1" } } as Partial<SpotSchema>;
      const spot = existingSpot(linked);
      const harness = await render(spot, { liveUpdates: true });
      spot.type.set(SpotTypes.Playground);

      liveSpot$.next(existingSpot());
      await harness.fixture.whenStable();
      expect(spot.googlePlaceId()).toBeUndefined();
      expect(spot.type()).toBe(SpotTypes.Playground);

      liveSpot$.next(existingSpot({ external_references: { google_maps_place_id: "place-2" } } as Partial<SpotSchema>));
      await harness.fixture.whenStable();
      expect(spot.googlePlaceId()).toBe("place-2");
    });

    it("shows the latest snapshot once editing ends", async () => {
      const harness = await render(existingSpot(), { liveUpdates: true });

      liveSpot$.next(
        existingSpot({ name: { en: { text: "Renamed elsewhere", provider: "user" } } }),
      );
      await harness.fixture.whenStable();
      await click(harness, "Discard changes");
      await settle(harness);

      expect(harness.fixture.componentInstance.spot()?.name()).toBe(
        "Renamed elsewhere",
      );
    });

    it("still applies snapshots while not editing", async () => {
      const harness = await render(existingSpot(), {
        liveUpdates: true,
        isEditing: false,
      });
      const incoming = existingSpot();

      liveSpot$.next(incoming);
      await harness.fixture.whenStable();

      expect(harness.fixture.componentInstance.spot()).toBe(incoming);
    });
  });

  describe("new Spots", () => {
    function newSpot(): LocalSpot {
      return new LocalSpot(
        spotData({
          name: { en: { text: "Unnamed Spot", provider: "user" } },
          description: undefined,
          type: SpotTypes.Other,
          access: SpotAccess.Other,
          amenities: {},
        }),
        "en",
      );
    }

    it("hides sections that need a saved Spot", async () => {
      const harness = await render(newSpot());
      const text = harness.host.textContent ?? "";

      expect(text).toContain("Save the spot first to add images.");
      expect(buttons(harness, "Add bounds")).toEqual([]);
      expect(buttons(harness, "Add Media")).toEqual([]);
    });

    it("only allows saving once the Spot has some content", async () => {
      const spot = newSpot();
      const harness = await render(spot);
      const [save] = buttons(harness, "Save changes");
      expect(save.disabled).toBe(true);

      spot.type.set(SpotTypes.Park);
      await harness.fixture.whenStable();
      expect(buttons(harness, "Save changes")[0].disabled).toBe(false);

      await click(harness, "Save changes");
      await settle(harness);
      expect(harness.saved).toEqual([spot]);
    });

    it("discarding also dismisses the map panel", async () => {
      const harness = await render(newSpot(), { dismissable: true });

      await click(harness, "Discard changes");

      expect(harness.discarded).toBe(1);
      expect(harness.dismissed).toBe(1);
    });
  });

  describe("admins", () => {
    beforeEach(() => {
      isAdmin = true;
    });

    async function openAsAdmin(spot: Spot): Promise<Harness> {
      const harness = await render(spot, { isEditing: false });
      await click(harness, "Edit Spot");
      await settle(harness);
      return harness;
    }

    function select(harness: Harness, label: string): HTMLSelectElement {
      const field = Array.from(
        harness.host.querySelectorAll("mat-form-field"),
      ).find((element) => element.textContent?.includes(label));
      const element = field?.querySelector("select");
      expect(element, `select "${label}"`).toBeTruthy();
      return element!;
    }

    async function choose(
      harness: Harness,
      label: string,
      value: string,
    ): Promise<void> {
      const element = select(harness, label);
      element.value = value;
      element.dispatchEvent(new Event("change"));
      await harness.fixture.whenStable();
    }

    it("shows the admin-only controls", async () => {
      const harness = await openAsAdmin(existingSpot());
      const text = harness.host.textContent ?? "";

      expect(organizations.getOrganizations).toHaveBeenCalledTimes(1);
      expect(text).toContain("Organization settings");
      expect(text).toContain("Iconic Spot");
      expect(select(harness, "Managed by").options.length).toBe(3);
    });

    it("loads organizations when the map opens the editor directly", async () => {
      const harness = await render(existingSpot());
      await settle(harness);

      expect(organizations.getOrganizations).toHaveBeenCalledTimes(1);
      expect(select(harness, "Managed by").options.length).toBe(3);
    });

    it("hands the Spot to the map after a management change", async () => {
      const spot = existingSpot();
      const harness = await openAsAdmin(spot);
      await choose(harness, "Managed by", "org-a");

      await click(harness, "Save changes");
      await settle(harness);

      expect(organizations.setSpotManagement).toHaveBeenCalledWith(
        "spot-1",
        "org-a",
      );
      expect(harness.saved).toEqual([spot]);
    });

    it("saves the other changes together with a new verifying organization", async () => {
      const spot = existingSpot();
      const harness = await openAsAdmin(spot);
      spot.type.set(SpotTypes.Playground);
      await choose(harness, "Add verifying organization", "org-b");

      await click(harness, "Save changes");
      await settle(harness);

      expect(organizations.setSpotStewardship).toHaveBeenCalledWith(
        "spot-1",
        "org-b",
        true,
      );
      expect(harness.saved).toEqual([spot]);
      expect(harness.saved[0].type()).toBe(SpotTypes.Playground);
    });

    it("adds and removes several verifying organizations in one save", async () => {
      const spot = existingSpot({
        stewardship: {
          organization_ids: ["org-c"],
          organizations: { "org-c": { organization_id: "org-c", organization: { id: "org-c", name: "Org C" } } },
        },
      } as unknown as Partial<SpotSchema>);
      const harness = await openAsAdmin(spot);
      const options = () => Array.from(select(harness, "Add verifying organization").options, (option) => option.value);

      await choose(harness, "Add verifying organization", "org-a");
      await choose(harness, "Add verifying organization", "org-b");
      expect(buttons(harness, "Org ").map((button) => button.querySelector("span:not([class])")?.textContent))
        .toEqual(["Org C", "Org A", "Org B"]);
      expect(options()).toEqual([""]);
      expect(select(harness, "Add verifying organization").value).toBe("");

      await click(harness, "Org C");
      await click(harness, "Org B");
      expect(options()).toEqual(["", "org-b"]);
      expect(organizations.setSpotStewardship).not.toHaveBeenCalled();
      await choose(harness, "Add verifying organization", "org-b");

      await click(harness, "Save changes");
      await settle(harness);
      expect(organizations.setSpotStewardship.mock.calls).toEqual([
        ["spot-1", "org-a", true],
        ["spot-1", "org-b", true],
        ["spot-1", "org-c", false],
      ]);
      expect(harness.saved).toEqual([spot]);
    });

    it("shows a new verifying organization once the save ends, with the saved draft", async () => {
      hasConsent = true;
      const spot = existingSpot();
      const harness = await render(spot, { liveUpdates: true });
      await settle(harness);
      spot.type.set(SpotTypes.Playground);
      await choose(harness, "Add verifying organization", "org-b");
      const stewardship = {
        organization_ids: ["org-b"],
        organizations: { "org-b": { status: "active", organization_id: "org-b", organization: { id: "org-b", name: "Org B" } } },
      } as unknown as SpotSchema["stewardship"];
      organizations.setSpotStewardship.mockImplementationOnce(async () => {
        // The server's copy with the organization arrives before the other changes.
        liveSpot$.next(existingSpot({ stewardship }));
        return undefined;
      });

      await click(harness, "Save changes");
      await settle(harness);
      expect(harness.saved[0]).toBe(spot);
      harness.fixture.componentRef.setInput("isEditing", false);
      await settle(harness);

      const shown = harness.fixture.componentInstance.spot() as Spot;
      expect(shown.stewardship?.organization_ids).toEqual(["org-b"]);
      expect(shown.type()).toBe(SpotTypes.Playground);
    });

    it("keeps editing and does not save the Spot when the organization save fails", async () => {
      organizations.setSpotManagement.mockRejectedValueOnce(new Error("nope"));
      const harness = await openAsAdmin(existingSpot());
      await choose(harness, "Managed by", "org-a");

      await click(harness, "Save changes");
      await settle(harness);

      expect(harness.saved).toEqual([]);
      expect(harness.editing.at(-1)).toBe(true);
    });

    it("saves the Spot normally when organizations are unchanged", async () => {
      const spot = existingSpot();
      const harness = await openAsAdmin(spot);

      await click(harness, "Save changes");
      await settle(harness);

      expect(organizations.setSpotManagement).not.toHaveBeenCalled();
      expect(harness.saved).toEqual([spot]);
    });

    it("toggles the iconic flag on the Spot", async () => {
      const spot = existingSpot();
      const harness = await openAsAdmin(spot);
      const toggle = harness.fixture.debugElement
        .queryAll(By.directive(MatSlideToggle))
        .find((debug) =>
          (debug.nativeElement as HTMLElement).textContent?.includes(
            "Iconic Spot",
          ),
        );

      (toggle!.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>("button")!
        .click();
      await harness.fixture.whenStable();

      expect(spot.isIconic).toBe(true);
    });
  });
});

/**
 * The read-only view of a Spot without photos: where a Street View preview
 * exists, a placeholder holds its place until the visitor uses the page.
 */
describe("Street View preview of a Spot without photos", () => {
  const preview = new ExternalImage("https://example.test/preview", "streetview");

  function streetViewApi(panoramaExists: boolean) {
    return {
      isApiLoaded: () => true,
      isStreetViewDetailEnabled: () => true,
      hasStreetViewPanoramaForLocation: vi.fn(async () => panoramaExists),
      loadStreetviewForLocation: vi.fn(async () =>
        panoramaExists ? preview : undefined,
      ),
    };
  }

  beforeEach(() => {
    hasConsent = false;
    interacted.set(false);
    vi.clearAllMocks();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it("holds the gallery's place and loads the preview on the first interaction", async () => {
    const api = streetViewApi(true);
    mapsApi = api;
    const harness = await render(existingSpot(), { isEditing: false });
    await settle(harness);

    expect(harness.host.querySelector(".street-view-placeholder")).not.toBeNull();
    expect(harness.host.querySelector("app-img-carousel")).toBeNull();
    expect(api.loadStreetviewForLocation).not.toHaveBeenCalled();

    interacted.set(true);
    await settle(harness);

    expect(api.loadStreetviewForLocation).toHaveBeenCalled();
    expect(harness.host.querySelector(".street-view-placeholder")).toBeNull();
    expect(harness.host.querySelector("app-img-carousel")).not.toBeNull();
  });

  it("loads the preview when the placeholder's button is clicked", async () => {
    const api = streetViewApi(true);
    mapsApi = api;
    const harness = await render(existingSpot(), { isEditing: false });
    await settle(harness);

    await click(harness, "Street View");
    await settle(harness);

    expect(api.loadStreetviewForLocation).toHaveBeenCalled();
    expect(harness.host.querySelector("app-img-carousel")).not.toBeNull();
  });

  it("shows no placeholder where no panorama exists", async () => {
    mapsApi = streetViewApi(false);
    const harness = await render(existingSpot(), { isEditing: false });
    await settle(harness);

    expect(harness.host.querySelector(".street-view-placeholder")).toBeNull();
    expect(harness.host.querySelector("app-img-carousel")).toBeNull();
  });

  it("removes the placeholder when the preview cannot be loaded after all", async () => {
    const api = streetViewApi(true);
    api.loadStreetviewForLocation.mockResolvedValue(undefined);
    mapsApi = api;
    const harness = await render(existingSpot(), { isEditing: false });
    await settle(harness);
    expect(harness.host.querySelector(".street-view-placeholder")).not.toBeNull();

    await click(harness, "Street View");
    await settle(harness);

    expect(harness.host.querySelector(".street-view-placeholder")).toBeNull();
    expect(harness.host.querySelector("app-img-carousel")).toBeNull();
  });

  it("keeps the placeholder when the lookup for the previous Spot answers late", async () => {
    const answers = new Map<string, (found: boolean) => void>();
    mapsApi = {
      ...streetViewApi(true),
      hasStreetViewPanoramaForLocation: vi.fn(
        (_location: unknown, spotId: string) =>
          new Promise<boolean>((resolve) => answers.set(spotId, resolve)),
      ),
    };
    const harness = await render(existingSpot(), { isEditing: false });
    harness.fixture.componentRef.setInput(
      "spot",
      new Spot("spot-2" as SpotId, spotData(), "en"),
    );
    await settle(harness);

    answers.get("spot-2")?.(true);
    await settle(harness);
    expect(harness.host.querySelector(".street-view-placeholder")).not.toBeNull();

    answers.get("spot-1")?.(true);
    await settle(harness);
    expect(harness.host.querySelector(".street-view-placeholder")).not.toBeNull();
  });

  it("shows no placeholder for a Spot that hides Street View", async () => {
    mapsApi = streetViewApi(true);
    const harness = await render(existingSpot({ hide_streetview: true }), {
      isEditing: false,
    });
    await settle(harness);

    expect(harness.host.querySelector(".street-view-placeholder")).toBeNull();
  });
});

describe("reporting a Spot", () => {
  const photo = {
    type: "image",
    isInStorage: true,
    src: "https://firebasestorage.googleapis.com/v0/b/demo/o/spot_pictures%2Fa.jpg?alt=media",
  };
  const streetView = {
    type: "image",
    isInStorage: false,
    uid: "streetview",
    src: "https://maps.googleapis.com/maps/api/streetview?pano=a",
  };

  it.each([
    ["only Street View", [streetView], false, undefined],
    ["an uploaded photo", [photo], true, 0],
    ["Street View before an uploaded photo", [streetView, photo], true, 1],
    ["no photo", [], false, undefined],
  ])("with %s", async (_name, media, hasPhotos, openedIndex) => {
    const spot = existingSpot({ media } as unknown as Partial<SpotSchema>);
    const { fixture } = await render(spot, { isEditing: false });
    const openImageViewer = vi.fn();
    // The gallery is an inert tag here, and the component has its own dialogs.
    Object.defineProperties(fixture.componentInstance, {
      mediaCarousel: { value: () => ({ openImageViewer }) },
      dialog: { value: dialog },
    });
    dialog.open.mockReturnValueOnce({
      afterClosed: () => of(hasPhotos ? { reportPhoto: true } : undefined),
    });

    fixture.componentInstance.openSpotReportDialog();

    expect(dialog.open.mock.lastCall?.[1].data).toMatchObject({
      hasPhotos,
      spotType: SpotTypes.Park,
    });
    expect(openImageViewer.mock.calls).toEqual(
      openedIndex === undefined ? [] : [[openedIndex]],
    );
  });
});
