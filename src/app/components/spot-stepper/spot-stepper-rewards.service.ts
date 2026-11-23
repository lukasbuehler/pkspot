import { Injectable, LOCALE_ID, inject } from "@angular/core";
import {
  Observable,
  catchError,
  combineLatest,
  filter,
  from,
  map,
  of,
  startWith,
  switchMap,
  take,
  timeout,
} from "rxjs";
import type { CommunityPageSchema } from "../../../db/schemas/CommunityPageSchema";
import type { SpotSchema } from "../../../db/schemas/SpotSchema";
import type { UserSchema } from "../../../db/schemas/UserSchema";
import { getDisplayLocalityName } from "../../../scripts/AddressHelpers";
import { getSpotCommunityCandidates } from "../../../scripts/CommunityHelpers";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import {
  LeaderboardEntryLike,
  NO_SPOT_STEPPER_REWARDS,
  SpotAreaStats,
  SpotCreatorStats,
  SpotStepperRewards,
  areaCommunityCandidates,
  countryDisplayName,
  leaderboardRank,
  leaderboardRankFor,
  spotCreatorBadgeProgress,
} from "./spot-stepper-rewards";

/** The person's standing before the new Spot, to compare against. */
export interface SpotStepperRewardsBaseline {
  readonly uid: string;
  readonly createsCount: number;
  readonly rank: number | null;
}

/**
 * How long the thank-you sheet waits for the server to count the new Spot
 * and place it in a town. Past that, it shows what it has.
 */
const WAIT_MS = 60_000;

const CREATORS_LEADERBOARD = "leaderboards/spots_created";

/**
 * Reads the real numbers behind the thank-you sheet: the person's Spot
 * Creator badge and leaderboard place once the server has counted the new
 * Spot, and the Spot total of the town it landed in. Nothing is estimated:
 * a part the server has not confirmed is left out.
 */
@Injectable({ providedIn: "root" })
export class SpotStepperRewardsService {
  private readonly _firestore = inject(FirestoreAdapterService);
  private readonly _locale = inject(LOCALE_ID);

  /** Reads the person's standing before the new Spot is saved. */
  async baseline(uid: string): Promise<SpotStepperRewardsBaseline> {
    const [user, entries] = await Promise.all([
      this._firestore.getDocument<UserSchema>(`users/${uid}`).catch(() => null),
      this._leaderboard(),
    ]);
    return {
      uid,
      createsCount: user?.spot_creates_count ?? 0,
      rank: leaderboardRank(entries, uid),
    };
  }

  /** Emits the rewards for a saved Spot as each part becomes known. */
  rewards$(
    spotId: string,
    baseline: SpotStepperRewardsBaseline | null,
  ): Observable<SpotStepperRewards> {
    const creator$ = baseline ? this._creator$(baseline) : of(null);
    return combineLatest([
      creator$.pipe(
        map((stats) => ({ stats, pending: false })),
        startWith({ stats: null, pending: true }),
      ),
      this._place$(spotId).pipe(startWith(null)),
    ]).pipe(
      map(([creator, place]) => ({
        creator: creator.stats,
        creatorPending: creator.pending,
        area: place?.area ?? null,
        locality: place?.locality ?? null,
      })),
      startWith(NO_SPOT_STEPPER_REWARDS),
    );
  }

  /** Waits until the server has counted the new Spot for the person. */
  private _creator$(
    baseline: SpotStepperRewardsBaseline,
  ): Observable<SpotCreatorStats | null> {
    return this._firestore
      .documentSnapshots<UserSchema>(`users/${baseline.uid}`)
      .pipe(
        map((user) => user?.spot_creates_count ?? 0),
        filter((count) => count > baseline.createsCount),
        take(1),
        switchMap((count) =>
          from(this._leaderboard()).pipe(
            map(
              (entries): SpotCreatorStats => ({
                count,
                badge: spotCreatorBadgeProgress(baseline.createsCount, count),
                rank: leaderboardRankFor(entries, baseline.uid, count),
                previousRank: baseline.rank,
              }),
            ),
          ),
        ),
        timeout({ first: WAIT_MS, with: () => of(null) }),
        catchError(() => of(null)),
      );
  }

  /** Waits until the server has placed the Spot, then finds its area. */
  private _place$(
    spotId: string,
  ): Observable<{ area: SpotAreaStats | null; locality: string | null } | null> {
    return this._firestore.documentSnapshots<SpotSchema>(`spots/${spotId}`).pipe(
      filter((spot): spot is SpotSchema => !!spot?.address),
      take(1),
      switchMap((spot) => {
        const locality = getDisplayLocalityName(spot.address) ?? null;
        return this._area$(spot).pipe(map((area) => ({ area, locality })));
      }),
      timeout({ first: WAIT_MS, with: () => of(null) }),
      catchError(() => of(null)),
    );
  }

  /**
   * The Spot total of the most local published community page. It stays
   * live, because the page is rebuilt a moment after the new Spot lands.
   */
  private _area$(spot: SpotSchema): Observable<SpotAreaStats | null> {
    return from(this._areaPage(spot)).pipe(
      switchMap((found) =>
        found
          ? this._firestore
              .documentSnapshots<CommunityPageSchema>(`community_pages/${found.key}`)
              .pipe(
                map((page) => {
                  const totalSpots = page?.counts?.totalSpots ?? 0;
                  return totalSpots > 0 ? { place: found.place, totalSpots } : null;
                }),
              )
          : of(null),
      ),
    );
  }

  private async _areaPage(
    spot: SpotSchema,
  ): Promise<{ key: string; place: string } | null> {
    const candidates = areaCommunityCandidates(getSpotCommunityCandidates(spot));
    for (const candidate of candidates) {
      const page = await this._firestore
        .getDocument<CommunityPageSchema>(`community_pages/${candidate.communityKey}`)
        .catch(() => null);
      if (page && page.published !== false && (page.counts?.totalSpots ?? 0) > 0) {
        return {
          key: candidate.communityKey,
          place:
            candidate.scope === "country"
              ? countryDisplayName(
                  candidate.geography.countryCode,
                  this._locale,
                  candidate.displayName,
                )
              : candidate.displayName,
        };
      }
    }
    return null;
  }

  private async _leaderboard(): Promise<LeaderboardEntryLike[]> {
    const board = await this._firestore
      .getDocument<{ entries?: LeaderboardEntryLike[] }>(CREATORS_LEADERBOARD)
      .catch(() => null);
    return board?.entries ?? [];
  }
}
