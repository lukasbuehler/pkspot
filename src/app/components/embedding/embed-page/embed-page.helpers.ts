import { ParamMap } from "@angular/router";
import { isCommunityKey } from "../../../../db/schemas/EventCommunities";
import {
  type EventCalendarFilters,
  eventCalendarFilterParams,
} from "../../../shared/event-calendar-filters";

export type EmbedType =
  | "map"
  | "event"
  | "event-map"
  | "events"
  | "spot"
  | "community";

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

export const defaultEmbedType: EmbedType = "event";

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
    value === "spot" ||
    value === "community"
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

export function readEmbedPageEventId(paramMap: ParamMap): string | null {
  const eventId = paramMap.get("eventId")?.trim();
  return eventId || null;
}

export function readEmbedPageType(paramMap: ParamMap): EmbedType | null {
  return coerceEmbedType(paramMap.get("embedType") ?? paramMap.get("type"));
}

export function readEmbedPageLanguage(
  paramMap: ParamMap,
): EmbedLanguage | null {
  return coerceEmbedLanguage(
    paramMap.get("language") ?? paramMap.get("lang"),
  );
}

export function buildEmbedPageQueryParams(input: {
  eventId: string;
  embedType: EmbedType;
  language: EmbedLanguage;
  spotIds?: string[];
  communityId?: string;
  communitySlug?: string;
  showMap?: boolean;
  /** Event calendar filters; only used by the `events` embed type. */
  eventFilters?: EventCalendarFilters;
  showSubscribe?: boolean;
}): Record<string, string | null> {
  const eventId = input.eventId.trim();

  return {
    ...(input.embedType === "events" && input.eventFilters
      ? eventCalendarFilterParams(input.eventFilters)
      : {}),
    ...(input.embedType === "events" && input.showSubscribe === false
      ? { showSubscribe: "false" }
      : {}),
    eventId: eventId || null,
    ...(input.spotIds?.length ? { spotIds: input.spotIds.join(",") } : {}),
    ...(input.communityId ? { communityId: input.communityId } : {}),
    ...(input.communitySlug ? { communitySlug: input.communitySlug } : {}),
    ...(input.showMap === false ? { showMap: "false" } : {}),
    embedType: input.embedType,
    language: input.language === "auto" ? null : input.language,
  };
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
