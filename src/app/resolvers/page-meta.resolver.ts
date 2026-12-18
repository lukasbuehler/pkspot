import { inject } from "@angular/core";
import { ActivatedRouteSnapshot, ResolveFn } from "@angular/router";
import { MetaTagService } from "../services/meta-tag.service";

/** Title and indexing for a page that has no metadata of its own. */
export interface PageMeta {
  title: string;
  /** Defaults to the site description. */
  description?: string;
  /** Private, signed-in and admin pages stay out of search results. */
  indexable?: boolean;
}

const siteDescription = () =>
  $localize`:@@pk.home.description:PK Spot is the spot for everything parkour. Find spots, check in, discover what is happening nearby, and connect with your local community.`;

/**
 * Page metadata set from route data. Without it a page keeps the English
 * index.html title on the server and, in the browser, the title, description
 * and canonical of the page visited before it.
 */
export const PAGE_META = {
  train: (): PageMeta => ({
    title: $localize`:@@page_meta.train.title:Train`,
    description: $localize`:@@page_meta.train.description:Plan your next parkour session, log your training and see where you train most.`,
    indexable: true,
  }),
  trainingLog: (): PageMeta => ({ title: $localize`:@@trainingLog.title:Training log` }),
  trainingSession: (): PageMeta => ({ title: $localize`:@@page_meta.training_session.title:Training session` }),
  organizationReviews: (): PageMeta => ({ title: $localize`:@@page_meta.organization_reviews.title:Organization reviews` }),
  finances: (): PageMeta => ({ title: $localize`:@@page_meta.finances.title:Finances` }),
  organizationAdmin: (): PageMeta => ({ title: $localize`:@@page_meta.organization_admin.title:Organization admin` }),
  eventOwnershipClaims: (): PageMeta => ({ title: $localize`:@@page_meta.event_claims.title:Event ownership claims` }),
  moderation: (): PageMeta => ({ title: $localize`:@@page_meta.moderation.title:Moderation` }),
  eventSuggestions: (): PageMeta => ({ title: $localize`:@@event_suggestions.heading:Event suggestions` }),
  duplicateSpots: (): PageMeta => ({ title: $localize`:@@page_meta.duplicates.title:Possible duplicate Spots` }),
  moderationReports: (): PageMeta => ({ title: $localize`:@@page_meta.moderation_reports.title:Moderation reports` }),
  moderationActivity: (): PageMeta => ({ title: $localize`:@@moderation_activity.title:Moderation activity` }),
  moderationMedia: (): PageMeta => ({ title: $localize`:@@page_meta.moderation_media.title:Media upload stream` }),
  safetyIncident: (): PageMeta => ({ title: $localize`:@@page_meta.safety_incident.title:Safety incident` }),
  // Names the apps plainly so "parkour app" searches find this page; the map
  // keeps the wider platform title.
  download: (): PageMeta => ({
    title: $localize`:@@page_meta.download.title:The Parkour App for iPhone, Android & Web`,
    description: $localize`:@@page_meta.download.description:PK Spot is the free parkour app for iPhone, iPad, Android and the web. Find parkour spots near you, discover events and jams, and log your training.`,
    indexable: true,
  }),
  embed: (): PageMeta => ({
    title: $localize`:@@page_meta.embed.title:Embed PK Spot`,
    description: $localize`:@@page_meta.embed.description:Add a PK Spot map or event to your own website.`,
    indexable: true,
  }),
  // The title gets " | PK Spot" appended, so these name the page itself.
  embeddedMap: (): PageMeta => ({ title: $localize`:@@community.breadcrumb.map:Map` }),
  embeddedResults: (): PageMeta => ({ title: $localize`:@@page_meta.embedded_results.title:Selection` }),
  reportUpdate: (): PageMeta => ({ title: $localize`:@@page_meta.report_update.title:Report update` }),
  myReports: (): PageMeta => ({ title: $localize`:@@page_meta.my_reports.title:My reports` }),
  shopOrders: (): PageMeta => ({ title: $localize`:@@page_meta.shop_orders.title:Shop orders` }),
  leaderboard: (): PageMeta => ({ title: $localize`:@@page_meta.leaderboard.title:Leaderboard` }),
  account: (): PageMeta => ({ title: $localize`:@@page_meta.account_action.title:Account` }),
} satisfies Record<string, () => PageMeta>;

export const pageMetaResolver: ResolveFn<true> = (route) => {
  const meta = (route.data["pageMeta"] as (() => PageMeta) | undefined)?.();
  if (!meta) return true;
  const metaTags = inject(MetaTagService);
  metaTags.setStaticPageMetaTags(
    meta.title,
    meta.description ?? siteDescription(),
    undefined,
    routePath(route),
  );
  if (!meta.indexable) metaTags.setRobotsContent("noindex,nofollow");
  return true;
};

function routePath(route: ActivatedRouteSnapshot): string {
  const segments = route.pathFromRoot.flatMap((snapshot) =>
    snapshot.url.map((segment) => segment.path),
  );
  return `/${segments.join("/")}`;
}
