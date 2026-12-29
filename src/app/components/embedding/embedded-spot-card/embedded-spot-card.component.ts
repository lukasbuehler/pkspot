import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  LOCALE_ID,
  output,
  resource,
  signal,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatIconModule } from "@angular/material/icon";
import type { LocaleCode } from "../../../../db/models/Interfaces";
import type { LocalSpot, Spot } from "../../../../db/models/Spot";
import type { SpotPreviewData } from "../../../../db/schemas/SpotPreviewData";
import { SpotSelectionDataService } from "../../../services/spot-selection-data.service";
import {
  embeddedSpotId,
  embeddedSpotUrl,
  openEmbeddedSpot,
  type EmbeddedSpot,
} from "../../../shared/open-embedded-spot";
import { SpotPreviewCardComponent } from "../../spot-preview-card/spot-preview-card.component";

/** The same devices on which the map's pins show no card on hover. */
const NO_HOVER = "(hover: none), (pointer: coarse)";

/** Pixels a chosen Spot sits above the middle of the map, so the card does not cover it. */
export const EMBEDDED_SPOT_CARD_OFFSET_Y = 72;

/**
 * A small card over an embedded map with the Spot a visitor chose, so they see
 * what it is before they leave for PK Spot. With a mouse a pin already shows
 * its card on hover, so a click on it goes straight to PK Spot.
 */
@Component({
  selector: "app-embedded-spot-card",
  imports: [MatButtonModule, MatCardModule, MatIconModule, SpotPreviewCardComponent],
  templateUrl: "./embedded-spot-card.component.html",
  styleUrl: "./embedded-spot-card.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmbeddedSpotCardComponent {
  private readonly _spots = inject(SpotSelectionDataService);
  private readonly _locale = inject<LocaleCode>(LOCALE_ID);
  readonly closed = output<void>();

  /** The dot just reported, until the map also asks to open it. */
  private _dot: EmbeddedSpot | null = null;
  private readonly _chosen = signal<Spot | LocalSpot | SpotPreviewData | null>(null);
  private readonly _spotId = computed(() => {
    const spot = this._chosen();
    return spot ? embeddedSpotId(spot) : undefined;
  });
  /** A dot only knows its name, so the rest of the card is loaded. */
  private readonly _details = resource({
    params: () => {
      const spot = this._chosen();
      return spot && isOnlyAName(spot) ? this._spotId() : undefined;
    },
    loader: async ({ params }) => (await this._spots.resolve(params, this._locale)).makePreviewData(),
  });
  readonly spot = computed(() => (this._details.hasValue() ? this._details.value() : this._chosen()));
  readonly url = computed(() => {
    const id = this._spotId();
    return id ? embeddedSpotUrl(id) : null;
  });

  /** The map asks to open a Spot, whatever the visitor chose it with. */
  open(spot: EmbeddedSpot): void {
    // The map reports a dot twice: as a dot and as a Spot to open.
    if (this._dot === spot) {
      this._dot = null;
      return;
    }
    if (window.matchMedia?.(NO_HOVER).matches) this._show(spot);
    else this._leave(spot);
  }

  /** Dots never show a card on hover, so they show this one on every device. */
  openDot(spot: EmbeddedSpot): void {
    this._dot = spot;
    this._show(spot);
  }

  close(): void {
    if (!this._chosen()) return;
    this._chosen.set(null);
    this.closed.emit();
  }

  private _show(spot: EmbeddedSpot): void {
    if (typeof spot === "string" || !embeddedSpotId(spot)) this._leave(spot);
    else this._chosen.set(spot);
  }

  private _leave(spot: EmbeddedSpot): void {
    // The map now marks this Spot, so the card of the one before must go.
    this._chosen.set(null);
    openEmbeddedSpot(spot);
  }
}

function isOnlyAName(spot: Spot | LocalSpot | SpotPreviewData): boolean {
  return typeof spot.name === "string" && !("locality" in spot && spot.locality) && !("imageSrc" in spot && spot.imageSrc);
}
