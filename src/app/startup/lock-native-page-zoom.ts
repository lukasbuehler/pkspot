import { Capacitor } from "@capacitor/core";

/**
 * Browsers keep pinch zoom so people can enlarge text (WCAG 1.4.4). The app
 * shell feels native only without page zoom, so it locks zoom there alone.
 */
export function lockNativePageZoom(): void {
  if (!Capacitor.isNativePlatform()) return;
  const viewport = document.querySelector<HTMLMetaElement>(
    'meta[name="viewport"]',
  );
  if (viewport && !/user-scalable/.test(viewport.content)) {
    viewport.content += ", maximum-scale=1.0, user-scalable=no";
  }
}
