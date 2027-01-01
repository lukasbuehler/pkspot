import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from "@angular/core";
import { NgTemplateOutlet } from "@angular/common";
import { MatDialog } from "@angular/material/dialog";
import { MatButtonModule } from "@angular/material/button";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { MatIconModule } from "@angular/material/icon";
import type {
  EventCategory,
  EventListingTier,
  EventRegionKey,
} from "../../../db/schemas/EventSchema";
import type { EventsDiscoveryView } from "./event-discovery-view-toggle.component";
import { FilterChipsBarComponent } from "../filter-chips-bar/filter-chips-bar.component";
import { communityKeyFallbackName, isCommunityKey } from "../../../db/schemas/EventCommunities";
import { eventDateRangeLabel, type EventDateRange } from "./event-date-range";
import {
  EventFiltersDialogComponent,
  type EventFiltersDialogData,
  type EventFiltersDialogResult,
} from "./event-filters-dialog.component";
import {
  EventPlaceChipComponent,
  type EventCountryFilterOption,
  type EventPlaceChoice,
  type EventRegionFilterOption,
} from "./event-place-chip.component";

export type EventsListPeriod = "upcoming" | "past";

export interface EventCategoryFilterOption {
  id: EventCategory;
  label: string;
  icon: string;
  count: number;
}

export interface EventSeriesFilterOption {
  id: string;
  label: string;
  count: number;
  logoSrc?: string;
  logoBackground: string;
}

export interface EventListingTierFilterOption {
  id: EventListingTier;
  label: string;
  count: number;
}

