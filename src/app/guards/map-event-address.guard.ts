import { inject } from "@angular/core";
import { type CanMatchFn, Router } from "@angular/router";

/**
 * `/map/events/:eventId` is the address of an event opened in the map's panel.
 * It only means that on the way back and forward in the history, for example
 * from the event's page to the map it was opened on. A link, a reload or a
 * crawler gets the event's page, which is its canonical address.
 */
export const mapEventAddressGuard: CanMatchFn = (_route, segments) => {
  const router = inject(Router);
  const navigation = router.currentNavigation();
  if (navigation?.trigger === "popstate") return true;
  return router.createUrlTree(["/events", segments[1].path], {
    queryParams: navigation?.extractedUrl.queryParams,
  });
};
