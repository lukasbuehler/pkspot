import { Params, Routes } from "@angular/router";
import { mapEventAddressGuard } from "./guards/map-event-address.guard";
import { unsavedChangesGuard } from "./guards/unsaved-changes.guard";
import { spotEditLeaveGuard } from "./guards/spot-edit-leave.guard";
import { contentResolver } from "./resolvers/content.resolver";
import { PAGE_META, pageMetaResolver } from "./resolvers/page-meta.resolver";
import { communityLandingResolver } from "./resolvers/community-landing.resolver";
import { environment } from "../environments/environment.default";
import { trainingFeatureEnabled } from "./features/training-feature";
import { financesFeatureEnabled } from "./features/finances-feature";
import { releaseExistsGuard } from "./releases/release-exists.guard";
import { supportShopFeatureEnabled } from "./features/support-shop-feature";

export { ACCEPTANCE_FREE_PREFIXES } from "./startup/welcome-policy";

const visualTestRoutes: Routes = environment.production
  ? []
  : [
      {
        path: "__visual/markers",
        loadComponent: () =>
          import("./components/map/marker-visual-test-page/marker-visual-test-page.component").then(
            (m) => m.MarkerVisualTestPageComponent,
          ),
        data: { routeName: "Marker Visual Test", acceptanceFree: true },
      },
      {
        path: "__visual/map-overlay",
        loadComponent: () =>
          import("./components/map/map-overlay-visual-test-page/map-overlay-visual-test-page.component").then(
            (m) => m.MapOverlayVisualTestPageComponent,
          ),
        data: { routeName: "Map Overlay Visual Test", acceptanceFree: true },
      },
      {
        path: "__visual/age-policy",
        loadComponent: () =>
          import("./components/age-policy-visual-test-page/age-policy-visual-test-page.component").then(
            (m) => m.AgePolicyVisualTestPageComponent,
          ),
        data: { routeName: "Age Policy Visual Test", acceptanceFree: true },
      },
      {
        path: "__visual/spot-bottom-sheet",
        loadComponent: () =>
          import("./components/spot-details/spot-bottom-sheet-visual-test-page/spot-bottom-sheet-visual-test-page.component").then(
            (m) => m.SpotBottomSheetVisualTestPageComponent,
          ),
        data: { routeName: "Spot Bottom Sheet Visual Test" },
      },
      {
        path: "__visual/spot-stepper",
        loadComponent: () =>
          import("./components/spot-stepper/spot-stepper-visual-test-page/spot-stepper-visual-test-page.component").then(
            (m) => m.SpotStepperVisualTestPageComponent,
          ),
        data: { routeName: "Spot Stepper Visual Test" },
      },
    ];

function redirectWithQueryParams(path: string, queryParams: Params): string {
  const query = new URLSearchParams(
    Object.entries(queryParams).flatMap(([key, value]) => {
      if (Array.isArray(value)) {
        return value.map((item) => [key, String(item)] as [string, string]);
      }
      if (value === undefined || value === null) {
        return [];
      }
      return [[key, String(value)] as [string, string]];
    }),
  ).toString();

  return query ? `${path}?${query}` : path;
}

