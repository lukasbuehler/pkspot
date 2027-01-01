import { communityCopy, communityPickTitle } from "../../../localization/community-copy";
import { communityPreviewNames, currentPlaceLocalization, localizedCommunityRegion } from "../../../../scripts/CommunityPlaceNames";
import { Injectable, inject, LOCALE_ID } from "@angular/core";
import type { LocaleCode } from "../../../../db/models/Interfaces";
import { Event as PkEvent } from "../../../../db/models/Event";
import {
  CommunityChildSummarySchema,
  CommunityEventPreviewSchema,
  CommunityInfoCardSchema,
  CommunityMergeInfoCardMode,
  CommunityMergeIntoSchema,
  CommunityNearbySchema,
  CommunityPickSectionSchema,
  CommunityPageSchema,
  CommunityPlacesSchema,
  CommunityPrivateInfoSchema,
  CommunitySpotDirectorySchema,
} from "../../../../db/schemas/CommunityPageSchema";
import { EventId, EventSchema } from "../../../../db/schemas/EventSchema";
import { CommunitySlugSchema } from "../../../../db/schemas/CommunitySlugSchema";
import { Observable, filter, map, take, timeout } from "rxjs";
import {
  COMMUNITY_REBUILD_STATE_PATH,
  type CommunityRebuildStateSchema,
} from "../../../../db/schemas/CommunityMergeAdminSchema";
import type {
  CommunityMergeActionResponse,
  CommunityMergeAdminStateSchema,
  CommunityRegionOverrideActionResponse,
  GetCommunityMergeAdminStateRequest,
  MergeUnpublishedLocalityRequest,
  RemoveCommunityRegionOverrideRequest,
  SetCommunityRegionOverrideRequest,
  UnmergeUnpublishedLocalityRequest,
} from "../../../../db/schemas/CommunityMergeAdminSchema";
import { SpotPreviewData } from "../../../../db/schemas/SpotPreviewData";
import {
  buildCommunityLandingPath,
  normalizeCommunitySlug,
} from "../../../../scripts/CommunityHelpers";
import { communityDirectoryPath } from "../../../../scripts/CommunityDirectoryHelpers";
import type { CommunitySearchPreview } from "../../search.service";
import { AssetUrlService } from "../../asset-url.service";
import { FirestoreAdapterService } from "../firestore-adapter.service";
import { FunctionsAdapterService } from "../functions-adapter.service";

export type CommunityLandingScope = CommunityPageSchema["scope"];

export interface CommunityLandingLocation {
  name: string;
  slug?: string;
  code?: string;
}

export interface CommunityLandingBreadcrumb {
  name: string;
  path: string;
}

/** A community as the lists on a page show it. */
export type CommunityCard = CommunitySearchPreview & {
  /** Between the centres, on the cards of towns nearby. */
  distanceKm?: number;
};
export type CommunityPickSection = CommunityPickSectionSchema;
export type CommunityInfoCard = CommunityInfoCardSchema;

