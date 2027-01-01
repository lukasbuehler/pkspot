import { ChangeDetectionStrategy, Component, inject } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogClose,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from "@angular/material/dialog";
import { MatIconModule } from "@angular/material/icon";
import type { TrainingArea } from "../../services/training-area.service";
import {
  TrainingAreaPickerComponent,
  type TrainingAreaChoice,
} from "../training-area-picker/training-area-picker.component";

export interface TrainContextDialogData {
  area: TrainingArea | null;
  weather: {
    icon: string;
    summary: string;
    temperature: string | null;
  } | null;
}

export type TrainContextDialogAction =
  | TrainingAreaChoice
  | { kind: "clear-area" }
  | { kind: "show-weather" };

@Component({
  selector: "app-train-context-dialog",
  imports: [
    MatButtonModule,
    MatDialogActions,
    MatDialogClose,
    MatDialogContent,
    MatDialogTitle,
    MatIconModule,
    TrainingAreaPickerComponent,
  ],
  templateUrl: "./train-context-dialog.component.html",
  styleUrl: "./train-context-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainContextDialogComponent {
  readonly data = inject<TrainContextDialogData>(MAT_DIALOG_DATA);
  private readonly dialogRef = inject<
    MatDialogRef<TrainContextDialogComponent, TrainContextDialogAction>
  >(MatDialogRef);

  choose(choice: TrainingAreaChoice): void {
    this.dialogRef.close(choice);
  }

  clearArea(): void {
    this.dialogRef.close({ kind: "clear-area" });
  }

  showWeather(): void {
    this.dialogRef.close({ kind: "show-weather" });
  }
}
