import { DatePipe } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import type { UserDataExportReady } from "../../../db/schemas/UserDataExportSchema";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { UserDataExportService } from "../../services/user-data-export.service";

type DataExportState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "ready"; result: UserDataExportReady }
  | { kind: "in_progress" }
  | { kind: "error" };

/**
 * Settings → Account: self-service copy of the person's data (right of
 * access and data portability). It sits next to account deletion and must
 * keep working for suspended accounts, which can no longer post or edit.
 */
@Component({
  selector: "app-data-export-card",
  imports: [DatePipe, MatButtonModule, MatIcon, MatProgressSpinner],
  templateUrl: "./data-export-card.component.html",
  styleUrl: "./data-export-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DataExportCardComponent {
  private readonly exports = inject(UserDataExportService);
  private readonly telemetry = inject(FeatureTelemetryService);
  private readonly locale = inject(LOCALE_ID);

  readonly state = signal<DataExportState>({ kind: "idle" });
  readonly ready = computed(() => {
    const state = this.state();
    return state.kind === "ready" ? state.result : null;
  });
  readonly sizeLabel = computed(() => {
    const bytes = this.ready()?.size_bytes;
    if (bytes === undefined) return "";
    const megabytes = bytes / (1024 * 1024);
    const [value, unit] = megabytes >= 1 ? [megabytes, "megabyte"] : [bytes / 1024, "kilobyte"];
    return new Intl.NumberFormat(this.locale, {
      style: "unit",
      unit,
      maximumFractionDigits: 1,
    }).format(Math.max(value, 0.1));
  });

  async prepare(): Promise<void> {
    if (this.state().kind === "preparing") return;
    this.state.set({ kind: "preparing" });
    try {
      const result = await this.exports.requestExport();
      this.state.set(result.status === "ready" ? { kind: "ready", result } : { kind: "in_progress" });
    } catch (error) {
      this.telemetry.failure("data-export-card", "requestExport", error);
      this.state.set({ kind: "error" });
    }
  }
}
