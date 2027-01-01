import type { Event as PkEvent } from "../../../db/models/Event";
import type { EventSearchPreview } from "../../services/search.service";
import {
  deriveEventOrganizerSearchFields,
  isEventOrganizerKind,
  type EventOrganizerSearchFields,
} from "../../../db/schemas/EventOrganizerSearchFields";

export type EventOrganizerPreviewFields = Pick<
  EventSearchPreview,
  | "organizerKind"
  | "organizerName"
  | "organizerOrganizationId"
  | "organizerSlug"
  | "organizerLogoSrc"
  | "organizerLogoBackgroundColor"
  | "organizerUserId"
  | "organizerAvatarSrc"
>;

/**
 * Maps the flat organizer fields to the preview fields the Event cards read.
 * Search hits and loaded models share it, so a card names the same host
 * whichever list it comes from.
 */
export function eventOrganizerPreviewFields(
  fields: EventOrganizerSearchFields,
  resolveLogoUrl: (url: string) => string | undefined = (url) => url,
): EventOrganizerPreviewFields {
  if (!isEventOrganizerKind(fields.organizer_kind)) return {};
  const logoUrl = readString(fields.organizer_logo_url);
  return {
    organizerKind: fields.organizer_kind,
    organizerName: readString(fields.organizer_display_name),
    organizerOrganizationId: readString(fields.organizer_organization_id),
    organizerSlug: readString(fields.organizer_organization_slug),
    organizerLogoSrc: logoUrl ? resolveLogoUrl(logoUrl) : undefined,
    organizerLogoBackgroundColor: readString(
      fields.organizer_logo_background_color,
    ),
    organizerUserId: readString(fields.organizer_user_id),
    organizerAvatarSrc: readString(fields.organizer_user_avatar_url),
  };
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

/**
 * Maps a loaded Event model back to the search preview shape that the shared
 * Event cards read, so lists holding models (the map panel) can show the same
 * card as the Events page.
 */
export function eventSearchPreviewFromEvent(
  event: PkEvent,
): EventSearchPreview {
  return {
    id: event.id,
    slug: event.slug,
    name: event.name,
    description: event.description,
    venueString: event.venueString,
    // The model already holds the town in the app language.
    localityString: event.localityLabel,
    bannerSrc: event.bannerSrc,
    bannerFit: event.bannerFit,
    bannerAccentColor: event.bannerAccentColor,
    logoSrc: event.logoSrc,
    logoFit: event.logoFit,
    logoBackgroundColor: event.logoBackgroundColor,
    sponsorName: event.sponsor?.name,
    sponsorLogoSrc: event.sponsor?.logo_src,
    sponsorLogoFit: event.sponsor?.logo_fit,
    sponsorLogoBackgroundColor: event.sponsor?.logo_background_color,
    isSponsored: event.isSponsored,
    isDraft: !event.published,
    hasOrganization: event.hasOrganization,
    // The model's organizer snapshots are already resolved for this platform.
    ...eventOrganizerPreviewFields(
      deriveEventOrganizerSearchFields({
        organizer: event.organizer,
        organizer_user: event.organizerUser,
        organizer_name: event.organizerName,
      }),
    ),
    hasVenueSpot: event.hasVenueSpot,
    venueSpotCount: event.venueSpotCount,
    startSeconds: Math.floor(event.start.getTime() / 1000),
    endSeconds: Math.floor(event.end.getTime() / 1000),
    activeUntilSeconds: event.activeUntil
      ? Math.floor(event.activeUntil.getTime() / 1000)
      : undefined,
    timing: event.timing,
    timeZone: event.timeZone,
    lifecycleStatus: event.lifecycleStatus,
    location: event.location
      ? [event.location.lat, event.location.lng]
      : undefined,
    externalProvider: event.externalSource?.provider,
    externalSourceUrl: event.externalSource?.url,
    url: event.url,
    eventLinks: event.eventLinks,
    livestreamLive: event.livestreamLive,
    ticketOptions: event.ticketOptions,
    isFree: event.isFree,
    spotIds: event.spotIds,
    communityKeys: event.communityKeys,
    seriesIds: event.seriesIds,
    eventCategories: event.eventCategories,
    listingTier: event.listingTier,
    countryCode: event.countryCode,
    regionKeys: event.regionKeys,
    communityBroadcast: event.communityBroadcast,
    kind: event.kind,
    rsvpCounts: event.rsvpCounts,
    seriesRoles: [],
    qualifiesToKeys: [],
    requiredQualifierKeys: [],
  };
}
