import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterNextRender,
  computed,
  input,
  output,
  viewChild,
} from "@angular/core";
import { NgOptimizedImage } from "@angular/common";
import { RouterLink } from "@angular/router";
import { MatButton } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { SpotRankIconComponent } from "../../spot-rank-icon/spot-rank-icon.component";
import { SpotStepperRewards } from "../spot-stepper-rewards";

/**
 * The end of the new-Spot flow: thanks the person and shows what the Spot
 * did for them, using only numbers the server has confirmed: a Spot Creator
 * badge earned (or how far the next one is), their leaderboard place, and
 * the Spot total of the town the Spot is in, or that the Spot was the one
 * that gave its town a community page.
 */
@Component({
  selector: "app-spot-stepper-thanks",
  imports: [
    MatButton,
    MatIcon,
    MatProgressSpinner,
    NgOptimizedImage,
    RouterLink,
    SpotRankIconComponent,
  ],
  templateUrl: "./spot-stepper-thanks.component.html",
  styleUrl: "./spot-stepper-thanks.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotStepperThanksComponent {
  /** The new Spot's name. */
  readonly name = input.required<string>();
  /** What the server has confirmed so far; parts arrive over a few seconds. */
  readonly rewards = input.required<SpotStepperRewards>();
  /** The Spot is still being saved, so it is not on the map yet. */
  readonly saving = input(false);
  /** Done was tapped while saving; the stepper closes once the Spot is saved. */
  readonly finishing = input(false);
  /** The person is finished. */
  readonly done = output<void>();

  readonly creator = computed(() => this.rewards().creator);
  readonly rewardsPending = computed(() => this.rewards().creatorPending);
  readonly earnedBadge = computed(() => this.creator()?.badge.earned ?? null);
  readonly nextBadge = computed(() => this.creator()?.badge.next ?? null);
  readonly placesUp = computed(() => {
    const creator = this.creator();
    if (!creator?.rank || !creator.previousRank) return 0;
    return Math.max(0, creator.previousRank - creator.rank);
  });

  private readonly _heading = viewChild<ElementRef<HTMLElement>>("question");

  constructor() {
    // Move focus to the heading so screen readers announce the thanks.
    afterNextRender(() => this._heading()?.nativeElement.focus({ preventScroll: true }));
  }
}
