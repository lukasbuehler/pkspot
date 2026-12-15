import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatButton } from "@angular/material/button";
import {
  MAT_DIALOG_DATA,
  MatDialog,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogTitle,
} from "@angular/material/dialog";
import { firstValueFrom } from "rxjs";

/** What to do with a new Spot when the person closes the stepper early. */
export type SpotStepperLeaveChoice = "add" | "keep" | "discard";

export interface SpotStepperLeaveDialogData {
  readonly name: string;
}

/**
 * Asks before a new Spot with a name and a location is thrown away, and
 * offers to add it with the answers given so far instead.
 */
@Component({
  selector: "app-spot-stepper-leave-dialog",
  imports: [MatButton, MatDialogActions, MatDialogClose, MatDialogContent, MatDialogTitle],
  templateUrl: "./spot-stepper-leave-dialog.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotStepperLeaveDialogComponent {
  protected readonly data = inject<SpotStepperLeaveDialogData>(MAT_DIALOG_DATA);
}

/** Opens the dialog. Dismissing it keeps the person in the stepper. */
export async function askSpotStepperLeave(
  dialog: MatDialog,
  data: SpotStepperLeaveDialogData,
): Promise<SpotStepperLeaveChoice> {
  const ref = dialog.open<
    SpotStepperLeaveDialogComponent,
    SpotStepperLeaveDialogData,
    SpotStepperLeaveChoice
  >(SpotStepperLeaveDialogComponent, {
    data,
    autoFocus: "dialog",
    restoreFocus: true,
    maxWidth: "420px",
  });
  return (await firstValueFrom(ref.afterClosed())) ?? "keep";
}
