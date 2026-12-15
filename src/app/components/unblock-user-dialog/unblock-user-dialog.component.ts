import { Component, ChangeDetectionStrategy } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
  MatDialogClose,
} from "@angular/material/dialog";

@Component({
  selector: "app-unblock-user-dialog",
  imports: [
    MatButtonModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
  ],
  template: `
    <h2 mat-dialog-title i18n="@@unblock_user_dialog.title">Unblock User?</h2>
    <mat-dialog-content>
      <p i18n="@@unblock_user_dialog.confirm">Are you sure you want to unblock this user?</p>
      <p i18n="@@unblock_user_dialog.effects">
        You will be able to see their profile, posts, and contributions again.
      </p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close i18n="@@common.cancel">Cancel</button>
      <button mat-flat-button color="primary" [mat-dialog-close]="true" i18n="@@profile.actions.unblock">Unblock</button>
    </mat-dialog-actions>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class UnblockUserDialogComponent {
  constructor(public dialogRef: MatDialogRef<UnblockUserDialogComponent>) {}
}
