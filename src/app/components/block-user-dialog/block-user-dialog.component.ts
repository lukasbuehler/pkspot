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
  selector: "app-block-user-dialog",
  imports: [
    MatButtonModule,
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatDialogClose,
  ],
  template: `
    <h2 mat-dialog-title i18n="@@block_user_dialog.title">Block User?</h2>
    <mat-dialog-content>
      <p i18n="@@block_user_dialog.effects">Blocking this user has the following effects:</p>
      <ul>
        <li i18n="@@block_user_dialog.effect_profile">You will not see their profile.</li>
        <li i18n="@@block_user_dialog.effect_images">You will not see images they added to spots.</li>
        <li i18n="@@block_user_dialog.effect_name">You will not see their name on contributions or leaderboards.</li>
      </ul>
      <p i18n="@@block_user_dialog.confirm">Are you sure you want to block this user?</p>
    </mat-dialog-content>
    <mat-dialog-actions align="end">
      <button mat-button mat-dialog-close i18n="@@common.cancel">Cancel</button>
      <button mat-flat-button color="warn" [mat-dialog-close]="true" i18n="@@profile.actions.block">Block</button>
    </mat-dialog-actions>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockUserDialogComponent {
  constructor(public dialogRef: MatDialogRef<BlockUserDialogComponent>) {}
}
