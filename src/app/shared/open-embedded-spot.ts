import type { LocalSpot, Spot } from "../../db/models/Spot";
import type { SpotPreviewData } from "../../db/schemas/SpotPreviewData";
import type { SpotId } from "../../db/schemas/SpotSchema";

export type EmbeddedSpot = Spot | LocalSpot | SpotPreviewData | SpotId;

export function embeddedSpotId(spot: EmbeddedSpot): string | undefined {
  return typeof spot === "string" ? spot : "id" in spot ? spot.id : undefined;
}

/** The Spot's page on PK Spot itself. Only in the browser. */
export function embeddedSpotUrl(id: string): string {
  return new URL(`/map/spots/${encodeURIComponent(id)}`, window.location.origin).href;
}

/** Opens a Spot from an embed on PK Spot itself, in a new tab. */
export function openEmbeddedSpot(spot: EmbeddedSpot): void {
  const id = embeddedSpotId(spot);
  if (id) window.open(embeddedSpotUrl(id), "_blank", "noopener,noreferrer");
}
