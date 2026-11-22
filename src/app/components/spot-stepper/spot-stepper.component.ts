import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  effect,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { MatButton, MatIconButton } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatFormField, MatHint, MatLabel } from "@angular/material/form-field";
import { MatIcon } from "@angular/material/icon";
import { MatInput } from "@angular/material/input";
import {
  MatListItemIcon,
  MatListItemLine,
  MatListItemTitle,
  MatListOption,
  MatSelectionList,
  MatSelectionListChange,
} from "@angular/material/list";
import { MatProgressBar } from "@angular/material/progress-bar";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { CdkTextareaAutosize } from "@angular/cdk/text-field";
import { AmenityNames } from "../../../db/models/Amenities";
import { AmenityIcons } from "../../../db/schemas/Amenities";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { AmenitiesMap } from "../../../db/schemas/Amenities";
import {
  SpotAccess,
  SpotAccessDescriptions,
  SpotAccessIcons,
  SpotAccessNames,
  SpotTypes,
  SpotTypesIcons,
  SpotTypesNames,
} from "../../../db/schemas/SpotTypeAndAccess";
import { SpotEditLeaveService } from "../../guards/spot-edit-leave.guard";
import { AnalyticsService } from "../../services/analytics.service";
import { createLazyDialogOpener } from "../../utils/create-lazy-dialog-opener";
import { ResizeObserverDirective } from "../../directives/resize-observer.directive";
import type { SpotAmenitiesDialogComponent } from "../spot-amenities-dialog/spot-amenities-dialog.component";
import {
  SPOT_NAME_MAX_LENGTH,
  SPOT_STEPPER_STEPS,
  SpotStepperPhase,
  SpotStepperStep,
  amenityExamplesForType,
  draftSpotDescription,
  draftSpotName,
  summarizeSpotContribution,
  toggleAmenity,
  withLocaleText,
} from "./spot-stepper.model";

/** Delay before a picked type or access moves on, so the choice is seen. */
const AUTO_ADVANCE_MS = 320;

/** Type options, with the common Parkour places first and "Other" last. */
const TYPE_OPTIONS: readonly SpotTypes[] = [
  SpotTypes.UrbanLandscape,
  SpotTypes.PkPark,
  SpotTypes.Park,
  SpotTypes.Playground,
  SpotTypes.School,
  SpotTypes.UniversityCampus,
  SpotTypes.ParkourGym,
  SpotTypes.Calisthenics,
  SpotTypes.NaturalLandscape,
  SpotTypes.Art,
  SpotTypes.Monument,
  SpotTypes.Garage,
  SpotTypes.Rooftop,
  SpotTypes.RoofGap,
  SpotTypes.Descent,
  SpotTypes.Water,
  SpotTypes.SkatePark,
  SpotTypes.TrampolinePark,
  SpotTypes.GymnasticsGym,
  SpotTypes.Other,
];

const ACCESS_OPTIONS: readonly SpotAccess[] = [
  SpotAccess.Public,
  SpotAccess.Commercial,
  SpotAccess.Residential,
  SpotAccess.Private,
  SpotAccess.OffLimits,
  SpotAccess.Other,
];

/**
 * Guides someone through adding a new Spot, one question per step: name,
 * exact location (and optionally an outline), type, access, and what they
 * know about it. Every answer writes straight into the draft `LocalSpot` the
 * map shows, so the pin and outline the person moves on the map are the ones
 * that get saved. The host saves through the map's save path and then passes
 * the saved Spot back, which turns the last step into the thank-you sheet.
 */
@Component({
  selector: "app-spot-stepper",
  imports: [
    CdkTextareaAutosize,
    MatButton,
    MatFormField,
    MatHint,
    MatIcon,
    MatIconButton,
    MatInput,
    MatLabel,
    MatListItemIcon,
    MatListItemLine,
    MatListItemTitle,
    MatListOption,
    MatProgressBar,
    MatProgressSpinner,
    MatSelectionList,
    ResizeObserverDirective,
  ],
  templateUrl: "./spot-stepper.component.html",
  styleUrl: "./spot-stepper.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class.spot-stepper--thanks]": "phase() === 'thanks'",
  },
})
export class SpotStepperComponent {
  private readonly _analytics = inject(AnalyticsService);
  private readonly _dialog = inject(MatDialog);
  private readonly _spotEditLeave = inject(SpotEditLeaveService);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _destroyRef = inject(DestroyRef);

