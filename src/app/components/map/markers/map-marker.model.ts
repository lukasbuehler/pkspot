import { googleHandlesMarkerClicks } from "../../../directives/native-marker-click.directive";
import type { MediaSchema } from "../../../../db/schemas/Media";

export type MapMarkerColor = "primary" | "secondary" | "tertiary" | "gray";
export type MapMarkerImageFit = "cover" | "contain";
export type MapMarkerPresentation = "pin" | "amenity";

export interface MapMarkerSchema {
  id?: string;
  name?: string;
  color?: MapMarkerColor;
  /** Low-priority map context, rendered without the destination-pin pointer. */
  presentation?: MapMarkerPresentation;
  location: google.maps.LatLngLiteral;
  icons?: string[];
  /**
   * Optional image source rendered as a small badge in place of `icons`.
   * Used for event/sponsor logos on map pins.
   */
  imageSrc?: string;
  imageFit?: MapMarkerImageFit;
  imageBackgroundColor?: string;
  number?: number | string;
  /** Compact trailing count, for example additional visits at this location. */
  badge?: string;
  numberVariant?: "default" | "flag";
  size?: number;
  priority?: "required" | number;
  ignoreCollisions?: boolean;
  type?: string;
  description?: string;
  locality?: string;
  media?: MediaSchema[];
  googlePlaceId?: string;
  url?: string;
}

export type MarkerSchema = MapMarkerSchema;

export function getMapMarkerPriority(marker: MapMarkerSchema): number {
  if (marker.priority === "required") {
    return 10_000;
  }

  if (typeof marker.priority === "number") {
    return marker.priority;
  }

  switch (marker.color) {
    case "secondary":
      return 500;
    case "tertiary":
      return 300;
    case "primary":
    default:
      return 100;
  }
}

export function getMapMarkerCollisionBehavior(
  marker: MapMarkerSchema
): google.maps.CollisionBehavior {
  return marker.priority === "required" || marker.ignoreCollisions
    ? google.maps.CollisionBehavior.REQUIRED
    : google.maps.CollisionBehavior.OPTIONAL_AND_HIDES_LOWER_PRIORITY;
}

export function buildMapMarkerOptions(
  marker: MapMarkerSchema
): google.maps.marker.AdvancedMarkerElementOptions {
  return {
    gmpClickable: googleHandlesMarkerClicks(),
    collisionBehavior: getMapMarkerCollisionBehavior(marker),
    zIndex: getMapMarkerPriority(marker),
  };
}
