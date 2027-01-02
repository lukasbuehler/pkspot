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
import type { CommunityMergeSchema } from "../../../db/schemas/CommunityMergeSchema";
import type { CommunityPageSchema } from "../../../db/schemas/CommunityPageSchema";
import type { SpotSchema } from "../../../db/schemas/SpotSchema";
import type { UserSchema } from "../../../db/schemas/UserSchema";
import { getDisplayLocalityName } from "../../../scripts/AddressHelpers";
import {
  type CommunityCandidate,
  getSpotCommunityCandidates,
} from "../../../scripts/CommunityHelpers";
import { currentPlaceLocalization, localizedPlaceName } from "../../../scripts/CommunityPlaceNames";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import {
  LeaderboardEntryLike,
  NO_SPOT_STEPPER_REWARDS,
  SpotAreaStats,
  SpotCreatorStats,
  SpotStepperRewards,
  areaCommunityCandidates,
  countryDisplayName,
  pickArea,
  leaderboardRank,
  leaderboardRankFor,
  spotCreatorBadgeProgress,
} from "./spot-stepper-rewards";

/** The person's standing before the new Spot, to compare against. */
export interface SpotStepperRewardsBaseline {
  readonly uid: string;
  readonly createsCount: number;
  readonly rank: number | null;
  /**
   * "Show me on the leaderboard" is on. Without it there is no place to
   * show: the boards only list people who opted in.
   */
  readonly onLeaderboard?: boolean;
}

/**
 * How long the thank-you sheet waits for the server to count the new Spot
 * and place it in a town. Past that, it shows what it has.
 */
const WAIT_MS = 60_000;

/** Merges can point at each other by mistake, and the server stops there too. */
const MAX_MERGE_DEPTH = 5;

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
    const onLeaderboard =
      user?.leaderboard_opt_in === true && user?.adult_features === true;
    return {
      uid,
      createsCount: user?.spot_creates_count ?? 0,
      rank: onLeaderboard ? leaderboardRank(entries, uid) : null,
      onLeaderboard,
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
                rank: baseline.onLeaderboard
                  ? leaderboardRankFor(entries, baseline.uid, count)
                  : null,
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
        return this._area$(spot, spotId).pipe(map((area) => ({ area, locality })));
      }),
      timeout({ first: WAIT_MS, with: () => of(null) }),
      catchError(() => of(null)),
    );
  }

  /**
   * The most local published community page and its Spot total. The town
   * and country pages are watched live: the server rebuilds them a moment
   * after the new Spot lands, and a town's page may only appear then.
   */
  private _area$(spot: SpotSchema, spotId: string): Observable<SpotAreaStats | null> {
    const candidates = areaCommunityCandidates(getSpotCommunityCandidates(spot));
    if (candidates.length === 0) return of(null);
    return combineLatest(
      candidates.map((candidate) =>
        this._pageKey$(candidate.communityKey)
          .pipe(
            switchMap((key) =>
              this._firestore.documentSnapshots<CommunityPageSchema>(`community_pages/${key}`),
            ),
            catchError(() => of(null)),
            map((page) => ({ candidate, place: this._placeName(candidate, page), page })),
          ),
      ),
    ).pipe(map((pages) => pickArea(pages, spotId)));
  }

  /** A merged town has no page of its own, its Spots are on the page of another one. */
  private _pageKey$(communityKey: string, depth = 0): Observable<string> {
    return this._firestore
      .documentSnapshots<CommunityMergeSchema>(`community_merges/${communityKey}`)
      .pipe(
        take(1),
        switchMap((merge) =>
          merge?.status === "active" && depth < MAX_MERGE_DEPTH
            ? this._pageKey$(merge.target_community_key, depth + 1)
            : of(communityKey),
        ),
      );
  }

  private _placeName(candidate: CommunityCandidate, page: CommunityPageSchema | null): string {
    // The Spots of a merged town count for another one, so that one is named.
    if (page && page.communityKey !== candidate.communityKey) {
      return localizedPlaceName(currentPlaceLocalization(page), page.place_name_overrides, this._locale, page.displayName);
    }
    return candidate.scope === "country"
      ? countryDisplayName(candidate.geography.countryCode, this._locale, candidate.displayName)
      : candidate.displayName;
  }

  private async _leaderboard(): Promise<LeaderboardEntryLike[]> {
    const board = await this._firestore
      .getDocument<{ entries?: LeaderboardEntryLike[] }>(CREATORS_LEADERBOARD)
      .catch(() => null);
    return board?.entries ?? [];
  }
}
