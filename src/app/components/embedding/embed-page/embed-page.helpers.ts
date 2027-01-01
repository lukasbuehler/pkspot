import type { ThemePreference } from "../../../shared/theme";
import { ParamMap } from "@angular/router";
import { isCommunityKey } from "../../../../db/schemas/EventCommunities";
import type { EventsDiscoveryView } from "../../events-page/event-discovery-view-toggle.component";
import { coerceMapEmbedContent, type MapEmbedContent } from "../../../shared/map-embed";
import {
  type EventCalendarFilters,
  eventCalendarFilterParams,
} from "../../../shared/event-calendar-filters";

export type EmbedType =
  | "map"
  | "event"
  | "event-map"
  | "events"
  | "spot";

export type SupportedEmbedLanguage =
  | "en"
  | "de"
  | "fr"
  | "it"
  | "nl"
  | "es";

export type EmbedLanguage = SupportedEmbedLanguage | "auto";

export interface EmbedCreditText {
  iframeTitle: string;
  interactiveLabel: string;
  dataByLabel: string;
}

export const defaultEmbedType: EmbedType = "map";

export const supportedEmbedLanguageCodes: SupportedEmbedLanguage[] = [
  "en",
  "de",
  "fr",
  "it",
  "nl",
  "es",
];

export const embedCreditTextByLanguage: Record<
  SupportedEmbedLanguage,
  EmbedCreditText
> = {
  en: {
    iframeTitle: "PK Spot embedded event",
    interactiveLabel: "Interactive event embed",
    dataByLabel: "Event data by",
  },
  de: {
    iframeTitle: "Eingebetteter PK Spot Event",
    interactiveLabel: "Interaktiver Event-Embed",
    dataByLabel: "Eventdaten von",
  },
  fr: {
    iframeTitle: "Événement PK Spot intégré",
    interactiveLabel: "Événement interactif intégré",
    dataByLabel: "Données d'événement par",
  },
  it: {
    iframeTitle: "Evento PK Spot incorporato",
    interactiveLabel: "Evento interattivo incorporato",
    dataByLabel: "Dati evento da",
  },
  nl: {
    iframeTitle: "Ingesloten PK Spot-evenement",
    interactiveLabel: "Interactieve evenementembed",
    dataByLabel: "Evenementgegevens door",
  },
  es: {
    iframeTitle: "Evento PK Spot insertado",
    interactiveLabel: "Evento interactivo insertado",
    dataByLabel: "Datos del evento de",
  },
};

export function coerceEmbedType(value: string | null): EmbedType | null {
  if (
    value === "map" ||
    value === "event" ||
    value === "event-map" ||
    value === "events" ||
    value === "spot"
  ) {
    return value;
  }

  return null;
}

export function coerceEmbedLanguage(value: string | null): EmbedLanguage | null {
  if (value === "auto") return "auto";
  if (value === "de-CH") return "de";
  if (supportedEmbedLanguageCodes.includes(value as SupportedEmbedLanguage)) {
    return value as SupportedEmbedLanguage;
  }

  return null;
}

export function normalizeEmbedLanguage(
  value: string | null | undefined,
): SupportedEmbedLanguage {
  const language = value?.split("-")[0];
  const supported = supportedEmbedLanguageCodes.find(
    (code) => code === language,
  );

  return supported ?? "en";
}

export function embedCreditTextForLanguage(
  value: string | null | undefined,
): EmbedCreditText {
  return embedCreditTextByLanguage[normalizeEmbedLanguage(value)];
}

/**
 * First line of every embed snippet. It keeps a pointer to the Embedding
 * Terms (Terms of Service, section 17) in the source of the website that
 * uses the code, on the same site the frame comes from.
 */
export function embedTermsComment(iframeUrl: string): string {
  let origin = "https://pkspot.app";
  try {
    const url = new URL(iframeUrl);
    // The apps run on capacitor://, whose origin is not a public address.
    if (url.protocol === "https:" || url.protocol === "http:") {
      origin = url.origin;
    }
  } catch {
    // A relative or broken address keeps the production link.
  }
  return `<!-- PK Spot embed. By using this code you accept the Embedding Terms: ${origin}/terms-of-service#embedding -->`;
}

export function readEmbedPageEventId(paramMap: ParamMap): string | null {
  const eventId = paramMap.get("eventId")?.trim();
  return eventId || null;
}

export function readEmbedPageType(paramMap: ParamMap): EmbedType | null {
  const value = paramMap.get("embedType") ?? paramMap.get("type");
  // Addresses from before the community card became a map of the community.
  if (value === "community") return "map";
  // An address with only an event is about that event.
  return coerceEmbedType(value) ?? (readEmbedPageEventId(paramMap) ? "event" : null);
}

export function readEmbedPageMapContent(paramMap: ParamMap): MapEmbedContent {
  const type = paramMap.get("embedType") ?? paramMap.get("type");
  return type === "community"
    ? "community"
    : coerceMapEmbedContent(paramMap.get("mapContent"));
}

/** The embed page starts with the calendar; the embed itself with the list. */
export function readEmbedPageEventView(paramMap: ParamMap): EventsDiscoveryView {
  return paramMap.get("view") === "list" ? "list" : "calendar";
}

export function readEmbedPageLanguage(
  paramMap: ParamMap,
): EmbedLanguage | null {
  return coerceEmbedLanguage(
    paramMap.get("language") ?? paramMap.get("lang"),
  );
}

export interface MapEmbedSettings {
  content: MapEmbedContent;
  /** Public slug of the community. */
  community: string;
  /** Slug or ID of the verifying organization. */
  organization: string;
  /** `south,west,north,east`, see `parseMapEmbedArea`. */
  area: string;
}

