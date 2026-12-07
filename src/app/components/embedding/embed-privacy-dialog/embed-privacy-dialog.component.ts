import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatDialogModule } from "@angular/material/dialog";
import { environment } from "../../../../environments/environment.default";
import { ConsentService } from "../../../services/consent.service";
import {
  embeddingSiteName,
  embeddingSiteOrigin,
} from "../../../shared/embed-consent";

/**
 * The "Privacy" panel of an embedded page. Withdrawing is as easy as loading:
 * one button forgets the choice for this website and reloads the frame to the
 * dialog, before anything is contacted again.
 */
@Component({
  selector: "app-embed-privacy-dialog",
  imports: [MatButtonModule, MatDialogModule],
  templateUrl: "./embed-privacy-dialog.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmbedPrivacyDialogComponent {
  private readonly consent = inject(ConsentService);

  readonly loaded = this.consent.hasConsent;
  readonly siteName = embeddingSiteName(embeddingSiteOrigin(window));
  readonly privacyPolicyUrl = `${environment.baseUrl}${
    window.location.pathname.replace(/\/embedded(\/.*)?$/, "")
  }/privacy-policy`;

  stopLoading(): void {
    this.consent.withdrawEmbedConsent();
    window.location.reload();
  }
}
