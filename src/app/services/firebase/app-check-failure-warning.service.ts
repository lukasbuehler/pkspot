import { isPlatformBrowser } from "@angular/common";
import { Injectable, PLATFORM_ID, inject } from "@angular/core";
import { MatDialog } from "@angular/material/dialog";
import { AppCheckErrorDialogComponent } from "../../components/app-check-error-dialog/app-check-error-dialog.component";
import { ConsentService } from "../consent.service";
import { MapsApiService } from "../maps-api.service";
import { PlatformService } from "../platform.service";
import { FirebaseAppCheckService } from "./app-check.service";

@Injectable({ providedIn: "root" })
export class AppCheckFailureWarningService {
  private readonly platformId = inject(PLATFORM_ID);
  private readonly appCheck = inject(FirebaseAppCheckService);
  private readonly consent = inject(ConsentService);
  private readonly dialog = inject(MatDialog);
  private readonly maps = inject(MapsApiService);
  private readonly platformService = inject(PlatformService);
  private warningShown = false;

  /**
   * Starts App Check once a map has drawn or `maxWaitMs` has passed. On the web
   * it downloads about 1 MB of reCAPTCHA, which would compete with map tiles.
   */
  async initializeAfterStartup(maxWaitMs: number): Promise<void> {
    if (this.platformService.getPlatform() === "web") {
      await Promise.race([
        this.maps.firstTilesLoaded,
        new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
      ]);
    }
    await this.initializeAndWarn();
  }

  async initializeAndWarn(): Promise<void> {
    try {
      await this.appCheck.initialize();
    } catch (error) {
      console.error("App Check initialization failed", error);
    }

    const status = this.appCheck.status();
    if (
      !isPlatformBrowser(this.platformId) ||
      status.state !== "failed" ||
      this.warningShown
    ) {
      return;
    }

    // In a frame on another website the dialog would cover the Privacy link,
    // the visitor's way to withdraw consent. The failure stays in the console
    // and in `status()`.
    if (this.consent.isEmbedded) return;

    this.warningShown = true;
    this.dialog.open(AppCheckErrorDialogComponent, {
      data: status,
      panelClass: "app-check-safe-dialog",
      maxWidth: "560px",
      width: "calc(100vw - 32px)",
    });
  }
}
