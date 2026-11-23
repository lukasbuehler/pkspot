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
import {
  AgeEligibilityService,
  SetAgeDeclarationResult,
} from "../../services/age-eligibility.service";
import { AgeBandChoice, ageBandLabel, ageBandOptions } from "./age-band-copy";

export interface AgeBandDialogData {
  current?: DeclaredAgeBand;
}

const RANK: Readonly<Record<AgeBandChoice, number>> = {
  under_13: -1,
  "13_to_15": 0,
  "16_to_17": 1,
  "18_plus": 2,
};

/**
 * Sets or changes the self-declared age band in two steps, so a misclick
 * cannot change it: choose, then confirm a summary of the effect. An
 * existing account that answers "under 13" is stored as 13–15 at once (the
 * most protective band) and offered account deletion.
 */
@Component({
  selector: "app-age-band-dialog",
  imports: [
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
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
  private readonly dialogRef = inject(
    MatDialogRef<AgeBandDialogComponent, SetAgeDeclarationResult | undefined>,
  );
  private readonly locale = inject(LOCALE_ID);
  readonly data = inject<AgeBandDialogData>(MAT_DIALOG_DATA, {
    optional: true,
  }) ?? {};

  readonly options = ageBandOptions();
  readonly choice = signal<AgeBandChoice | null>(null);
  readonly step = signal<"choose" | "confirm" | "under_13" | "cooldown">(
    "choose",
  );
  readonly saving = signal(false);
  readonly failed = signal(false);
  readonly retryAt = signal("");

  readonly choiceLabel = computed(() => ageBandLabel(this.choice() ?? undefined));
  readonly currentLabel = ageBandLabel(this.data.current);
  /** The change closes 18+ features that are open now. */
  readonly closesAdultFeatures = computed(() => {
    const choice = this.choice();
    return this.data.current === "18_plus" && !!choice && choice !== "18_plus";
  });
  readonly raises = computed(() => {
    const choice = this.choice();
    return (
      !!choice &&
      !!this.data.current &&
      RANK[choice] > RANK[this.data.current]
    );
  });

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
      const band: DeclaredAgeBand = choice === "under_13" ? "13_to_15" : choice;
      const result = await this.ageEligibility.declare(band);
      if (!result.ok) {
        this.retryAt.set(
          formatDate(result.retry_at_ms, "medium", this.locale),
        );
        this.step.set("cooldown");
        return;
      }
      if (choice === "under_13") {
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
}