export interface CommunityLandingPageData {
  communityKey: string;
  scope: CommunityLandingScope;
  displayName: string;
  preferredSlug: string;
  requestedSlug: string;
  canonicalPath: string;
  /** Set on `/page/2` and later of the Spot list, where it is the canonical address. */
  pagePath?: string;
  title: string;
  heading?: string;
  /** What the community has, in one sentence. */
  intro?: string;
  allSpotsHeading?: string;
  communitiesHeading?: string;
  hasGeoNamesAttribution?: boolean;
  description: string;
  imageUrl: string;
  hasCustomImage: boolean;
  country: CommunityLandingLocation;
  region?: CommunityLandingLocation;
  locality?: CommunityLandingLocation;
  breadcrumbs: CommunityLandingBreadcrumb[];
  totalSpotCount: number;
  topRatedCount: number;
  dryCount: number;
  spots: SpotPreviewData[];
  communityPicks: CommunityPickSection[];
  /** Missing on pages from before 1.3.4. */
  places?: CommunityPlacesSchema;
  /** How many of them there are; `places` may have only the first ones. */
  placeCounts?: { gyms: number; parks: number };
  /** One page of all Spots from A to Z. Missing on pages from before 1.3.4. */
  directory?: CommunitySpotDirectorySchema;
  topRatedSpots: SpotPreviewData[];
  drySpots: SpotPreviewData[];
  links: CommunityPageSchema["links"];
  infoCards: CommunityInfoCard[];
  resources: CommunityPageSchema["resources"];
  organisations: CommunityPageSchema["organisations"];
  athletes: CommunityPageSchema["athletes"];
  events: CommunityPageSchema["events"];
  /** The communities of a country, or the towns around a town. */
  communities: CommunityCard[];
  eventPreviews: PkEvent[];
  merge_into?: CommunityMergeIntoSchema;
  merged_community_keys?: string[];
  search_aliases?: string[];
  redirected_from_slugs?: string[];
  redirect_to_community_key?: string;
  redirect_to_path?: string;
  generatedAt?: CommunityPageSchema["generatedAt"];
  sourceMaxUpdatedAt?: CommunityPageSchema["sourceMaxUpdatedAt"];
  boundsCenter?: CommunityPageSchema["bounds_center"];
  boundsRadiusM?: CommunityPageSchema["bounds_radius_m"];
  /** Towns whose joined border is the area of this community. */
  towns?: CommunityPageSchema["towns"];
  /** The coarse copy of that border, at hand before the exact one has loaded. */
  border?: CommunityPageSchema["border"];
  notFound?: boolean;
}

type CommunityPageDocument = CommunityPageSchema & { id: string };
type CommunityPrivateInfoDocument = CommunityPrivateInfoSchema & { id: string };
type CommunitySlugDocument = CommunitySlugSchema & { id: string };

/** Spots in one section of the page. */
const SECTION_SPOT_LIMIT = 8;

const privateCommunityInfoPath = (communityKey: string): string =>
  `community_pages/${communityKey}/private_info/link_cards`;

const hasSignedInOnlyCta = (card: CommunityInfoCardSchema): boolean =>
  card.cta?.target === "url" &&
  (card.ctaVisibility === "signed-in" ||
    (card.ctaVisibility !== "public" && card.category === "chat"));

const publicCommunityInfoCard = (
  card: CommunityInfoCardSchema,
): CommunityInfoCardSchema => {
  if (!hasSignedInOnlyCta(card)) {
    return card;
  }

  const { cta: _cta, ...publicCard } = card;
  return {
    ...publicCard,
    ctaVisibility: "signed-in",
  };
};

/**
 * Merges and region radii save quickly and queue a rebuild of every community
 * page (`communityRebuildDone`). Functions deployed before that queue rebuild
 * inside the call, about two minutes, so wait as long as they may run (540 s).
 */
const COMMUNITY_REBUILD_CALLABLE_OPTIONS = { timeoutMs: 550_000 };
/** Covers a queued rebuild plus one full run of the 540 s runner. */
const COMMUNITY_REBUILD_WAIT_MS = 12 * 60_000;

@Injectable({
  providedIn: "root",
})
export class LandingPagesService {
  private readonly locale = inject(LOCALE_ID);
  private _firestoreAdapter = inject(FirestoreAdapterService);
  private _assetUrls = inject(AssetUrlService);
  private _functionsAdapter = inject(FunctionsAdapterService);

  /**
   * `directoryPage` is the page of the Spot list that comes with it. Callers
   * that do not show the list pass null.
   */
  async getCommunityPage(
    slug: string,
    directoryPage: number | null = 1,
  ): Promise<CommunityLandingPageData | null> {
    const normalizedSlug = normalizeCommunitySlug(slug);
    if (!normalizedSlug) {
      return null;
    }

    const slugDoc =
      await this._firestoreAdapter.getDocument<CommunitySlugDocument>(
        `community_slugs/${normalizedSlug}`,
      );

    if (!slugDoc?.communityKey) {
      return null;
    }

    const [pageDoc, directory] = await Promise.all([
      this._firestoreAdapter.getDocument<CommunityPageDocument>(
        `community_pages/${slugDoc.communityKey}`,
      ),
      directoryPage === null
        ? undefined
        : this._getSpotDirectory(slugDoc.communityKey, directoryPage),
    ]);

    if (!pageDoc || pageDoc.published === false) {
      return null;
    }
    // The community page works without its Spot list, a later page is nothing else.
    if (!directory && directoryPage !== null && directoryPage > 1) {
      return null;
    }

    return this._mapPageDoc(pageDoc, normalizedSlug, directory);
  }

