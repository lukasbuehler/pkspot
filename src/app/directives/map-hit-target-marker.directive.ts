import { DestroyRef, Directive, inject } from "@angular/core";
import { MapAdvancedMarker } from "@angular/google-maps";

/** Class on the Google marker element whose content has a `.map-marker-hit-target`. */
export const MAP_HIT_TARGET_MARKER_CLASS = "map-hit-target-marker";

/**
 * Marks the Google marker element of a clickable marker whose content has its
 * own `.map-marker-hit-target`, so the global styles can limit taps to that
 * element (see styles.scss).
 *
 * A class set once replaces `:has(.map-marker-hit-target)` and
 * `:not([style*=...])` selectors on `gmp-advanced-marker`. Google rewrites
 * every marker's inline style on each frame of a pan, and those selectors made
 * the browser re-match every marker's subtree on each of those writes.
 */
@Directive({ selector: "map-advanced-marker[appMapHitTarget]" })
export class MapHitTargetMarkerDirective {
  constructor() {
    const marker = inject(MapAdvancedMarker);
    const destroyRef = inject(DestroyRef);
    const mark = (target: google.maps.marker.AdvancedMarkerElement) => {
      // The marker is the `gmp-advanced-marker` element itself.
      (target as unknown as HTMLElement).classList?.add(
        MAP_HIT_TARGET_MARKER_CLASS,
      );
    };
    if (marker.advancedMarker) mark(marker.advancedMarker);
    const subscription = marker.markerInitialized.subscribe(mark);
    destroyRef.onDestroy(() => subscription.unsubscribe());
  }
}
