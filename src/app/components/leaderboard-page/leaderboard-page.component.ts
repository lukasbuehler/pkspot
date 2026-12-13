import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  Component,
  OnInit,
  inject,
  PLATFORM_ID,
  ChangeDetectorRef,
  ChangeDetectionStrategy
} from "@angular/core";
import { CommonModule, isPlatformBrowser } from "@angular/common";
import { RouterLink } from "@angular/router";
import { MatTableModule } from "@angular/material/table";
import { MatSortModule, Sort } from "@angular/material/sort";
import { MatCardModule } from "@angular/material/card";
import { MatTabsModule } from "@angular/material/tabs";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { MatIconModule } from "@angular/material/icon";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { getResizedProfilePictureUrl } from "../../../scripts/ProfilePictureHelper";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";

interface LeaderboardEntry {
  rank: number;
  uid: string;
  display_name: string;
  profile_picture?: string;
  hasProfilePictureError: boolean;
  spot_creates_count: number;
  spot_edits_count: number;
  media_added_count: number;
}

/** An entry on `leaderboards/{board}`; older entries only carry `count`. */
interface BoardEntry {
  uid?: string;
  display_name?: string;
  profile_picture?: string;
  count?: number;
  spot_creates_count?: number;
  spot_edits_count?: number;
  media_added_count?: number;
}

const BOARD_COUNT_FIELDS = {
  spots_edited: "spot_edits_count",
  spots_created: "spot_creates_count",
  media_added: "media_added_count",
} as const;

type CountField = (typeof BOARD_COUNT_FIELDS)[keyof typeof BOARD_COUNT_FIELDS];

/**
 * One row per person from the three opt-in boards. Only people who switched
 * on "Show me on the leaderboard" are on them (functions/src/leaderboards.ts).
 */
export function leaderboardRows(
  boards: Partial<Record<keyof typeof BOARD_COUNT_FIELDS, readonly BoardEntry[]>>,
): Map<string, BoardEntry & { uid: string }> {
  const rows = new Map<string, BoardEntry & { uid: string }>();
  for (const [board, field] of Object.entries(BOARD_COUNT_FIELDS) as [
    keyof typeof BOARD_COUNT_FIELDS,
    CountField,
  ][]) {
    for (const entry of boards[board] ?? []) {
      if (!entry?.uid) continue;
      const row = rows.get(entry.uid) ?? { uid: entry.uid };
      rows.set(entry.uid, {
        ...row,
        display_name: entry.display_name ?? row.display_name,
        profile_picture: entry.profile_picture ?? row.profile_picture,
        spot_edits_count: Math.max(row.spot_edits_count ?? 0, entry.spot_edits_count ?? 0),
        spot_creates_count: Math.max(row.spot_creates_count ?? 0, entry.spot_creates_count ?? 0),
        media_added_count: Math.max(row.media_added_count ?? 0, entry.media_added_count ?? 0),
        [field]: Math.max(row[field] ?? 0, entry[field] ?? 0, entry.count ?? 0),
      });
    }
  }
  return rows;
}

@Component({
  selector: "app-leaderboard-page",
  imports: [
    CommonModule,
    RouterLink,
    MatTableModule,
    MatSortModule,
    MatCardModule,
    MatTabsModule,
    MatProgressSpinnerModule,
    MatIconModule,
    MatButtonToggleModule,
    MatSlideToggleModule,
  ],
  templateUrl: "./leaderboard-page.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./leaderboard-page.component.scss",
})
export class LeaderboardPageComponent implements OnInit {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  private _firestoreAdapter = inject(FirestoreAdapterService);
  private _authService = inject(AuthenticationService);
  private _platformId = inject(PLATFORM_ID);
  private _cdr = inject(ChangeDetectorRef);
  private _usersService = inject(UsersService);
  private _snackBar = inject(MatSnackBar);

  leaderboardData: LeaderboardEntry[] = [];
  isLoading = true;
  /** The signed-in user's id, to mark their own row. */
  ownUid: string | null = null;
  /**
   * The signed-in user's own counts when they are not in the loaded top 100,
   * so they still see where they stand. Null when they are listed or signed out.
   */
  ownStanding: {
    edits: number;
    spots: number;
    media: number;
    /** On the loaded boards. */
    listed: boolean;
    /** "Show me on the leaderboard" is on. */
    optedIn: boolean;
    /** Has the 18+ eligibility the switch needs. */
    canOptIn: boolean;
  } | null = null;
  isSavingOptIn = false;
  displayedColumns: string[] = [
    "rank",
    "user",
    "spot_edits_count",
    "spot_creates_count",
    "media_added_count",
  ];

  sortColumn: keyof LeaderboardEntry = "spot_edits_count";
  sortDirection: "asc" | "desc" = "desc";

  ngOnInit(): void {
    // Only load on browser, skip during SSR
    if (isPlatformBrowser(this._platformId)) {
      this.loadLeaderboard();
    } else {
      this.isLoading = false;
      this._cdr.detectChanges();
    }
  }

