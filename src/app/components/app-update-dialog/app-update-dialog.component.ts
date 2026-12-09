import { ChangeDetectionStrategy, Component } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from "@angular/material/dialog";
import { MatIcon } from "@angular/material/icon";

/**
 * Asked once per recommended build, when the installed build misses an
 * important fix. Closes with `true` when the person chose to update.
 */
@Component({
  selector: "app-app-update-dialog",
  imports: [MatButtonModule, MatDialogTitle, MatDialogContent, MatDialogActions, MatDialogClose, MatIcon],
  templateUrl: "./app-update-dialog.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppUpdateDialogComponent {}
