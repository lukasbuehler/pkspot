import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { of } from "rxjs";
import { ActivatedRoute } from "@angular/router";
import { LocalSpot, Spot } from "../../../../db/models/Spot";
import { SpotId, SpotSchema } from "../../../../db/schemas/SpotSchema";
import { SpotAccess, SpotTypes } from "../../../../db/schemas/SpotTypeAndAccess";
import { SpotStepperComponent } from "../spot-stepper.component";
import { spotCreatorBadgeProgress } from "../spot-stepper-rewards";
import type { SpotStepperRewards } from "../spot-stepper-rewards";
import { SpotStepperRewardsService } from "../spot-stepper-rewards.service";
import {
  SPOT_STEPPER_STEPS,
  SpotStepperPhase,
  SpotStepperStep,
  isSpotStepperPhase,
  isSpotStepperStep,
} from "../spot-stepper.model";

const START = { lat: 47.3769, lng: 8.5417 };

/** Fixed numbers for the thank-you sheet's screenshot. */
const FIXTURE_REWARDS: SpotStepperRewards = {
  creator: {
    count: 5,
    badge: spotCreatorBadgeProgress(4, 5),
    rank: 12,
    previousRank: 15,
  },
  creatorPending: false,
  area: { place: "Zürich", totalSpots: 43, path: "/map/communities/zurich", newCommunity: false },
  locality: "Zürich",
};

/** The same Spot as the fifth in a town, which gave the town its page. */
const FIXTURE_COMMUNITY_REWARDS: SpotStepperRewards = {
  ...FIXTURE_REWARDS,
  area: {
    place: "Rapperswil-Jona",
    totalSpots: 5,
    path: "/map/communities/rapperswil-jona",
    newCommunity: true,
  },
  locality: "Rapperswil-Jona",
};

/** Serves the fixture numbers instead of reading Firestore. */
const fixtureRewardsService: Pick<SpotStepperRewardsService, "baseline" | "rewards$"> = {
  baseline: async (uid) => ({ uid, createsCount: 4, rank: 15 }),
  rewards$: () =>
    of(
      new URLSearchParams(globalThis.location?.search ?? "").get("rewards") === "community"
        ? FIXTURE_COMMUNITY_REWARDS
        : FIXTURE_REWARDS,
    ),
};

/** The draft as it looks once the person has reached `step`. */
function draftFor(step: SpotStepperPhase): SpotSchema {
  const reached = (target: SpotStepperStep) =>
    !isSpotStepperStep(step) ||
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
  if (!isSpotStepperStep(step) || step === "details") {
    data.amenities = { outdoor: true, lighting: true, drinking_water: true };
    data.description = {
      de: { text: "Low walls along the river with good landings.", provider: "user" },
    };
  }
  return data;
}

/**
 * Fixture page for the new-Spot stepper's visual tests:
 * `/__visual/spot-stepper?step=<name|location|type|access|details|media|rating|thanks>`,
 * plus `&rewards=community` for a Spot that started a town's community.
 */
@Component({
  selector: "app-spot-stepper-visual-test-page",
  imports: [SpotStepperComponent],
  templateUrl: "./spot-stepper-visual-test-page.component.html",
  styleUrl: "./spot-stepper-visual-test-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: SpotStepperRewardsService, useValue: fixtureRewardsService }],
})
export class SpotStepperVisualTestPageComponent {
  private readonly _route = inject(ActivatedRoute);

  readonly phase: SpotStepperPhase = (() => {
    const value = this._route.snapshot.queryParamMap.get("step");
    return isSpotStepperPhase(value) ? value : "name";
  })();
  readonly draft = (() => {
    const data = draftFor(this.phase);
    const draft = new LocalSpot(data, "de", "visual-spot-stepper-submission");
    // The name step starts empty, like a fresh draft.
    if (this.phase === "name") draft.names.set({});
    return draft;
  })();
  readonly saved =
    !isSpotStepperStep(this.phase)
      ? new Spot("visual-new-spot" as SpotId, this.draft.data(), "de")
      : null;
}
