import { PLATFORM_ID, RESPONSE_INIT } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { handleSpotResolutionError } from "./spot-resolution-error";
import { inject } from "@angular/core";
import {
  ResolveFn,
  ActivatedRouteSnapshot,
  RedirectCommand,
  Router,
} from "@angular/router";
import { permanentCanonicalRedirect } from "./canonical-redirect";
import { LOCALE_ID } from "@angular/core";
import { SpotsService } from "../services/firebase/firestore/spots.service";
import { SpotChallengesService } from "../services/firebase/firestore/spot-challenges.service";
import { SlugsService } from "../services/firebase/firestore/slugs.service";
import { UsersService } from "../services/firebase/firestore/users.service";
import { ConsentService } from "../services/consent.service";
import { MetaTagService } from "../services/meta-tag.service";
import { InitialSpotSnapshotService } from "../services/initial-spot-snapshot.service";
import { EventPageDataService } from "../services/event-page/event-page-data.service";
import { eventCopy } from "../localization/entity-copy";
import { Spot } from "../../db/models/Spot";
import { SpotChallenge } from "../../db/models/SpotChallenge";
import { SpotId } from "../../db/schemas/SpotSchema";
import {
  buildSpotCanonicalPath,
  buildSpotChallengeCanonicalPath,
  buildSpotEditHistoryCanonicalPath,
} from "../../scripts/SpotRouteHelpers";

export type ContentType =
  | "spot"
  | "spotEditHistory"
  | "challenge"
  | "event"
  | "user"
  | "post"
  | "static"
  | "home"
  | "map";

export interface RouteContentData {
  contentType: ContentType;
  spot?: Spot;
  /** The resolver already handled this request; SSR must not fetch it again. */
  spotLoadFailed?: boolean;
  challenge?: SpotChallenge;
  event?: any; // TODO: Replace with proper Event type
  user?: any; // TODO: Replace with proper User type
  post?: any; // TODO: Replace with proper Post type
  staticPage?: {
    title: string;
    description: string;
    image?: string;
  };
}

export const contentResolver: ResolveFn<RouteContentData> = async (
  route: ActivatedRouteSnapshot
) => {
  const spotsService = inject(SpotsService);
  const challengesService = inject(SpotChallengesService);
  const slugsService = inject(SlugsService);
  const usersService = inject(UsersService);
  const consentService = inject(ConsentService);
  const metaTagService = inject(MetaTagService);
  const initialSnapshots = inject(InitialSpotSnapshotService);
  const locale = inject(LOCALE_ID);
  const response = inject(RESPONSE_INIT, { optional: true });
  const isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  // Determine content type from route path
  const contentType = determineContentType(route);
  const result: RouteContentData = { contentType };

  // Handle different content types
  switch (contentType) {
    case "spot":
    case "challenge":
      return await resolveSpotContent(route, result, {
        spotsService,
        challengesService,
        slugsService,
        consentService,
        metaTagService,
        locale,
        response,
        isBrowser,
        initialSnapshots,
        router: inject(Router),
      });

    case "event":
      return await resolveEventContent(route, result, metaTagService, {
        eventPageData: inject(EventPageDataService),
        locale,
        response,
        isBrowser,
        router: inject(Router),
      });

    case "user":
      return await resolveUserContent(route, result, metaTagService, {
        usersService,
        response,
      });

    case "post":
      return await resolvePostContent(route, result, metaTagService);

    case "static":
      return resolveStaticContent(route, result, metaTagService);

    case "home":
      metaTagService.setHomeMetaTags("/");
      return result;

    case "map":
    default:
      metaTagService.setDefaultMapMetaTags("/map");
      return result;
  }
};

export function determineContentType(route: ActivatedRouteSnapshot): ContentType {
  // Get the full path by traversing route tree
  const pathSegments: string[] = [];
  let currentRoute: ActivatedRouteSnapshot | null = route;

  while (currentRoute) {
    if (currentRoute.routeConfig?.path) {
      pathSegments.unshift(currentRoute.routeConfig.path);
    }
    currentRoute = currentRoute.parent;
  }

  // Match whole route segments, not substrings: a substring test sends any
  // future path that merely contains "map", "event" or "u/" to that handler.
  const segments = pathSegments.join("/").split("/").filter(Boolean);
  const first = segments[0] ?? "";

  // The map, a Spot on it, and an event's map (events/:slug/map).
  if (segments.includes("map")) {
    if (getParamFromRouteTree(route, "challenge")) return "challenge";
    if (segments.includes("edits")) return "spotEditHistory";
    if (getParamFromRouteTree(route, "spot")) return "spot";
    return "map";
  }
  if (first === "events" || first === "event") return "event";
  if (first === "profile" || first === "u") return "user";
  if (first === "post" || first === "p") return "post";
  if (first === "" || first === "home") return "home";
  if (
    [
      "about",
      "support",
      "privacy-policy",
      "terms-of-service",
      "impressum",
      "data-sources",
    ].includes(first)
  ) {
    return "static";
  }

  return "map"; // default
}

