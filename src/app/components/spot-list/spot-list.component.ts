import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from "@angular/core";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotPreviewData } from "../../../db/schemas/SpotPreviewData";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";
import {
  MatButtonToggleChange,
  MatButtonToggleModule,
} from "@angular/material/button-toggle";
import { MatIconModule } from "@angular/material/icon";
import { NgTemplateOutlet } from "@angular/common";
import { RouterLink } from "@angular/router";
import { hasSpotPhoto } from "../../shared/spot-images";
import { AutoAnimateDirective } from "../../directives/auto-animate.directive";
import { AppHrefPipe } from "../../pipes/app-href.pipe";

type SpotListViewMode = "grid" | "compact";
type ListedSpot = SpotPreviewData | Spot | LocalSpot;

/** `index` is the place in the input, which `spotClickIndex` reports. */
interface SpotCard {
  spot: ListedSpot;
  index: number;
}

@Component({
  selector: "app-spot-list",
  imports: [
    AppHrefPipe,
    SpotPreviewCardComponent,
    NgTemplateOutlet,
    MatButtonToggleModule,
    MatIconModule,
    RouterLink,
    AutoAnimateDirective,
  ],
  templateUrl: "./spot-list.component.html",
  styleUrl: "./spot-list.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SpotListComponent {
  highlightedSpots = input<SpotPreviewData[]>([]);
  spots = input<(Spot | LocalSpot)[]>([]);
  mapZoom = input<number | null>(null);

  limit = input<number | undefined>(undefined);
  enableAnimation = input<boolean>(true);

  withHrefLink = input(true);
  showRatings = input<boolean>(true);

  text = input<string>($localize`Spots in this area`);
  hideHeader = input<boolean>(false);
  /** Off while the list cannot know yet whether the area is empty. */
  showEmptyText = input<boolean>(true);
  /** The place the list is about, so that the cards do not repeat its name. */
  place = input<string>("");

  viewMode = signal<SpotListViewMode>("grid");

  spotClickIndexEvent = output<number>({ alias: "spotClickIndex" });
  spotClick = output<ListedSpot>();

  // Filter out highlighted spots from regular spots
  remainingSpots = computed(() => {
    const spots = this.spots();
    const highlights = this.highlightedSpots();

    return spots.filter((spot) => {
      const foundSpot: SpotPreviewData | undefined = highlights.find(
        (highlightedSpot) => {
          if (spot instanceof Spot && highlightedSpot.id) {
            return highlightedSpot.id === spot.id;
          }
          return false;
        }
      );
      return !foundSpot;
    });
  });

  renderedHighlightedSpots = computed(() => {
    const limit = this.limit();
    const highlights = this.highlightedSpots();

    if (limit === undefined) {
      return highlights;
    }
    return highlights.slice(0, limit);
  });

  renderedRemainingSpots = computed(() => {
    const limit = this.limit();
    const remaining = this.remainingSpots();
    const renderedHighlightsCount = this.renderedHighlightedSpots().length;

    if (limit === undefined) {
      return remaining;
    }

    const remainingLimit = limit - renderedHighlightsCount;
    if (remainingLimit <= 0) {
      return [];
    }
    return remaining.slice(0, remainingLimit);
  });

  readonly highlightedCards = computed(() =>
    this._arrange(this.renderedHighlightedSpots()),
  );
  readonly remainingCards = computed(() =>
    this._arrange(this.renderedRemainingSpots()),
  );

  /**
   * Spots with a photo first, as big cards side by side. The others follow as
   * rows, which need the whole width of a phone. The list view has rows only.
   */
  private _arrange(spots: readonly ListedSpot[]): {
    photoCards: SpotCard[];
    rows: SpotCard[];
  } {
    const cards = spots.map((spot, index) => ({ spot, index }));
    if (this.viewMode() === "compact") return { photoCards: [], rows: cards };
    return {
      photoCards: cards.filter(({ spot }) => hasSpotPhoto(spot)),
      rows: cards.filter(({ spot }) => !hasSpotPhoto(spot)),
    };
  }

  onSpotClick(spot: ListedSpot, spotIndex: number) {
    this.spotClick.emit(spot);
    this.spotClickIndexEvent.emit(spotIndex);
  }

  onSpotLinkClick(
    event: MouseEvent,
    spot: ListedSpot,
    spotIndex: number,
  ): void {
    if (event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
      return;
    }

    event.preventDefault();
    this.onSpotClick(spot, spotIndex);
  }

  setViewMode(event: MatButtonToggleChange) {
    this.viewMode.set(event.value === "compact" ? "compact" : "grid");
  }

  spotPathSegment(spot: ListedSpot): string {
    return spot instanceof LocalSpot && !(spot instanceof Spot)
      ? ""
      : (spot.slug ?? spot.id ?? "");
  }

  spotPath(spot: ListedSpot): string {
    return `/map/spots/${encodeURIComponent(this.spotPathSegment(spot))}`;
  }

  trackSpot(index: number, spot: ListedSpot): string {
    if ("id" in spot && spot.id) {
      return spot.id;
    }
    return index.toString();
  }
}
