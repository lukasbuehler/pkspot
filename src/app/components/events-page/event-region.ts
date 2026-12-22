import {
  deriveEventCountryCode,
  eventRegionsForCountry,
} from "../../../db/schemas/EventGeography";
import type { EventRegionKey } from "../../../db/schemas/EventSchema";
import type { EventDiscoveryItem } from "../../services/search.service";

type EventPlaceSource = Pick<
  EventDiscoveryItem,
  "countryCode" | "communityKeys" | "regionKeys"
>;

/** Uppercase ISO code of the event's country, also for older events that only carry a country community. */
export function eventCountry(event: EventPlaceSource): string | undefined {
  return deriveEventCountryCode(event.countryCode, event.communityKeys);
}

/** The region an event is coloured by: the stored one, or the region of its country. */
export function eventRegion(event: EventPlaceSource): EventRegionKey | undefined {
  return event.regionKeys?.[0] ?? eventRegionsForCountry(eventCountry(event))[0];
}

/**
 * CSS colour of a region, defined once in `styles.scss`. Events without a
 * region use the primary colour.
 */
export function eventRegionColor(region: EventRegionKey | undefined): string {
  return region ? `var(--event-region-${region})` : "var(--mat-sys-primary)";
}
