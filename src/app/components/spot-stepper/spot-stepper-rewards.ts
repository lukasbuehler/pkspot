import { BADGE_CATEGORIES, badgeIconPath } from "../../shared/badge-definitions";
import type { CommunityPageSchema } from "../../../db/schemas/CommunityPageSchema";
import {
  COMMUNITY_PAGE_MIN_SPOTS,
  type CommunityCandidate,
} from "../../../scripts/CommunityHelpers";

/**
 * Places the server keeps on each leaderboard. Matches `TOP_N` in
 * `functions/src/spotEditFunctions.ts`.
 */
export const LEADERBOARD_SIZE = 50;

export interface SpotCreatorBadge {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly tier: number;
}

/** Where the person stands with the Spot Creator badges. */
export interface SpotCreatorBadgeProgress {
  /** The badge the new Spot just earned, if it crossed a threshold. */
  readonly earned: SpotCreatorBadge | null;
  /** The next badge and how many more Spots it takes. */
  readonly next: { readonly badge: SpotCreatorBadge; readonly remaining: number } | null;
}

const SPOT_CREATOR_BADGES = (() => {
  const category = BADGE_CATEGORIES.find((c) => c.id === "spots_created");
  if (!category) return [];
  return category.tiers
    .filter((tier) => typeof tier.threshold === "number")
    .map((tier) => ({
      threshold: tier.threshold as number,
      badge: {
        id: tier.id,
        name: tier.name,
        icon: badgeIconPath(category, tier.tier),
        tier: tier.tier,
      } satisfies SpotCreatorBadge,
    }))
    .sort((a, b) => a.threshold - b.threshold);
})();

/**
 * The Spot Creator badge the person earned by going from `previousCount` to
 * `count` created Spots, and the next one they can earn.
 */
export function spotCreatorBadgeProgress(
  previousCount: number,
  count: number,
): SpotCreatorBadgeProgress {
  const earned =
    SPOT_CREATOR_BADGES.filter(
      ({ threshold }) => previousCount < threshold && threshold <= count,
    ).at(-1)?.badge ?? null;
  const upcoming = SPOT_CREATOR_BADGES.find(({ threshold }) => threshold > count);
  return {
    earned,
    next: upcoming
      ? { badge: upcoming.badge, remaining: upcoming.threshold - count }
      : null,
  };
}

export interface LeaderboardEntryLike {
  readonly uid: string;
  readonly count: number;
}

/** The person's listed place (1-based), or null when they are not listed. */
export function leaderboardRank(
  entries: readonly LeaderboardEntryLike[],
  uid: string,
): number | null {
  const index = entries.findIndex((entry) => entry.uid === uid);
  return index >= 0 ? index + 1 : null;
}

/**
 * The place `count` earns among everyone else on the leaderboard. Ties go
 * after the others, as the server's stable sort puts a newcomer last among
 * equals, so the place is never better than the one the board will show.
 * Null when it would not make the board.
 */
export function leaderboardRankFor(
  entries: readonly LeaderboardEntryLike[],
  uid: string,
  count: number,
): number | null {
  const ahead = entries.filter(
    (entry) => entry.uid !== uid && entry.count >= count,
  ).length;
  const rank = ahead + 1;
  return rank <= LEADERBOARD_SIZE ? rank : null;
}

/** The new Spot's effect on the person's Spot Creator standing. */
export interface SpotCreatorStats {
  readonly count: number;
  readonly badge: SpotCreatorBadgeProgress;
  /** Place among Spot creators, or null when off the board. */
  readonly rank: number | null;
  /** Place before this Spot, or null when they were not on the board. */
  readonly previousRank: number | null;
}

/** The area's Spot total, from its public community page. */
export interface SpotAreaStats {
  readonly place: string;
  readonly totalSpots: number;
  /** The community page, for a link to it. */
  readonly path: string | null;
  /** True when the new Spot was the one that made the town's page go live. */
  readonly newCommunity: boolean;
}

/** What the thank-you sheet can tell the person. Each part may be missing. */
export interface SpotStepperRewards {
  readonly creator: SpotCreatorStats | null;
  /** True until the server has counted the new Spot, or waiting gave up. */
  readonly creatorPending: boolean;
  readonly area: SpotAreaStats | null;
  /** The town the Spot is in, for the reach line. */
  readonly locality: string | null;
}

export const NO_SPOT_STEPPER_REWARDS: SpotStepperRewards = {
  creator: null,
  creatorPending: true,
  area: null,
  locality: null,
};

/**
 * A country's name in the app's language, such as "Schweiz" for "CH" in
 * German. Falls back to the given name when the browser cannot name it.
 */
export function countryDisplayName(
  countryCode: string | undefined,
  locale: string,
  fallback: string,
): string {
  if (!countryCode) return fallback;
  try {
    return (
      new Intl.DisplayNames([locale], { type: "region" }).of(countryCode.toUpperCase()) ??
      fallback
    );
  } catch {
    return fallback;
  }
}

/** Community pages to look the Spot up in, the most local first. */
export function areaCommunityCandidates(
  candidates: readonly CommunityCandidate[],
): CommunityCandidate[] {
  const order = { locality: 0, region: 1, country: 2 } as const;
  return [...candidates].sort((a, b) => order[a.scope] - order[b.scope]);
}

type AreaPage = Pick<CommunityPageSchema, "published" | "counts" | "spots" | "canonicalPath">;

/**
 * Whether the new Spot made a town's community page go live. A town page
 * is published from its fifth Spot on, so a page that lists exactly that
 * many Spots, the new one among them, had one Spot too few before it.
 */
export function startedCommunity(
  candidate: Pick<CommunityCandidate, "scope">,
  page: AreaPage,
  spotId: string,
): boolean {
  return (
    candidate.scope === "locality" &&
    page.published !== false &&
    page.counts?.totalSpots === COMMUNITY_PAGE_MIN_SPOTS &&
    (page.spots ?? []).some((spot) => spot.id === spotId)
  );
}

/**
 * The area to show: the first candidate, most local first, whose community
 * page is published and has Spots. Candidates without a page yet are passed
 * as null, as a town page may only appear a moment after the Spot lands.
 */
export function pickArea(
  candidates: readonly { candidate: CommunityCandidate; place: string; page: AreaPage | null }[],
  spotId: string,
): SpotAreaStats | null {
  for (const { candidate, place, page } of candidates) {
    const totalSpots = page?.counts?.totalSpots ?? 0;
    if (!page || page.published === false || totalSpots <= 0) continue;
    return {
      place,
      totalSpots,
      path: page.canonicalPath || null,
      newCommunity: startedCommunity(candidate, page, spotId),
    };
  }
  return null;
}