/**
 * The query of `/embedded/map` for these settings, or null while the part that
 * the chosen content needs is still missing.
 */
export function mapEmbedContentParams(map: MapEmbedSettings): Record<string, string> | null {
  if (map.content === "all") return {};
  const value = map[map.content];
  return value ? { [map.content]: value } : null;
}

export function buildEmbedPageQueryParams(input: {
  eventId: string;
  embedType: EmbedType;
  language: EmbedLanguage;
  spotIds?: string[];
  communityId?: string;
  communitySlug?: string;
  showMap?: boolean;
  /** What the map shows; only used by the `map` embed type. */
  map?: MapEmbedSettings;
  /** Event calendar filters; only used by the `events` embed type. */
  eventFilters?: EventCalendarFilters;
  showSubscribe?: boolean;
  /** How the `events` embed shows the events; the calendar is the default. */
  eventView?: EventsDiscoveryView;
  /** Only the `event-map` embed has a header to show. */
  showEventHeader?: boolean;
  safeArea?: SafeAreaInsets;
  theme?: ThemePreference;
}): Record<string, string | null> {
  const eventId = input.eventId.trim();

  return {
    ...(input.embedType === "events" && input.eventFilters
      ? eventCalendarFilterParams(input.eventFilters)
      : {}),
    ...(input.embedType === "events" && input.showSubscribe === false
      ? { showSubscribe: "false" }
      : {}),
    ...(input.embedType === "events" && input.eventView === "list"
      ? { view: "list" }
      : {}),
    ...(input.embedType === "event-map" && input.showEventHeader
      ? { showHeader: "true" }
      : {}),
    eventId: eventId || null,
    ...(input.spotIds?.length ? { spotIds: input.spotIds.join(",") } : {}),
    ...(input.communityId ? { communityId: input.communityId } : {}),
    ...(input.communitySlug ? { communitySlug: input.communitySlug } : {}),
    ...(input.showMap === false ? { showMap: "false" } : {}),
    ...(input.embedType === "map" && input.map && input.map.content !== "all"
      ? {
          mapContent: input.map.content,
          ...(input.map.content === "area" && input.map.area ? { area: input.map.area } : {}),
          ...(input.map.content === "organization" && input.map.organization
            ? { organization: input.map.organization }
            : {}),
        }
      : {}),
    embedType: input.embedType,
    language: input.language === "auto" ? null : input.language,
    ...(input.safeArea && formatSafeAreaInsets(input.safeArea)
      ? { safeArea: formatSafeAreaInsets(input.safeArea) }
      : {}),
    ...(input.theme && input.theme !== "system" ? { theme: input.theme } : {}),
  };
}

/**
 * Adds `theme=light` or `theme=dark` to an embed URL, for a website that has
 * only one look. Without it the embed follows the visitor's device; ThemeService
 * and the script in index.html read it.
 */
export function withThemeQuery(url: string, theme: ThemePreference): string {
  if (!url || theme === "system") return url;
  return `${url}${url.includes("?") ? "&" : "?"}theme=${theme}`;
}

/**
 * The event filter's communities after the picker emits `key`. The picker
 * shows one community, so choosing one replaces the list. When it restores a
 * key that is already active, for example the first of two from a shared
 * embed URL, the list stays as it is, so the other community is kept.
 */
export function eventCommunitiesAfterSelection(
  current: readonly string[],
  key: string,
): readonly string[] {
  if (isCommunityKey(key) && current.includes(key)) return current;
  return isCommunityKey(key) ? [key] : [];
}

/** Insets in CSS px, in the order top, right, bottom, left. */
export type SafeAreaInsets = readonly [number, number, number, number];
export const NO_SAFE_AREA: SafeAreaInsets = [0, 0, 0, 0];
/** The same limit the early script in `index.html` accepts. */
export const MAX_SAFE_AREA_INSET_PX = 200;

/** One inset as the embed page stores it: a whole number from 0 to 200. */
export function clampSafeAreaInset(value: unknown): number {
  const inset = Number(value);
  if (!Number.isFinite(inset)) return 0;
  return Math.min(MAX_SAFE_AREA_INSET_PX, Math.max(0, Math.round(inset)));
}

/**
 * Reads `top,right,bottom,left`. Anything else, such as three values or a
 * value over 200, means no safe area, as in `index.html`.
 */
export function parseSafeAreaInsets(value: string | null): SafeAreaInsets {
  const insets = (value ?? "").split(",").map((part) => (part.trim() ? Number(part) : NaN));
  if (
    insets.length !== 4 ||
    !insets.every((inset) => Number.isFinite(inset) && inset >= 0 && inset <= MAX_SAFE_AREA_INSET_PX)
  ) {
    return NO_SAFE_AREA;
  }
  return insets.map(clampSafeAreaInset) as unknown as SafeAreaInsets;
}

/** The `safe-area` value, or null when every inset is 0. */
export function formatSafeAreaInsets(insets: SafeAreaInsets): string | null {
  return insets.some((inset) => inset > 0) ? insets.join(",") : null;
}

/**
 * Adds `safe-area=top,right,bottom,left` to an embed URL. A page that shows the
 * embed inside a drawn phone passes that phone's insets, because an iframe
 * has no notch or home indicator of its own.
 */
export function withSafeAreaQuery(url: string, insets: SafeAreaInsets): string {
  const value = formatSafeAreaInsets(insets);
  if (!url || !value) return url;
  return `${url}${url.includes("?") ? "&" : "?"}safe-area=${value}`;
}
