import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  input,
  inject,
  output,
} from "@angular/core";
import { animate, style, transition, trigger } from "@angular/animations";
import { MatButtonModule } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";
import { Event as PkEvent } from "../../../db/models/Event";
import { LocaleCode } from "../../../db/models/Interfaces";
import type { CommunityBorderSchema } from "../../../db/schemas/CommunityPageSchema";
import {
  eventImageDisplaySrc,
  eventStatusLabel,
  promotedEventLabel,
} from "../event-display/event-display.helpers";

/**
 * Shape needed by the island chip and its open/dismiss handlers. The
 * lightweight `CommunitySearchPreview` from typesense is assignable to
 * this; the full `CommunityLandingPageData` is *not* (it uses
 * `preferredSlug`, not `slug`) — the host accepts both via a union.
 */
export interface MapIslandCommunity {
  id?: string;
  communityKey: string;
  displayName: string;
  slug: string;
  scope?: "country" | "region" | "locality";
  countryCode?: string;
  canonicalPath?: string;
  totalSpots?: number;
  imageUrl?: string;
  boundsCenter?: [number, number];
  boundsRadiusM?: number;
  borderBox?: CommunityBorderSchema["box"];
  borderQuery?: string;
}

/**
 * Variant payloads for the map island. Add new kinds here as the island grows.
 */
export type MapIslandContent =
  | { kind: "filter"; message: string }
  | { kind: "event"; event: PkEvent }
  | { kind: "community"; community: MapIslandCommunity };

/**
 * The map island is a floating top-center overlay on the map, surfacing
 * context-relevant content: an active event in the visible region, a
 * matching community when looking at a place, or a "no spots for filter"
 * helper. Generalizes the previous inline `filterHelper` template.
 *
 * Presentational only — variant selection and dismissal logic live in the
 * host (map-page).
 */
@Component({
  selector: "app-map-island",
  imports: [MatButtonModule, MatIconModule, MatTooltipModule],
  templateUrl: "./map-island.component.html",
  styleUrl: "./map-island.component.scss",
  animations: [
    trigger("islandState", [
      transition(":enter", [
        style({ opacity: 0 }),
        animate("180ms ease-out", style({ opacity: 1 })),
      ]),
      transition(":leave", [
        animate("160ms ease-in", style({ opacity: 0 })),
      ]),
      transition("* => *", [
        style({ opacity: 0 }),
        animate("220ms ease-out", style({ opacity: 1 })),
      ]),
    ]),
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MapIslandComponent {
  private readonly _locale = inject<LocaleCode>(LOCALE_ID);

  /** Active content. When null, the island renders nothing. */
  content = input<MapIslandContent | null>(null);

  readonly contentAnimationKey = computed(() => {
    const c = this.content();
    if (!c) return "none";
    if (c.kind === "event") return `event:${c.event.id}`;
    if (c.kind === "community") return `community:${c.community.communityKey}`;
    return `filter:${c.message}`;
  });

  readonly eventStatus = computed<"upcoming" | "live" | "past" | null>(() => {
    const c = this.content();
    return c?.kind === "event" ? c.event.status() : null;
  });

  readonly eventDisclosure = computed<string>(() => {
    const c = this.content();
    if (c?.kind !== "event") return "";
    const status = this.eventStatus();
    if (!status) return "";
    return eventStatusLabel(c.event, status, this._locale, "mapIsland");
  });

  readonly promotedEventLabel = computed(() => promotedEventLabel("short"));

  readonly hasBroadcast = computed(() => {
    const content = this.content();
    return (
      content?.kind === "event" &&
      this.eventStatus() === "live" &&
      content.event.livestreamLive
    );
  });

  readonly dismissEventLabel = computed(() => {
    const c = this.content();
    return c?.kind === "event" && c.event.isSponsored
      ? $localize`:Accessible label and tooltip for hiding a promoted event@@map_island.event_hide_promoted:Hide this promotion`
      : $localize`:Accessible label and tooltip for hiding an event@@map_island.event_hide:Hide this event`;
  });

  eventLogoSrc(event: PkEvent): string | undefined {
    return eventImageDisplaySrc(event.effectiveBadgeLogoSrc());
  }

  /** Filter variant: user clicked clear. */
  clearFilter = output<void>();

  /** Event variant: user opened the event (e.g., navigates to event page). */
  openEvent = output<PkEvent>();
  /** Event variant: user dismissed the chip (host should suppress for some time). */
  dismissEvent = output<PkEvent>();

  /** Community variant: user opened the community landing. */
  openCommunity = output<MapIslandCommunity>();
  /** Community variant: user dismissed the chip. */
  dismissCommunity = output<MapIslandCommunity>();

  onClearFilter() {
    this.clearFilter.emit();
  }

  onOpenEvent() {
    const c = this.content();
    if (c?.kind === "event") this.openEvent.emit(c.event);
  }

  onDismissEvent() {
    const c = this.content();
    if (c?.kind === "event") this.dismissEvent.emit(c.event);
  }

  onOpenCommunity() {
    const c = this.content();
    if (c?.kind === "community") this.openCommunity.emit(c.community);
  }

  onDismissCommunity() {
    const c = this.content();
    if (c?.kind === "community") this.dismissCommunity.emit(c.community);
  }
}
