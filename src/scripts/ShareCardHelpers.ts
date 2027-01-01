import { SUPPORTED_UI_LOCALES } from "../app/config/ui-locales";

export type ShareCardKind = "spot" | "event" | "community" | "profile";
export interface ShareCardTarget { kind: ShareCardKind; id: string }

const LOCALE_PREFIX_PATTERN = new RegExp(
  `^\\/(?:${SUPPORTED_UI_LOCALES.map((locale) => locale.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|")})(?=\\/|$)`,
);

/** Only entity detail pages. Sessions, logs, editing and account routes are excluded. */
export function shareCardTargetFromPath(path: string): ShareCardTarget | null {
  const clean = path.split(/[?#]/)[0].replace(LOCALE_PREFIX_PATTERN, "");
  const match = /^(?:\/map\/(spots|communities)|\/(events|u))\/([\w:.-]+)\/?$/.exec(clean);
  if (!match || ["new", "create", "suggest", "session"].includes(match[3])) return null;
  return { kind: match[1] === "spots" ? "spot" : match[1] === "communities" ? "community" : match[2] === "events" ? "event" : "profile", id: match[3] };
}
export function shareCardImageUrl(projectId: string, target: ShareCardTarget, alias = false): string {
  return `https://europe-west1-${projectId}.cloudfunctions.net/shareCardImage?kind=${target.kind}&id=${encodeURIComponent(target.id)}${alias ? "&alias=1" : ""}`;
}
