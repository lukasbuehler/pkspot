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
import { OsmDataService } from "../../services/osm-data.service";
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

/**
 * After a pick moves on by itself, taps on the next question's buttons are
 * ignored this long. Its Skip sits where the Next of the last question was,
 * so a late tap would otherwise skip it.
 */
const TAP_GUARD_MS = 400;

/** How close a toilet or drinking water on the map must be to be pointed out. */
const AMENITY_HINT_RADIUS_METERS = 50;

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
 * path. The stepper moves on to the optional photos and rating right away
 * while the save runs. Both need the Spot's ID, so photos upload and the
 * rating is sent once the host passes the saved Spot back. The thank-you
 * then shows what the new Spot did for the person's standing. If the save
 * fails, the stepper goes back to the last question.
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
  private readonly _osm = inject(OsmDataService);
  private readonly _host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _injector = inject(Injector);

  /** The draft the map shows. Every answer writes into it. */
  readonly spot = input.required<LocalSpot>();
  /** The Spot as saved. Setting it moves on to the optional asks. */
  readonly savedSpot = input<Spot | null>(null);
  /** True while the host saves; locks the save button. */
  readonly isSaving = input(false);
  /** Counts failed saves; each new failure sends the stepper back to the last question. */
  readonly saveFailures = input(0);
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
  readonly isSaved = computed(() => this.savedSpot() !== null);
  /** The save was sent; it may still be running. */
  private readonly _submitted = signal(false);
  /** Past the questions: the save was sent, or the Spot is already saved. */
  readonly isSubmitted = computed(() => this.isSaved() || this._submitted());
  /**
   * What follows the save. Closing early with "Add Spot" goes straight to
   * the thanks, since the person wanted to be done.
   */
  readonly afterSave = linkedSignal<boolean, SpotStepperAfterSave>({
    source: this.isSubmitted,
    computation: () => {
      if (this._skipFollowUps) return "thanks";
      const initial = untracked(this.initialStep);
      return isSpotStepperStep(initial) ? "media" : initial;
    },
  });
  readonly phase = computed<SpotStepperPhase>(() =>
    this.isSubmitted() ? this.afterSave() : this.step(),
  );
  /** The last save failed; shown on the last question. */
  readonly saveFailed = signal(false);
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
    return phase === "rating" || (!this.isSubmitted() && this.stepIndex() > 0);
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
  private _autoAdvancedAt = 0;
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

  /**
   * The Skip or Next button as it was before a pick. A pick moves on by
   * itself, so the button keeps its label until the question changes instead
   * of turning into a Next that invites a tap.
   */
  private readonly _heldSkip = signal<boolean | null>(null);
  readonly showSkip = computed(() => this._heldSkip() ?? this.isSkip());

  pickType(change: MatSelectionListChange): void {
    const value = change.options[0]?.value as SpotTypes | undefined;
    if (!value) return;
    this._holdHintButton();
    this.spot().type.set(value);
    this._advanceAfterPick();
  }

  pickAccess(change: MatSelectionListChange): void {
    const value = change.options[0]?.value as SpotAccess | undefined;
    if (!value) return;
    this._holdHintButton();
    this.spot().access.set(value);
    this._advanceAfterPick();
  }

  /** Skip or Next on the type and access questions. */
  tapNext(): void {
    if (Date.now() - this._autoAdvancedAt < TAP_GUARD_MS) return;
    this.next();
  }

  private _holdHintButton(): void {
    if (this._heldSkip() === null) this._heldSkip.set(this.isSkip());
  }

  private _advanceAfterPick(): void {
    if (this._autoAdvance !== null) clearTimeout(this._autoAdvance);
    const from = this.step();
    this._autoAdvance = setTimeout(() => {
      this._autoAdvance = null;
      if (this.step() !== from) return;
      this._autoAdvancedAt = Date.now();
      this.next();
    }, AUTO_ADVANCE_MS);
  }

  private _cancelAutoAdvance(): void {
    this._heldSkip.set(null);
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

  /**
   * Toilets and drinking water the map's OpenStreetMap layer already shows
   * within 50 m of the pin. They are only pointed out, never ticked: the
   * person says what the Spot has, and nothing from OpenStreetMap is saved
   * with it. Uses tiles already loaded, so it never fetches.
   */
  readonly amenityHints = computed<ReadonlySet<keyof AmenitiesMap>>(() => {
    if (this.step() !== "details") return new Set();
    const shown = new Set(amenityExamplesForType(this.type()));
    const near = this._osm.loadedAmenitiesNear(
      this.spot().location(),
      AMENITY_HINT_RADIUS_METERS,
    );
    return new Set([...near.keys()].filter((key) => shown.has(key)));
  });
  readonly hintsToilet = computed(() => this.amenityHints().has("wc"));
  readonly hintsWater = computed(() => this.amenityHints().has("drinking_water"));

  toggleAmenity(key: keyof AmenitiesMap): void {
    const spot = this.spot();
    const next = toggleAmenity(spot.amenities(), key);
    spot.amenities.set(next);
    if (next[key] === true && this.amenityHints().has(key)) {
      this._track("spot_contribution_amenity_hint_used", { amenity: key });
    }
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

  /** Upload was tapped before the save finished; it starts once it has. */
  readonly photosWaitForSave = signal(false);

  uploadPhotos(): void {
    const upload = this._mediaUpload();
    if (!upload || this.photosUploading() || this.photosWaitForSave()) return;
    if (!this.isSaved()) {
      this.photosWaitForSave.set(true);
      return;
    }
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

  /** A rating given before the save finished; it is sent once it has. */
  private _queuedRating = 0;

  async saveRating(): Promise<void> {
    const spot = this.savedSpot();
    const rating = this.rating();
    if (!rating || this.isRatingSaving()) return;
    if (!spot) {
      // The rating needs the Spot's ID, so send it once the save is done
      // and move on now.
      this._queuedRating = rating;
      this.next();
      return;
    }
    this.isRatingSaving.set(true);
    this.ratingFailed.set(false);
    try {
      await this._sendRating(spot, rating);
      this.next();
    } catch (error) {
      console.error("Could not save the rating for the new Spot", error);
      this.ratingFailed.set(true);
    } finally {
      this.isRatingSaving.set(false);
    }
  }

  private async _sendRating(spot: Spot, rating: number): Promise<void> {
    const uid = this._auth.user.uid;
    if (!uid) throw new Error("Not signed in");
    await this._reviews.updateSpotReview({
      spot: { id: spot.id, name: this.name() },
      user: { uid, display_name: this._auth.user.data?.displayName ?? "" },
      rating,
    });
    this._track("spot_contribution_rated", { rating });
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

  /** Done was tapped before the save finished; the stepper closes once it has. */
  readonly finishWhenSaved = signal(false);

  finish(): void {
    const spot = this.savedSpot();
    if (!spot) {
      if (this.isSubmitted()) this.finishWhenSaved.set(true);
      return;
    }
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
    if (this.isSubmitted()) {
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
    if (this.isSubmitted()) {
      this._showAfterSave("media", "back");
      return;
    }
    this._goTo(this.steps[this.stepIndex() - 1], "back");
  }

  /**
   * Sends the save and moves on to the optional asks at once, so the person
   * does not wait for the server.
   */
  submit(): void {
    if (this.isSaving() || !this.hasName() || this.isSubmitted()) return;
    this._track("spot_contribution_step_completed", {
      duration_ms: Date.now() - this._stepShownAt,
    });
    this._finished = true;
    this.saveFailed.set(false);
    this.save.emit(this.spot());
    this.direction.set("forward");
    this._submitted.set(true);
    this._onPhaseShown();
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
    if (this.isSubmitted()) {
      // Still saving: show the thanks and close once the Spot is saved.
      this.finishWhenSaved.set(true);
      if (this.phase() !== "thanks") this._showAfterSave("thanks", "forward");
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
    this._heldSkip.set(null);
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
    if (phase === "details" && this.amenityHints().size > 0) {
      this._track("spot_contribution_amenity_hint_shown", {
        amenities: [...this.amenityHints()],
      });
    }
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

  private _onSaved(saved: Spot): void {
    this._finished = true;
    this._cancelAutoAdvance();
    this._track("spot_contribution_saved", {
      contribution_count: countSpotContribution(this.spot()),
      has_outline: this.hasOutline(),
      via_leave_prompt: this._skipFollowUps,
    });
    if (this.photosWaitForSave()) {
      this.photosWaitForSave.set(false);
      // Let the upload see the new Spot's ID before it starts.
      afterNextRender(() => void this._mediaUpload()?.uploadStaged(), {
        injector: this._injector,
      });
    }
    const rating = this._queuedRating;
    if (rating) {
      this._queuedRating = 0;
      this._sendRating(saved, rating).catch((error) => {
        console.error("Could not save the rating for the new Spot", error);
        this._track("spot_contribution_rating_failed", { rating });
      });
    }
    if (this.finishWhenSaved()) this.finish();
  }

  private _onSaveFailed(): void {
    if (!this._submitted() || this.isSaved()) return;
    this._submitted.set(false);
    this._finished = false;
    this._skipFollowUps = false;
    this._queuedRating = 0;
    this.photosWaitForSave.set(false);
    this.finishWhenSaved.set(false);
    this.saveFailed.set(true);
    this.direction.set("back");
    this.step.set("details");
    this._onPhaseShown();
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
    // Once the host passes the saved Spot in, do what waited for its ID.
    effect(() => {
      const saved = this.savedSpot();
      if (!saved) return;
      untracked(() => this._onSaved(saved));
    });
    // A failed save goes back to the last question with the answers kept.
    effect(() => {
      if (this.saveFailures() === 0) return;
      untracked(() => this._onSaveFailed());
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
