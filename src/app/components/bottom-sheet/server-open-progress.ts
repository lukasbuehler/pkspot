import { PLATFORM_ID, Signal, computed, inject } from "@angular/core";
import { isPlatformServer } from "@angular/common";

/**
 * The value for a panel host's `--open-progress`, which collapsible headers
 * read when no `--sheet-open-progress` is set.
 *
 * Only the server render needs it: there the sheet writes nothing, so it sets
 * the first paint. In the browser the bottom sheet writes
 * `--sheet-open-progress` itself, and binding `--open-progress` on the host
 * restyled the whole panel each time change detection saw a new value
 * during a sheet drag. Call it in an injection context.
 */
export function serverOpenProgress(progress: () => number): Signal<number | null> {
  const onServer = isPlatformServer(inject(PLATFORM_ID));
  return computed(() => (onServer ? progress() : null));
}
