import { DatePipe } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import type { UserDataExportReady } from "../../../db/schemas/UserDataExportSchema";
import { map } from "rxjs";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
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
  private readonly uid = toSignal(
    inject(AuthenticationService).authState$.pipe(map((user) => user?.uid ?? null)),
    { initialValue: null },
  );

  readonly state = signal<DataExportState>({ kind: "idle" });
  /** The signed download link of the ready export no longer works. */
  readonly linkExpired = signal(false);

  constructor() {
    // A download link belongs to the account that asked for it. If another
    // account signs in while Settings stays open, forget it.
    let previousUid: string | null | undefined;
    effect(() => {
      const uid = this.uid();
      if (previousUid !== undefined && uid !== previousUid) {
        untracked(() => this.state.set({ kind: "idle" }));
      }
      previousUid = uid;
    });

    // Swap the download for a new link when the signed link expires, so no one
    // lands on the storage error page.
    effect((onCleanup) => {
      const result = this.ready();
      untracked(() => this.linkExpired.set(false));
      if (!result) return;
      const remaining = Date.parse(result.url_expires_at) - Date.now();
      if (!(remaining > 0)) {
        untracked(() => this.linkExpired.set(true));
        return;
      }
      const timer = setTimeout(() => this.linkExpired.set(true), remaining);
      onCleanup(() => clearTimeout(timer));
    });
  }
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

  /**
   * A timer can fire late after the device slept, so the link is checked
   * again on click. An expired link is replaced by a new one instead.
   */
  download(event: Event): void {
    const result = this.ready();
    if (result && Date.parse(result.url_expires_at) > Date.now()) return;
    event.preventDefault();
    this.linkExpired.set(true);
  }

  async prepare(): Promise<void> {
    if (this.state().kind === "preparing") return;
    const requestedBy = this.uid();
    this.state.set({ kind: "preparing" });
    try {
      const result = await this.exports.requestExport();
      // A late answer for an account that is no longer signed in is dropped.
      if (this.uid() !== requestedBy) return;
      this.state.set(result.status === "ready" ? { kind: "ready", result } : { kind: "in_progress" });
    } catch (error) {
      if (this.uid() !== requestedBy) return;
      this.telemetry.failure("data-export-card", "requestExport", error);
      this.state.set({ kind: "error" });
    }
  }
}