async function resolveSpotContent(
  route: ActivatedRouteSnapshot,
  result: RouteContentData,
  services: any
): Promise<RouteContentData | RedirectCommand> {
  const spotIdOrSlug = getParamFromRouteTree(route, "spot");
  const challengeId = getParamFromRouteTree(route, "challenge");

  if (!spotIdOrSlug) {
    services.metaTagService.setDefaultMapMetaTags("/map");
    return result;
  }

  // Reuse the public HTML's data before checking browser consent. No Firebase
  // request is needed to hydrate content that was already delivered by SSR.
  if (result.contentType === "spot") {
    const snapshot = services.initialSnapshots.read(spotIdOrSlug, services.locale);
    if (snapshot) {
      result.spot = snapshot;
      services.metaTagService.setSpotMetaTags(snapshot, buildSpotCanonicalPath(snapshot.slug ?? snapshot.id));
      return result;
    }
  }

  // Check for consent before making any Firestore requests
  if (!services.consentService.hasConsent()) {
    console.warn(
      "Content resolver: User consent required for Firestore access"
    );
    // Crawlers render without consent. Keep the server-rendered Spot head
    // instead of replacing its canonical with the map's; the map page sets
    // Spot metadata itself once it loads the Spot.
    if (!services.isBrowser) {
      services.metaTagService.setDefaultMapMetaTags("/map");
    }
    return result;
  }

  try {
    // Get the spot
    const spotId = await services.slugsService
      .getSpotIdFromSpotSlug(spotIdOrSlug)
      .catch(() => spotIdOrSlug as SpotId);

    const spot = await services.spotsService.getSpotById(
      spotId,
      services.locale,
      result.contentType === "spot" ? spotIdOrSlug : undefined,
    );
    result.spot = spot;

    // Spot ID URLs and outdated slugs stay reachable, but crawlers get a
    // permanent redirect to the Spot's current slug so only the canonical URL
    // is indexed. The browser keeps resolving in place; the map page rewrites
    // the address bar to the slug path itself.
    if (!services.isBrowser && spot.slug && spotIdOrSlug !== spot.slug) {
      const canonicalPath =
        challengeId || routeTreeHasPath(route, "c")
          ? buildSpotChallengeCanonicalPath(spot.slug, challengeId)
          : routeTreeHasPath(route, "edits")
            ? buildSpotEditHistoryCanonicalPath(spot.slug)
            : buildSpotCanonicalPath(spot.slug);
      return permanentCanonicalRedirect(
        services.router,
        services.response,
        canonicalPath,
        route.queryParams,
      );
    }

    // If we also have a challenge, get that too
    if (challengeId && result.contentType === "challenge") {
      try {
        const challenge = await services.challengesService.getSpotChallenge(
          spot,
          challengeId
        );
        result.challenge = challenge;

        // Set challenge meta tags with canonical URL
        const challengeCanonicalPath = buildSpotChallengeCanonicalPath(
          spot.slug ?? spot.id,
          challengeId
        );
        services.metaTagService.setChallengeMetaTags(
          challenge,
          challengeCanonicalPath
        );
      } catch (error) {
        console.warn("Could not load challenge, showing spot instead:", error);
        // Fall back to spot meta tags
        const spotCanonicalPath = buildSpotCanonicalPath(spot.slug ?? spot.id);
        services.metaTagService.setSpotMetaTags(spot, spotCanonicalPath);
      }
    } else {
      // Set spot meta tags with canonical URL (use slug if available)
      const spotCanonicalPath = buildSpotCanonicalPath(spot.slug ?? spot.id);
      services.metaTagService.setSpotMetaTags(spot, spotCanonicalPath);
    }

    return result;
  } catch (error) {
    result.spotLoadFailed = true;
    handleSpotResolutionError(error, services.response);
    // Only the server decides that a Spot is missing. A failed browser load
    // (for example a crawler renderer dropping the Firestore connection) must
    // not turn a valid server-rendered page into a noindexed map page.
    if (!services.isBrowser) {
      services.metaTagService.setDefaultMapMetaTags("/map");
      services.metaTagService.setRobotsContent("noindex,nofollow");
    }
    return result;
  }
}

