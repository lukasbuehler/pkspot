import { MediaType } from "../../db/models/Interfaces";
import { LocalSpot, Spot } from "../../db/models/Spot";
import type { SpotPreviewData } from "../../db/schemas/SpotPreviewData";

export function isStreetViewUrl(url: string): boolean {
  return /maps\.googleapis\.com\/maps\/api\/streetview/iu.test(url);
}

/** The preview images stored with a Spot, the best one first. */
export function spotImageSources(spot: Spot | LocalSpot | SpotPreviewData): string[] {
  if (spot instanceof Spot || spot instanceof LocalSpot) {
    return spot
      .media()
      .filter((media) => media.type === MediaType.Image)
      .map((media) => media.getPreviewImageSrc());
  }
  return spot.imageSrc ? [spot.imageSrc] : [];
}

/** Spots with a photo get the big card, all others the flat one. */
export function hasSpotPhoto(spot: Spot | LocalSpot | SpotPreviewData): boolean {
  return spotImageSources(spot).some((src) => !isStreetViewUrl(src));
}
