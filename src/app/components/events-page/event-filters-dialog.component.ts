import { ChangeDetectionStrategy, Component, inject, signal } from "@angular/core";
import { MatButtonModule } from "@angular/material/button";
import { MatChipsModule } from "@angular/material/chips";
import { MAT_DIALOG_DATA, MatDialogModule, MatDialogRef } from "@angular/material/dialog";
import type { EventListingTier, EventRegionKey } from "../../../db/schemas/EventSchema";
import type {
  EventListingTierFilterOption,
  EventSeriesFilterOption,
} from "./event-discovery-toolbar.component";
import type {
  EventCountryFilterOption,
  EventRegionFilterOption,
} from "./event-place-chip.component";
import { EVENT_DATE_RANGES, eventDateRangeLabel, type EventDateRange } from "./event-date-range";

export interface EventFiltersDialogData {
  regions: readonly EventRegionFilterOption[];
  countries: readonly EventCountryFilterOption[];
  series: readonly EventSeriesFilterOption[];
  listingTiers: readonly EventListingTierFilterOption[];
  selectedRegions: readonly EventRegionKey[];
  /** Uppercase ISO country codes. */
  selectedCountries: readonly string[];
  selectedSeriesIds: readonly string[];
  selectedListingTiers: readonly EventListingTier[];
  /** Offered only for upcoming events in the list. */
  showDateRange: boolean;
  selectedDateRange: EventDateRange | null;
}

export interface EventFiltersDialogResult {
  regions: EventRegionKey[];
  countryCodes: string[];
  seriesIds: string[];
  listingTiers: EventListingTier[];
  dateRange: EventDateRange | null;
}

/**
 * Where and by whom: the filters beside the event-type chips. Types stay in the
 * chip row; region, country, series and organiser are chosen here so the two kinds of
 * filter are not mixed in one line.
 */
@Component({
  selector: "app-event-filters-dialog",
  imports: [MatButtonModule, MatChipsModule, MatDialogModule],
  templateUrl: "./event-filters-dialog.component.html",
  styleUrl: "./event-filters-dialog.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventFiltersDialogComponent {
  readonly data = inject<EventFiltersDialogData>(MAT_DIALOG_DATA);
  private readonly _dialogRef = inject(
    MatDialogRef<EventFiltersDialogComponent, EventFiltersDialogResult>,
  );

  /** Under "Organised by", the tiers read as who organises, not "Events". */
  readonly tierLabels: Record<EventListingTier, string> = {
    formal: $localize`:@@events.filters_dialog.tier_formal:Organisers`,
    community: $localize`:@@events.filters_dialog.tier_community:Community`,
  };

  readonly dateRanges = EVENT_DATE_RANGES.map((id) => ({ id, label: eventDateRangeLabel(id) }));
  readonly dateRange = signal<EventDateRange | null>(this.data.selectedDateRange);
  readonly regions = signal<EventRegionKey[]>([...this.data.selectedRegions]);
  readonly countryCodes = signal<string[]>([...this.data.selectedCountries]);
  readonly seriesIds = signal<string[]>([...this.data.selectedSeriesIds]);
  readonly listingTiers = signal<EventListingTier[]>([
    ...this.data.selectedListingTiers,
  ]);

  setDateRange(value: EventDateRange | null | undefined): void {
    this.dateRange.set(value ?? null);
  }

  setRegions(value: EventRegionKey[] | null): void {
    this.regions.set(value ?? []);
  }

  setCountries(value: string[] | null): void {
    this.countryCodes.set(value ?? []);
  }

  setSeries(value: string[] | null): void {
    this.seriesIds.set(value ?? []);
  }

  setListingTiers(value: EventListingTier[] | null): void {
    this.listingTiers.set(value ?? []);
  }

  reset(): void {
    this.dateRange.set(null);
    this.regions.set([]);
    this.countryCodes.set([]);
    this.seriesIds.set([]);
    this.listingTiers.set([]);
  }

  apply(): void {
    this._dialogRef.close({
      regions: this.regions(),
      countryCodes: this.countryCodes(),
      seriesIds: this.seriesIds(),
      listingTiers: this.listingTiers(),
      dateRange: this.data.showDateRange ? this.dateRange() : null,
    });
  }
}
