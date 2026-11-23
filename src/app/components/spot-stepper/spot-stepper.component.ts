import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  resource,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { rxResource } from "@angular/core/rxjs-interop";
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
import { LocaleCode } from "../../../db/models/Interfaces";
import { languageCodes } from "../../../scripts/Languages";
import { AmenitiesMap } from "../../../db/schemas/Amenities";
import { StorageBucket } from "../../../db/schemas/Media";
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
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { MediaUploadStatusService } from "../../services/firebase/firestore/media-upload-status.service";
import { SpotReviewsService } from "../../services/firebase/firestore/spot-reviews.service";
import { createLazyDialogOpener } from "../../utils/create-lazy-dialog-opener";
import { ResizeObserverDirective } from "../../directives/resize-observer.directive";
import { OPTIONAL_MEDIA_CROP_POLICY } from "../crop-image/image-crop-policy";
import {
  MediaUpload,
  type MediaUploadEvent,
} from "../media-upload/media-upload.component";
import type { SpotAmenitiesDialogComponent } from "../spot-amenities-dialog/spot-amenities-dialog.component";
import type { SelectLanguageDialogComponent } from "../select-language-dialog/select-language-dialog.component";
import { askSpotStepperLeave } from "./spot-stepper-leave-dialog/spot-stepper-leave-dialog.component";
import { SpotStepperRewardsService } from "./spot-stepper-rewards.service";
import { SpotStepperThanksComponent } from "./spot-stepper-thanks/spot-stepper-thanks.component";
import { NO_SPOT_STEPPER_REWARDS } from "./spot-stepper-rewards";
import {
  SPOT_NAME_MAX_LENGTH,
  SPOT_STEPPER_FOLLOW_UPS,
  SPOT_STEPPER_STEPS,
  SpotStepperAfterSave,
  SpotStepperPhase,
  SpotStepperStep,
  amenityExamplesForType,
  countSpotContribution,
  draftSpotDescription,
  draftSpotName,
  isSpotStepperStep,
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
  SpotTypes.SportsComplex,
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

/** Image types the Spot photo upload accepts, as in the Spot details. */
const PHOTO_MIME_TYPES = ["image/jpg", "image/jpeg", "image/png"];

/** A language's own name, such as "Deutsch", for labelling name fields. */
function languageName(locale: LocaleCode): string {
  const language = languageCodes[locale];
  return language?.name_native ?? language?.name_english ?? locale;
}

/** Questions plus optional asks, for the progress bar. */
const PROGRESS_STEPS = SPOT_STEPPER_STEPS.length + SPOT_STEPPER_FOLLOW_UPS.length;

/**
 * Guides someone through adding a new Spot, one question per step: name,
 * exact location (and optionally an outline), type, access, and what they
 * know about it. Every answer writes straight into the draft `LocalSpot` the
 * map shows, so the pin and outline the person moves on the map are the ones
 * that get saved.
 *
 * The Spot is saved once, after the last question, through the host's save
 * path. The host then passes the saved Spot back, and the stepper asks for
 * photos and a rating (both optional, as both need the Spot's ID) before it
 * thanks the person with what the new Spot did for their standing.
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
    MediaUpload,
    ResizeObserverDirective,
    SpotStepperThanksComponent,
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
  private readonly _auth = inject(AuthenticationService);
  private readonly _dialog = inject(MatDialog);
  private readonly _spotEditLeave = inject(SpotEditLeaveService);
  private readonly _mediaUploadStatus = inject(MediaUploadStatusService);
  private readonly _reviews = inject(SpotReviewsService);
  private readonly _rewards = inject(SpotStepperRewardsService);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);

  /** The draft the map shows. Every answer writes into it. */
  readonly spot = input.required<LocalSpot>();
  /** The Spot as saved. Setting it moves on to the optional asks. */
  readonly savedSpot = input<Spot | null>(null);
  /** True while the host saves; locks the save button. */
  readonly isSaving = input(false);
  /** Where the flow starts (visual tests open a later step directly). */
  readonly initialStep = input<SpotStepperPhase>("name");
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
  /** The person is finished; show the new Spot. */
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
  protected readonly photoMimeTypes = PHOTO_MIME_TYPES;
  protected readonly photoFolder = StorageBucket.SpotPictures;
  protected readonly photoCropPolicy = OPTIONAL_MEDIA_CROP_POLICY;
  protected readonly stars = [1, 2, 3, 4, 5] as const;
  protected readonly starLabels = this.stars.map((count) =>
    count === 1
      ? $localize`:@@spot_review.star_one:1 star`
      : $localize`:@@spot_review.star_many:${count}:count: stars`,
  );

  // -- Steps -----------------------------------------------------------------

  /** The question on screen. Starts over when another draft is passed in. */
  readonly step = linkedSignal<LocalSpot, SpotStepperStep>({
    source: this.spot,
    computation: () => {
      const initial = untracked(this.initialStep);
      return isSpotStepperStep(initial) ? initial : "details";
    },
  });
  /**
   * What follows the save. Closing early with "Add Spot" goes straight to
   * the thanks, since the person wanted to be done.
   */
  readonly afterSave = linkedSignal<Spot | null, SpotStepperAfterSave>({
    source: this.savedSpot,
    computation: () => {
      if (this._skipFollowUps) return "thanks";
      const initial = untracked(this.initialStep);
      return isSpotStepperStep(initial) ? "media" : initial;
    },
  });
  readonly phase = computed<SpotStepperPhase>(() =>
    this.savedSpot() ? this.afterSave() : this.step(),
  );
  readonly isSaved = computed(() => this.savedSpot() !== null);
  readonly stepIndex = computed(() => this.steps.indexOf(this.step()));
  readonly stepNumber = computed(() => this.stepIndex() + 1);
  readonly progress = computed(() => {
    const phase = this.phase();
    if (phase === "thanks") return 100;
    const index = isSpotStepperStep(phase)
      ? this.stepIndex()
      : SPOT_STEPPER_STEPS.length + SPOT_STEPPER_FOLLOW_UPS.indexOf(phase);
    return Math.round((index / PROGRESS_STEPS) * 100);
  });
  /** The back arrow: the first question and the photo ask have nothing before. */
  readonly canGoBack = computed(() => {
    const phase = this.phase();
    return phase === "rating" || (!this.isSaved() && this.stepIndex() > 0);
  });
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
  private _skipFollowUps = false;

  // -- Name ------------------------------------------------------------------

  readonly name = computed(() => draftSpotName(this.spot()));
  readonly hasName = computed(() => this.name().length > 0);

  /** The language the main name is saved in, shown on its field. */
  readonly nameLanguage = computed(() => languageName(this.spot().locale));

  setName(value: string): void {
    this.setNameTranslation(this.spot().locale, value);
  }

  /** Languages added for the name that have no text yet, so their fields stay. */
  private readonly _addedNameLocales = linkedSignal<LocalSpot, LocaleCode[]>({
    source: this.spot,
    computation: () => [],
  });

  /** Optional names in other languages, in the order they were added. */
  readonly nameTranslations = computed(() => {
    const spot = this.spot();
    const names = spot.names();
    const locales = new Set<LocaleCode>([
      ...(Object.keys(names) as LocaleCode[]).filter((locale) => locale !== spot.locale),
      ...this._addedNameLocales(),
    ]);
    return [...locales].map((locale) => ({
      locale,
      language: languageName(locale),
      text: names[locale]?.text ?? "",
    }));
  });

  setNameTranslation(locale: LocaleCode, value: string): void {
    const spot = this.spot();
    const text = value.slice(0, SPOT_NAME_MAX_LENGTH);
    spot.names.set(withLocaleText(spot.names(), locale, text.trim() ? text : ""));
  }

  removeNameTranslation(locale: LocaleCode): void {
    this.setNameTranslation(locale, "");
    this._addedNameLocales.update((locales) => locales.filter((l) => l !== locale));
  }

  readonly addNameTranslation = createLazyDialogOpener(
    async () =>
      (await import("../select-language-dialog/select-language-dialog.component"))
        .SelectLanguageDialogComponent,
    (component) => this._showLanguageDialog(component),
    inject(DestroyRef),
  );

  private _showLanguageDialog(
    dialogComponent: typeof SelectLanguageDialogComponent,
  ): void {
    const spot = this.spot();
    const taken = [spot.locale, ...this.nameTranslations().map((t) => t.locale)];
    this._dialog
      .open(dialogComponent, {
        data: { locale: null, mode: "add", excludeLocales: taken },
        maxWidth: "95vw",
        width: "400px",
      })
      .afterClosed()
      .subscribe((locale: LocaleCode | null | undefined) => {
        if (!locale || taken.includes(locale)) return;
        this._addedNameLocales.update((locales) => [...locales, locale]);
        this._track("spot_contribution_name_translation_added", { locale });
      });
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

  // -- Photos (optional, after the save) -------------------------------------

  private readonly _mediaUpload = viewChild(MediaUpload);
  readonly photosUploading = signal(false);
  /** Photos sent for the new Spot in this flow. */
  readonly photosAdded = signal(0);
  readonly hasStagedPhotos = computed(
    () => this._mediaUpload()?.hasPendingMedia() ?? false,
  );
  readonly hasIncompletePhotoCrop = computed(
    () => this._mediaUpload()?.hasIncompleteRequiredCrop() ?? false,
  );

  uploadPhotos(): void {
    const upload = this._mediaUpload();
    if (!upload || this.photosUploading()) return;
    void upload.uploadStaged();
  }

  onPhotosUploaded(events: MediaUploadEvent[]): void {
    const spotId = this.savedSpot()?.id;
    if (!spotId) return;
    for (const event of events) {
      if (!event.uploadId) continue;
      this._mediaUploadStatus.trackLocalUpload({
        uploadId: event.uploadId,
        targetKind: event.targetKind ?? "spot",
        targetId: event.targetId ?? spotId,
        type: event.type,
        publicUrl: event.src,
        previewSrc: event.previewSrc,
      });
    }
    this.photosAdded.update((count) => count + events.length);
    this._track("spot_contribution_media_added", { media_count: events.length });
    if (!this.hasStagedPhotos()) this.next();
  }

  // -- Rating (optional, after the save) -------------------------------------

  readonly rating = signal(0);
  readonly hoverRating = signal(0);
  readonly shownRating = computed(() => this.hoverRating() || this.rating());
  readonly isRatingSaving = signal(false);
  readonly ratingFailed = signal(false);

  async saveRating(): Promise<void> {
    const spot = this.savedSpot();
    const rating = this.rating();
    const uid = this._auth.user.uid;
    const displayName = this._auth.user.data?.displayName;
    if (!spot || !rating || !uid || this.isRatingSaving()) return;
    this.isRatingSaving.set(true);
    this.ratingFailed.set(false);
    try {
      await this._reviews.updateSpotReview({
        spot: { id: spot.id, name: this.name() },
        user: { uid, display_name: displayName ?? "" },
        rating,
      });
      this._track("spot_contribution_rated", { rating });
      this.next();
    } catch (error) {
      console.error("Could not save the rating for the new Spot", error);
      this.ratingFailed.set(true);
    } finally {
      this.isRatingSaving.set(false);
    }
  }

  // -- Thank-you sheet -------------------------------------------------------

  /** The person's standing before the save, to show what the Spot changed. */
  private readonly _baseline = resource({
    params: () => this._auth.user.uid ?? undefined,
    loader: ({ params: uid }) => this._rewards.baseline(uid),
  });

  private readonly _rewardsResource = rxResource({
    params: () => {
      const saved = this.savedSpot();
      if (!saved) return undefined;
      const baseline = this._baseline.hasValue() ? this._baseline.value() : null;
      return { spotId: saved.id, baseline };
    },
    stream: ({ params }) => this._rewards.rewards$(params.spotId, params.baseline),
  });

  readonly rewards = computed(() =>
    this._rewardsResource.hasValue()
      ? this._rewardsResource.value()
      : NO_SPOT_STEPPER_REWARDS,
  );

  finish(): void {
    const spot = this.savedSpot();
    if (!spot) return;
    this._track("spot_contribution_finished", {
      media_count: this.photosAdded(),
      rated: this.rating() > 0,
      earned_badge: this.rewards().creator?.badge.earned?.id ?? null,
    });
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
    const phase = this.phase();
    if (this.isSaved()) {
      if (phase === "thanks") return;
      const skipped =
        (phase === "media" && this.photosAdded() === 0) ||
        (phase === "rating" && this.rating() === 0);
      this._track(
        skipped ? "spot_contribution_step_skipped" : "spot_contribution_step_completed",
        { duration_ms: Date.now() - this._stepShownAt },
      );
      this._showAfterSave(phase === "media" ? "rating" : "thanks", "forward");
      return;
    }
    if (!this.canContinue()) return;
    if (phase === "details") {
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
    if (!this.canGoBack()) return;
    this._track("spot_contribution_step_back");
    if (this.isSaved()) {
      this._showAfterSave("media", "back");
      return;
    }
    this._goTo(this.steps[this.stepIndex() - 1], "back");
  }

  submit(): void {
    if (this.isSaving() || !this.hasName() || this.isSaved()) return;
    this._track("spot_contribution_step_completed", {
      duration_ms: Date.now() - this._stepShownAt,
    });
    this.save.emit(this.spot());
  }

  /**
   * Closes the stepper. A saved Spot just finishes. A draft that already has
   * a name and a place (past the location question) is offered to be added
   * as it is; an earlier draft is discarded after the usual check.
   */
  async close(): Promise<void> {
    this._cancelAutoAdvance();
    if (this.isSaved()) {
      this.finish();
      return;
    }
    if (this.hasName() && this.stepIndex() > this.steps.indexOf("location")) {
      const choice = await askSpotStepperLeave(this._dialog, { name: this.name() });
      this._track("spot_contribution_leave_prompted", { choice });
      if (choice === "keep") return;
      if (choice === "add") {
        this._skipFollowUps = true;
        this.submit();
        return;
      }
      this._discard();
      return;
    }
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
    this._discard();
  }

  private _discard(): void {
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

  private _showAfterSave(
    phase: SpotStepperAfterSave,
    direction: "forward" | "back",
  ): void {
    this.direction.set(direction);
    this.afterSave.set(phase);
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
    // Analytics and focus once the host passes the saved Spot in.
    effect(() => {
      if (!this.savedSpot()) return;
      untracked(() => {
        this._finished = true;
        this._cancelAutoAdvance();
        this._track("spot_contribution_saved", {
          contribution_count: countSpotContribution(this.spot()),
          has_outline: this.hasOutline(),
          via_leave_prompt: this._skipFollowUps,
        });
        this.direction.set("forward");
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