async function resolveEventContent(
  route: ActivatedRouteSnapshot,
  result: RouteContentData,
  metaTagService: MetaTagService,
  services: {
    eventPageData: EventPageDataService;
    locale: string;
    response: ResponseInit | null;
    isBrowser: boolean;
    router: Router;
  }
): Promise<RouteContentData | RedirectCommand> {
  const eventId = route.paramMap.get("eventId") || route.paramMap.get("slug");

  // Resolve the real event so SSR and the initial client navigation both carry
  // the event's own title/description instead of the generic placeholder.
  if (eventId) {
    try {
      const event = await services.eventPageData.loadEventBySlugOrId(eventId);
      // Event ID URLs stay reachable, but the server answers them with a
      // permanent redirect to the slug, as it does for Spots, so crawlers
      // index one URL per event.
      if (!services.isBrowser && event?.slug && eventId !== event.slug) {
        return permanentCanonicalRedirect(
          services.router,
          services.response,
          services.eventPageData.eventCanonicalPath(event),
          route.queryParams,
        );
      }
      const isIndexable =
        !!event &&
        event.published &&
        event.visibility === "public" &&
        !event.viewerPolicy &&
        event.listingTier !== "community";
      if (event && isIndexable) {
        const copy = eventCopy(event, services.locale);
        metaTagService.setEventMetaTags(
          {
            name: event.name,
            title: copy.title,
            description: copy.description,
          },
          services.eventPageData.eventCanonicalPath(event)
        );
        return result;
      }
    } catch {
      // Fall through to generic tags; the page component handles load errors.
    }
  }

  const eventsDescription = $localize`:@@seo.events.description:Discover upcoming parkour and freerunning events near you.`;
  if (eventId) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.event.title:Event`,
      eventsDescription,
      undefined,
      `/events/${eventId}`
    );
  } else {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.events.title:Events`,
      eventsDescription,
      undefined,
      "/events"
    );
  }

  return result;
}

async function resolveUserContent(
  route: ActivatedRouteSnapshot,
  result: RouteContentData,
  metaTagService: MetaTagService,
  services: {
    usersService: UsersService;
    response: ResponseInit | null;
  }
): Promise<RouteContentData> {
  const userId = route.paramMap.get("userID");

  if (userId) {
    try {
      // A user ID never contains "/"; the read would fail as a bad path and
      // tell crawlers to retry a URL that can never exist.
      const user = userId.includes("/")
        ? null
        : await services.usersService.getPublicUserProfileByIdOnce(userId);
      if (user) {
        result.user = user;
        metaTagService.setUserMetaTags(user, `/u/${userId}`);
      } else {
        // No public profile: unknown, or not shared publicly. Both answer
        // 404 with no preview and stay out of search. The page body can still
        // offer a private profile's follow request after hydration.
        if (services.response) services.response.status = 404;
        setUserFallbackMetaTags(metaTagService, userId);
      }
    } catch (error) {
      console.error("Error loading user profile:", error);
      // A failed read may succeed later: 503, not 404.
      if (services.response) services.response.status = 503;
      setUserFallbackMetaTags(metaTagService, userId);
    }
  } else {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.profile.title:User Profile`,
      $localize`:@@seo.profile.fallback_description:Check out this user's profile and achievements on PK Spot.`,
      "assets/banner_1200x630.png",
      "/profile"
    );
  }

  return result;
}

function setUserFallbackMetaTags(
  metaTagService: MetaTagService,
  userId: string
): void {
  metaTagService.setStaticPageMetaTags(
    $localize`:@@seo.profile.fallback_title:${userId}:userId: Profile`,
    $localize`:@@seo.profile.fallback_description:Check out this user's profile and achievements on PK Spot.`,
    "assets/banner_1200x630.png",
    `/u/${userId}`
  );
  metaTagService.setRobotsContent("noindex,nofollow");
}

/**
 * Helper function to get a parameter from anywhere in the route tree
 */

