import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { ActivatedRoute } from "@angular/router";
import { LocalSpot, Spot } from "../../../../db/models/Spot";
import { SpotId, SpotSchema } from "../../../../db/schemas/SpotSchema";
import { SpotAccess, SpotTypes } from "../../../../db/schemas/SpotTypeAndAccess";
import { SpotStepperComponent } from "../spot-stepper.component";
import {
  SPOT_STEPPER_STEPS,
  SpotStepperStep,
  isSpotStepperPhase,
} from "../spot-stepper.model";

const START = { lat: 47.3769, lng: 8.5417 };

/** The draft as it looks once the person has reached `step`. */
function draftFor(step: SpotStepperStep | "thanks"): SpotSchema {
  const reached = (target: SpotStepperStep) =>
    step === "thanks" ||
    SPOT_STEPPER_STEPS.indexOf(step) > SPOT_STEPPER_STEPS.indexOf(target);
  const data: SpotSchema = {
    name: { de: { text: "Riverside Walls", provider: "user" } },
    location_raw: reached("location")
      ? { lat: 47.37731, lng: 8.54202 }
      : START,
    address: null,
  };
  if (reached("location")) {
    data.bounds_raw = [
      { lat: 47.37708, lng: 8.54125 },
      { lat: 47.37712, lng: 8.54218 },
      { lat: 47.37658, lng: 8.54224 },
    ];
  }
  if (reached("type")) data.type = SpotTypes.UrbanLandscape;
  if (reached("access")) data.access = SpotAccess.Public;
  if (step === "details" || step === "thanks") {
    data.amenities = { outdoor: true, lighting: true, drinking_water: true };
    data.description = {
      de: { text: "Low walls along the river with good landings.", provider: "user" },
    };
  }
  return data;
}

/**
 * Fixture page for the new-Spot stepper's visual tests:
 * `/__visual/spot-stepper?step=<name|location|type|access|details|thanks>`.
 */
@Component({
  selector: "app-spot-stepper-visual-test-page",
  imports: [SpotStepperComponent],
  templateUrl: "./spot-stepper-visual-test-page.component.html",
  styleUrl: "./spot-stepper-visual-test-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotStepperVisualTestPageComponent {
  private readonly _route = inject(ActivatedRoute);

  readonly phase = (() => {
    const value = this._route.snapshot.queryParamMap.get("step");
    return isSpotStepperPhase(value) ? value : "name";
  })();
  readonly step: SpotStepperStep = this.phase === "thanks" ? "details" : this.phase;
  readonly draft = (() => {
    const data = draftFor(this.phase);
    const draft = new LocalSpot(data, "de", "visual-spot-stepper-submission");
    // The name step starts empty, like a fresh draft.
    if (this.phase === "name") draft.names.set({});
    return draft;
  })();
  readonly saved =
    this.phase === "thanks"
      ? new Spot("visual-new-spot" as SpotId, this.draft.data(), "de")
      : null;
}
