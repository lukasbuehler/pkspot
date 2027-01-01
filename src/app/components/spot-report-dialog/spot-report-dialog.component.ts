import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  ChangeDetectionStrategy,
  computed,
  Component,
  LOCALE_ID,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatCheckboxModule } from "@angular/material/checkbox";
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from "@angular/material/dialog";
import { FormsModule } from "@angular/forms";
import { MatFormFieldModule } from "@angular/material/form-field";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MatInputModule } from "@angular/material/input";
import type { SpotReportReason } from "../../../db/schemas/SpotReportSchema";
import { SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import type { OwnReportSummary } from "../../../db/schemas/ReportLifecycleSchema";
import { SpotReportsService } from "../../services/firebase/firestore/spot-reports.service";
import { AnalyticsService } from "../../services/analytics.service";
import {
  EntityReferenceAutocompleteComponent,
  EntityReferenceOption,
} from "../entity-reference-autocomplete/entity-reference-autocomplete.component";

export interface SpotReportDialogData {
  spotId: string;
  spotName: string;
  /** Venues such as gyms can be reported as closed. */
  spotType?: SpotTypes;
  report?: OwnReportSummary | null;
  /** The Spot has photos that can be reported one by one in the viewer. */
  hasPhotos?: boolean;
  /**
   * Opened from a Spot edit: the report gets the "bad edit" reason and names
   * this edit, so moderators can see what changed and who made the change.
   */
  edit?: { id: string; when: string };
}

export interface SpotReportDialogResult {
  reportId?: string;
  created?: boolean;
  withdrawn?: boolean;
  /** The person wants to report a photo instead: open the photo viewer. */
  reportPhoto?: boolean;
}

/** Venues that someone runs, so they can shut down while the building stays. */
const VENUE_TYPES: readonly SpotTypes[] = [
  SpotTypes.ParkourGym,
  SpotTypes.TrampolinePark,
  SpotTypes.GymnasticsGym,
];

@Component({
  selector: "app-spot-report-dialog",
  imports: [
    MatButtonModule,
    MatIconModule,
    MatCheckboxModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    FormsModule,
    MatFormFieldModule,
    MatInputModule,
    MatProgressSpinnerModule,
    EntityReferenceAutocompleteComponent,
  ],
  templateUrl: "./spot-report-dialog.component.html",
  styleUrl: "./spot-report-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotReportDialogComponent {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  readonly data = inject<SpotReportDialogData>(MAT_DIALOG_DATA);
  readonly dialogRef = inject(MatDialogRef<SpotReportDialogComponent>);
  private readonly _spotReportsService = inject(SpotReportsService);
  private readonly _analytics = inject(AnalyticsService);
  readonly report = signal(this.data.report ?? null);
  readonly loading = signal(true);
  readonly loadError = signal(false);
  /**
   * Language of the optional comment, for moderators. It is the app's
   * language rather than a field to fill in; an edited report keeps the
   * language it was written in.
   */
  readonly commentLocale = signal(inject(LOCALE_ID).split("-")[0]);
  readonly isSubmitting = signal(false);
  readonly submissionError = signal(false);
  readonly selectedReasons = signal<string[]>(this.data.report?.reasons ?? []);
  readonly comment = signal(this.data.report?.comment ?? "");
  readonly duplicateSpotId = signal(this.data.report?.duplicateOf?.id ?? "");
  readonly duplicateSpotName = signal(this.data.report?.duplicateOf?.name ?? "");
  readonly excludedSpotIds = [this.data.spotId];
  private readonly _spotReasons = [
    {value: "duplicate", label: $localize`Duplicate`},
    {value: "torn down", label: $localize`Torn down`},
    {value: "does not exist", label: $localize`Does not exist`},
    {value: "private", label: $localize`Private Spot`},
  ] as const;
  private readonly _badEditReason = {
    value: "bad edit",
    label: $localize`:A Spot edit that is wrong or harmful@@spot_report.reason.bad_edit:Bad edit`,
  } as const;
  private readonly _closedReason = {
    value: "permanently closed",
    label: $localize`:A gym that shut down, not one outside its opening hours@@spot_report.reason.closed:Permanently closed`,
  } as const;
  private readonly _otherReason = {value: "other", label: $localize`Other`} as const;
  private readonly _isVenue =
    !!this.data.spotType && VENUE_TYPES.includes(this.data.spotType);
  /**
   * "Bad edit" is offered from an edit and "Permanently closed" for venues.
   * Both also stay visible while the report already has them.
   */
  readonly reasons = computed(() => {
    const selected = this.selectedReasons();
    const saved = this.report()?.reasons ?? [];
    return [
      ...(this.data.edit || selected.includes("bad edit") ? [this._badEditReason] : []),
      ...(this._isVenue || selected.includes("permanently closed") || saved.includes("permanently closed") ?
        [this._closedReason] : []),
      ...this._spotReasons,
      this._otherReason,
    ];
  });

  get isEditing(): boolean {
    return Boolean(this.report()?.id);
  }

  constructor() {
    void this.loadReport();
  }

  async loadReport(): Promise<void> {
    this.loading.set(true);
    this.loadError.set(false);
    try {
      const report = await this._spotReportsService.getOwnSpotReport(this.data.spotId);
      this.report.set(report);
      this.selectedReasons.set(this.data.edit ?
        [...new Set(["bad edit", ...(report?.reasons ?? [])])] :
        report?.reasons ?? []);
      this.comment.set(report?.comment ?? "");
      if (report?.comment_locale) this.commentLocale.set(report.comment_locale);
      this.duplicateSpotId.set(report?.duplicateOf?.id ?? "");
      this.duplicateSpotName.set(report?.duplicateOf?.name ?? "");
    } catch {
      this.loadError.set(true);
    } finally {
      this.loading.set(false);
    }
  }

  /** Photos are reported individually from the viewer, with media reasons. */
  reportPhotoInstead(): void {
    if (!this.isSubmitting()) this.dialogRef.close({ reportPhoto: true });
  }

  onNoClick(): void {
    if (!this.isSubmitting()) this.dialogRef.close();
  }

  isReasonSelected(reason: string): boolean {
    return this.selectedReasons().includes(reason);
  }

  toggleReason(reason: string, selected: boolean): void {
    this.selectedReasons.update((reasons) => {
      const next = selected
        ? [...new Set([...reasons, reason])]
        : reasons.filter((value) => value !== reason);
      if (!next.includes("duplicate")) {
        this.duplicateSpotId.set("");
        this.duplicateSpotName.set("");
      }
      return next;
    });
  }

  onDuplicateSpotSelection(selection: EntityReferenceOption | null): void {
    const spot = selection?.spotPreview;
    this.duplicateSpotId.set(spot ? spot.id : "");
    this.duplicateSpotName.set(spot ? selection.label : "");
  }

  canSubmit(): boolean {
    const reasons = this.selectedReasons();
    return !this.loading() && !this.loadError() && reasons.length > 0 &&
      (!reasons.includes("duplicate") || Boolean(this.duplicateSpotId())) &&
      (!reasons.includes("other") || Boolean(this.comment().trim()));
  }

  async submitReport(): Promise<void> {
    if (!this.canSubmit() || this.isSubmitting()) return;
    this._analytics.trackEvent("spot_report_submit_clicked", {
      spot_id: this.data.spotId,
      reasons: this.selectedReasons(),
      editing: this.isEditing,
    });
    this.submissionError.set(false);
    this.isSubmitting.set(true);
    this.dialogRef.disableClose = true;
    try {
      const result = await this._spotReportsService.submitSpotReport({
        spotId: this.data.spotId,
        reasons: this.selectedReasons() as SpotReportReason[],
        comment: this.comment().trim(),
        comment_locale: this.commentLocale(),
        ...(this.data.edit && this.selectedReasons().includes("bad edit") ?
          {editId: this.data.edit.id} :
          {}),
        ...(this.selectedReasons().includes("duplicate") ? {
          duplicateOf: {
            id: this.duplicateSpotId(),
            ...(this.duplicateSpotName() ? {name: this.duplicateSpotName()} : {}),
          },
        } : {}),
      });
      this.dialogRef.close({reportId: result.reportId, created: result.created});
    } catch (error) {
      this.featureTelemetry.failure("spot-report-dialog", "submitReport", error);
      this._analytics.trackEvent("spot_report_submit_failed", {
        spot_id: this.data.spotId,
        reasons: this.selectedReasons(),
      });
      console.error("Could not submit Spot report", error);
      this.submissionError.set(true);
    } finally {
      this.isSubmitting.set(false);
      this.dialogRef.disableClose = false;
    }
  }

  async withdrawReport(): Promise<void> {
    const reportId = this.report()?.id;
    if (!reportId || this.isSubmitting()) return;
    this.isSubmitting.set(true);
    this.dialogRef.disableClose = true;
    this.submissionError.set(false);
    try {
      await this._spotReportsService.withdrawOwnSpotReport(this.data.spotId, reportId);
      this.dialogRef.close({withdrawn: true});
    } catch (error) {
      this.featureTelemetry.failure("spot-report-dialog", "withdrawReport", error);
      console.error("Could not withdraw Spot report", error);
      this.submissionError.set(true);
    } finally {
      this.isSubmitting.set(false);
      this.dialogRef.disableClose = false;
    }
  }
}
