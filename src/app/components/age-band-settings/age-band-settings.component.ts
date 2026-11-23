import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from "@angular/core";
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

  readonly bandLabel = computed(() =>
    ageBandLabel(this.ageEligibility.declaration()?.band),
  );
  readonly gateText = computed(() =>
    adultFeatureGateText(this.ageEligibility.gate()),
  );

  openDialog(): void {
    const data: AgeBandDialogData = {
      current: this.ageEligibility.declaration()?.band,
    };
    this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
  }
}
