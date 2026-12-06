const DEFERRED_PRELOAD = '<link rel="pkspot-modulepreload"';

/**
 * Restores the hints while the page is still parsing for anyone who already
 * accepted the terms: they never see the early welcome (see
 * `shouldShowEarlyWelcome`), so their route chunks need not wait until
 * main.js runs. On a phone on 4G that starts the map about 0.3 s sooner.
 */
export const RESTORE_FOR_RETURNING_VISITORS =
  '<script>try{if(localStorage.getItem("acceptedVersion"))' +
  'document.querySelectorAll(\'link[rel="pkspot-modulepreload"]\')' +
  '.forEach(function(l){l.rel="modulepreload"})}catch(e){}</script>';

/** Route code must not compete with the first-visit welcome for bandwidth. */
export function deferApplicationPreloads(html: string): string {
  const deferred = html.replaceAll('<link rel="modulepreload"', DEFERRED_PRELOAD);
  const last = deferred.lastIndexOf(DEFERRED_PRELOAD);
  if (last < 0 || deferred.includes(RESTORE_FOR_RETURNING_VISITORS)) return deferred;
  const end = deferred.indexOf(">", last) + 1;
  return deferred.slice(0, end) + RESTORE_FOR_RETURNING_VISITORS + deferred.slice(end);
}

/** Restore Angular's hints immediately before importing the full application. */
export function restoreApplicationPreloads(): void {
  document.querySelectorAll<HTMLLinkElement>('link[rel="pkspot-modulepreload"]')
    .forEach(link => { link.rel = "modulepreload"; });
}
