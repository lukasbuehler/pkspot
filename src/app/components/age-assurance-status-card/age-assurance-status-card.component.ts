import { AgeBandSettingsComponent } from "../age-band-settings/age-band-settings.component";
import { RouterLink } from "@angular/router";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { firstValueFrom } from "rxjs";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { PlatformService } from "../../services/platform.service";
import { nativeAgeCheckMessage } from "../../shared/native-age-check-message";
import { AgeAssuranceInfoDialogComponent } from "../age-assurance-info-dialog/age-assurance-info-dialog.component";
import { AdultVerificationDialogComponent } from "../adult-verification-dialog/adult-verification-dialog.component";
import { AgeUpcomingNoticeComponent } from "../age-upcoming-notice/age-upcoming-notice.component";

@Component({
  selector: "app-age-assurance-status-card",
  imports: [AgeBandSettingsComponent, AgeUpcomingNoticeComponent, MatButtonModule, MatIcon, MatProgressSpinner, RouterLink],
  templateUrl: "./age-assurance-status-card.component.html",
  styleUrl: "./age-assurance-status-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AgeAssuranceStatusCardComponent {
  readonly ageAssurance = inject(AgeAssuranceService);
  private readonly _ageEligibility = inject(AgeEligibilityService);
  private readonly _platform = inject(PlatformService);
  private readonly _dialog = inject(MatDialog);
  private readonly _storeOpenFailed = signal(false);

  readonly isAndroidApp =
    this._platform.isNative() && this._platform.getPlatform() === "android";
  readonly isIosApp =
    this._platform.isNative() && this._platform.getPlatform() === "ios";
  readonly isNativeAgeAssuranceApp =
    (this.isAndroidApp && this.ageAssurance.isProviderEnabled("google_play")) ||
    (this.isIosApp && this.ageAssurance.isProviderEnabled("apple"));
  readonly isChecking = computed(
    () => this.ageAssurance.checkState().status === "checking",
  );
  readonly showPlayStoreAction = computed(() => {
    if (!this.isAndroidApp || !this.ageAssurance.isProviderEnabled("google_play")) return false;
    const status = this.ageAssurance.checkState().status;
    return (
      status === "idle" ||
      status === "not_shared" ||
      status === "verification_required" ||
      status === "unavailable" ||
      status === "error"
    );
  });
  readonly statusText = computed(() => {
    const message = nativeAgeCheckMessage(this.ageAssurance.checkState(), this.isAndroidApp);
    if (message !== null) return message;
    // Apple or Google report a range under 18: the range line below says
    // so, and there is no 18+ result to describe.
    if (this.storeReportsMinor()) return "";
    if (this.ageAssurance.hasVerifiedAdultEligibility()) {
      return $localize`Independently checked 18+ eligibility is available.`;
    }
    switch (this.ageAssurance.adultEvidenceStrength()) {
      case "self_declared":
        return $localize`A self-declared age range is stored, but it does not confirm adult eligibility.`;
      case "guardian_managed":
        return $localize`The platform reports a guardian-managed age range.`;
      case "independently_checked":
      case "verified_identity":
        return $localize`The available evidence does not currently establish 18+ eligibility.`;
      case "unknown":
        return $localize`No independently checked 18+ result is stored.`;
    }
  });
  /** Apple or Google report an age range under 18 for this account. */
  readonly storeReportsMinor = computed(() => {
    const band = this._ageEligibility.storeBand();
    return band !== undefined && band !== "18_plus";
  });
  readonly playStoreInstructions = computed(() => {
    if (this.ageAssurance.checkState().status === "verification_required") {
      return $localize`Google controls the verification flow. Visit the Play Store and complete any age-confirmation prompt it shows.`;
    }
    return $localize`On PK Spot’s Play Store page, open the three-dot menu and enable “Share age range”. You can also use Play Store profile → Settings → Family → Age range sharing.`;
  });

  async recheck(): Promise<void> {
    if (!this.isNativeAgeAssuranceApp) return;
    this._storeOpenFailed.set(false);

    if (this.isIosApp) {
      const confirmed = await firstValueFrom(
        this._dialog
          .open(AgeAssuranceInfoDialogComponent, {
            width: "min(680px, calc(100vw - 32px))",
            maxWidth: "100vw",
            maxHeight: "calc(100vh - 32px)",
            autoFocus: false,
            data: { confirmAgeRangeRequest: true },
          })
          .afterClosed(),
      );
      if (confirmed !== true) {
        return;
      }
    }

    await this.ageAssurance.recheckNativeAgePolicyForCurrentUser();
  }

  async openPlayStore(): Promise<void> {
    this._storeOpenFailed.set(false);
    try {
      await this.ageAssurance.openPlayStoreListing();
    } catch (error) {
      console.warn("Could not open PK Spot in Google Play", error);
      this._storeOpenFailed.set(true);
    }
  }

  openInfo(): void {
    this._dialog.open(AgeAssuranceInfoDialogComponent, {
      width: "min(680px, calc(100vw - 32px))",
      maxWidth: "100vw",
      maxHeight: "calc(100vh - 32px)",
      autoFocus: false,
    });
  }

  openVerification(): void {
    this._dialog.open(AdultVerificationDialogComponent, {
      width: "min(680px, calc(100vw - 32px))",
      maxWidth: "100vw",
      maxHeight: "calc(100vh - 32px)",
      autoFocus: false,
    });
  }

  readonly storeOpenFailed = this._storeOpenFailed.asReadonly();
}
