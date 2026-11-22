import { ComponentFixture, TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import { SpotEditLeaveService } from "../../guards/spot-edit-leave.guard";
import { AnalyticsService } from "../../services/analytics.service";
import { SpotStepperComponent } from "./spot-stepper.component";
import { SpotStepperPhase } from "./spot-stepper.model";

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

  const host = () => fixture.nativeElement as HTMLElement;
  const question = () => host().querySelector(".step:last-child .step__question")?.textContent?.trim();
  const button = (label: RegExp) =>
    [...host().querySelectorAll<HTMLButtonElement>("button")].filter((b) => label.test(b.textContent ?? "")).at(-1);

  beforeEach(async () => {
    confirmDiscard = vi.fn(async () => true);
    trackEvent = vi.fn();
    await TestBed.configureTestingModule({
      imports: [SpotStepperComponent],
      providers: [
        { provide: AnalyticsService, useValue: { trackEvent } },
        { provide: SpotEditLeaveService, useValue: { confirmDiscard } },
      ],
    }).compileComponents();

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

  it("shows the thank-you sheet with a counter and offers a review", async () => {
    component.setName("Riverside Walls");
    draft.type.set(SpotTypes.Park);
    const saved = new Spot("new-spot" as SpotId, draft.data(), "en");
    const reviews = vi.fn();
    component.review.subscribe(reviews);

    fixture.componentRef.setInput("savedSpot", saved);
    await fixture.whenStable();

    expect(component.phase()).toBe("thanks");
    expect(component.contributionCount()).toBe(3);
    expect(host().querySelector(".thanks__counter")?.textContent).toContain("3");
    expect(host().textContent).toContain("Riverside Walls is on the map now");
    expect(trackEvent).toHaveBeenCalledWith(
      "spot_contribution_saved",
      expect.objectContaining({ contribution_count: 3, is_new_spot: true }),
    );

    button(/Review Spot/)!.click();
    expect(reviews).toHaveBeenCalledWith(saved);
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