  /** The draft the map shows. Every answer writes into it. */
  readonly spot = input.required<LocalSpot>();
  /** The Spot as saved. Setting it shows the thank-you sheet. */
  readonly savedSpot = input<Spot | null>(null);
  /** True while the host saves; locks the save button. */
  readonly isSaving = input(false);
  /** Where the flow starts (visual tests open a later step directly). */
  readonly initialStep = input<SpotStepperStep>("name");
  /** Where the flow was started from, for analytics. */
  readonly entryPoint = input("map");

  /** Save the draft through the map's save path. */
  readonly save = output<LocalSpot>();
  /** Throw the draft away and close the stepper. */
  readonly discard = output<void>();
  /** The visible step changed; the host shows the map on the location step. */
  readonly phaseChange = output<SpotStepperPhase>();
  /** Start drawing an outline around the pin on the map. */
  readonly addOutline = output<void>();
  /** Rate the new Spot right away. */
  readonly review = output<Spot>();
  /** Close the thank-you sheet and show the new Spot. */
  readonly done = output<Spot>();
  /**
   * Height from the top of the stepper to the end of the location step's
   * actions, so a bottom sheet can peek exactly that much over the map.
   */
  readonly mapPeekHeight = output<number>();

  protected readonly steps = SPOT_STEPPER_STEPS;
  protected readonly nameMaxLength = SPOT_NAME_MAX_LENGTH;
  protected readonly typeOptions = TYPE_OPTIONS;
  protected readonly typeNames = SpotTypesNames;
  protected readonly typeIcons = SpotTypesIcons;
  protected readonly accessOptions = ACCESS_OPTIONS;
  protected readonly accessNames = SpotAccessNames;
  protected readonly accessIcons = SpotAccessIcons;
  protected readonly accessDescriptions = SpotAccessDescriptions;
  protected readonly amenityNames = AmenityNames;
  protected readonly amenityIcons = AmenityIcons;

  // -- Steps -----------------------------------------------------------------

  /** The question on screen. Starts over when another draft is passed in. */
  readonly step = linkedSignal<LocalSpot, SpotStepperStep>({
    source: this.spot,
    computation: () => untracked(this.initialStep),
  });
  readonly phase = computed<SpotStepperPhase>(() =>
    this.savedSpot() ? "thanks" : this.step(),
  );
  readonly stepIndex = computed(() => this.steps.indexOf(this.step()));
  readonly stepNumber = computed(() => this.stepIndex() + 1);
  readonly progress = computed(() =>
    this.phase() === "thanks"
      ? 100
      : Math.round((this.stepIndex() / this.steps.length) * 100),
  );
  readonly isFirstStep = computed(() => this.stepIndex() === 0);
  /** "forward" or "back", so the next question slides in from the right side. */
  readonly direction = signal<"forward" | "back">("forward");

  readonly stepEnterClass = computed(() =>
    this.direction() === "forward" ? "step--enter-forward" : "step--enter-back",
  );
  readonly stepLeaveClass = computed(() =>
    this.direction() === "forward" ? "step--leave-forward" : "step--leave-back",
  );

  private readonly _questionHeading =
    viewChild<ElementRef<HTMLElement>>("question");
  private readonly _nameInput = viewChild<ElementRef<HTMLInputElement>>("nameInput");
  private _stepShownAt = Date.now();
  private _autoAdvance: ReturnType<typeof setTimeout> | null = null;
  private _finished = false;

  // -- Name ------------------------------------------------------------------

  readonly name = computed(() => draftSpotName(this.spot()));
  readonly hasName = computed(() => this.name().length > 0);

  setName(value: string): void {
    const spot = this.spot();
    const text = value.slice(0, SPOT_NAME_MAX_LENGTH);
    spot.names.set(withLocaleText(spot.names(), spot.locale, text.trim() ? text : ""));
  }

