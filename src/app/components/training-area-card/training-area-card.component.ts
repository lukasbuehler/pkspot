import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import {
  TrainingAreaPickerComponent,
  type TrainingAreaChoice,
} from "../training-area-picker/training-area-picker.component";

/** Asks where someone trains, when neither a location nor a choice says so. */
@Component({
  selector: "app-training-area-card",
  imports: [
    MatButtonModule,
    MatCardModule,
    MatIconModule,
    TrainingAreaPickerComponent,
  ],
  templateUrl: "./training-area-card.component.html",
  styleUrl: "./training-area-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingAreaCardComponent {
  /** False while the device's location stands in for a place that is missing. */
  readonly asks = input(true);
  /** A place from an earlier visit could not be loaded. */
  readonly placeUnavailable = input(false);

  readonly chosen = output<TrainingAreaChoice>();
  readonly retried = output<void>();
  readonly cleared = output<void>();
}
