import type { SpotSchema } from "../../db/schemas/SpotSchema";

/**
 * True only for a local screenshot run: the screenshot flag is set and the
 * page is served from localhost. Fixtures behind this check can never affect
 * a deployed app.
 */
export function isLocalScreenshotRun(): boolean {
  const flag = (globalThis as typeof globalThis & { __PKSPOT_STORE_SCREENSHOT__?: unknown })
    .__PKSPOT_STORE_SCREENSHOT__;
  return (
    flag === true &&
    typeof window !== "undefined" &&
    ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname)
  );
}

/**
 * Models an unlinked Spot in local screenshot runs that ask for it, so store
 * screenshots never show the Google Maps card. Returns a copy; the source
 * document is never changed. Every way a Spot is built must pass through here.
 */
export function withoutScreenshotLinkedPlace(data: SpotSchema): SpotSchema {
  const exclude = (globalThis as typeof globalThis & {
    __PKSPOT_SCREENSHOT_EXCLUDE_LINKED_GOOGLE_PLACES__?: boolean;
  }).__PKSPOT_SCREENSHOT_EXCLUDE_LINKED_GOOGLE_PLACES__;
  if (!isLocalScreenshotRun() || exclude !== true) return data;
  const externalReferences = { ...data.external_references };
  delete externalReferences.google_maps_place_id;
  return { ...data, external_references: externalReferences };
}
