import type { SeriesSchema } from "../../../db/schemas/SeriesSchema";
import { eventImageDisplaySrc } from "./event-display.helpers";

/** How an event card shows one of the event's series. */
export interface SeriesBadge {
  id: string;
  label: string;
  /** Stands in for a missing logo. */
  shortLabel: string;
  logoSrc: string | undefined;
  background: string;
}

export function seriesBadge(id: string, series: SeriesSchema | undefined): SeriesBadge {
  const label = series?.name ?? nameFromId(id);
  const logoSrc = eventImageDisplaySrc(series?.logo_src);
  return {
    id,
    label,
    shortLabel: series?.short_name?.trim() || initials(label),
    logoSrc,
    background:
      series?.logo_background_color ??
      (logoSrc ? "var(--app-logo-backing)" : "var(--mat-sys-surface-container-high)"),
  };
}

function nameFromId(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join(" ");
}

/** Up to three initials; a single word gives its first two letters. */
function initials(label: string): string {
  const words = label.split(/[\s-]+/u).filter(Boolean);
  const letters =
    words.length > 1 ? words.slice(0, 3).map((word) => [...word][0]) : [...(words[0] ?? "")].slice(0, 2);
  return letters.join("").toUpperCase();
}
