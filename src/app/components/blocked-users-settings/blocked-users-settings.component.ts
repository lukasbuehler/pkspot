import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { MatButtonModule } from "@angular/material/button";
import { MatDialog } from "@angular/material/dialog";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { BlockedUsersDialogComponent } from "../blocked-users-dialog/blocked-users-dialog.component";

/** Account settings entry for blocked users; the list opens in a dialog. */
@Component({
  selector: "app-blocked-users-settings",
  imports: [MatButtonModule],
  templateUrl: "./blocked-users-settings.component.html",
  styleUrl: "./blocked-users-settings.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockedUsersSettingsComponent {
  private readonly auth = inject(AuthenticationService);
  private readonly dialog = inject(MatDialog);

  readonly blockedCount = signal(0);

  constructor() {
    // authState$ re-emits the same user object once its profile loads.
    this.auth.authState$.pipe(takeUntilDestroyed()).subscribe((user) => {
      this.blockedCount.set(user?.data?.data?.blocked_users?.length ?? 0);
    });
  }

  open(): void {
    this.dialog
      .open(BlockedUsersDialogComponent, { width: "min(520px, calc(100vw - 32px))", maxWidth: "100vw" })
      .afterClosed()
      .subscribe(() =>
        this.blockedCount.set(this.auth.user.data?.data?.blocked_users?.length ?? 0),
      );
  }
}
