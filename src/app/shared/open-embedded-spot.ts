import type { LocalSpot, Spot } from "../../db/models/Spot";
import type { SpotPreviewData } from "../../db/schemas/SpotPreviewData";
import type { SpotId } from "../../db/schemas/SpotSchema";

/** Opens a Spot from an embed on PK Spot itself, in a new tab. */
export function openEmbeddedSpot(spot: Spot | LocalSpot | SpotPreviewData | SpotId): void {
  const id = typeof spot === "string" ? spot : "id" in spot ? spot.id : undefined;
  if (!id) return;
  const url = new URL(`/map/spots/${encodeURIComponent(id)}`, window.location.origin);
  window.open(url.href, "_blank", "noopener,noreferrer");
}
