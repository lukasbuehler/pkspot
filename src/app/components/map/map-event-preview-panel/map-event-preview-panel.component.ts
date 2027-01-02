import { NgTemplateOutlet } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  viewChild,
} from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatProgressSpinnerModule } from "@angular/material/progress-spinner";
import { RouterLink } from "@angular/router";
import { Event as PkEvent } from "../../../../db/models/Event";
import { SeriesDocument } from "../../../services/firebase/firestore/series.service";
import { EventCardComponent } from "../../event-card/event-card.component";
import { EventRsvpComponent } from "../../event-rsvp/event-rsvp.component";
import { MapInfoPanelComponent } from "../../map-info-panel/map-info-panel.component";

/**
 * An event opened from its pin: its card, Interested, and the way to its page.
 * A first look that fits the half-raised sheet, not a second event page.
 */
@Component({
  selector: "app-map-event-preview-panel",
  imports: [
    EventCardComponent,
    EventRsvpComponent,
    MapInfoPanelComponent,
    MatButtonModule,
    MatIconModule,
    MatProgressSpinnerModule,
    NgTemplateOutlet,
    RouterLink,
  ],
  templateUrl: "./map-event-preview-panel.component.html",
  styleUrl: "./map-event-preview-panel.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapEventPreviewPanelComponent {
  readonly event = input<PkEvent | null>(null);
  readonly seriesById = input<Record<string, SeriesDocument>>({});
  /** For the bottom sheet: the low card with its image beside the text. */
  readonly compact = input(false);
  readonly backLabel = input<string | null>(null);
  readonly backTypeLabel = input<string | null>(null);

  readonly back = output<void>();
  readonly dismiss = output<void>();

  /** The button below the card goes where the card goes. */
  protected readonly card = viewChild(EventCardComponent);

  readonly title = $localize`:@@event_preview.event_tooltip:Event`;

  /** Whether an answer to "are you coming?" still means something. */
  readonly canRespond = computed(() => {
    const event = this.event();
    return !!event && !event.isPast() && event.lifecycleStatus !== "cancelled";
  });
}