@Component({
  selector: "app-event-discovery-toolbar",
  imports: [
    EventPlaceChipComponent,
    FilterChipsBarComponent,
    MatButtonModule,
    MatButtonToggleModule,
    MatIconModule,
    NgTemplateOutlet,
  ],
  templateUrl: "./event-discovery-toolbar.component.html",
  styleUrl: "./event-discovery-toolbar.component.scss",
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EventDiscoveryToolbarComponent {
  readonly query = input("");
  readonly view = input.required<EventsDiscoveryView>();
  readonly period = input<EventsListPeriod>("upcoming");
  readonly areaKey = input("");
  /** Name of the community in `areaKey`, once it has loaded. */
  readonly areaLabel = input("");
  readonly categoryOptions = input<readonly EventCategoryFilterOption[]>([]);
  readonly seriesOptions = input<readonly EventSeriesFilterOption[]>([]);
  readonly listingTierOptions = input<readonly EventListingTierFilterOption[]>(
    [],
  );
  readonly regionOptions = input<readonly EventRegionFilterOption[]>([]);
  readonly countryOptions = input<readonly EventCountryFilterOption[]>([]);
  /** All regions and countries for the location chip, whatever is selected. */
  readonly placeRegionOptions = input<readonly EventRegionFilterOption[]>([]);
  readonly placeCountryOptions = input<readonly EventCountryFilterOption[]>([]);
  readonly placeTotal = input<number | null>(null);
  readonly selectedCountries = input<readonly string[]>([]);
  readonly selectedCategories = input<readonly EventCategory[]>([]);
  readonly selectedSeriesIds = input<readonly string[]>([]);
  readonly selectedListingTiers = input<readonly EventListingTier[]>([]);
  readonly selectedRegions = input<readonly EventRegionKey[]>([]);
  readonly dateRange = input<EventDateRange | null>(null);
  /** Off while the page shows an empty state that carries its own reset button. */
  readonly showClearFilters = input(true);
  /** Date windows only make sense for the upcoming list. */
  readonly showDateRange = computed(
    () => this.view() === "list" && this.period() === "upcoming",
  );

  private readonly _dialog = inject(MatDialog);

  /**
   * The row holds event types, after the location chip that shows the chosen
   * region, country or community. Series and organiser live in the Filter
   * dialog; once chosen they also show here, so they can be removed with one
   * tap.
   */
  readonly detailChips = computed(() => [
    ...this.categoryOptions().map(option => ({
      urlParam: `category:${option.id}`, label: `${option.label} ${option.count}`, icon: option.icon,
    })),
    ...this.seriesOptions()
      .filter(option => this.selectedSeriesIds().includes(option.id))
      .map(option => ({
        urlParam: `series:${option.id}`, label: option.label, imageSrc: option.logoSrc, imageBackground: option.logoBackground,
      })),
    ...this.listingTierOptions()
      .filter(option => this.selectedListingTiers().includes(option.id))
      .map(option => ({ urlParam: `tier:${option.id}`, label: option.label, icon: "groups" })),
    ...this.activeDateRanges().map(range => ({
      urlParam: `date:${range}`, label: eventDateRangeLabel(range), icon: "date_range",
    })),
  ]);
  /** Only community keys have a name; other `area` values are map areas. */
  readonly communityLabel = computed(() => {
    const key = this.areaKey();
    return isCommunityKey(key)
      ? this.areaLabel() || communityKeyFallbackName(key)
      : "";
  });
  private readonly activeDateRanges = computed(() => {
    const range = this.dateRange();
    return range && this.showDateRange() ? [range] : [];
  });
  /** Whether the Filter dialog has anything to offer. */
  readonly hasDialogFilters = computed(
    () =>
      this.showDateRange() ||
      this.seriesOptions().length > 0 ||
      this.listingTierOptions().length > 0 ||
      this.regionOptions().length > 0 ||
      this.countryOptions().length > 0,
  );
  /** Places are left out: the location chip already shows them as chosen. */
  readonly dialogFiltersActive = computed(
    () =>
      this.activeDateRanges().length > 0 ||
      this.selectedSeriesIds().length > 0 ||
      this.selectedListingTiers().length > 0,
  );
  readonly selectedDetails = computed(() => [
    ...this.selectedCategories().map(id => `category:${id}`),
    ...this.selectedSeriesIds().map(id => `series:${id}`),
    ...this.selectedListingTiers().map(id => `tier:${id}`),
    ...this.activeDateRanges().map(range => `date:${range}`),
  ]);

  toggleDetail(value: string): void {
    const category = this.categoryOptions().find(option => `category:${option.id}` === value);
    if (category) { this.categoryToggled.emit(category.id); return; }
    const series = this.seriesOptions().find(option => `series:${option.id}` === value);
    if (series) { this.seriesToggled.emit(series.id); return; }
    const tier = this.listingTierOptions().find(option => `tier:${option.id}` === value);
    if (tier) { this.listingTierToggled.emit(tier.id); return; }
    if (value.startsWith("date:")) this.dateRangeCleared.emit();
  }

  openFilters(): void {
    const data: EventFiltersDialogData = {
      regions: this.regionOptions(),
      countries: this.countryOptions(),
      series: this.seriesOptions(),
      listingTiers: this.listingTierOptions(),
      selectedRegions: this.selectedRegions(),
      selectedCountries: this.selectedCountries(),
      selectedSeriesIds: this.selectedSeriesIds(),
      selectedListingTiers: this.selectedListingTiers(),
      showDateRange: this.showDateRange(),
      selectedDateRange: this.dateRange(),
    };
    this._dialog
      .open<EventFiltersDialogComponent, EventFiltersDialogData, EventFiltersDialogResult>(
        EventFiltersDialogComponent,
        { data, width: "min(520px, calc(100vw - 32px))", autoFocus: "dialog" },
      )
      .afterClosed()
      .subscribe((result) => {
        // One output, so the page applies every change in a single navigation.
        if (result) this.dialogFiltersApplied.emit(result);
      });
  }

  readonly periodChange = output<EventsListPeriod>();
  readonly categoryToggled = output<EventCategory>();
  readonly seriesToggled = output<string>();
  readonly listingTierToggled = output<EventListingTier>();
  readonly placeSelected = output<EventPlaceChoice>();
  readonly filtersCleared = output<void>();
  readonly subscribeRequested = output<void>();
  readonly dateRangeCleared = output<void>();
  readonly dialogFiltersApplied = output<EventFiltersDialogResult>();

  showsClearButton(): boolean {
    return this.showClearFilters() && this.hasFilters();
  }

  hasFilters(): boolean {
    return (
      !!this.areaKey() ||
      this.selectedCategories().length > 0 ||
      this.selectedSeriesIds().length > 0 ||
      this.selectedListingTiers().length > 0 ||
      this.selectedRegions().length > 0 ||
      this.selectedCountries().length > 0 ||
      this.activeDateRanges().length > 0 ||
      !!this.query()
    );
  }
}