  private async _getSpotDirectory(
    communityKey: string,
    page: number,
  ): Promise<CommunitySpotDirectorySchema | undefined> {
    try {
      return (
        (await this._firestoreAdapter.getDocument<
          CommunitySpotDirectorySchema & { id: string }
        >(`community_pages/${communityKey}/spot_directory/${page}`)) ?? undefined
      );
    } catch (error) {
      // A later page cannot do without it, and a failure must not become a 404.
      if (page > 1) throw error;
      console.warn("Community Spot list unavailable", error);
      return undefined;
    }
  }

  private _mapPageDoc(
    pageDoc: CommunityPageDocument,
    requestedSlug: string,
    directory: CommunitySpotDirectorySchema | undefined,
  ): CommunityLandingPageData {
    const eventPreviews = (pageDoc.eventPreviews ?? []).map((eventPreview) =>
      this._mapEventPreview(eventPreview),
    );
    const copy = communityCopy(pageDoc, this.locale, {
      hasUpcomingEvents: eventPreviews.some((event) => !event.isPast()),
      directory,
    });
    const communities =
      pageDoc.scope === "locality"
        ? (pageDoc.nearby_communities ?? [])
        : (pageDoc.childCommunities ?? []);
    const firstSpots = (list: SpotPreviewData[] | undefined) =>
      (list ?? []).slice(0, SECTION_SPOT_LIMIT);
    const topRatedSpots = firstSpots(pageDoc.topRatedSpots);
    const drySpots = firstSpots(pageDoc.drySpots);
    const spots = firstSpots(pageDoc.spots ?? pageDoc.topRatedSpots);
    const communityPicks = (pageDoc.communityPicks ?? [])
      .map((section) => ({
        ...section,
        title: communityPickTitle(section.category),
        spots: firstSpots(section.spots),
      }))
      .filter((section) => section.spots.length > 0);
    const countrySlug =
      pageDoc.scope === "country"
        ? pageDoc.preferredSlug
        : this._getSlugFromPath(pageDoc.breadcrumbs?.[1]?.path) ||
          pageDoc.geography.countrySlug;

    const canonicalPath = this._normalizeCommunityPath(
      pageDoc.canonicalPath || buildCommunityLandingPath(pageDoc.preferredSlug),
    );

    return {
      communityKey: pageDoc.communityKey,
      scope: pageDoc.scope,
      displayName: copy.name,
      preferredSlug: pageDoc.preferredSlug,
      requestedSlug,
      canonicalPath,
      pagePath:
        directory && directory.page > 1
          ? communityDirectoryPath(canonicalPath, directory.page)
          : undefined,
      title: copy.title,
      heading: copy.heading,
      intro: copy.intro,
      allSpotsHeading: copy.allSpotsHeading,
      communitiesHeading: copy.communitiesHeading,
      hasGeoNamesAttribution: !!pageDoc.place_localization || communities.some((community) => !!community.place_localization),
      description: copy.description,
      imageUrl:
        this._assetUrls.resolveBundledAssetUrl(
          pageDoc.image?.url || "assets/banner_1200x630.png",
        ) ?? "assets/banner_1200x630.png",
      hasCustomImage: pageDoc.image?.type
        ? pageDoc.image.type !== "default"
        : false,
      country: {
        code: pageDoc.geography.countryCode,
        name: copy.country,
        slug: countrySlug,
      },
      region: pageDoc.geography.regionName
        ? {
            code: pageDoc.geography.regionCode,
            name: localizedCommunityRegion(pageDoc, this.locale),
            slug: pageDoc.geography.regionSlug,
          }
        : undefined,
      locality:
        pageDoc.scope === "locality" && pageDoc.geography.localityName
          ? {
              name: copy.name,
              slug: pageDoc.preferredSlug,
            }
          : undefined,
      breadcrumbs: (pageDoc.breadcrumbs ?? []).map((breadcrumb) => ({
        ...breadcrumb,
        name: breadcrumb.path === "/map" ? $localize`:@@community.breadcrumb.map:Map`
          : breadcrumb.path === pageDoc.canonicalPath ? copy.name
          : breadcrumb.name === pageDoc.geography.countryName ? copy.country
          : breadcrumb.name === pageDoc.geography.regionName ? localizedCommunityRegion(pageDoc, this.locale)
          : breadcrumb.name,
        path: this._normalizeCommunityPath(breadcrumb.path),
      })),
      totalSpotCount: pageDoc.counts?.totalSpots ?? 0,
      topRatedCount: pageDoc.counts?.topRated ?? topRatedSpots.length,
      dryCount: pageDoc.counts?.dry ?? drySpots.length,
      spots,
      communityPicks,
      places: pageDoc.places,
      placeCounts: pageDoc.places && {
        gyms: pageDoc.counts.gyms ?? 0,
        parks: pageDoc.counts.parks ?? 0,
      },
      directory,
      topRatedSpots,
      drySpots,
      links: pageDoc.links ?? {},
      infoCards: this._publicInfoCards(pageDoc.infoCards),
      resources: pageDoc.resources ?? [],
      organisations: pageDoc.organisations ?? [],
      athletes: pageDoc.athletes ?? [],
      events: pageDoc.events ?? [],
      communities: communities.map((community) => this._communityCard(community)),
      eventPreviews,
      merge_into: pageDoc.merge_into,
      merged_community_keys: pageDoc.merged_community_keys ?? [],
      search_aliases: pageDoc.search_aliases ?? [],
      redirected_from_slugs: pageDoc.redirected_from_slugs ?? [],
      redirect_to_community_key: pageDoc.redirect_to_community_key,
      redirect_to_path: pageDoc.redirect_to_path,
      generatedAt: pageDoc.generatedAt,
      sourceMaxUpdatedAt: pageDoc.sourceMaxUpdatedAt,
      boundsCenter: pageDoc.bounds_center,
      boundsRadiusM: pageDoc.bounds_radius_m,
      towns: this._communityTowns(pageDoc),
      border: pageDoc.border,
    };
  }

