import type { EventCardPreviewSchema, EventSchema } from "./EventSchema";

/**
 * What a card needs to describe an event without reading the event itself.
 * Functions copy these fields onto Spots (`upcoming_events`) and community
 * pages (`eventPreviews`), and refresh the copies when one of them changes.
 *
 * `organizer_user` is left out on purpose: a member's name and picture would
 * then live on in every copy. Such an event shows as a community event.
 */
export const EVENT_CARD_PREVIEW_FIELDS = [
  "slug",
  "name",
  "description",
  "description_i18n",
  "banner_src",
  "banner_fit",
  "banner_accent_color",
  "logo_src",
  "logo_fit",
  "logo_background_color",
  "organizer",
  "organizer_name",
  "venue_string",
  "locality_string",
  "place_names",
  "start",
  "end",
  "timing",
  "time_zone",
  "lifecycle_status",
  "url",
  "ticket_options",
  "is_free",
  "location",
  "location_raw",
  "bounds",
  "sponsor",
  "is_promoted",
  "is_sponsored",
  "external_source",
  "event_categories",
  "listing_tier",
  "series_ids",
  "rsvp_counts",
] as const satisfies readonly (keyof EventSchema)[];

export function buildEventCardPreview(
  id: string,
  event: EventSchema,
): EventCardPreviewSchema {
  const fields = Object.fromEntries(
    EVENT_CARD_PREVIEW_FIELDS.map((field) => [field, event[field]]),
  ) as Partial<EventSchema>;
  const preview = {
    ...fields,
    id,
    is_promoted: event.is_promoted ?? event.is_sponsored,
    is_sponsored: event.is_sponsored ?? event.is_promoted,
    // Cards only name the lowest price, so the texts and links stay behind.
    ticket_options: event.ticket_options?.map((ticket) => ({
      id: ticket.id,
      label: ticket.label,
      ...(ticket.price ? { price: ticket.price } : {}),
      ...(ticket.availability ? { availability: ticket.availability } : {}),
    })),
  };
  return Object.fromEntries(
    Object.entries(preview).filter(([, value]) => value !== undefined),
  ) as unknown as EventCardPreviewSchema;
}
