import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  inject,
  signal,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import { RouterLink } from "@angular/router";
import { APP_LINKS } from "../../shared/app-links";
import { watchSeenInView } from "../../shared/seen-in-view";
import { AnalyticsService } from "../../services/analytics.service";
import { ConsentService } from "../../services/consent.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { PlatformService } from "../../services/platform.service";
import { WHATS_NEW_RELEASE, WHATS_NEW_STORAGE_KEY } from "../../services/whats-new";
import { findRelease } from "../../releases/release-notes";
import { releaseView } from "../../releases/release-view";
import { releaseHighlights } from "../../releases/release-highlights";
import { ReleaseHeroComponent } from "../release-hero/release-hero.component";
import { ReleaseHighlightsComponent } from "../release-highlights/release-highlights.component";

export interface WhatsNewDialogData {
  /** Set when the user still has to agree to these terms; null for highlights only. */
  consentVersion: string | null;
  /**
   * Show this release's highlights. False when the person already saw them
   * and only the terms changed since.
   */
  highlights?: boolean;
}

/**
 * "Welcome back" for returning users: what is new in this release, the
 * updated privacy note and agreement when the terms changed, and a quiet
 * store-review invitation on iOS and Android.
 */
@Component({
  selector: "app-whats-new-dialog",
  imports: [MatDialogModule, MatButtonModule, MatIconModule, RouterLink, ReleaseHeroComponent, ReleaseHighlightsComponent],
  templateUrl: "./whats-new-dialog.component.html",
  styleUrl: "./whats-new-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class WhatsNewDialogComponent {
  private readonly dialogRef = inject(MatDialogRef<WhatsNewDialogComponent>);
  private readonly consent = inject(ConsentService);
  private readonly analytics = inject(AnalyticsService);
  readonly data = inject<WhatsNewDialogData>(MAT_DIALOG_DATA);

  readonly needsConsent = this.data.consentVersion !== null;
  readonly releaseVersion = WHATS_NEW_RELEASE;
  private readonly whatsNewRelease = findRelease(WHATS_NEW_RELEASE);
  readonly release = this.whatsNewRelease ? releaseView(this.whatsNewRelease) : null;
  /** People care about the update's name more than its number. */
  readonly releaseName = this.release?.name ?? `PK Spot ${WHATS_NEW_RELEASE}`;
  readonly highlights = releaseHighlights(WHATS_NEW_RELEASE);
  /** False when only the terms changed since the person saw this release. */
  readonly showHighlights = this.data.highlights !== false;
  private readonly platform = inject(PlatformService).getPlatform();
  /** Store reviews only make sense inside the installed app. */
  readonly review =
    this.platform === "ios"
      ? { url: `${APP_LINKS.appleAppStoreUrl}?action=write-review`, store: "apple" as const }
      : this.platform === "android"
        ? { url: APP_LINKS.googlePlayStoreUrl, store: "google" as const }
        : null;

  private readonly legal = viewChild<ElementRef<HTMLElement>>("legal");
  private readonly legalEnd = viewChild<ElementRef<HTMLElement>>("legalEnd");
  /**
   * Whether the terms note under the highlights has been fully on screen.
   * Until then the main button scrolls to it instead of agreeing, so nobody
   * agrees to a note that is still cut off below the fold.
   */
  readonly legalSeen = signal(!this.needsConsent);
  private readonly auth = inject(AuthenticationService);
  /**
   * "I don't agree": what is possible without agreeing (reading the terms,
   * data export, deletion, signing out). Nothing is recorded.
   */
  readonly disagreeing = signal(false);
  /** Data export, deletion and sign-out only apply to an account. */
  readonly signedIn = signal(!!this.auth.user?.uid);

  /**
   * Signing out does not agree either: the terms also cover browsing, so the
   * dialog stays and only reading the terms remains.
   */
  async signOut(): Promise<void> {
    await this.auth.logUserOut();
    this.signedIn.set(false);
  }

  constructor() {
    // The note is rendered again after "I don't agree" and "Back".
    effect((onCleanup) => {
      const legalEnd = this.legalEnd()?.nativeElement;
      if (!legalEnd || this.legalSeen()) return;
      onCleanup(watchSeenInView(legalEnd, () => this.legalSeen.set(true)));
    });
  }

  /** Scrolls the terms note into view; agreeing becomes possible once it shows. */
  showLegal(): void {
    this.legal()?.nativeElement.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  continue(): void {
    try {
      localStorage.setItem(WHATS_NEW_STORAGE_KEY, WHATS_NEW_RELEASE);
      if (this.data.consentVersion) localStorage.setItem("acceptedVersion", this.data.consentVersion);
    } catch {
      // Storage can be unavailable; the dialog then shows again next time.
    }
    if (this.data.consentVersion) {
      this.consent.grantConsent();
      this.analytics.trackEvent("Visitor Agreed to Terms", {
        version: this.data.consentVersion,
        method: "whats_new_dialog",
      });
    }
    this.analytics.trackEvent("Whats New Closed", { release: WHATS_NEW_RELEASE, consent: this.needsConsent });
    this.dialogRef.close(true);
  }

  /**
   * Feedback never counts as agreeing. Without pending terms it finishes the
   * screen; with pending terms the contact page (which needs no agreement)
   * closes the dialog and it returns after leaving that page.
   */
  sendFeedback(): void {
    if (!this.needsConsent) this.continue();
  }

  /**
   * Like feedback, reading the release notes never counts as agreeing: the
   * dialog only finishes when the terms are current, and otherwise returns
   * after leaving the release notes (which need no agreement).
   */
  openReleaseNotes(): void {
    this.analytics.trackEvent("Whats New Release Notes Clicked", { release: WHATS_NEW_RELEASE });
    if (!this.needsConsent) this.continue();
  }

  trackReview(): void {
    this.analytics.trackEvent("Whats New Review Clicked", { release: WHATS_NEW_RELEASE, store: this.review?.store });
  }
}