  /**
   * Pages whose Spots have no town numbers yet still know the number of their
   * own town. With merged communities that would be only a part of the area, so
   * those keep the circle.
   */
  private _communityTowns(
    pageDoc: CommunityPageDocument,
  ): CommunityPageSchema["towns"] {
    if (pageDoc.scope !== "locality") return undefined;
    if (pageDoc.towns?.length) return pageDoc.towns;
    const town = currentPlaceLocalization(pageDoc);
    if (!town?.center || pageDoc.merged_community_keys?.length) return undefined;
    const roughly = (degrees: number) => Math.round(degrees * 10) / 10;
    const [lat, lng] = town.center;
    return [{ geonames_id: town.geonamesId, near: [roughly(lat), roughly(lng)] }];
  }

  async getCommunityPrivateInfoCards(
    communityKey: string,
  ): Promise<CommunityInfoCard[]> {
    const privateDoc =
      await this._firestoreAdapter.getDocument<CommunityPrivateInfoDocument>(
        privateCommunityInfoPath(communityKey),
      );

    return privateDoc?.infoCards ?? [];
  }

  async updateCommunityMergeInto(
    communityKey: string,
    target_community_key: string,
    infoCards: CommunityMergeInfoCardMode,
  ): Promise<void> {
    await this._firestoreAdapter.updateDocument(
      `community_pages/${communityKey}`,
      {
        merge_into: {
          target_community_key,
          info_cards: infoCards,
          status: "pending",
        },
      },
    );
  }

  getCommunityMergeAdminState(
    targetCommunityKey: string,
  ): Promise<CommunityMergeAdminStateSchema> {
    return this._functionsAdapter.call<
      GetCommunityMergeAdminStateRequest,
      CommunityMergeAdminStateSchema
    >("getCommunityMergeAdminState", { targetCommunityKey });
  }

  mergeUnpublishedLocality(
    sourceCommunityKey: string,
    targetCommunityKey: string,
  ): Promise<CommunityMergeActionResponse> {
    return this._functionsAdapter.call<
      MergeUnpublishedLocalityRequest,
      CommunityMergeActionResponse
    >(
      "mergeUnpublishedLocality",
      { sourceCommunityKey, targetCommunityKey },
      COMMUNITY_REBUILD_CALLABLE_OPTIONS,
    );
  }