  async loadLeaderboard(): Promise<void> {
    this.isLoading = true;
    try {
      // After a reload the session and profile arrive later; without waiting,
      // the own row is not marked and blocked users keep their names.
      await this._authService.waitForAuthorizationState();
      const boardIds = Object.keys(BOARD_COUNT_FIELDS) as (keyof typeof BOARD_COUNT_FIELDS)[];
      const boards = await Promise.all(
        boardIds.map((id) =>
          this._firestoreAdapter
            .getDocument<{ entries?: BoardEntry[] }>(`leaderboards/${id}`)
            .then((doc) => doc?.entries ?? [])
            .catch(() => [] as BoardEntry[])
        )
      );
      const rows = [
        ...leaderboardRows(
          Object.fromEntries(boardIds.map((id, index) => [id, boards[index]]))
        ).values(),
      ].sort(
        (left, right) =>
          (right.spot_edits_count ?? 0) - (left.spot_edits_count ?? 0)
      );

      const entries: LeaderboardEntry[] = [];
      let rank = 1;

      // Get blocked users list
      const blockedUsers =
        this._authService.user?.data?.data?.blocked_users || [];

      for (const row of rows) {
        const isBlocked = blockedUsers.includes(row.uid);
        entries.push({
          rank: rank++,
          uid: row.uid,
          display_name: isBlocked
            ? $localize`:@@leaderboard.blocked_user:Blocked user`
            : row.display_name ||
              $localize`:@@leaderboard.anonymous:Anonymous`,
          profile_picture: isBlocked
            ? undefined
            : getResizedProfilePictureUrl(row.profile_picture),
          hasProfilePictureError: false,
          spot_creates_count: row.spot_creates_count || 0,
          spot_edits_count: row.spot_edits_count || 0,
          media_added_count: row.media_added_count || 0,
        });
      }

      this.leaderboardData = entries;
      this.ownUid = this._authService.user?.uid ?? null;
      const ownData = this._authService.user?.data?.data;
      this.ownStanding = this.ownUid
        ? {
            edits: ownData?.spot_edits_count ?? 0,
            spots: ownData?.spot_creates_count ?? 0,
            media: ownData?.media_added_count ?? 0,
            listed: entries.some((entry) => entry.uid === this.ownUid),
            optedIn: ownData?.leaderboard_opt_in === true,
            canOptIn: ownData?.adult_features === true,
          }
        : null;
      this._cdr.detectChanges();
    } catch (error) {
      this.featureTelemetry.failure("leaderboard-page", "loadLeaderboard", error);
      console.error("Error loading leaderboard:", error);
    } finally {
      this.isLoading = false;
      this._cdr.detectChanges();
    }
  }

  /** Switches "Show me on the leaderboard"; the server updates the boards. */
  async setOptIn(optIn: boolean): Promise<void> {
    const uid = this._authService.user?.uid;
    const own = this.ownStanding;
    if (!uid || !own || this.isSavingOptIn || (optIn && !own.canOptIn)) return;
    this.isSavingOptIn = true;
    this._cdr.detectChanges();
    try {
      await this._usersService.updateUser(uid, { leaderboard_opt_in: optIn });
      const data = this._authService.user?.data?.data;
      if (data) data.leaderboard_opt_in = optIn;
      this.ownStanding = { ...own, optedIn: optIn };
      this._snackBar.open(
        optIn
          ? $localize`:@@leaderboard.optIn.joined:You're on the leaderboard. It can take a moment to show.`
          : $localize`:@@leaderboard.optIn.left:You're no longer shown on the leaderboard.`,
        undefined,
        { duration: 4000 }
      );
    } catch (error) {
      this.featureTelemetry.failure("leaderboard-page", "setOptIn", error);
      this._snackBar.open(
        $localize`:@@leaderboard.optIn.failed:Could not save. Please try again.`,
        undefined,
        { duration: 4000 }
      );
    } finally {
      this.isSavingOptIn = false;
      this._cdr.detectChanges();
    }
  }

  onSort(sort: Sort): void {
    if (!sort.active || sort.direction === "") {
      return;
    }

    this.sortColumn = sort.active as keyof LeaderboardEntry;
    this.sortDirection = sort.direction;
    this.displayedColumns = ["rank", "user", sort.active,
      ...["spot_edits_count", "spot_creates_count", "media_added_count"].filter((column) => column !== sort.active),
    ];
    const data = [...this.leaderboardData];
    const isAsc = sort.direction === "asc";

    data.sort((a, b) => {
      const aVal = a[sort.active as keyof LeaderboardEntry] as number;
      const bVal = b[sort.active as keyof LeaderboardEntry] as number;
      return (aVal - bVal) * (isAsc ? 1 : -1);
    });

    // Recalculate ranks based on new sort
    data.forEach((entry, index) => {
      entry.rank = index + 1;
    });

    this.leaderboardData = data;
    this._cdr.detectChanges();
  }
}
