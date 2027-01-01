import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { map } from "rxjs";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatSnackBar } from "@angular/material/snack-bar";
import { MatDialog } from "@angular/material/dialog";
import { ProfileButtonComponent } from "../profile-button/profile-button.component";
import { SpotEdit } from "../../../db/models/SpotEdit";
import { SpotEditSummaryComponent } from "../spot-edit-summary/spot-edit-summary.component";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import {
  isOutdatedSpotEditError,
  outdatedSpotEditMessage,
  spotEditAwaitsCommunityVote,
  SpotEditsService,
} from "../../services/firebase/firestore/spot-edits.service";
import { createUserReference } from "../../../scripts/Helpers";
import { SpotEditVoteValue } from "../../../db/schemas/SpotEditVoteSchema";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { UserReferenceSchema } from "../../../db/schemas/UserSchema";
import { DateTimeFormatService } from "../../services/date-time-format.service";
import { parseFirestoreTimestamp } from "../../../scripts/Helpers";

@Component({
  selector: "app-spot-edit-details",
  imports: [
    MatButtonModule,
    MatIconModule,
    ProfileButtonComponent,
    SpotEditSummaryComponent,
  ],
  templateUrl: "./spot-edit-details.component.html",
  styleUrl: "./spot-edit-details.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotEditDetailsComponent {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  spotEdit = input<SpotEdit>();
  spotId = input<string | null>(null);
  spotName = input("");
  private readonly _dialog = inject(MatDialog);
  private readonly _dateTime = inject(DateTimeFormatService);
  authenticationService = inject(AuthenticationService);
  /** Follows the session, which a reload restores after the first render. */
  private readonly _signedIn = toSignal(
    this.authenticationService.authState$.pipe(map((user) => !!user?.uid)),
    { initialValue: this.authenticationService.isSignedIn },
  );
  private _spotEditsService = inject(SpotEditsService);
  private _organizationsService = inject(OrganizationsService);
  private _usersService = inject(UsersService);
  private _snackBar = inject(MatSnackBar);

  isSubmittingVote = signal(false);
  isSubmittingReview = signal(false);
  isLoadingReviewEligibility = signal(false);
  userVoteValue = signal<SpotEditVoteValue | null>(null);
  reviewerOrganizationIds = signal<ReadonlySet<string>>(new Set());
  private _publicAuthor = signal<UserReferenceSchema | null>(null);
  private readonly _ownUser = toSignal(
    this.authenticationService.authState$.pipe(
      map((user) =>
        user?.uid && user.data
          ? this._withoutEmailLikeDisplayName(createUserReference(user.data))
          : null
      )
    ),
    { initialValue: null }
  );

  formatTimestamp(edit: SpotEdit): string {
    const date = parseFirestoreTimestamp(edit.timestamp);
    return this._dateTime.format(date ?? edit.timestamp_raw_ms ?? new Date(), {
      dateStyle: "short",
      timeStyle: "medium",
    });
  }

  yesVotes = computed(() => this.spotEdit()?.vote_summary?.yes_count ?? 0);
  noVotes = computed(() => this.spotEdit()?.vote_summary?.no_count ?? 0);
  totalVotes = computed(() => this.spotEdit()?.vote_summary?.total_count ?? 0);
  reviewOrganizationIds = computed(() => {
    const edit = this.spotEdit();
    if (!edit) return [];
    if (edit.review_organization_ids?.length) {
      return edit.review_organization_ids;
    }
    return edit.review_organization_id ? [edit.review_organization_id] : [];
  });
  isOrganizationReviewEdit = computed(() => {
    const edit = this.spotEdit();
    return (
      edit?.review_status === "pending" &&
      this.reviewOrganizationIds().length > 0
    );
  });
  isRejected = computed(() => this.spotEdit()?.review_status === "rejected");
  canReviewOrganizationEdit = computed(() => {
    if (!this.isOrganizationReviewEdit()) {
      return false;
    }
    const reviewerIds = this.reviewerOrganizationIds();
    return this.reviewOrganizationIds().some((id) => reviewerIds.has(id));
  });
  reviewHeading = computed(() =>
    this.canReviewOrganizationEdit()
      ? $localize`Review for your organization`
      : $localize`Organization review`
  );
  /**
   * The editor is named only on their own edits or when their profile is
   * public (a public_user_profiles document exists). Everyone else shows as
   * "PK Spot member" without a link, so private profiles cannot be found
   * through Spot edits. Moderators see the real author in moderation.
   */
  displayUser = computed<UserReferenceSchema | null>(() => {
    const edit = this.spotEdit();
    const uid = edit?.user?.uid;
    if (!uid) return null;
    const own = this._ownUser();
    if (own?.uid === uid) return own;
    const author = this._publicAuthor();
    return author?.uid === uid ? author : null;
  });

  /** Signed-in people can report someone else's edit to the moderators. */
  canReport = computed(() => {
    const edit = this.spotEdit();
    return (
      !!edit &&
      !!this.spotId() &&
      this._signedIn() &&
      edit.user?.uid !== this._ownUser()?.uid
    );
  });

  async reportEdit(): Promise<void> {
    const edit = this.spotEdit();
    const spotId = this.spotId();
    if (!edit || !spotId || !this.canReport()) return;
    const { SpotReportDialogComponent } = await import(
      "../spot-report-dialog/spot-report-dialog.component"
    );
    this._dialog
      .open(SpotReportDialogComponent, {
        width: "560px",
        maxWidth: "calc(100vw - 32px)",
        data: {
          spotId,
          spotName: this.spotName(),
          edit: { id: edit.id, when: this.formatTimestamp(edit) },
        },
      })
      .afterClosed()
      .subscribe((result?: { reportId?: string }) => {
        if (!result?.reportId) return;
        this._snackBar.open(
          $localize`:@@spotEdit.reportSent:Thanks. A moderator will look at this edit.`,
          undefined,
          { duration: 4000 }
        );
      });
  }

  statusText = computed(() => {
    const edit = this.spotEdit();
    if (!edit) return "";
    if (edit.approved === true) {
      return $localize`Approved`;
    }
    if (edit.review_status === "pending") {
      return $localize`Awaiting organization review`;
    }
    if (edit.review_status === "rejected") {
      return $localize`Rejected by organization`;
    }
    const status = edit.processing_status;
    if (status === "BLOCKED_ICONIC_SPOT") {
      return $localize`Pending community vote (iconic spot)`;
    }
    if (status === "PENDING_STEWARD_REVIEW") {
      return $localize`Awaiting steward review`;
    }
    if (status === "PENDING_MANAGEMENT_REVIEW") {
      return $localize`Awaiting manager review`;
    }
    if (status === "BLOCKED_VERIFIED_SPOT") {
      return $localize`Pending community vote (verified spot)`;
    }
    if (status === "VOTING_FORCED_TEST" || status === "VOTING_OPEN") {
      return $localize`Voting open`;
    }
    return $localize`Pending`;
  });

  canVote(): boolean {
    const edit = this.spotEdit();
    return (
      !!edit &&
      edit.type === "UPDATE" &&
      spotEditAwaitsCommunityVote(edit) &&
      !this.isOrganizationReviewEdit() &&
      this._signedIn()
    );
  }

  constructor() {
    void this._loadReviewerOrganizations();

    effect(() => {
      const uid = this.spotEdit()?.user?.uid;
      this._publicAuthor.set(null);
      if (!uid) return;

      void this._usersService
        .getPublicUserProfileByIdOnce(uid)
        .then((profile) => {
          if (!profile || this.spotEdit()?.user?.uid !== uid) return;
          this._publicAuthor.set(
            this._withoutEmailLikeDisplayName({
              uid,
              display_name: profile.displayName || undefined,
              profile_picture: profile.profilePicture?.getSrc(200),
            })
          );
        })
        .catch((error) => {
          console.warn("Could not load the Spot edit author", error);
        });
    });

    effect((onCleanup) => {
      const edit = this.spotEdit();
      const spotId = this.spotId();
      const uid = this.authenticationService.user.uid;

      this.userVoteValue.set(null);

      if (!edit || !spotId || !uid) {
        return;
      }

      const sub = this._spotEditsService
        .getSpotEditVoteByUserId$(spotId, edit.id, uid)
        .subscribe((vote) => {
          if (!vote) {
            this.userVoteValue.set(null);
            return;
          }
          this.userVoteValue.set(vote.value);
        });

      onCleanup(() => {
        sub.unsubscribe();
      });
    });
  }

  private _withoutEmailLikeDisplayName(
    user: UserReferenceSchema
  ): UserReferenceSchema {
    if (!user.display_name || !this._looksLikeEmail(user.display_name)) {
      return user;
    }

    const { display_name: _displayName, ...safeUser } = user;
    return safeUser;
  }

  private _looksLikeEmail(value: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim());
  }

  async voteYes() {
    await this._submitVote(1);
  }

  async voteNo() {
    await this._submitVote(-1);
  }

  async approveOrganizationEdit() {
    await this._reviewOrganizationEdit("approve");
  }

  async rejectOrganizationEdit() {
    await this._reviewOrganizationEdit("reject");
  }

  private async _loadReviewerOrganizations(): Promise<void> {
    if (!this.authenticationService.isSignedIn) {
      // On a reload the session is restored after this runs.
      await this.authenticationService.waitForAuthorizationState();
    }
    if (!this.authenticationService.isSignedIn) {
      this.reviewerOrganizationIds.set(new Set());
      return;
    }

    this.isLoadingReviewEligibility.set(true);
    try {
      const organizations =
        await this._organizationsService.getReviewerOrganizations();
      this.reviewerOrganizationIds.set(
        new Set(organizations.map((organization) => organization.id))
      );
    } catch (error) {
      console.warn("Failed to load reviewer organizations", error);
      this.reviewerOrganizationIds.set(new Set());
    } finally {
      this.isLoadingReviewEligibility.set(false);
    }
  }

  private async _reviewOrganizationEdit(
    decision: "approve" | "reject"
  ): Promise<void> {
    const edit = this.spotEdit();
    const spotId = this.spotId();

    if (
      !edit ||
      !spotId ||
      !this.canReviewOrganizationEdit() ||
      this.isSubmittingReview()
    ) {
      return;
    }

    this.isSubmittingReview.set(true);
    try {
      await this._spotEditsService.reviewVerifiedSpotEdit(
        spotId,
        edit.id,
        decision
      );
      this._snackBar.open(
        decision === "approve"
          ? $localize`Edit approved`
          : $localize`Edit rejected`,
        undefined,
        { duration: 2200 }
      );
    } catch (error) {
      this.featureTelemetry.failure("spot-edit-details", "_reviewOrganizationEdit", error);
      console.error("Failed to review organization edit", error);
      const outdated = isOutdatedSpotEditError(error);
      this._snackBar.open(
        outdated
          ? outdatedSpotEditMessage()
          : $localize`Failed to submit organization review`,
        $localize`Dismiss`,
        {
          duration: outdated ? 10_000 : 2500,
        }
      );
    } finally {
      this.isSubmittingReview.set(false);
    }
  }

  private async _submitVote(voteValue: SpotEditVoteValue): Promise<void> {
    const edit = this.spotEdit();
    const spotId = this.spotId();
    const authUser = this.authenticationService.user;

    if (!edit || !spotId || !authUser.uid || !authUser.data) {
      return;
    }
    if (this.isSubmittingVote()) {
      return;
    }

    this.isSubmittingVote.set(true);
    try {
      const userReference = createUserReference(authUser.data);
      await this._spotEditsService.setSpotEditVote(
        spotId,
        edit.id,
        voteValue,
        userReference
      );
      this.userVoteValue.set(voteValue);
      this._snackBar.open($localize`Vote recorded`, undefined, {
        duration: 2200,
      });
    } catch (error) {
      this.featureTelemetry.failure("spot-edit-details", "_submitVote", error);
      console.error("Failed to submit spot edit vote", error);
      this._snackBar.open(
        $localize`Failed to submit vote`,
        $localize`Dismiss`,
        {
          duration: 2500,
        }
      );
    } finally {
      this.isSubmittingVote.set(false);
    }
  }
}
