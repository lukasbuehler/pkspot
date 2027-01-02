import { MatExpansionModule } from "@angular/material/expansion";
import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import type { LocaleCode } from "../../../db/models/Interfaces";
import { Spot } from "../../../db/models/Spot";
import type { LogEntryDocument } from "../../../db/schemas/LogEntrySchema";
import type {
  SessionPersonReference,
  SessionRecordDocument,
} from "../../../db/schemas/SessionRecordSchema";
import type { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import type { SpotId } from "../../../db/schemas/SpotSchema";
import { formatDuration } from "../../features/training-log-activity";
import { SystemDatePipe } from "../../pipes/system-date.pipe";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { LogEntriesService } from "../../services/firebase/firestore/log-entries.service";
import { SessionRecordsService } from "../../services/firebase/firestore/session-records.service";
import { SpotSelectionDataService } from "../../services/spot-selection-data.service";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";

interface TrainingPartner extends SessionPersonReference {
  initials: string;
}

interface SessionDetailSummary {
  durationMinutes: number;
  spotCount: number;
  partnerCount: number;
  sessionCount: number;
}

@Component({
  selector: "app-training-session-detail",
  imports: [
    SystemDatePipe,
    RouterLink,
    MatButtonModule,
    MatExpansionModule,
    MatIconModule,
    MatProgressSpinnerModule,
    SpotPreviewCardComponent,
  ],
  templateUrl: "./training-session-detail.component.html",
  styleUrl: "./training-session-detail.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingSessionDetailComponent {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly auth = inject(AuthenticationService);
  private readonly logs = inject(LogEntriesService);
  private readonly sessionRecords = inject(SessionRecordsService);
  private readonly spotData = inject(SpotSelectionDataService);
  private readonly locale = inject(LOCALE_ID) as LocaleCode;

  readonly entryId = this.route.snapshot.paramMap.get("entryId") ?? "";
  readonly loading = signal(true);
  readonly signedIn = signal(!!this.auth.user.uid);
  readonly entry = signal<LogEntryDocument | null>(null);
  readonly sessions = signal<SessionRecordDocument[]>([]);
  readonly spots = signal<(Spot | SpotPreviewData)[]>([]);
  readonly sessionTitle = computed(() => this.spots().map((spot) => spot instanceof Spot ? spot.name() : spot.name).join(' · ') ||
    $localize`:@@trainingSessionDetail.eyebrow:Training session`);
  readonly error = signal("");
  readonly deleting = signal(false);
  readonly partners = computed(() => {
    const unique = new Map<string, SessionPersonReference>();
    for (const session of this.sessions()) {
      for (const person of session.people_present ?? []) {
        unique.set(person.uid, person);
      }
    }
    return [...unique.values()].map((person): TrainingPartner => ({
      ...person,
      initials: initials(person.display_name || person.uid),
    }));
  });
  readonly summary = computed<SessionDetailSummary>(() => {
    const entry = this.entry();
    const sessions = this.sessions();
    const loadedIds = new Set(sessions.map((session) => session.id));
    const loadedDuration = sessions.reduce(
      (total, session) => total + durationForSession(session),
      0,
    );
    const missingSummaries = (entry?.session_summaries ?? []).filter(
      (session) => !loadedIds.has(session.session_record_id),
    );
    const loadedSpotIds = new Set(
      sessions.flatMap((session) => session.spot_visits.map((visit) => visit.spot_id)),
    );
    const missingSpotCount = missingSummaries.reduce(
      (total, session) => total + session.spot_count,
      0,
    );
    return {
      durationMinutes:
        loadedDuration +
        missingSummaries.reduce(
          (total, session) => total + (session.duration_minutes ?? 0),
          0,
        ),
      spotCount: loadedSpotIds.size + missingSpotCount,
      partnerCount: this.partners().length,
      sessionCount: entry?.session_summaries.length ?? 0,
    };
  });

  constructor() {
    this.auth.authState$.pipe(takeUntilDestroyed()).subscribe((user) => {
      this.signedIn.set(!!user?.uid);
      if (user?.uid) void this.load();
      else this.loading.set(false);
    });
  }

  durationLabel(minutes: number): string {
    // The duration is optional; without one there is nothing to show.
    return minutes > 0 ? formatDuration(minutes) : "–";
  }

  sessionDuration(session: SessionRecordDocument): string {
    return formatDuration(durationForSession(session));
  }

  sessionSourceLabel(session: SessionRecordDocument): string {
    return session.source === "check_in"
      ? $localize`:@@trainingSessionDetail.source.checkIn:Confirmed check-in`
      : $localize`:@@trainingSessionDetail.source.manual:Manual session`;
  }

  async deleteEntry(): Promise<void> {
    const entry = this.entry();
    if (!entry || !confirm($localize`:@@trainingSessionDetail.deleteConfirm:Delete this training session?`)) return;

    this.deleting.set(true);
    try {
      await this.logs.delete(entry.id);
      await this.router.navigateByUrl("/train/log");
    } finally {
      this.deleting.set(false);
    }
  }

  private async load(): Promise<void> {
    if (!this.entryId) {
      this.error.set($localize`:@@trainingSessionDetail.invalid:This training session could not be found.`);
      this.loading.set(false);
      return;
    }

    this.loading.set(true);
    this.error.set("");
    try {
      const entry = await this.logs.getMine(this.entryId);
      if (!entry) {
        this.error.set($localize`:@@trainingSessionDetail.notFound:This training session could not be found.`);
        return;
      }
      const sessions = (
        await Promise.all(
          entry.session_record_ids.map((id) => this.sessionRecords.getMine(id)),
        )
      ).filter((session): session is SessionRecordDocument => !!session);
      this.entry.set(entry);
      this.sessions.set(sessions);
      this.spots.set(await this.resolveSpots(sessions));
    } catch (error) {
      this.featureTelemetry.failure("training-session-detail", "load", error);
      console.error("[Training session] failed to load", error);
      this.error.set(
        error instanceof Error
          ? error.message
          : $localize`:@@trainingSessionDetail.loadError:Your training session could not be loaded.`,
      );
    } finally {
      this.loading.set(false);
    }
  }

  private async resolveSpots(
    sessions: readonly SessionRecordDocument[],
  ): Promise<(Spot | SpotPreviewData)[]> {
    const namesById = new Map<string, string | undefined>();
    for (const session of sessions) {
      for (const visit of session.spot_visits) {
        if (!namesById.has(visit.spot_id)) namesById.set(visit.spot_id, visit.spot_name);
      }
    }
    return Promise.all(
      [...namesById].map(([id, savedName]) =>
        // A Spot that is gone keeps the name from the session.
        this.spotData.resolve(id, this.locale).catch((): SpotPreviewData => ({
          id: id as SpotId,
          name: savedName || $localize`:@@training.spotUnavailable:Unavailable Spot`,
          locality: "",
          imageSrc: "",
          isIconic: false,
        })),
      ),
    );
  }
}

function durationForSession(session: SessionRecordDocument): number {
  const end = session.ended_at_raw_ms ?? session.last_activity_raw_ms;
  return Math.max(0, Math.round((end - session.started_at_raw_ms) / 60_000));
}

function initials(value: string): string {
  return value
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("") || "?";
}