export const routes: Routes = [
  ...visualTestRoutes,

  // Home page (redirects to spot map)
  {
    path: "",
    redirectTo: () => "/map",
    pathMatch: "full",
    resolve: { content: contentResolver },
  },

  // Community on map. Plural "communities" matches /events for URL
  // consistency. Crawlers get a real HTTP 301 via server-redirects.ts
  // (SSR Express middleware); the function-form redirect below covers
  // dev mode (`ng serve` bypasses the Express server) and any in-app
  // navigation that doesn't pass through SSR. String-form redirectTo is
  // unsafe here — it interacts badly with the locale base href and
  // produces a doubled path like /de/map/community/map/communities/:slug.
  {
    path: "map/communities/:slug",
    loadComponent: () =>
      import("./components/map-page/map-page.component").then(
        (m) => m.MapPageComponent,
      ),
    resolve: { communityLanding: communityLandingResolver },
    data: { routeName: "Community Landing" },
    children: [
      { path: "", pathMatch: "full", children: [] },
      // The list of all Spots goes on here, 100 at a time. A child route, because
      // a route of its own would load the whole map again on the way back.
      { path: "page/:page", children: [] },
    ],
  },
  {
    path: "map/community/:slug",
    redirectTo: (route) => `/map/communities/${route.params["slug"]}`,
    pathMatch: "full",
    data: { routeName: "Community Landing (legacy redirect)" },
  },

  // Map event URLs are legacy links. SSR responds with a real HTTP 301 via
  // server-redirects.ts; this route also canonicalizes in-app navigation and
  // development requests that bypass the Express server. The plural form is
  // also the address of an event opened on the map, see mapEventAddressGuard.
  {
    path: "map/event/:eventId",
    redirectTo: (route) =>
      redirectWithQueryParams(
        `/events/${route.params["eventId"]}`,
        route.queryParams,
      ),
    pathMatch: "full",
    data: { routeName: "Event (legacy map redirect)" },
  },
  {
    path: "map/spots",
    redirectTo: () => "/map",
    pathMatch: "full",
    data: { routeName: "Spot map" },
  },
  {
    path: "map/:spot/edits",
    redirectTo: (route) => `/map/spots/${route.params["spot"]}/edits`,
    pathMatch: "full",
    data: { routeName: "Spot map (legacy redirect)" },
  },
  {
    path: "map/:spot/c/:challenge",
    redirectTo: (route) =>
      `/map/spots/${route.params["spot"]}/c/${route.params["challenge"]}`,
    pathMatch: "full",
    data: { routeName: "Challenge (legacy redirect)" },
  },
  {
    path: "map/:spot/c",
    redirectTo: (route) => `/map/spots/${route.params["spot"]}/c`,
    pathMatch: "full",
    data: { routeName: "Spot challenges (legacy redirect)" },
  },
  {
    path: "map/:spot",
    redirectTo: (route) => `/map/spots/${route.params["spot"]}`,
    pathMatch: "full",
    data: { routeName: "Spot map (legacy redirect)" },
  },

  // Posts
  // { path: "feed", component: HomePageComponent, data: { routeName: "Feed" } },
  // {
  //   path: "p/:postId",
  //   redirectTo: "post/:postId",
  // },
  // {
  //   path: "post/:postId",
  //   component: PostPageComponent,
  //   data: { routeName: "Post" },
  // },

  // Map page. Spot detail routes are namespaced under /map/spots so they
  // don't collide with other map-backed surfaces such as events/communities.
  {
    path: "map",
    loadComponent: () =>
      import("./components/map-page/map-page.component").then(
        (m) => m.MapPageComponent,
      ),
    resolve: { content: contentResolver },
    canDeactivate: [spotEditLeaveGuard],
    children: [
      {
        path: "spots/:spot",
        loadComponent: () =>
          import("./components/map-page/map-page.component").then(
            (m) => m.MapPageComponent,
          ),
        resolve: { content: contentResolver },
        canDeactivate: [spotEditLeaveGuard],
        children: [
          {
            path: "edits",
            loadComponent: () =>
              import("./components/map-page/map-page.component").then(
                (m) => m.MapPageComponent,
              ),
            resolve: { content: contentResolver },
          },
          {
            path: "c",
            loadComponent: () =>
              import("./components/map-page/map-page.component").then(
                (m) => m.MapPageComponent,
              ),
            resolve: { content: contentResolver },
            children: [
              {
                path: ":challenge",
                loadComponent: () =>
                  import("./components/map-page/map-page.component").then(
                    (m) => m.MapPageComponent,
                  ),
                resolve: { content: contentResolver },
              },
            ],
          },
        ],
      },
      {
        path: "events/:eventId",
        canMatch: [mapEventAddressGuard],
        children: [],
      },
    ],
  },

  {
    path: "s/:slug",
    redirectTo: (route) => `/map/spots/${route.params["slug"]}`,
    pathMatch: "full",
    data: { routeName: "Spot map" },
  },
  {
    path: "kml-import",
    loadComponent: () =>
      import("./components/kml-import-page/kml-import-page.component").then(
        (m) => m.KmlImportPageComponent,
      ),
    data: { routeName: "KML Import" },
  },
  {
    path: "organizations/:slugOrId",
    loadComponent: () =>
      import("./components/organization-page/organization-page.component").then(
        (m) => m.OrganizationPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Organization" },
  },

  ...(trainingFeatureEnabled
    ? [
        {
          path: "train",
          loadComponent: () =>
            import("./components/train-page/train-page.component").then(
              (m) => m.TrainPageComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "Train", pageMeta: PAGE_META.train },
        },
        {
          path: "train/log",
          loadComponent: () =>
            import("./components/training-log-page/training-log-page.component").then(
              (m) => m.TrainingLogPageComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "Training Log", pageMeta: PAGE_META.trainingLog },
        },
        {
          path: "train/log/new",
          loadComponent: () =>
            import("./components/log-entry-editor/log-entry-editor.component").then(
              (m) => m.LogEntryEditorComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "New Log Entry", pageMeta: PAGE_META.trainingLog },
        },
        {
          path: "train/log/:entryId/edit",
          loadComponent: () =>
            import("./components/log-entry-editor/log-entry-editor.component").then(
              (m) => m.LogEntryEditorComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "Edit Log Entry", pageMeta: PAGE_META.trainingLog },
        },
        {
          path: "train/log/:entryId",
          loadComponent: () =>
            import("./components/training-session-detail/training-session-detail.component").then(
              (m) => m.TrainingSessionDetailComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "Training Session", pageMeta: PAGE_META.trainingSession },
        },
      ]
    : []),
  {
    path: "organization-reviews",
    loadComponent: () =>
      import("./components/organization-review-inbox/organization-review-inbox.component").then(
        (m) => m.OrganizationReviewInboxComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Organization Reviews", discoverable: false, pageMeta: PAGE_META.organizationReviews },
  },
  ...(financesFeatureEnabled
    ? [{
        path: "finances",
        loadComponent: () =>
          import("./components/finances-page/finances-page.component").then(
            (m) => m.FinancesPageComponent,
          ),
        resolve: { pageMeta: pageMetaResolver },
        data: { routeName: "Finances", discoverable: false, pageMeta: PAGE_META.finances },
      }]
    : []),
  {
    path: "organization-admin",
    loadComponent: () =>
      import("./components/organization-admin-page/organization-admin-page.component").then(
        (m) => m.OrganizationAdminPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Organization Admin", discoverable: false, pageMeta: PAGE_META.organizationAdmin },
  },
  {
    path: "event-ownership-claims",
    loadComponent: () =>
      import("./components/event-ownership-claim-inbox/event-ownership-claim-inbox.component").then(
        (m) => m.EventOwnershipClaimInboxComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Event Ownership Claims", discoverable: false, pageMeta: PAGE_META.eventOwnershipClaims },
  },
  {
    path: "event-ownership-claims/:claimId",
    loadComponent: () =>
      import("./components/event-ownership-claim-response/event-ownership-claim-response.component").then(
        (m) => m.EventOwnershipClaimResponseComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Event Ownership Claim", discoverable: false, pageMeta: PAGE_META.eventOwnershipClaims },
  },
  {
    path: "moderation",
    loadComponent: () =>
      import("./components/moderation-dashboard-page/moderation-dashboard-page.component").then(
        (m) => m.ModerationDashboardPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Moderation", pageMeta: PAGE_META.moderation },
  },
  {
    path: "moderation/event-suggestions",
    loadComponent: () => import("./components/event-suggestion-review-page/event-suggestion-review-page.component").then(m => m.EventSuggestionReviewPageComponent),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Event Suggestions", discoverable: false, pageMeta: PAGE_META.eventSuggestions },
  },
  {
    path: "moderation/duplicates",
    loadComponent: () => import("./components/moderation-duplicates-page/moderation-duplicates-page.component").then(m => m.ModerationDuplicatesPageComponent),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Duplicate Spots", discoverable: false, pageMeta: PAGE_META.duplicateSpots },
  },
  {
    path: "moderation/reports",
    loadComponent: () =>
      import("./components/moderation-reports-page/moderation-reports-page.component").then(
        (m) => m.ModerationReportsPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Moderation Reports", pageMeta: PAGE_META.moderationReports },
  },
  {
    path: "moderation/activity",
    loadComponent: () =>
      import("./components/activity-page/activity-page.component").then(
        (m) => m.ActivityPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Moderation Activity", discoverable: false, pageMeta: PAGE_META.moderationActivity },
  },
  {
    path: "moderation/media",
    loadComponent: () =>
      import("./components/moderation-media-page/moderation-media-page.component").then(
        (m) => m.ModerationMediaPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Moderation Media", discoverable: false, pageMeta: PAGE_META.moderationMedia },
  },
  {
    path: "moderation/incidents/:incidentId",
    loadComponent: () =>
      import("./components/safety-incident-page/safety-incident-page.component").then(
        (m) => m.SafetyIncidentPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Safety Incident", discoverable: false, pageMeta: PAGE_META.safetyIncident },
  },

  // Embedded stuff
  {
    path: "embed",
    loadComponent: () =>
      import("./components/embedding/embed-page/embed-page.component").then(
        (m) => m.EmbedPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Embed", pageMeta: PAGE_META.embed },
  },
  // {
  //   path: "embed/spot",
  //   redirectTo: "embed",
  //   pathMatch: "full",
  //   data: { routeName: "Embed" },
  // },
  // {
  //   path: "embed/map",
  //   redirectTo: "embed",
  //   pathMatch: "full",
  //   data: { routeName: "Embed" },
  // },
  // {
  //   path: "embedded/spot/:spot",
  //   component: EmbeddedSpotPageComponent,
  //   data: { routeName: "Embedded Spot" },
  // },
  {
    path: "embedded/event/:eventID",
    redirectTo: (route) => {
      const showHeader = route.queryParams["showHeader"];
      const query = showHeader !== undefined ? `?showHeader=${showHeader}` : "";
      return `/embedded/events/${route.params["eventID"]}/map${query}`;
    },
    pathMatch: "full",
    data: { routeName: "Embedded Event" },
  },
  {
    path: "embedded/events/:eventID/map",
    loadComponent: () =>
      import("./components/event-map-page/event-map-page.component").then(
        (m) => m.EventMapPageComponent,
      ),
    data: { routeName: "Embedded Event Map" },
  },
  {
    path: "embedded/events/:eventID",
    loadComponent: () =>
      import("./components/event-page/event-page.component").then(
        (m) => m.EventInfoPageComponent,
      ),
    data: { routeName: "Embedded Event" },
  },
  {
    path: "embedded/events",
    pathMatch: "full",
    loadComponent: () =>
      import("./components/embedding/embedded-events-page/embedded-events-page.component").then(
        (m) => m.EmbeddedEventsPageComponent,
      ),
    data: { routeName: "Embedded Events" },
  },
  {
    path: "embedded/results",
    loadComponent: () => import("./components/embedding/embedded-results-page/embedded-results-page.component").then(m => m.EmbeddedResultsPageComponent),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Embedded selection", discoverable: false, pageMeta: PAGE_META.embeddedResults },
  },
  {
    path: "embedded/map",
    loadComponent: () =>
      import("./components/embedding/embedded-map-page/embedded-map-page.component").then(
        (m) => m.EmbeddedMapPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Embedded Map", pageMeta: PAGE_META.embeddedMap },
  },

  // Events
  {
    path: "events",
    loadComponent: () =>
      import("./components/events-page/events-page.component").then(
        (m) => m.EventsPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Events" },
  },
  // Admin create page. Listed BEFORE events/:slug so the literal "new"
  // segment isn't interpreted as a slug.
  {
    path: "events/new",
    loadComponent: () =>
      import("./components/event-create-page/event-create-page.component").then(
        (m) => m.EventCreatePageComponent,
      ),
    data: { routeName: "Create Event" },
  },
  {
    path: "events/community/new",
    redirectTo: () => "/events/session/new",
    pathMatch: "full",
  },
  // Keep local links from the short-lived Jam/Session experiment working.
  { path: "events/jam/new", redirectTo: () => "/events/community/new", pathMatch: "full" },
  ...["events/session/new", "events/session/:sessionId", "events/sessions"].map(path => ({
    path,
    loadComponent: () => import("./components/session-planner-page/session-planner-page.component").then(m => m.SessionPlannerPageComponent),
    data: { routeName: "Sessions", discoverable: false, sessionList: path === "events/sessions" },
  })),
  {
    path: "events/suggest",
    loadComponent: () =>
      import("./components/event-suggestion-page/event-suggestion-page.component").then(
        (m) => m.EventSuggestionPageComponent,
      ),
    data: { routeName: "Suggest an Event", discoverable: false },
  },
  {
    path: "events/:slug/edit",
    loadComponent: () =>
      import("./components/community-activity-create-page/community-activity-create-page.component").then(
        (m) => m.CommunityEventCreatePageComponent,
      ),
    data: { routeName: "Edit community event", editCommunityEvent: true, discoverable: false },
  },
  {
    path: "event/:slug",
    redirectTo: (route) => `/events/${route.params["slug"]}`,
    pathMatch: "full",
    data: { routeName: "Event" },
  },
  {
    path: "events/:slug/map",
    loadComponent: () =>
      import("./components/event-map-page/event-map-page.component").then(
        (m) => m.EventMapPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Event Map" },
  },
  {
    path: "e/:slug",
    redirectTo: (route) => `/events/${route.params["slug"]}`,
    pathMatch: "full",
    data: { routeName: "Event" },
  },
  {
    path: "events/:slug",
    loadComponent: () =>
      import("./components/event-page/event-page.component").then(
        (m) => m.EventInfoPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Event" },
  },

  // Community, Groups, Teams, Sessions
  //   {
  //     path: "community",
  //     component: CommunityPageComponent,
  //     data: { routeName: "Community" },
  //   },
  //   {
  //     path: "g/:groupID",
  //     component: CommunityPageComponent,
  //     data: { routeName: "Group" },
  //   },
  //   {
  //     path: "team/:teamID",
  //     component: CommunityPageComponent,
  //     data: { routeName: "Team" },
  //   },

  // Wiki page
  //   { path: "wiki", component: WikiPageComponent, data: { routeName: "Wiki" } },

  // Profiles and sign-in flow
  {
    path: "profile",
    loadComponent: () =>
      import("./components/profile-page/profile-page.component").then(
        (m) => m.ProfilePageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Profile" },
  },
  {
    path: "u/:userID",
    loadComponent: () =>
      import("./components/profile-page/profile-page.component").then(
        (m) => m.ProfilePageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Profile" },
  },
  {
    path: "account",
    loadComponent: () =>
      import("./components/sign-in-page/sign-in-page.component").then(
        (m) => m.SignInPageComponent,
      ),
    data: { routeName: "Account" },
  },
  {
    path: "sign-in",
    redirectTo: (route) =>
      redirectWithQueryParams("/account", route.queryParams),
    pathMatch: "full",
  },
  {
    path: "sign-up",
    loadComponent: () =>
      import("./components/sign-up-page/sign-up-page.component").then(
        (m) => m.SignUpPageComponent,
      ),
    data: { routeName: "Sign-up" },
  },
  {
    path: "forgot-password",
    loadComponent: () =>
      import("./components/forgot-password-page/forgot-password-page.component").then(
        (m) => m.ForgotPasswordPageComponent,
      ),
    data: { routeName: "Forgot password" },
  },

  // Settings
  {
    path: "settings",
    loadComponent: () =>
      import("./components/settings-page/settings-page.component").then(
        (m) => m.SettingsPageComponent,
      ),
    data: { routeName: "Settings" },
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: "settings/:tab",
    loadComponent: () =>
      import("./components/settings-page/settings-page.component").then(
        (m) => m.SettingsPageComponent,
      ),
    data: { routeName: "Settings" },
    canDeactivate: [unsavedChangesGuard],
  },
  {
    path: "notifications",
    loadComponent: () =>
      import(
        "./components/notification-center-page/notification-center-page.component"
      ).then((m) => m.NotificationCenterPageComponent),
    data: { routeName: "Notifications" },
  },
  {
    path: "reports/outcomes/:outcomeId",
    loadComponent: () =>
      import(
        "./components/report-outcome-page/report-outcome-page.component"
      ).then((m) => m.ReportOutcomePageComponent),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Report update", pageMeta: PAGE_META.reportUpdate },
  },
  {
    path: "reports",
    loadComponent: () =>
      import("./components/my-reports-page/my-reports-page.component").then(
        (m) => m.MyReportsPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "My reports", pageMeta: PAGE_META.myReports },
  },

  // Other
  {
    path: "about",
    loadComponent: () =>
      import("./components/about-page/about-page.component").then(
        (m) => m.AboutPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "About", acceptanceFree: true },
  },
  {
    path: "download",
    loadComponent: () =>
      import("./components/download-page/download-page.component").then(
        (m) => m.DownloadPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: {
      routeName: "Download",
      acceptanceFree: true,
      pageMeta: PAGE_META.download,
    },
  },
  ...(supportShopFeatureEnabled
    ? [
        {
          path: "shop/orders",
          loadComponent: () =>
            import("./components/support-orders-page/support-orders-page.component").then(
              (m) => m.SupportOrdersPageComponent,
            ),
          resolve: { pageMeta: pageMetaResolver },
          data: { routeName: "Shop order fulfillment", discoverable: false, pageMeta: PAGE_META.shopOrders },
        },
        {
          path: "shop/my-orders",
          loadComponent: () =>
            import("./components/my-shop-orders-page/my-shop-orders-page.component").then(
              (m) => m.MyShopOrdersPageComponent,
            ),
          data: { routeName: "My shop orders", acceptanceFree: true },
        },
        {
          path: "shop/cart",
          loadComponent: () =>
            import("./components/shop-cart-page/shop-cart-page.component").then(
              (m) => m.ShopCartPageComponent,
            ),
          data: { routeName: "My shop cart", acceptanceFree: true },
        },
        {
          path: "shop/item/:itemId",
          loadComponent: () =>
            import("./components/shop-item-page/shop-item-page.component").then(
              (m) => m.ShopItemPageComponent,
            ),
          data: { routeName: "Shop item", acceptanceFree: true },
        },
        {
          path: "shop",
          loadComponent: () =>
            import("./components/shop-page/shop-page.component").then(
              (m) => m.ShopPageComponent,
            ),
          data: { routeName: "Shop", acceptanceFree: true },
        },
      ]
    : []),
  {
    path: "support",
    loadComponent: () =>
      import("./components/support-page/support-page.component").then(
        (m) => m.SupportPageComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Support", acceptanceFree: true },
  },
  {
    path: "contribute",
    loadComponent: () =>
      import("./components/contribute-page/contribute-page.component").then(
        (m) => m.ContributePageComponent,
      ),
    data: { routeName: "Contribute", acceptanceFree: true },
  },
  {
    path: "releases",
    loadComponent: () =>
      import("./components/releases-page/releases-page.component").then(
        (m) => m.ReleasesPageComponent,
      ),
    data: { routeName: "Releases", acceptanceFree: true },
  },
  {
    path: "releases/:version",
    canMatch: [releaseExistsGuard],
    loadComponent: () =>
      import("./components/release-page/release-page.component").then(
        (m) => m.ReleasePageComponent,
      ),
    data: { routeName: "Release", acceptanceFree: true },
  },
  {
    path: "contact",
    loadComponent: () =>
      import("./components/contact-page/contact-page.component").then(
        (m) => m.ContactPageComponent,
      ),
    data: { routeName: "Contact", acceptanceFree: true },
  },
  {
    path: "terms-of-service",
    loadComponent: () =>
      import("./components/terms-of-service/terms-of-service.component").then(
        (m) => m.TermsOfServiceComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Terms of Service", acceptanceFree: true },
  },
  { path: "tos", redirectTo: () => "/terms-of-service", pathMatch: "full" },
  {
    path: "privacy-policy",
    loadComponent: () =>
      import("./components/privacy-policy/privacy-policy.component").then(
        (m) => m.PrivacyPolicyComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Privacy Policy", acceptanceFree: true },
  },
  { path: "pp", redirectTo: () => "/privacy-policy", pathMatch: "full" },
  {
    path: "impressum",
    pathMatch: "full",
    component: undefined,
    loadComponent: () =>
      import("./components/impressum/impressum.component").then(
        (m) => m.ImpressumComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Impressum", acceptanceFree: true },
  },
  {
    path: "data-sources",
    loadComponent: () =>
      import("./components/data-sources/data-sources.component").then(
        (m) => m.DataSourcesComponent,
      ),
    resolve: { content: contentResolver },
    data: { routeName: "Data sources", acceptanceFree: true },
  },

  // Secret leaderboard page (no nav button)
  {
    path: "leaderboard",
    loadComponent: () =>
      import("./components/leaderboard-page/leaderboard-page.component").then(
        (m) => m.LeaderboardPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Leaderboard", pageMeta: PAGE_META.leaderboard },
  },

  // Firebase Auth Action Handler (email verification, password reset, etc.)
  // Firebase sends links to /__/auth/action with query params
  {
    path: "__/auth/action",
    loadComponent: () =>
      import("./components/auth-action-page/auth-action-page.component").then(
        (m) => m.AuthActionPageComponent,
      ),
    resolve: { pageMeta: pageMetaResolver },
    data: { routeName: "Auth Action", pageMeta: PAGE_META.account },
  },

  {
    path: "**",
    loadComponent: () =>
      import("./components/not-found-page/not-found-page.component").then(
        (m) => m.NotFoundPageComponent,
      ),
  },
];