  // -- Location --------------------------------------------------------------

  /** Where the pin was when the draft was opened. */
  private readonly _startLocation = computed(() => {
    const spot = this.spot();
    return untracked(() => spot.location());
  });
  readonly pinMoved = computed(() => {
    const start = this._startLocation();
    const now = this.spot().location();
    return start.lat !== now.lat || start.lng !== now.lng;
  });
  readonly hasOutline = computed(() => this.spot().hasBounds());

  drawOutline(): void {
    this._track("spot_contribution_outline_started");
    this.addOutline.emit();
  }

  removeOutline(): void {
    this.spot().paths.set([]);
  }

  onLocationPeekResize(): void {
    const peek = this._host.nativeElement.querySelector(".step__peek");
    if (!peek) return;
    const hostTop = this._host.nativeElement.getBoundingClientRect().top;
    const bottom = peek.getBoundingClientRect().bottom;
    this.mapPeekHeight.emit(Math.ceil(bottom - hostTop));
  }

  // -- Type and access -------------------------------------------------------

  readonly type = computed(() => this.spot().type());
  readonly access = computed(() => this.spot().access());
  readonly hasType = computed(() => this.type() !== SpotTypes.Other);
  readonly hasAccess = computed(() => this.access() !== SpotAccess.Other);

  pickType(change: MatSelectionListChange): void {
    const value = change.options[0]?.value as SpotTypes | undefined;
    if (!value) return;
    this.spot().type.set(value);
    this._advanceAfterPick();
  }

  pickAccess(change: MatSelectionListChange): void {
    const value = change.options[0]?.value as SpotAccess | undefined;
    if (!value) return;
    this.spot().access.set(value);
    this._advanceAfterPick();
  }

  private _advanceAfterPick(): void {
    this._cancelAutoAdvance();
    const from = this.step();
    this._autoAdvance = setTimeout(() => {
      this._autoAdvance = null;
      if (this.step() === from) this.next();
    }, AUTO_ADVANCE_MS);
  }

  private _cancelAutoAdvance(): void {
    if (this._autoAdvance !== null) {
      clearTimeout(this._autoAdvance);
      this._autoAdvance = null;
    }
  }

  // -- Details ---------------------------------------------------------------

  readonly amenityExamples = computed(() =>
    amenityExamplesForType(this.type()).map((key) => ({
      key,
      on: this.spot().amenities()?.[key] === true,
    })),
  );
  readonly description = computed(() => draftSpotDescription(this.spot()));

  toggleAmenity(key: keyof AmenitiesMap): void {
    const spot = this.spot();
    spot.amenities.set(toggleAmenity(spot.amenities(), key));
  }

  setDescription(value: string): void {
    const spot = this.spot();
    spot.descriptions.set(withLocaleText(spot.descriptions(), spot.locale, value.trim() ? value : ""));
  }

  readonly openAmenitiesDialog = createLazyDialogOpener(
    async () =>
      (await import("../spot-amenities-dialog/spot-amenities-dialog.component"))
        .SpotAmenitiesDialogComponent,
    (component) => this._showAmenitiesDialog(component),
    inject(DestroyRef),
  );

  private _showAmenitiesDialog(
    dialogComponent: typeof SpotAmenitiesDialogComponent,
  ): void {
    const spot = this.spot();
    this._dialog
      .open(dialogComponent, {
        data: { amenities: spot.amenities() },
        width: "640px",
      })
      .afterClosed()
      .subscribe((updated: AmenitiesMap | undefined) => {
        if (updated) spot.amenities.set({ ...updated });
      });
  }

  // -- Thank-you sheet -------------------------------------------------------

  readonly contribution = computed(() => summarizeSpotContribution(this.spot()));
  readonly contributionCount = computed(() => this.contribution().length);

  reviewClick(): void {
    const spot = this.savedSpot();
    if (!spot) return;
    this._track("spot_contribution_review_prompted", { accepted: true });
    this.review.emit(spot);
  }

  doneClick(): void {
    const spot = this.savedSpot();
    if (!spot) return;
    this._track("spot_contribution_review_prompted", { accepted: false });
    this.done.emit(spot);
  }

