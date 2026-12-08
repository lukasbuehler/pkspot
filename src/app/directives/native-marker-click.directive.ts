import { DestroyRef, Directive, inject, output } from "@angular/core";
import { MapAdvancedMarker } from "@angular/google-maps";

/** Element inside a marker's content that takes taps (see styles.scss). */
const HIT_TARGET_SELECTOR = ".map-marker-hit-target";

let googleClicks: boolean | undefined;

/**
 * Whether Google handles marker clicks (`gmpClickable`), decided once per
 * device: yes with a mouse or trackpad, no on touch screens.
 *
 * For clickable markers Google runs a keyboard-focus manager that measures
 * every one of them with getBoundingClientRect on each frame of a pan. Over
 * a dense map on Android that was a large part of each frame. On touch
 * devices the marker's own hit target takes the tap instead (see
 * NativeMarkerClickDirective), and also gets a button role, a label and
 * keyboard activation, so TalkBack and keyboards still reach it.
 */
export function googleHandlesMarkerClicks(): boolean {
  googleClicks ??=
    typeof matchMedia !== "function" ||
    matchMedia("(hover: hover) and (pointer: fine)").matches;
  return googleClicks;
}

/** Whether a map event started on a marker's hit target, not on the map. */
export function isMarkerHitTargetEvent(event: { domEvent?: Event } | null | undefined): boolean {
  const target = event?.domEvent?.target;
  return target instanceof Element && target.closest(HIT_TARGET_SELECTOR) !== null;
}

/**
 * Emits a marker's clicks: Google's `gmp-click` where Google handles clicks
 * (Angular Maps routes gmpClick through addListener, which misses it), the
 * hit target's own click and Enter/Space where it does not.
 */
@Directive({ selector: "map-advanced-marker[appNativeMarkerClick]" })
export class NativeMarkerClickDirective {
  readonly appNativeMarkerClick = output<Event>();

  constructor() {
    const marker = inject(MapAdvancedMarker);
    const destroyRef = inject(DestroyRef);
    let current: google.maps.marker.AdvancedMarkerElement | undefined;
    const googleClick = (event: Event) => {
      if (current?.gmpClickable) this.appNativeMarkerClick.emit(event);
    };
    const ownClick = (event: Event) => {
      if (current?.gmpClickable) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(HIT_TARGET_SELECTOR)) return;
      this.appNativeMarkerClick.emit(event);
    };
    const ownKey = (event: Event) => {
      const key = (event as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      if (current?.gmpClickable) return;
      const target = event.target;
      if (!(target instanceof Element) || !target.matches(HIT_TARGET_SELECTOR)) return;
      event.preventDefault();
      this.appNativeMarkerClick.emit(event);
    };
    const describeHitTarget = (element: HTMLElement) => {
      const hitTarget = element.querySelector<HTMLElement>(HIT_TARGET_SELECTOR);
      if (!hitTarget) return false;
      if (!hitTarget.hasAttribute("role")) hitTarget.setAttribute("role", "button");
      if (!hitTarget.hasAttribute("tabindex")) hitTarget.tabIndex = 0;
      const label = current?.title;
      if (label && !hitTarget.hasAttribute("aria-label")) hitTarget.setAttribute("aria-label", label);
      return true;
    };
    const detach = () => {
      if (!current) return;
      current.removeEventListener("gmp-click", googleClick);
      const element = current as unknown as HTMLElement;
      element.removeEventListener("click", ownClick);
      element.removeEventListener("keydown", ownKey);
    };
    const attach = (target: google.maps.marker.AdvancedMarkerElement) => {
      detach();
      current = target;
      current.addEventListener("gmp-click", googleClick);
      if (current.gmpClickable) return;
      const element = current as unknown as HTMLElement;
      element.addEventListener("click", ownClick);
      element.addEventListener("keydown", ownKey);
      // The content renders with the marker; retry once if it is not there yet.
      if (typeof element.querySelector === "function" && !describeHitTarget(element)) {
        requestAnimationFrame(() => {
          if (current === target) describeHitTarget(element);
        });
      }
    };
    if (marker.advancedMarker) attach(marker.advancedMarker);
    const subscription = marker.markerInitialized.subscribe(attach);
    destroyRef.onDestroy(() => {
      subscription.unsubscribe();
      detach();
    });
  }
}
