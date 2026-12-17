import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  signal,
} from "@angular/core";
import { formatDate } from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from "@angular/material/dialog";
import { MatRadioButton, MatRadioGroup } from "@angular/material/radio";
import { RouterLink } from "@angular/router";
import type { DeclaredAgeBand } from "../../../db/schemas/UserSchema";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { PlatformService } from "../../services/platform.service";
import { EventsService } from "../../services/firebase/firestore/events.service";
import {
  AgeEligibilityService,
  AgeHold,
  MinimumAccountAge,
  SetAgeDeclarationResult,
} from "../../services/age-eligibility.service";
import {
  AgeBandChoice,
  ageBandLabel,
  ageBandOptions,
  regionName,
} from "./age-band-copy";

export interface AgeBandDialogData {
  current?: DeclaredAgeBand;
  /** A range from a platform age signal, offered as "Is this correct?". */
  suggested?: DeclaredAgeBand;
  /**
   * Apple says age rules apply and no Apple range is stored: explain, then
   * ask Apple for the range before suggesting it.
   */
  askApple?: boolean;
  /** Signed out: Apple's answer stays on this device; nothing is saved. */
  signedOut?: boolean;
  /**
   * The account is held (under 13, or below the minimum account age where
   * the person lives): show only the notice, with the date it will be
   * deleted.
   */
  held?: { hold: AgeHold; deletionDueMs: number };
}

type Step =
  | "apple"
  | "suggest"
  | "choose"
  | "confirm"
  | "under_13"
  | "platform_under_13"
  | "regional_minimum"
  | "cooldown"
  | "corrected"
  | "locked";

/** How long to wait for an Apple range to reach the profile. */
const SUGGESTION_WAIT_MS = 4000;

const RANK: Readonly<Record<AgeBandChoice, number>> = {
  under_13: -1,
  "13_to_15": 0,
  "16_to_17": 1,
  "18_plus": 2,
};

/** The lower of two ranges; either may be missing. */
function lowerBand(
  a: DeclaredAgeBand | undefined,
  b: DeclaredAgeBand | undefined,
): DeclaredAgeBand | undefined {
  if (!a || !b) return a ?? b;
  return RANK[b] < RANK[a] ? b : a;
}

/**
 * Sets or changes the self-declared age band in two steps, so a misclick
 * cannot change it: choose, then confirm a summary of the effect. With a
 * platform age signal, its range is offered first ("Is this correct?"), and
 * where Apple's age rules apply, Apple is asked after a short explanation.
 * Under 13 suspends the account; it is deleted after 30 days. So does a
 * range below the minimum account age where the person lives, which the
 * confirmation names before saving.
 */
