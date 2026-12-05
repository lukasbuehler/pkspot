import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import type { EventDiscoveryItem } from "../../services/search.service";
import type { SeriesDocument } from "../../services/firebase/firestore/series.service";
import { EventDiscoveryCardComponent } from "./event-discovery-card.component";

/** Cards that can be on screen before anyone scrolls, on a phone or a desktop. */
const FIRST_SCREEN_CARDS = 4;

@Component({
  selector: "app-event-discovery-list",
  imports: [MatButtonModule, EventDiscoveryCardComponent],
  templateUrl: "./event-discovery-list.component.html",
  styleUrl: "./event-discovery-list.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventDiscoveryListComponent {
  readonly events = input.required<readonly EventDiscoveryItem[]>();
  readonly found = input(0);
  readonly loading = input(false);
  readonly seriesById = input<Record<string, SeriesDocument>>({});
  readonly linkTarget = input<"_blank" | null>(null);
  readonly loadMore = output<void>();

  /**
   * The first banner on the first screen is usually the largest thing on the
   * page, so its card loads it at once. Events without a banner come first as
   * often as not, which is why this is not simply the first card.
   */
  readonly priorityEventId = computed(
    () =>
      this.events()
        .slice(0, FIRST_SCREEN_CARDS)
        .find((event) => event.bannerSrc)?.id ?? null,
  );
}
