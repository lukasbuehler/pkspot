import type { SpotPreviewData } from "../../db/schemas/SpotPreviewData";
import type { CommunityLandingPageData } from "../services/firebase/firestore/landing-pages.service";

/** The Spots that a community page shows as cards, each one once. */
export function communityFeaturedSpots(
  pageData: CommunityLandingPageData,
  limit: number = 50,
): SpotPreviewData[] {
  const { gyms = [], parks = [], indoor = [] } = pageData.places ?? {};
  const spots = [
    ...pageData.communityPicks.flatMap((section) => section.spots),
    ...gyms,
    ...parks,
    ...indoor,
    ...pageData.spots,
    ...pageData.topRatedSpots,
    ...pageData.drySpots,
  ];

  return [
    ...new Map(spots.map((spot) => [spot.slug ?? spot.id, spot])).values(),
  ].slice(0, limit);
}
