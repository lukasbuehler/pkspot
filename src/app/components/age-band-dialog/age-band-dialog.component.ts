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
  SetAgeDeclarationResult,
} from "../../services/age-eligibility.service";
import { AgeBandChoice, ageBandLabel, ageBandOptions } from "./age-band-copy";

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
   * The account is held as under 13: show only the notice, with the date it
   * will be deleted.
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

/**
 * Sets or changes the self-declared age band in two steps, so a misclick
 * cannot change it: choose, then confirm a summary of the effect. With a
 * platform age signal, its range is offered first ("Is this correct?"), and
 * where Apple's age rules apply, Apple is asked after a short explanation.
 * Under 13 suspends the account; it is deleted after 30 days.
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
  readonly step = signal<Step>(
    this.data.held
      ? this.data.held.hold.kind === "platform"
        ? "platform_under_13"
        : "under_13"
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
  readonly currentLabel = ageBandLabel(this.data.current);
  /** The change closes 18+ features that are open now. */
  readonly closesAdultFeatures = computed(() => {
    const choice = this.choice();
    return this.data.current === "18_plus" && !!choice && choice !== "18_plus";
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
  readonly raises = computed(() => {
    const choice = this.choice();
    return (
      !!choice &&
      !!this.data.current &&
      RANK[choice] > RANK[this.data.current]
    );
  });

  constructor() {
    if (this.data.current === "18_plus" && !this.data.signedOut) {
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

  /** "Yes, that's correct": the confirmation itself, so it saves at once. */
  acceptSuggestion(): void {
    const suggestion = this.suggested();
    if (!suggestion) return;
    this.choice.set(suggestion);
    void this.confirm();
  }

  continue(): void {
    const choice = this.choice();
    if (!choice) return;
    if (choice === this.data.current) {
      this.dialogRef.close(undefined);
      return;
    }
    this.step.set("confirm");
  }

  async confirm(): Promise<void> {
    const choice = this.choice();
    if (!choice || this.saving()) return;
    this.saving.set(true);
    this.failed.set(false);
    try {
      const result = await this.ageEligibility.declare(choice);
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
          this.deletionDate.set(formatDate(due, "longDate", this.locale));
          this.step.set("under_13");
          return;
        }
        this.step.set(result.reason);
        return;
      }
      if (result.deletion_due_raw_ms !== undefined) {
        this.deletionDate.set(
          formatDate(result.deletion_due_raw_ms, "longDate", this.locale),
        );
        this.step.set("under_13");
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
   * Undoes a declared under 13: reads the age range again from Apple or
   * Google on this device, then asks the server, which accepts only a
   * parent-set or checked range of 13 or older read just now.
   */
  async confirmAge(): Promise<void> {
    if (this.confirming() || !this.deviceStore) return;
    this.confirming.set(true);
    this.notConfirmed.set(false);
    this.failed.set(false);
    try {
      await this.ageAssurance.recheckNativeAgePolicyForCurrentUser();
      const result = await this.ageEligibility.confirmAgeAfterUnder13();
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