  unmergeUnpublishedLocality(
    sourceCommunityKey: string,
    targetCommunityKey: string,
  ): Promise<CommunityMergeActionResponse> {
    return this._functionsAdapter.call<
      UnmergeUnpublishedLocalityRequest,
      CommunityMergeActionResponse
    >(
      "unmergeUnpublishedLocality",
      { sourceCommunityKey, targetCommunityKey },
      COMMUNITY_REBUILD_CALLABLE_OPTIONS,
    );
  }

  /**
   * Makes a locality community absorb every locality of its region whose
   * spots centre within `radiusKm`. Admin only; the server rebuilds pages.
   */
  setCommunityRegionOverride(
    targetCommunityKey: string,
    radiusKm: number,
  ): Promise<CommunityRegionOverrideActionResponse> {
    return this._functionsAdapter.call<
      SetCommunityRegionOverrideRequest,
      CommunityRegionOverrideActionResponse
    >(
      "setCommunityRegionOverride",
      { targetCommunityKey, radiusKm },
      COMMUNITY_REBUILD_CALLABLE_OPTIONS,
    );
  }

  removeCommunityRegionOverride(
    targetCommunityKey: string,
  ): Promise<CommunityRegionOverrideActionResponse> {
    return this._functionsAdapter.call<
      RemoveCommunityRegionOverrideRequest,
      CommunityRegionOverrideActionResponse
    >(
      "removeCommunityRegionOverride",
      { targetCommunityKey },
      COMMUNITY_REBUILD_CALLABLE_OPTIONS,
    );
  }

  /**
   * Emits once the background rebuild of every community page covers
   * `rebuildSeq`, and errors when that rebuild fails or stalls. Admin only:
   * the state lives in `maintenance/`.
   */
  communityRebuildDone(rebuildSeq: number): Observable<void> {
    return this._firestoreAdapter
      .documentSnapshots<CommunityRebuildStateSchema>(
        COMMUNITY_REBUILD_STATE_PATH,
      )
      .pipe(
        map((state) => {
          if ((state?.completed_seq ?? 0) >= rebuildSeq) return true;
          if (state?.status === "failed") {
            throw new Error(state.error ?? "The community rebuild failed.");
          }
          return false;
        }),
        filter(Boolean),
        take(1),
        map(() => undefined),
        // The runner gives up after 9 minutes; a crashed run never reports.
        timeout(COMMUNITY_REBUILD_WAIT_MS),
      );
  }

  private _normalizeCommunityPath(path: string): string {
    return path.replace(/^\/map\/community\//u, "/map/communities/");
  }

  private _publicInfoCards(
    cards: CommunityInfoCardSchema[] | null | undefined,
  ): CommunityInfoCard[] {
    return (cards ?? []).map(publicCommunityInfoCard);
  }

  private _communityCard(
    community: CommunityChildSummarySchema | CommunityNearbySchema,
  ): CommunityCard {
    return {
      id: community.communityKey,
      communityKey: community.communityKey,
      slug: community.preferredSlug,
      scope: community.scope,
      ...communityPreviewNames({ ...community }, this.locale),
      countryCode: community.geography?.countryCode,
      totalSpots: community.totalSpotCount,
      canonicalPath: this._normalizeCommunityPath(
        community.canonicalPath ||
          buildCommunityLandingPath(community.preferredSlug),
      ),
      ...("distance_km" in community ? { distanceKm: community.distance_km } : {}),
    };
  }

  private _mapEventPreview(preview: CommunityEventPreviewSchema): PkEvent {
    return new PkEvent(
      preview.id as EventId,
      this._assetUrls.resolveEventAssetUrls({
        ...preview,
        spot_ids: [],
        is_promoted: preview.is_promoted ?? preview.is_sponsored,
        is_sponsored: preview.is_sponsored ?? preview.is_promoted,
        published: true,
      } as EventSchema),
      this.locale as LocaleCode,
    );
  }

  private _getSlugFromPath(path: string | undefined): string | undefined {
    if (!path) {
      return undefined;
    }

    return path.split("/").filter(Boolean).at(-1);
  }
}
