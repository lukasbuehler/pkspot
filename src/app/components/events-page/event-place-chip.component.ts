import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from "@angular/core";
import { MatChipsModule } from "@angular/material/chips";
import { MatDividerModule } from "@angular/material/divider";
import { MatIconModule } from "@angular/material/icon";
import { MatMenuModule } from "@angular/material/menu";
import type { EventRegionKey } from "../../../db/schemas/EventSchema";
import { eventRegionColor } from "./event-region";

export interface EventRegionFilterOption {
  id: EventRegionKey;
  label: string;
  count: number;
}

export interface EventCountryFilterOption {
  /** Uppercase ISO 3166-1 alpha-2 code. */
  id: string;
  label: string;
  flag: string;
  count: number;
}

/** One place to show events of; an empty choice means everywhere. */
export interface EventPlaceChoice {
  region?: EventRegionKey;
  countryCode?: string;
}

/** Flags shown in front of "Countries…" as a hint of what opens. */
const COUNTRY_TEASER_FLAGS = 3;

/**
 * First chip of the Events filter row: where the events are. Its menu lists
 * the regions with their calendar colours, so it is also the legend.
 */
@Component({
  selector: "app-event-place-chip",
  imports: [MatChipsModule, MatDividerModule, MatIconModule, MatMenuModule],
  templateUrl: "./event-place-chip.component.html",
  styleUrl: "./event-place-chip.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventPlaceChipComponent {
  /** Every region, also those without events. */
  readonly regions = input<readonly EventRegionFilterOption[]>([]);
  readonly countries = input<readonly EventCountryFilterOption[]>([]);
  /** Number of events everywhere. */
  readonly total = input<number | null>(null);
  readonly selectedRegions = input<readonly EventRegionKey[]>([]);
  readonly selectedCountries = input<readonly string[]>([]);
  /** Name of the community the page is filtered by, or empty. */
  readonly communityLabel = input("");

  readonly placeSelected = output<EventPlaceChoice>();

  private readonly _chosen = computed(() => [
    ...(this.communityLabel()
      ? [{ label: this.communityLabel(), color: "", icon: "location_city" }]
      : []),
    ...this.countries()
      .filter((country) => this.selectedCountries().includes(country.id))
      .map((country) => ({
        label: `${country.flag} ${country.label}`.trim(),
        color: "",
        icon: "",
      })),
    ...this.regions()
      .filter((region) => this.selectedRegions().includes(region.id))
      .map((region) => ({
        label: region.label,
        color: eventRegionColor(region.id),
        icon: "",
      })),
  ]);
  readonly isFiltered = computed(() => this._chosen().length > 0);
  /** Icon and colour of a single place; several places only share a label. */
  readonly single = computed(() => {
    const chosen = this._chosen();
    if (chosen.length === 0) return { label: "", color: "", icon: "public" };
    return chosen.length === 1 ? chosen[0] : null;
  });
  readonly label = computed(() => {
    const [first, ...others] = this._chosen();
    if (!first) return $localize`:@@events.place.everywhere:Everywhere`;
    return others.length > 0 ? `${first.label} +${others.length}` : first.label;
  });
  readonly accessibleLabel = computed(
    () => $localize`:@@events.place.aria:Location: ${this.label()}:place:`,
  );
  readonly teaserFlags = computed(() =>
    this.countries()
      .slice(0, COUNTRY_TEASER_FLAGS)
      .map((country) => country.flag)
      .join(" "),
  );
  readonly regionColor = eventRegionColor;
}
