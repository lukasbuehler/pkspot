import { reportReasonsLabel, reportStatusLabels } from "../../shared/report-labels";
import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { ChangeDetectionStrategy, Component, computed, inject, signal } from "@angular/core";
import { RouterLink } from "@angular/router";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import type { OwnReportSummary } from "../../../db/schemas/ReportLifecycleSchema";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { ReporterReportsService } from "../../services/firebase/firestore/reporter-reports.service";

@Component({
  selector: "app-my-reports-page",
  imports: [
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
  ],
  templateUrl: "./my-reports-page.component.html",
  styleUrl: "./my-reports-page.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MyReportsPageComponent {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  private readonly _reports = inject(ReporterReportsService);
  readonly auth = inject(AuthenticationService);
  readonly reports = signal<OwnReportSummary[]>([]);
  readonly labeledReports = computed(() => this.reports().map((report) => ({
    ...report, reasonLabel: reportReasonsLabel(report.reasons), statusLabel: reportStatusLabels[report.status],
  })));
  readonly openReports = computed(() => this.labeledReports().filter((report) => report.status === "open"));
  readonly historyReports = computed(() => this.labeledReports().filter((report) => report.status !== "open"));
  readonly loading = signal(true);
  readonly failed = signal(false);
  readonly signedIn = signal(!!this.auth.user.uid);
  private loadedForUid: string | null = null;

  constructor() {
    // A reload restores the session after construction; load once it does.
    this.auth.authState$.pipe(takeUntilDestroyed()).subscribe((user) => {
      const uid = user?.uid ?? null;
      this.signedIn.set(!!uid);
      if (uid === this.loadedForUid) return;
      this.loadedForUid = uid;
      this.reports.set([]);
      if (uid) {
        void this.load();
      } else {
        this.reports.set([]);
        this.loading.set(false);
      }
    });
  }

  async load(): Promise<void> {
    if (!this.signedIn()) {
      this.loading.set(false);
      return;
    }
    const uid = this.loadedForUid;
    // A result for an account that is no longer signed in must not show.
    const current = () => uid === this.loadedForUid;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const reports = await this._reports.listMine();
      if (current()) this.reports.set(reports);
    } catch (error) {
      if (!current()) return;
      this.featureTelemetry.failure("my-reports-page", "load", error);
      console.error("Could not load reporter reports", error);
      this.failed.set(true);
    } finally {
      if (current()) this.loading.set(false);
    }
  }

  reportPath(report: OwnReportSummary): string | unknown[] {
    const spotId = report.kind === "spot" ? report.spot?.id :
      report.context === "spot" ? report.targetId : undefined;
    return spotId ? ["/map/spots", spotId] : "/notifications";
  }

  reportTitle(report: OwnReportSummary): string {
    return report.kind === "spot" ? report.spot?.name ?? $localize`Spot` : $localize`Media report`;
  }
}