@Component({
  selector: "app-age-band-dialog",
  imports: [
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatIcon,
    MatRadioButton,
    MatRadioGroup,
    RouterLink,
  ],
  templateUrl: "./age-band-dialog.component.html",
  styleUrl: "./age-band-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgeBandDialogComponent {
  private readonly ageEligibility = inject(AgeEligibilityService);
  private readonly ageAssurance = inject(AgeAssuranceService);
  private readonly events = inject(EventsService);
  private readonly dialogRef = inject(
    MatDialogRef<AgeBandDialogComponent, SetAgeDeclarationResult | undefined>,
  );
  private readonly locale = inject(LOCALE_ID);
  readonly data = inject<AgeBandDialogData>(MAT_DIALOG_DATA, {
    optional: true,
  }) ?? {};

  readonly options = ageBandOptions();
  readonly choice = signal<AgeBandChoice | null>(null);
  readonly suggested = signal<DeclaredAgeBand | undefined>(this.data.suggested);
  /**
   * The range Apple or Google report for the account. The lower age always
   * wins, so a range above it would change nothing: those choices are off.
   * Signed out there is no account range.
   */
  readonly storeBand: DeclaredAgeBand | undefined = this.data.signedOut
    ? undefined
    : this.ageEligibility.storeBand();
  /** "Apple" or "Google Play", for the line that explains the limit. */
  readonly reportingStore =
    this.ageEligibility.storeSource() === "google" ? "Google Play" : "Apple";
  /**
   * The range PK Spot assumes now: the lower of the chosen one and the
   * store's. Changes and their warnings are measured from this one.
   */
  readonly current: DeclaredAgeBand | undefined = lowerBand(
    this.data.current,
    this.storeBand,
  );
  /** Choices above the store's range are off (see `storeBand`). */
  readonly limitedByStore =
    this.storeBand !== undefined && this.storeBand !== "18_plus";
  readonly step = signal<Step>(
    this.data.held
      ? holdStep(this.data.held.hold)
      : this.data.askApple
        ? "apple"
        : this.data.suggested
          ? "suggest"
          : "choose",
  );
  /** "Google Play" or "Apple", for a hold Apple or Google placed. */
  readonly storeName =
    this.data.held?.hold.kind === "platform" && this.data.held.hold.store === "apple"
      ? "Apple"
      : "Google Play";
  /**
   * The store this device can ask again to undo a declared under 13: Apple
   * on iPhone, Google Play on Android, none on the web.
   */
  readonly deviceStore = (() => {
    const platform = inject(PlatformService).getPlatform();
    return platform === "ios" ? "Apple" : platform === "android" ? "Google Play" : null;
  })();
  readonly supportEmail = "support@pkspot.app";
  /**
   * The minimum account age where the person is, once looked up: for a
   * minimum-age hold, or to warn before a range below it is saved.
   */
  readonly minimum = signal<MinimumAccountAge | undefined>(
    this.data.held?.hold.kind === "regional"
      ? {
          band: "16_to_17",
          region: this.data.held.hold.region,
          age: this.data.held.hold.minimumAge,
        }
      : undefined,
  );
  private minimumLookup: Promise<MinimumAccountAge | undefined> | undefined;
  readonly regionLabel = computed(() =>
    regionName(this.minimum()?.region ?? "", this.locale),
  );
  /** The chosen range is below the minimum account age where the person is. */
  readonly belowMinimum = computed(() => {
    const choice = this.choice();
    const minimum = this.minimum();
    return (
      !!choice &&
      !!minimum &&
      choice !== "under_13" &&
      RANK[choice] < RANK[minimum.band]
    );
  });
  readonly saving = signal(false);
  readonly confirming = signal(false);
  readonly notConfirmed = signal(false);
  readonly correctedLabel = signal("");
  readonly failed = signal(false);
  readonly retryDate = signal("");
  readonly retryTime = signal("");
  readonly deletionDate = signal(
    this.data.held
      ? formatDate(this.data.held.deletionDueMs, "longDate", this.locale)
      : "",
  );
  readonly suggestedLabel = computed(() => ageBandLabel(this.suggested()));

  readonly choiceLabel = computed(() => ageBandLabel(this.choice() ?? undefined));
  readonly currentLabel = ageBandLabel(this.current);
  readonly storeLabel = ageBandLabel(this.storeBand);
  /** The change closes 18+ features that are open now. */
  readonly closesAdultFeatures = computed(() => {
    const choice = this.choice();
    return this.current === "18_plus" && !!choice && choice !== "18_plus";
  });
  /**
   * Whether the person has public community events, which a lower range
   * unlists. Asked only when they are 18+ now; unknown (a failed read) counts
   * as yes, so the warning shows rather than goes missing.
   */
  private readonly hasPublicCommunityEvents = signal(false);
  readonly unlistsCommunityEvents = computed(
    () => this.closesAdultFeatures() && this.hasPublicCommunityEvents(),
  );
  /**
   * A range under 16 ends the person's follows: following and being
   * followed are for 16 and over. Said only when there are some to lose.
   */
  readonly removesFollows = computed(
    () =>
      this.choice() === "13_to_15" &&
      !this.belowMinimum() &&
      this.ageEligibility.hasFollows(),
  );
  /** A checked store age on this account is at least the chosen range. */
  private checkedAgeAllows(choice: AgeBandChoice): boolean {
    const checked = this.ageEligibility.checkedBand();
    return !!this.deviceStore && !!checked && RANK[choice] <= RANK[checked];
  }

  readonly raises = computed(() => {
    const choice = this.choice();
    return (
      !!choice &&
      !!this.current &&
      RANK[choice] > RANK[this.current]
    );
  });

  constructor() {
    if (this.data.held) this.ageEligibility.noteHoldNoticeShown();
    if (this.current === "18_plus" && !this.data.signedOut) {
      this.events.hasMyPublicCommunityEvents().then(
        (has) => this.hasPublicCommunityEvents.set(has),
        (error: unknown) => {
          console.warn("[AgeBandDialog] Could not check community events", error);
          this.hasPublicCommunityEvents.set(true);
        },
      );
    }
  }

  /** Asks Apple for the age range, then offers it for confirmation. */
  async askApple(): Promise<void> {
    if (this.saving()) return;
    this.saving.set(true);
    if (this.data.signedOut) {
      try {
        await this.ageAssurance.requestDeviceAppleAgeRange();
      } catch (error) {
        console.warn("[AgeBandDialog] Apple age range unavailable", error);
      }
      this.dialogRef.close(undefined);
      return;
    }
    try {
      await this.ageAssurance.recheckNativeAgePolicyForCurrentUser();
      const deadline = Date.now() + SUGGESTION_WAIT_MS;
      while (!this.ageEligibility.suggestedBand() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    } catch (error) {
      console.warn("[AgeBandDialog] Apple age range unavailable", error);
    } finally {
      this.saving.set(false);
    }
    const suggestion = this.ageEligibility.suggestedBand();
    this.suggested.set(suggestion);
    this.step.set(suggestion ? "suggest" : "choose");
  }

  /**
   * "Yes, that's correct": the confirmation itself, so it saves at once,
   * unless the range is below the minimum account age where the person is
   * or ends their follows; then the confirmation says what happens first.
   */
  async acceptSuggestion(): Promise<void> {
    const suggestion = this.suggested();
    if (!suggestion || this.saving()) return;
    this.choice.set(suggestion);
    await this.lookUpMinimum(suggestion);
    if (this.belowMinimum() || this.removesFollows()) {
      this.step.set("confirm");
      return;
    }
    void this.confirm();
  }

  async continue(): Promise<void> {
    const choice = this.choice();
    if (!choice || this.saving()) return;
    if (this.aboveStore(choice)) return;
    if (choice === this.current) {
      this.dialogRef.close(undefined);
      return;
    }
    await this.lookUpMinimum(choice);
    this.step.set("confirm");
  }

  /** A range above the one Apple or Google report: not selectable. */
  aboveStore(choice: AgeBandChoice): boolean {
    return (
      this.storeBand !== undefined && RANK[choice] > RANK[this.storeBand]
    );
  }

  /**
   * Looks up the minimum account age once, only for a range it can affect
   * (13 to 17). A failed lookup warns about nothing; the server decides.
   */
  private async lookUpMinimum(choice: AgeBandChoice): Promise<void> {
    if (
      this.data.signedOut ||
      choice === "under_13" ||
      choice === "18_plus" ||
      this.minimum()
    ) {
      return;
    }
    this.saving.set(true);
    try {
      this.minimumLookup ??= this.ageEligibility
        .minimumAccountAgeHere()
        .catch(() => undefined);
      this.minimum.set(await this.minimumLookup);
    } finally {
      this.saving.set(false);
    }
  }

  /** Shows the notice for the account's hold. */
  private showHold(deletionDueMs: number, hold: AgeHold | undefined): void {
    this.deletionDate.set(formatDate(deletionDueMs, "longDate", this.locale));
    if (hold?.kind === "regional") {
      this.minimum.set({
        band: this.minimum()?.band ?? "16_to_17",
        region: hold.region || this.minimum()?.region || "",
        age: hold.minimumAge,
      });
    }
    this.step.set(holdStep(hold ?? { kind: "declared" }));
    this.ageEligibility.noteHoldNoticeShown();
  }

  async confirm(): Promise<void> {
    const choice = this.choice();
    if (!choice || this.saving()) return;
    this.saving.set(true);
    this.failed.set(false);
    try {
      let result = await this.ageEligibility.declare(choice);
      if (!result.ok && result.reason === "cooldown" && this.checkedAgeAllows(choice)) {
        // Apple or Google already confirmed an age that allows this range,
        // but before the last choice. A new reading lifts the wait, so a
        // wrong choice can be corrected at once.
        try {
          await this.ageAssurance.recheckNativeAgePolicyForCurrentUser();
          result = await this.ageEligibility.declare(choice);
        } catch (error) {
          console.warn("[AgeBandDialog] Could not check the age again", error);
        }
      }
      if (!result.ok) {
        if (result.reason === "cooldown") {
          this.retryDate.set(formatDate(result.retry_at_ms, "longDate", this.locale));
          this.retryTime.set(formatDate(result.retry_at_ms, "shortTime", this.locale));
        }
        // A held account cannot change its range by choosing; it gets the
        // hold notice, which offers the store check instead.
        const due =
          result.reason === "locked" ? this.ageEligibility.deletionDueMs() : undefined;
        if (due !== undefined) {
          this.showHold(due, this.ageEligibility.hold());
          return;
        }
        this.step.set(result.reason);
        return;
      }
      if (result.deletion_due_raw_ms !== undefined) {
        const minimum = this.minimum();
        this.showHold(
          result.deletion_due_raw_ms,
          result.hold_reason === "regional_minimum_age"
            ? {
                kind: "regional",
                region: minimum?.region ?? "",
                minimumAge: minimum?.age ?? 16,
              }
            : { kind: "declared" },
        );
        return;
      }
      this.dialogRef.close(result);
    } catch (error) {
      console.warn("[AgeBandDialog] Could not save the age range", error);
      this.failed.set(true);
    } finally {
      this.saving.set(false);
    }
  }

  /**
   * Undoes a declared under 13 or a minimum-age hold: reads the age range
   * again from Apple or Google on this device, then asks the server, which
   * accepts only a parent-set or checked range that is old enough, read just
   * now.
   */
  async confirmAge(): Promise<void> {
    if (this.confirming() || !this.deviceStore) return;
    this.confirming.set(true);
    this.notConfirmed.set(false);
    this.failed.set(false);
    try {
      await this.ageAssurance.recheckNativeAgePolicyForCurrentUser();
      const result = await this.ageEligibility.confirmAgeAfterHold();
      if (result.ok) {
        this.correctedLabel.set(ageBandLabel(result.band));
        this.step.set("corrected");
      } else {
        this.notConfirmed.set(true);
      }
    } catch (error) {
      console.warn("[AgeBandDialog] Could not confirm the age", error);
      this.failed.set(true);
    } finally {
      this.confirming.set(false);
    }
  }
}

/** The notice step for a hold. */
function holdStep(hold: AgeHold): Step {
  if (hold.kind === "platform") return "platform_under_13";
  if (hold.kind === "regional") return "regional_minimum";
  return "under_13";
}
