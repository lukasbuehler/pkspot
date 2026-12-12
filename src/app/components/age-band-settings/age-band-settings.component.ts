import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
} from "@angular/core";
import { formatDate } from "@angular/common";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import {
  AgeBandDialogComponent,
  AgeBandDialogData,
} from "../age-band-dialog/age-band-dialog.component";
import {
  adultFeatureGateText,
  ageBandLabel,
  regionName,
} from "../age-band-dialog/age-band-copy";

/**
 * The self-declared age band and what it means for 18+ features. Sits inside
 * the age-verification card in Settings.
 */
@Component({
  selector: "app-age-band-settings",
  imports: [MatButtonModule, MatIcon],
  templateUrl: "./age-band-settings.component.html",
  styleUrl: "./age-band-settings.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgeBandSettingsComponent {
  readonly ageEligibility = inject(AgeEligibilityService);
  private readonly dialog = inject(MatDialog);
  private readonly locale = inject(LOCALE_ID);

  /** The band that applies: the lower of the chosen and the store band. */
  readonly bandLabel = computed(() =>
    ageBandLabel(this.ageEligibility.effectiveBand()),
  );
  /**
   * The chosen band, shown when Apple or Google report a lower one, so the
   * person sees why the range above is not the one they picked.
   */
  readonly overriddenDeclaredLabel = computed(() => {
    const declared = this.ageEligibility.declaration()?.band;
    const store = this.ageEligibility.storeBand();
    return declared && store && this.ageEligibility.effectiveBand() === store && store !== declared
      ? ageBandLabel(declared)
      : null;
  });
  readonly gateText = computed(() =>
    adultFeatureGateText(this.ageEligibility.gate()),
  );
  /** For a minimum-age hold: the country and its minimum age. */
  readonly regionLabel = computed(() => {
    const hold = this.ageEligibility.hold();
    return hold?.kind === "regional" ? regionName(hold.region, this.locale) : "";
  });
  readonly minimumAge = computed(() => {
    const hold = this.ageEligibility.hold();
    return hold?.kind === "regional" ? hold.minimumAge : undefined;
  });
  readonly deletionDate = computed(() => {
    const due = this.ageEligibility.deletionDueMs();
    return due === undefined ? "" : formatDate(due, "longDate", this.locale);
  });

  /** The hold notice again, with its options (delete, data, age check). */
  openHoldNotice(): void {
    const hold = this.ageEligibility.hold();
    const deletionDueMs = this.ageEligibility.deletionDueMs();
    if (!hold || deletionDueMs === undefined) return;
    const data: AgeBandDialogData = { held: { hold, deletionDueMs } };
    this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
  }

  openDialog(): void {
    const data: AgeBandDialogData = {
      current: this.ageEligibility.declaration()?.band,
      ...(this.ageEligibility.declaration()
        ? {}
        : { suggested: this.ageEligibility.suggestedBand() }),
    };
    this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
  }
}
