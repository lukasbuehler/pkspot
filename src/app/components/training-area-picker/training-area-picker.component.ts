import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import type { CommunitySearchPreview } from "../../services/search.service";
import {
  SearchFieldComponent,
  type SearchSelection,
} from "../search-field/search-field.component";

export type TrainingAreaChoice =
  | { kind: "use-location" }
  | { kind: "community"; community: CommunitySearchPreview }
  | { kind: "google-place"; placeId: string; name: string };

/** The two ways to say where someone trains: their device's location, or a place. */
@Component({
  selector: "app-training-area-picker",
  imports: [MatButtonModule, MatIconModule, SearchFieldComponent],
  templateUrl: "./training-area-picker.component.html",
  styleUrl: "./training-area-picker.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TrainingAreaPickerComponent {
  /** The chosen area, shown in the empty search field. */
  readonly areaName = input<string | null>(null);
  readonly disabled = input(false);

  readonly chosen = output<TrainingAreaChoice>();
  readonly cleared = output<void>();

  select({ type, id, placeName, community }: SearchSelection): void {
    if (community) this.chosen.emit({ kind: "community", community });
    else if (type === "place" && placeName) {
      this.chosen.emit({ kind: "google-place", placeId: id, name: placeName });
    }
  }
}
