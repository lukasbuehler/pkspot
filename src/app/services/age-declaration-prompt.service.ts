import { Injectable, effect, inject, untracked } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import {
  AgeBandDialogComponent,
  AgeBandDialogData,
} from "../components/age-band-dialog/age-band-dialog.component";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { readDeviceAppleAgeRange } from "./device-age-range";
import { AuthenticationService } from "./firebase/authentication.service";

/**
 * Asks for an age range once per sign-in when the account has none, with a
 * platform range filled in when one exists. On iPhone, where Apple says age
 * rules apply and no Apple range is stored, it first explains and asks
 * Apple, also for accounts that already declared one. Signed out, it does
 * the same once per device where Apple says age rules apply, and keeps the
 * answer on the device.
 */
@Injectable({ providedIn: "root" })
export class AgeDeclarationPromptService {
  private readonly ageEligibility = inject(AgeEligibilityService);
  private readonly regionSignals = inject(AgeRegionSignalsService);
  private readonly auth = inject(AuthenticationService);
  private readonly dialog = inject(MatDialog);
  private promptedUid: string | null = null;
  private promptedSignedOut = false;

  constructor() {
    effect(() => {
      if (
        !this.auth.initialAuthStateResolved() ||
        this.ageEligibility.signedIn() ||
        this.promptedSignedOut
      ) {
        return;
      }
      this.promptedSignedOut = true;
      untracked(() => void this.promptSignedOut());
    });

    effect(() => {
      if (
        !this.ageEligibility.recordLoaded() ||
        this.ageEligibility.declarationPromptPaused()
      ) {
        return;
      }
      const uid = untracked(() => this.auth.user.uid);
      if (!uid || uid === this.promptedUid) return;
      this.promptedUid = uid;
      untracked(() => void this.prompt(uid));
    });
  }

  private async promptSignedOut(): Promise<void> {
    if (readDeviceAppleAgeRange()) return;
    if (!(await this.regionSignals.appleAgeRulesApply())) return;
    if (this.dialog.openDialogs.length > 0) {
      await firstValueFrom(this.dialog.afterAllClosed);
    }
    if (this.auth.user.uid) return;
    const data: AgeBandDialogData = { askApple: true, signedOut: true };
    this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
  }

  private async prompt(uid: string): Promise<void> {
    const current = this.ageEligibility.declaration()?.band;
    const askApple =
      !this.ageEligibility.hasAppleAgeResult() &&
      (await this.regionSignals.appleAgeRulesApply());
    if (!askApple && current) return;
    // Other startup dialogs (welcome, consent) go first.
    if (this.dialog.openDialogs.length > 0) {
      await firstValueFrom(this.dialog.afterAllClosed);
    }
    if (this.auth.user.uid !== uid) return;
    const data: AgeBandDialogData = {
      current,
      askApple,
      ...(current ? {} : { suggested: this.ageEligibility.suggestedBand() }),
    };
    this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
  }
}
