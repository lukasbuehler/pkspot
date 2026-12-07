import { isPlatformBrowser } from "@angular/common";
import { Injectable, PLATFORM_ID, inject, signal } from "@angular/core";
import { Capacitor } from "@capacitor/core";

/**
 * Input only a person produces; scripts scroll pages too, so scrolling is left
 * out. `click` is for assistive technology, which can activate a control
 * without a pointer or key event.
 */
const INTERACTION_EVENTS = [
  "pointerdown",
  "pointermove",
  "touchstart",
  "keydown",
  "wheel",
  "click",
] as const;

/**
 * Whether a person has used the page yet: touched it, moved a pointer over
 * it, pressed a key or turned the wheel.
 *
 * Extras that cost money or arrive late, and are not part of the
 * server-rendered page, wait for this: the Street View preview of a Spot
 * without photos and the Google place card. Crawlers and lab tools render
 * the page but never use it, so they never request those extras.
 *
 * It also keeps them out of the Largest Contentful Paint. A touch, click or
 * key press ends that measurement, so an image that only starts loading
 * afterwards cannot replace the server-rendered content as the largest
 * element. (Moving a mouse does not end it, but shows that a person is
 * there.)
 *
 * The native apps have neither crawlers nor web vitals, so there it is true
 * from the start.
 */
@Injectable({ providedIn: "root" })
export class VisitorInteractionService {
  private readonly _hasInteracted = signal(false);
  readonly hasInteracted = this._hasInteracted.asReadonly();

  constructor() {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    if (Capacitor.isNativePlatform()) {
      this._hasInteracted.set(true);
      return;
    }

    const listening = new AbortController();
    const onInteraction = (event: Event) => {
      if (!event.isTrusted) return;
      listening.abort();
      this._hasInteracted.set(true);
    };
    for (const name of INTERACTION_EVENTS) {
      window.addEventListener(name, onInteraction, {
        capture: true,
        passive: true,
        signal: listening.signal,
      });
    }
  }
}
