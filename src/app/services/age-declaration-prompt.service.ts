import { Injectable, effect, inject, untracked } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";
import {
  AgeBandDialogComponent,
  AgeBandDialogData,
} from "../components/age-band-dialog/age-band-dialog.component";
import { AgeAssuranceService } from "./age-assurance.service";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { readDeviceAppleAgeRange } from "./device-age-range";
import { AuthenticationService } from "./firebase/authentication.service";

/**
 * Shows a held account (under 13) its notice once per sign-in. Otherwise
 * asks for an age range once per sign-in when the account has none, with a
 * platform range filled in when one exists. On iPhone, where Apple says age
 * rules apply and no Apple range is stored, it first explains and asks
 * Apple, also for accounts that already declared one. Signed out, it does
 * the same once per device where Apple says age rules apply, and keeps the
 * answer on the device. After that, once per launch, it asks for what Apple
 * requires for this release's significant change, so Apple's sheet never
 * appears on top of these dialogs.
 */
@Injectable({ providedIn: "root" })
export class AgeDeclarationPromptService {
  private readonly ageEligibility = inject(AgeEligibilityService);
  private readonly regionSignals = inject(AgeRegionSignalsService);
  private readonly auth = inject(AuthenticationService);
  private readonly dialog = inject(MatDialog);
  private readonly ageAssurance = inject(AgeAssuranceService);
  private significantChangeAsked = false;
  private promptedUid: string | null = null;
  private promptedSignedOut = false;
  private holdShownFor: string | null = null;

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
      untracked(() => void this.promptSignedOut().then(() => this.askSignificantChange()));
    });

    // A hold placed during the session: Apple or Google report under 13, or
    // the region check finds the range below the minimum account age (both
    // are checked when the app opens, and after a range is saved). A
    // declared hold needs no second notice: the dialog that declared it
    // already shows one, and so does a dialog that saw a minimum-age hold.
    effect(() => {
      const hold = this.ageEligibility.hold();
      const deletionDueMs = this.ageEligibility.deletionDueMs();
      if (!hold || hold.kind === "declared" || deletionDueMs === undefined) return;
      const uid = untracked(() => this.auth.user.uid);
      if (!uid || uid === this.holdShownFor || uid !== this.promptedUid) return;
      untracked(() => void this.showHold(uid));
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
      untracked(() => void this.prompt(uid).then(() => this.askSignificantChange()));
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
    await this.openAndWait(data);
  }

  private async prompt(uid: string): Promise<void> {
    // A held account (under 13, declared or reported by Apple or Google,
    // or below the minimum account age) sees why and when it will be deleted, once per sign-in, instead of
    // being asked for a range.
    if (this.ageEligibility.hold()) {
      await this.showHold(uid);
      return;
    }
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
    await this.openAndWait(data);
  }

  /** The hold notice, at most once per account and launch. */
  private async showHold(uid: string): Promise<void> {
    if (
      this.holdShownFor === uid ||
      this.ageEligibility.holdNoticeShownFor() === uid
    ) {
      return;
    }
    this.holdShownFor = uid;
    if (this.dialog.openDialogs.length > 0) {
      await firstValueFrom(this.dialog.afterAllClosed);
    }
    const hold = this.ageEligibility.hold();
    const deletionDueMs = this.ageEligibility.deletionDueMs();
    if (this.auth.user.uid !== uid || !hold || deletionDueMs === undefined) return;
    await this.openAndWait({ held: { hold, deletionDueMs } });
  }

  private async openAndWait(data: AgeBandDialogData): Promise<void> {
    const ref = this.dialog.open(AgeBandDialogComponent, {
      data,
      autoFocus: "dialog",
      maxWidth: "min(560px, calc(100vw - 32px))",
    });
    await firstValueFrom(ref.afterClosed());
  }

  private async askSignificantChange(): Promise<void> {
    if (this.significantChangeAsked) return;
    this.significantChangeAsked = true;
    await this.ageAssurance.requestSignificantChangeApproval();
  }
}