  // -- Navigation ------------------------------------------------------------

  /** Whether the primary button moves on (a name is required). */
  readonly canContinue = computed(() => this.step() !== "name" || this.hasName());

  /** Unanswered type and access questions can be skipped. */
  readonly isSkip = computed(
    () =>
      (this.step() === "type" && !this.hasType()) ||
      (this.step() === "access" && !this.hasAccess()),
  );

  next(): void {
    this._cancelAutoAdvance();
    if (!this.canContinue()) return;
    const step = this.step();
    if (step === "details") {
      this.submit();
      return;
    }
    this._track(
      this.isSkip()
        ? "spot_contribution_step_skipped"
        : "spot_contribution_step_completed",
      { duration_ms: Date.now() - this._stepShownAt },
    );
    this._goTo(this.steps[this.stepIndex() + 1], "forward");
  }

  back(): void {
    this._cancelAutoAdvance();
    if (this.isFirstStep() || this.phase() === "thanks") return;
    this._track("spot_contribution_step_back");
    this._goTo(this.steps[this.stepIndex() - 1], "back");
  }

  submit(): void {
    if (this.isSaving() || !this.hasName()) return;
    this._track("spot_contribution_step_completed", {
      duration_ms: Date.now() - this._stepShownAt,
    });
    this.save.emit(this.spot());
  }

  async close(): Promise<void> {
    this._cancelAutoAdvance();
    // Nothing typed yet: leave without asking.
    const spot = this.spot();
    const untouched =
      !this.hasName() &&
      !this.pinMoved() &&
      !this.hasOutline() &&
      !this.hasType() &&
      !this.hasAccess() &&
      !this.description() &&
      Object.keys(spot.amenities() ?? {}).length === 0;
    if (!untouched && !(await this._spotEditLeave.confirmDiscard())) return;
    this._finished = true;
    this._track("spot_contribution_abandoned", {
      duration_ms: Date.now() - this._stepShownAt,
    });
    this.discard.emit();
  }

  private _goTo(step: SpotStepperStep, direction: "forward" | "back"): void {
    this.direction.set(direction);
    this.step.set(step);
    this._onPhaseShown();
  }

  private _onPhaseShown(): void {
    this._stepShownAt = Date.now();
    const phase = this.phase();
    this.phaseChange.emit(phase);
    this._track("spot_contribution_step_viewed");
    afterNextRender(
      () => {
        // Typing the name is the whole step, so focus its field; otherwise
        // move focus to the new question so screen readers announce it.
        const nameInput = this._nameInput()?.nativeElement;
        if (phase === "name" && nameInput) {
          nameInput.focus({ preventScroll: true });
        } else {
          this._questionHeading()?.nativeElement.focus({ preventScroll: true });
        }
      },
      { injector: this._injector },
    );
  }

  private readonly _injector = inject(Injector);

  private _track(event: string, properties: Record<string, unknown> = {}): void {
    this._analytics.trackEvent(event, {
      flow_id: this.spot().creationSubmissionId,
      entry_point: this.entryPoint(),
      step: this.phase(),
      is_new_spot: true,
      ...properties,
    });
  }

  constructor() {
    afterNextRender(() => {
      this._track("spot_contribution_started");
      this._onPhaseShown();
    });
    // Analytics and focus for the thank-you sheet, which appears when the
    // host passes the saved Spot in.
    effect(() => {
      if (!this.savedSpot()) return;
      untracked(() => {
        this._finished = true;
        this._cancelAutoAdvance();
        this._track("spot_contribution_saved", {
          contribution_count: this.contributionCount(),
          has_outline: this.hasOutline(),
        });
        this._onPhaseShown();
      });
    });
    this._destroyRef.onDestroy(() => {
      this._cancelAutoAdvance();
      // Leaving any other way than saving or discarding (closing the panel,
      // navigating away) still ends the funnel.
      if (!this._finished && !this.savedSpot()) {
        this._track("spot_contribution_abandoned", {
          duration_ms: Date.now() - this._stepShownAt,
        });
      }
    });
  }
}