async function resolvePostContent(
  route: ActivatedRouteSnapshot,
  result: RouteContentData,
  metaTagService: MetaTagService
): Promise<RouteContentData> {
  // TODO: Implement post loading
  // For now, just set default post meta tags
  const postId = route.paramMap.get("postId");

  metaTagService.setStaticPageMetaTags(
    $localize`:@@seo.post.title:Post`,
    $localize`:@@seo.post.description:Check out this post on PK Spot.`,
    undefined,
    postId ? `/post/${postId}` : undefined
  );

  return result;
}

function resolveStaticContent(
  route: ActivatedRouteSnapshot,
  result: RouteContentData,
  metaTagService: MetaTagService
): RouteContentData {
  // Get the route path to determine which static page
  const pathSegments: string[] = [];
  let currentRoute: ActivatedRouteSnapshot | null = route;

  while (currentRoute) {
    if (currentRoute.routeConfig?.path) {
      pathSegments.unshift(currentRoute.routeConfig.path);
    }
    currentRoute = currentRoute.parent;
  }

  const fullPath = pathSegments.join("/");

  // Set meta tags based on static page with canonical URLs
  if (fullPath.includes("about")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.about.title:About`,
      $localize`:@@seo.about.description:Learn more about PK Spot and our mission to connect the parkour and freerunning community.`,
      undefined,
      "/about"
    );
  } else if (fullPath.includes("support")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.support.title:Support & Resources`,
      $localize`:@@seo.support.description:Find answers to common questions or reach out to us directly. Get help with your account, using the map, or technical issues.`,
      undefined,
      "/support"
    );
  } else if (fullPath.includes("privacy-policy")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.privacy.title:Privacy Policy`,
      $localize`:@@seo.privacy.description:Read our privacy policy to understand how we protect and handle your data.`,
      undefined,
      "/privacy-policy"
    );
  } else if (fullPath.includes("terms-of-service")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.terms.title:Terms of Service`,
      $localize`:@@seo.terms.description:Read our terms of service to understand the rules and guidelines for using PK Spot.`,
      undefined,
      "/terms-of-service"
    );
  } else if (fullPath.includes("impressum")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@seo.impressum.title:Impressum`,
      $localize`:@@seo.impressum.description:Legal information and contact details for PK Spot.`,
      undefined,
      "/impressum"
    );
  } else if (fullPath.includes("data-sources")) {
    metaTagService.setStaticPageMetaTags(
      $localize`:@@dataSources.title:Data sources`,
      $localize`:@@seo.dataSources.description:The open data behind the map, place names and town borders on PK Spot, with licences and downloads.`,
      undefined,
      "/data-sources"
    );
  } else {
    metaTagService.setHomeMetaTags("/");
  }

  return result;
}

/**
 * Helper function to get a parameter from anywhere in the route tree
 */
/** Whether the matched route branch (ancestors or descendants) has `path`. */
function routeTreeHasPath(
  route: ActivatedRouteSnapshot,
  path: string,
): boolean {
  for (let node: ActivatedRouteSnapshot | null = route; node; node = node.parent) {
    if (node.routeConfig?.path === path) return true;
  }
  const hasDescendant = (node: ActivatedRouteSnapshot): boolean =>
    node.children.some(
      (child) => child.routeConfig?.path === path || hasDescendant(child),
    );
  return hasDescendant(route);
}

function getParamFromRouteTree(
  route: ActivatedRouteSnapshot,
  paramName: string
): string | null {
  // Check current route.
  if (route.paramMap.has(paramName)) {
    return route.paramMap.get(paramName);
  }

  // Check child routes. Parent resolvers run before the routed component is
  // created, so SSR metadata for /map/spots/:spot needs to see descendant
  // params too.
  for (const child of route.children) {
    const childParam = getParamFromRouteTree(child, paramName);
    if (childParam) {
      return childParam;
    }
  }

  // Check parent routes.
  let parent = route.parent;
  while (parent) {
    if (parent.paramMap.has(paramName)) {
      return parent.paramMap.get(paramName);
    }
    parent = parent.parent;
  }

  // Check child routes
  function checkChildren(routeNode: ActivatedRouteSnapshot): string | null {
    if (routeNode.paramMap.has(paramName)) {
      return routeNode.paramMap.get(paramName);
    }

    for (const child of routeNode.children) {
      const result = checkChildren(child);
      if (result) return result;
    }

    return null;
  }

  return checkChildren(route);
}
