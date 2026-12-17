import { AnyMedia, StorageMedia } from "../../../db/models/Media";
import { isFirstPartyStorageUrl } from "../../utils/first-party-media-url";

export interface HostedMediaCredit {
  /** Page the photo came from, such as an Instagram post or a source map. */
  url: string | null;
  /** Short name for the chip: the author, else the title. */
  label: string | null;
}

/**
 * Credit for a photo that PK Spot hosts but someone else made, such as an
 * imported photo. Returns null for external media, which keeps its own
 * "External media" link, and for photos without any credit (most uploads).
 */
export function hostedMediaCredit(media: AnyMedia): HostedMediaCredit | null {
  if (media.userId === "streetview") return null;
  if (!(media instanceof StorageMedia) && !isFirstPartyStorageUrl(media.src)) {
    return null;
  }
  const url =
    safeHttpUrl(media.sourcePageUrl) ??
    safeHttpUrl(media.attribution?.source_url);
  const label =
    media.attribution?.author?.trim() || media.attribution?.title?.trim() || null;
  return url || label ? { url, label } : null;
}

function safeHttpUrl(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
