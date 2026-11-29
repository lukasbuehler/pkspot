import { Component, input, output } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { provideRouter } from "@angular/router";
import { BehaviorSubject, of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import { SpotEditLeaveService } from "../../guards/spot-edit-leave.guard";
import { AnalyticsService } from "../../services/analytics.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { MediaUploadStatusService } from "../../services/firebase/firestore/media-upload-status.service";
import { OsmDataService } from "../../services/osm-data.service";
import { SpotReviewsService } from "../../services/firebase/firestore/spot-reviews.service";
import { MediaUpload } from "../media-upload/media-upload.component";
import type { SpotStepperLeaveChoice } from "./spot-stepper-leave-dialog/spot-stepper-leave-dialog.component";
import {
  NO_SPOT_STEPPER_REWARDS,
  SpotStepperRewards,
  spotCreatorBadgeProgress,
} from "./spot-stepper-rewards";
import { SpotStepperRewardsService } from "./spot-stepper-rewards.service";
import { SpotStepperComponent } from "./spot-stepper.component";
import { SpotStepperPhase } from "./spot-stepper.model";

/** Where links from the thank-you sheet land in these tests. */
@Component({ selector: "app-empty-route", template: "" })
class EmptyRoute {}

/** Stands in for the real upload, which talks to Firebase Storage. */
@Component({ selector: "app-media-upload", template: "" })
class MediaUploadStub {
  readonly allowedMimeTypes = input<string[] | null>(null);
  readonly multipleAllowed = input(false);
  readonly storageFolder = input<unknown>(null);
  readonly imageCropPolicy = input<unknown>(null);
  readonly moderationTargetKind = input<unknown>(null);
  readonly moderationTargetId = input<string | null>(null);
  readonly showUploadAction = input(true);
  readonly mediaBatchUploaded = output<unknown[]>();
  readonly isUploading = output<boolean>();
}

const START = { lat: 47.3769, lng: 8.5417 };

function newDraft(): LocalSpot {
  return new LocalSpot(
    { name: { en: { text: "Unnamed Spot", provider: "user" } }, location_raw: START, address: null },
    "en",
  );
}

describe("SpotStepperComponent", () => {
  let fixture: ComponentFixture<SpotStepperComponent>;
  let component: SpotStepperComponent;
  let draft: LocalSpot;
  let confirmDiscard: ReturnType<typeof vi.fn>;
  let trackEvent: ReturnType<typeof vi.fn>;
  let phases: SpotStepperPhase[];
  let rewards: BehaviorSubject<SpotStepperRewards>;
  let updateSpotReview: ReturnType<typeof vi.fn>;
  let trackLocalUpload: ReturnType<typeof vi.fn>;
  let leaveChoice: SpotStepperLeaveChoice;
  let openDialog: ReturnType<typeof vi.fn>;
  let amenitiesNear: Map<string, number>;

  const host = () => fixture.nativeElement as HTMLElement;
  const question = () => host().querySelector(".step:last-child .step__question")?.textContent?.trim();
  const button = (label: RegExp) =>
    [...host().querySelectorAll<HTMLButtonElement>("button")].filter((b) => label.test(b.textContent ?? "")).at(-1);

  beforeEach(async () => {
    confirmDiscard = vi.fn(async () => true);
    trackEvent = vi.fn();
    rewards = new BehaviorSubject(NO_SPOT_STEPPER_REWARDS);
    updateSpotReview = vi.fn(async () => undefined);
    trackLocalUpload = vi.fn();
    leaveChoice = "keep";
    openDialog = vi.fn(() => ({ afterClosed: () => of(leaveChoice) }));
    amenitiesNear = new Map();
    await TestBed.configureTestingModule({
      imports: [SpotStepperComponent],
      providers: [
        provideRouter([{ path: "**", component: EmptyRoute }]),
        { provide: AnalyticsService, useValue: { trackEvent } },
        { provide: SpotEditLeaveService, useValue: { confirmDiscard } },
        { provide: MatDialog, useValue: { open: openDialog } },
        {
          provide: AuthenticationService,
          useValue: { user: { uid: "me", data: { displayName: "Alex" } } },
        },
        { provide: SpotReviewsService, useValue: { updateSpotReview } },
        { provide: MediaUploadStatusService, useValue: { trackLocalUpload } },
        {
          provide: OsmDataService,
          useValue: { loadedAmenitiesNear: () => amenitiesNear },
        },
        {
          provide: SpotStepperRewardsService,
          useValue: {
            baseline: async (uid: string) => ({ uid, createsCount: 4, rank: 15 }),
            rewards$: () => rewards,
          },
        },
      ],
    })
      .overrideComponent(SpotStepperComponent, {
        remove: { imports: [MediaUpload] },
        add: { imports: [MediaUploadStub] },
      })
      .compileComponents();

    draft = newDraft();
    fixture = TestBed.createComponent(SpotStepperComponent);
    component = fixture.componentInstance;
    phases = [];
    component.phaseChange.subscribe((phase) => phases.push(phase));
    fixture.componentRef.setInput("spot", draft);
    await fixture.whenStable();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for the name first and needs one to continue", async () => {
    expect(question()).toBe("What would you call this Spot?");
    expect(button(/Next/)?.disabled).toBe(true);

    const input = host().querySelector<HTMLInputElement>("input")!;
    input.value = "Riverside Walls";
    input.dispatchEvent(new Event("input"));
    await fixture.whenStable();

    expect(draft.name()).toBe("Riverside Walls");
    expect(button(/Next/)?.disabled).toBe(false);
  });

  it("names the language of the name and adds optional names in others", async () => {
    expect(host().querySelector("mat-label")?.textContent).toContain("Spot name (English)");

    openDialog.mockReturnValueOnce({ afterClosed: () => of("fr") });
    await component.addNameTranslation();
    await fixture.whenStable();

    const inputs = host().querySelectorAll<HTMLInputElement>("input");
    expect(inputs).toHaveLength(2);
    inputs[1].value = "Murs de la rivière";
    inputs[1].dispatchEvent(new Event("input"));
    await fixture.whenStable();
    expect(draft.names()["fr"]?.text).toBe("Murs de la rivière");
    // The main name is still required.
    expect(button(/Next/)?.disabled).toBe(true);

    component.removeNameTranslation("fr");
    await fixture.whenStable();
    expect(draft.names()["fr"]).toBeUndefined();
    expect(host().querySelectorAll("input")).toHaveLength(1);
  });

  it("walks forward and back through the questions", async () => {
    component.setName("Riverside Walls");
    component.next();
    await fixture.whenStable();
    expect(component.phase()).toBe("location");
    expect(phases).toContain("location");

    component.back();
    await fixture.whenStable();
    expect(component.phase()).toBe("name");
    expect(component.direction()).toBe("back");
  });

  it("confirms the moved pin on the location question", async () => {
    component.setName("Riverside Walls");
    component.next();
    await fixture.whenStable();
    expect(host().querySelector(".step__status")).toBeNull();

    draft.location.set({ lat: 47.377, lng: 8.542 });
    await fixture.whenStable();

    expect(component.pinMoved()).toBe(true);
    expect(host().querySelector(".step__status")?.textContent).toContain("Pin placed");
  });

  it("asks the map for an outline and removes it again", async () => {
    const outlines = vi.fn();
    component.addOutline.subscribe(outlines);
    component.setName("Riverside Walls");
    component.next();
    await fixture.whenStable();

    button(/Draw outline/)!.click();
    expect(outlines).toHaveBeenCalledTimes(1);

    draft.paths.set([[START, { lat: 47.377, lng: 8.5417 }, { lat: 47.377, lng: 8.542 }]]);
    await fixture.whenStable();
    button(/Remove/)!.click();
    await fixture.whenStable();
    expect(draft.hasBounds()).toBe(false);
  });

  it("moves on by itself once a type and an access are picked", async () => {
    vi.useFakeTimers();
    fixture.componentRef.setInput("initialStep", "type");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");

    expect(component.isSkip()).toBe(true);
    component.pickType({ options: [{ value: SpotTypes.Park }] } as never);
    expect(draft.type()).toBe(SpotTypes.Park);
    vi.advanceTimersByTime(400);
    expect(component.phase()).toBe("access");

    component.pickAccess({ options: [{ value: SpotAccess.Public }] } as never);
    vi.advanceTimersByTime(400);
    expect(draft.access()).toBe(SpotAccess.Public);
    expect(component.phase()).toBe("details");
  });

  it("keeps Skip in place after a pick and ignores a late tap on the next question", async () => {
    vi.useFakeTimers();
    fixture.componentRef.setInput("initialStep", "type");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");

    component.pickType({ options: [{ value: SpotTypes.Park }] } as never);
    // Answered, but the button does not turn into Next while it moves on.
    expect(component.isSkip()).toBe(false);
    expect(component.showSkip()).toBe(true);

    vi.advanceTimersByTime(330);
    expect(component.phase()).toBe("access");
    expect(component.showSkip()).toBe(true);

    // A tap meant for the type question's button lands on access's Skip.
    component.tapNext();
    expect(component.phase()).toBe("access");

    vi.advanceTimersByTime(500);
    component.tapNext();
    expect(component.phase()).toBe("details");
  });

  it("points out a toilet the map shows nearby without ticking it", async () => {
    amenitiesNear = new Map([["wc", 30]]);
    fixture.componentRef.setInput("initialStep", "details");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    await fixture.whenStable();

    const suggested = host().querySelectorAll<HTMLButtonElement>(".step__amenity.is-suggested");
    expect(suggested.length).toBe(1);
    expect(suggested[0].textContent).toMatch(/toilet|WC/i);
    expect(host().querySelector(".step__map-hint")?.textContent).toContain(
      "OpenStreetMap shows a toilet within 50 m",
    );
    expect(draft.amenities()?.wc).toBeUndefined();

    suggested[0].click();
    await fixture.whenStable();
    expect(draft.amenities()?.wc).toBe(true);
    expect(host().querySelector(".step__amenity.is-suggested")).toBeNull();
    expect(trackEvent).toHaveBeenCalledWith(
      "spot_contribution_amenity_hint_used",
      expect.objectContaining({ amenity: "wc" }),
    );
  });

  it("moves on to the optional asks while the Spot saves", async () => {
    const saves = vi.fn();
    const dones = vi.fn();
    component.save.subscribe(saves);
    component.done.subscribe(dones);
    fixture.componentRef.setInput("initialStep", "details");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");
    await fixture.whenStable();

    component.submit();
    await fixture.whenStable();
    expect(saves).toHaveBeenCalledTimes(1);
    expect(component.phase()).toBe("media");
    expect(host().querySelector(".stepper__eyebrow")?.textContent).toContain("Adding your Spot");

    // A rating before the save is done waits for the Spot's ID.
    component.next();
    component.rating.set(4);
    await component.saveRating();
    await fixture.whenStable();
    expect(component.phase()).toBe("thanks");
    expect(updateSpotReview).not.toHaveBeenCalled();
    expect(host().querySelector(".thanks__lead")?.textContent).toContain("is being added");

    // Done waits for the save too.
    button(/Done/)!.click();
    expect(dones).not.toHaveBeenCalled();

    const saved = new Spot("new-spot" as SpotId, draft.data(), "en");
    fixture.componentRef.setInput("savedSpot", saved);
    await fixture.whenStable();
    expect(updateSpotReview).toHaveBeenCalledWith(
      expect.objectContaining({ spot: { id: "new-spot", name: "Riverside Walls" }, rating: 4 }),
    );
    expect(dones).toHaveBeenCalledWith(saved);
    expect(saves).toHaveBeenCalledTimes(1);
  });

  it("goes back to the last question with the answers when the save fails", async () => {
    fixture.componentRef.setInput("initialStep", "details");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");
    component.setDescription("Low walls.");
    await fixture.whenStable();

    component.submit();
    await fixture.whenStable();
    expect(component.phase()).toBe("media");

    fixture.componentRef.setInput("saveFailures", 1);
    await fixture.whenStable();
    expect(component.phase()).toBe("details");
    expect(host().querySelector(".step__error")?.textContent).toContain("could not be saved");
    expect(component.description()).toBe("Low walls.");

    // Trying again sends a new save.
    const saves = vi.fn();
    component.save.subscribe(saves);
    component.submit();
    expect(saves).toHaveBeenCalledTimes(1);
    expect(component.phase()).toBe("media");
  });

  it("toggles amenities and saves the draft from the last question", async () => {
    const saves = vi.fn();
    component.save.subscribe(saves);
    fixture.componentRef.setInput("initialStep", "details");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    await fixture.whenStable();

    // No name yet: nothing to save.
    component.submit();
    expect(saves).not.toHaveBeenCalled();

    component.setName("Riverside Walls");
    await fixture.whenStable();
    host().querySelector<HTMLButtonElement>(".step__amenity")!.click();
    component.setDescription("Low walls.");
    await fixture.whenStable();

    expect(draft.amenities()).toEqual({ outdoor: true });
    expect(draft.descriptions()?.en?.text).toBe("Low walls.");

    host().querySelector<HTMLButtonElement>(".step__save")!.click();
    expect(saves).toHaveBeenCalledWith(draft);
  });

  /** Saves the draft as the host would and returns the saved Spot. */
  async function saveDraft(): Promise<Spot> {
    component.setName("Riverside Walls");
    const saved = new Spot("new-spot" as SpotId, draft.data(), "en");
    fixture.componentRef.setInput("savedSpot", saved);
    await fixture.whenStable();
    return saved;
  }

  it("asks for photos after the save, clearly as optional", async () => {
    await saveDraft();

    expect(component.phase()).toBe("media");
    expect(question()).toBe("Do you have photos of it?");
    expect(host().querySelector(".step__optional")?.textContent).toContain("Optional");
    expect(host().querySelector(".stepper__eyebrow")?.textContent).toContain("Spot added");
    expect(trackEvent).toHaveBeenCalledWith(
      "spot_contribution_saved",
      expect.objectContaining({ contribution_count: 2, is_new_spot: true }),
    );

    button(/Skip/)!.click();
    await fixture.whenStable();
    expect(component.phase()).toBe("rating");
  });

  it("tracks uploaded photos for the new Spot and moves on", async () => {
    await saveDraft();

    component.onPhotosUploaded([
      { uploadId: "upload-1", type: "image", src: "", previewSrc: "" } as never,
    ]);
    await fixture.whenStable();

    expect(trackLocalUpload).toHaveBeenCalledWith(
      expect.objectContaining({ uploadId: "upload-1", targetKind: "spot", targetId: "new-spot" }),
    );
    expect(component.photosAdded()).toBe(1);
    expect(component.phase()).toBe("rating");
  });

  it("saves a rating for the new Spot before the thanks", async () => {
    await saveDraft();
    component.next();
    await fixture.whenStable();

    host().querySelectorAll<HTMLButtonElement>(".step__star")[3].click();
    await fixture.whenStable();
    button(/Save rating/)!.click();
    await fixture.whenStable();

    expect(updateSpotReview).toHaveBeenCalledWith({
      spot: { id: "new-spot", name: "Riverside Walls" },
      user: { uid: "me", display_name: "Alex" },
      rating: 4,
    });
    expect(component.phase()).toBe("thanks");
  });

  it("keeps the rating step open when the rating cannot be saved", async () => {
    updateSpotReview.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fixture.componentRef.setInput("initialStep", "rating");
    await saveDraft();

    component.rating.set(5);
    await component.saveRating();
    await fixture.whenStable();

    expect(component.phase()).toBe("rating");
    expect(host().querySelector(".step__error")).not.toBeNull();
  });

  it("thanks with the new badge, the leaderboard place and the area", async () => {
    fixture.componentRef.setInput("initialStep", "thanks");
    await saveDraft();

    expect(component.phase()).toBe("thanks");
    expect(host().textContent).toContain("Counting your Spot");
    expect(host().textContent).not.toMatch(/details added/);

    rewards.next({
      creator: {
        count: 5,
        badge: spotCreatorBadgeProgress(4, 5),
        rank: 12,
        previousRank: 15,
      },
      creatorPending: false,
      area: { place: "Zürich", totalSpots: 43, path: "/map/communities/zurich", newCommunity: false },
      locality: "Zürich",
    });
    await fixture.whenStable();

    const text = host().textContent ?? "";
    expect(text).toContain("Everyone who trains around Zürich can find it");
    expect(text).toContain("New badge: Pathfinder");
    expect(text).toContain("No. 12 among Spot creators");
    expect(text).toContain("Up 3 places");
    expect(text).toContain("43 Spots in Zürich");
    expect(text).not.toContain("Counting your Spot");
  });

  it("celebrates a Spot that gave its town a community page", async () => {
    const dones = vi.fn();
    component.done.subscribe(dones);
    fixture.componentRef.setInput("initialStep", "thanks");
    await saveDraft();
    rewards.next({
      creator: null,
      creatorPending: false,
      area: {
        place: "Rapperswil-Jona",
        totalSpots: 5,
        path: "/map/communities/rapperswil-jona",
        newCommunity: true,
      },
      locality: "Rapperswil-Jona",
    });
    await fixture.whenStable();

    const text = host().textContent ?? "";
    expect(text).toContain("You started the Rapperswil-Jona community");
    expect(text).toContain("Rapperswil-Jona has 5 Spots and its own community page");
    expect(text).not.toContain("Each one is a place someone can train");
    const link = host().querySelector<HTMLAnchorElement>(".thanks__stat-link");
    expect(link?.getAttribute("href")).toContain("/map/communities/rapperswil-jona");
    link!.click();
    expect(dones).toHaveBeenCalled();
  });

  it("shows a medal for a top three place", async () => {
    fixture.componentRef.setInput("initialStep", "thanks");
    await saveDraft();
    rewards.next({
      creator: { count: 7, badge: spotCreatorBadgeProgress(6, 7), rank: 2, previousRank: 2 },
      creatorPending: false,
      area: null,
      locality: null,
    });
    await fixture.whenStable();

    expect(host().querySelector("app-spot-rank-icon .is-silver")).not.toBeNull();
    expect(host().textContent).toContain("You kept your place");
  });

  it("shows how far the next badge is when none was earned", async () => {
    fixture.componentRef.setInput("initialStep", "thanks");
    await saveDraft();
    rewards.next({
      creator: { count: 3, badge: spotCreatorBadgeProgress(2, 3), rank: null, previousRank: null },
      creatorPending: false,
      area: null,
      locality: null,
    });
    await fixture.whenStable();

    const text = host().textContent ?? "";
    expect(text).toContain("2 more Spots to the Pathfinder badge");
    expect(text).toContain("Everyone who trains nearby can find it");
    expect(text).not.toContain("among Spot creators");
  });

  it("finishes with the saved Spot", async () => {
    const dones = vi.fn();
    component.done.subscribe(dones);
    fixture.componentRef.setInput("initialStep", "thanks");
    const saved = await saveDraft();

    button(/Done/)!.click();
    expect(dones).toHaveBeenCalledWith(saved);
  });

  it("offers to add a named, placed draft when closed early", async () => {
    const saves = vi.fn();
    component.save.subscribe(saves);
    fixture.componentRef.setInput("initialStep", "type");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");
    leaveChoice = "add";

    await component.close();
    expect(openDialog).toHaveBeenCalledTimes(1);
    expect(saves).toHaveBeenCalledWith(draft);

    // Closing was a wish to be done, so the optional asks are skipped.
    fixture.componentRef.setInput("savedSpot", new Spot("new-spot" as SpotId, draft.data(), "en"));
    await fixture.whenStable();
    expect(component.phase()).toBe("thanks");
  });

  it("keeps going or discards from the early close prompt", async () => {
    const discards = vi.fn();
    component.discard.subscribe(discards);
    fixture.componentRef.setInput("initialStep", "access");
    fixture.componentRef.setInput("spot", (draft = newDraft()));
    component.setName("Riverside Walls");

    await component.close();
    expect(discards).not.toHaveBeenCalled();

    leaveChoice = "discard";
    await component.close();
    expect(discards).toHaveBeenCalledTimes(1);
    // The prompt already asked, so the generic discard check is not repeated.
    expect(confirmDiscard).not.toHaveBeenCalled();
  });

  it("closes an untouched draft without asking", async () => {
    const discards = vi.fn();
    component.discard.subscribe(discards);

    await component.close();

    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(discards).toHaveBeenCalledTimes(1);
  });

  it("asks before throwing away answers, and keeps them when told to", async () => {
    const discards = vi.fn();
    component.discard.subscribe(discards);
    component.setName("Riverside Walls");
    confirmDiscard.mockResolvedValueOnce(false);

    await component.close();
    expect(confirmDiscard).toHaveBeenCalledTimes(1);
    expect(discards).not.toHaveBeenCalled();

    await component.close();
    expect(discards).toHaveBeenCalledTimes(1);
  });
});
