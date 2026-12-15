import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import {
  MatDialog,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { RouterLink } from "@angular/router";
import { firstValueFrom } from "rxjs";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { UnblockUserDialogComponent } from "../unblock-user-dialog/unblock-user-dialog.component";

/**
 * Lists the people the signed-in user blocked, so they can be unblocked
 * without first finding each profile again. Opened from account settings.
 */
@Component({
  selector: "app-blocked-users-dialog",
  imports: [MatButtonModule, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle, RouterLink],
  templateUrl: "./blocked-users-dialog.component.html",
  styleUrl: "./blocked-users-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockedUsersDialogComponent {
  private readonly auth = inject(AuthenticationService);
  private readonly users = inject(UsersService);
  private readonly dialog = inject(MatDialog);
  private readonly snackbar = inject(MatSnackBar);

  readonly blockedIds = signal<string[]>([]);
  readonly unblocking = signal<string | null>(null);
  private readonly names = signal<Record<string, string>>({});
  private readonly requestedNames = new Set<string>();

  readonly loadingLabel = "…";
  readonly entries = computed(() =>
    this.blockedIds().map((id) => ({ id, name: this.names()[id] })),
  );

  constructor() {
    // authState$ re-emits the same user object once its profile loads.
    this.auth.authState$.pipe(takeUntilDestroyed()).subscribe((user) => {
      this.blockedIds.set([...(user?.data?.data?.blocked_users ?? [])]);
      this.loadNames();
    });
  }

  async unblock(userId: string): Promise<void> {
    const myId = this.auth.user.uid;
    if (!myId || this.unblocking()) return;
    // Held from the dialog on: two unblocks at once would each write the
    // whole list and could put the other person back.
    this.unblocking.set(userId);
    try {
      const confirmed = await firstValueFrom(
        this.dialog.open(UnblockUserDialogComponent).afterClosed(),
      );
      if (!confirmed) return;
      await this.users.unblockUser(myId, userId);
      const remaining = this.blockedIds().filter((id) => id !== userId);
      const userData = this.auth.user.data?.data;
      if (userData) userData.blocked_users = remaining;
      this.blockedIds.set(remaining);
      this.snackbar.open(
        $localize`:@@profile.snackbar.unblocked:User unblocked`,
        $localize`:@@common.ok:OK`,
        { duration: 3000 },
      );
    } catch (error) {
      console.error(error);
      this.snackbar.open(
        $localize`:@@profile.snackbar.unblock_failed:Error unblocking user`,
        $localize`:@@common.ok:OK`,
        { duration: 3000 },
      );
    } finally {
      this.unblocking.set(null);
    }
  }

  private loadNames(): void {
    for (const id of this.blockedIds()) {
      if (this.requestedNames.has(id)) continue;
      this.requestedNames.add(id);
      void this.users.getAccessibleUserProfile(id).then((user) => {
        const name =
          user?.displayName ||
          $localize`:@@settings.blocked_users.unknown:Unknown user`;
        this.names.update((names) => ({ ...names, [id]: name }));
      });
    }
  }
}
