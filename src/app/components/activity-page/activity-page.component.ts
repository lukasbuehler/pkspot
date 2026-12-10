import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  Component,
  inject,
  LOCALE_ID,
  OnDestroy,
  OnInit,
  signal,
  ChangeDetectionStrategy,
} from "@angular/core";
import { AsyncPipe, KeyValuePipe } from "@angular/common";
import { SystemDatePipe } from "../../pipes/system-date.pipe";
import { Router, RouterLink } from "@angular/router";
import { SpotEditsService } from "../../services/firebase/firestore/spot-edits.service";
import { SpotsService } from "../../services/firebase/firestore/spots.service";
import { SpotPreviewCardComponent } from "../spot-preview-card/spot-preview-card.component";
import { Subject, Subscription, BehaviorSubject, firstValueFrom } from "rxjs";
import { switchMap, takeUntil } from "rxjs/operators";
import { SpotEditSchema } from "../../../db/schemas/SpotEditSchema";
import { Spot } from "../../../db/models/Spot";
import { LocaleCode } from "../../../db/models/Interfaces";
import { Timestamp } from "firebase/firestore";
import { MatButtonModule } from "@angular/material/button";
import { MatCardModule } from "@angular/material/card";
import { MatChipsModule } from "@angular/material/chips";
import { ProfileButtonComponent } from "../profile-button/profile-button.component";
import { SpotEditSummaryComponent } from "../spot-edit-summary/spot-edit-summary.component";
import { buildSpotCanonicalPath } from "../../../scripts/SpotRouteHelpers";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { UserReferenceSchema } from "../../../db/schemas/UserSchema";

interface FeedItem {
  editId?: string;
  edit: SpotEditSchema;
  spot: Spot | null;
  spotId: string;
  formattedTimestamp: Date;
}

const ACTIVITY_PAGE_SIZE = 25;

@Component({
  selector: "app-activity-page",
  imports: [
    AsyncPipe,
    SystemDatePipe,
    SpotPreviewCardComponent,
    RouterLink,
    MatButtonModule,
    MatCardModule,
    MatChipsModule,
    ProfileButtonComponent,
    SpotEditSummaryComponent,
    KeyValuePipe,
  ],
  templateUrl: "./activity-page.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: "./activity-page.component.scss",
})
export class ActivityPageComponent implements OnInit, OnDestroy {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  private _spotEditsService = inject(SpotEditsService);
  private _spotsService = inject(SpotsService);
  private _authService = inject(AuthenticationService);
  private _usersService = inject(UsersService);
  private _locale = inject(LOCALE_ID) as LocaleCode;
  private _router = inject(Router);

  readonly authResolved = this._authService.initialAuthStateResolved;
  readonly isAdmin = this._authService.isAdmin;

  // Feed State
  items$ = new BehaviorSubject<FeedItem[]>([]);
  newItemsBuffer$ = new BehaviorSubject<FeedItem[]>([]);
  isLoading$ = new BehaviorSubject<boolean>(false);
  hasMore$ = new BehaviorSubject<boolean>(true);

  private _lastDoc: unknown = null;
  private _hasLoaded = false;
  private _spotCache = new Map<string, Promise<Spot | null>>();
  private _userReferenceCache = new Map<string, Promise<UserReferenceSchema | null>>();
  private _destroyed$ = new Subject<void>();
  private _realtimeSubscription?: Subscription;
  private _authSubscription?: Subscription;

  categories = {
    all: $localize`All`,
    community: $localize`Community`,
    data: $localize`Data Imports`,
    dev_log: $localize`Dev Log`,
  };
  category =
    signal<(typeof this.categories)[keyof typeof this.categories]>("all");

  ngOnInit() {
    this._authSubscription = this._authService.authState$
      .pipe(takeUntil(this._destroyed$))
      .subscribe(() => {
        if (this._authService.isAdmin()) {
          if (!this._hasLoaded) {
            void this.initialLoad();
          }
        } else {
          this._resetFeed();
        }
      });
  }

  ngOnDestroy() {
    this._destroyed$.next();
    this._destroyed$.complete();
    if (this._realtimeSubscription) {
      this._realtimeSubscription.unsubscribe();
    }
    if (this._authSubscription) {
      this._authSubscription.unsubscribe();
    }
    this._spotCache.clear();
    this._userReferenceCache.clear();
  }

  async initialLoad() {
    if (!this._authService.isAdmin()) {
      return;
    }

    this._hasLoaded = true;
    this.isLoading$.next(true);
    try {
      const result =
        await this._spotEditsService.getSpotEditsPage(ACTIVITY_PAGE_SIZE);
      this._lastDoc = result.lastDoc;
      this.hasMore$.next(!!result.lastDoc);

      const items = await this._enrichEditsWithSpotData(result.edits);
      this.items$.next(this._sortFeedItems(items));

      // Start listening for new items *after* the initial load
      // Use the timestamp of the first item (newest) as the cutoff
      // If no items, use current time
      const latestTimestamp =
        items.length > 0 ? this._getTimestampMs(items[0].edit) : Date.now();
      this._startRealtimeListener(latestTimestamp);
    } catch (error) {
      this.featureTelemetry.failure("activity-page", "initialLoad", error);
      console.error("Error loading activity feed:", error);
    } finally {
      this.isLoading$.next(false);
    }
  }

  async loadMore() {
    if (!this._authService.isAdmin() || this.isLoading$.value || !this.hasMore$.value) {
      return;
    }

    this.isLoading$.next(true);
    try {
      const result = await this._spotEditsService.getSpotEditsPage(
        ACTIVITY_PAGE_SIZE,
        this._lastDoc
      );
      this._lastDoc = result.lastDoc;
      if (!result.lastDoc || result.edits.length === 0) {
        this.hasMore$.next(false);
      }

      const newItems = await this._enrichEditsWithSpotData(result.edits);
      const currentItems = this.items$.value;
      this.items$.next(this._sortFeedItems([...currentItems, ...newItems]));
    } catch (error) {
      this.featureTelemetry.failure("activity-page", "loadMore", error);
      console.error("Error loading more activities:", error);
    } finally {
      this.isLoading$.next(false);
    }
  }

  showNewItems() {
    if (!this._authService.isAdmin()) {
      return;
    }

    const buffer = this.newItemsBuffer$.value;
    if (buffer.length === 0) return;

    const currentItems = this.items$.value;
    // Prepend new items
    this.items$.next(this._sortFeedItems([...buffer, ...currentItems]));
    // Clear buffer
    this.newItemsBuffer$.next([]);

    // Scroll to top using window scrollTo or similar mechanism if desired
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  private _startRealtimeListener(latestTimestamp: number) {
    if (this._realtimeSubscription) {
      this._realtimeSubscription.unsubscribe();
    }

    this._realtimeSubscription = this._spotEditsService
      .getNewSpotEditsSince(latestTimestamp)
      .pipe(
        takeUntil(this._destroyed$),
        switchMap(async (edits) => {
          if (edits.length === 0) return [];
          const enriched = await this._enrichEditsWithSpotData(edits);
          return enriched;
        })
      )
      .subscribe((newItems) => {
        if (newItems.length > 0) {
          // Filter out items we might already have (duplicates) just in case
          const currentIds = new Set(this.items$.value.map((i) => this._itemKey(i)));
          const uniqueNewItems = newItems.filter(
            (i) => !currentIds.has(this._itemKey(i))
          );

          // Also filter against current buffer
          const bufferIds = new Set(
            this.newItemsBuffer$.value.map((i) => this._itemKey(i))
          );
          const trulyNewItems = uniqueNewItems.filter(
            (i) => !bufferIds.has(this._itemKey(i))
          );

          if (trulyNewItems.length > 0) {
            const currentBuffer = this.newItemsBuffer$.value;
            this.newItemsBuffer$.next(
              this._sortFeedItems([...trulyNewItems, ...currentBuffer])
            );
          }
        }
      });
  }

  private async _enrichEditsWithSpotData(
    edits: { edit: SpotEditSchema; spotId: string }[]
  ): Promise<FeedItem[]> {
    if (edits.length === 0) return [];

    const promises = edits.map(async (item) => {
      try {
        const [spot, user] = await Promise.all([
          this._getSpotWithCache(item.spotId),
          item.edit.user?.uid
            ? this._getUserReferenceWithCache(item.edit.user)
            : Promise.resolve(item.edit.user),
        ]);

        return {
          editId: (item.edit as SpotEditSchema & { id?: string }).id,
          edit: {
            ...item.edit,
            user,
          },
          spot: spot || null,
          spotId: item.spotId,
          formattedTimestamp: this._getJsDate(item.edit),
        };
      } catch (err) {
      this.featureTelemetry.failure("activity-page", "_enrichEditsWithSpotData", err);
        console.error(`Could not load spot ${item.spotId}`, err);
        return {
          editId: (item.edit as SpotEditSchema & { id?: string }).id,
          edit: item.edit,
          spot: null,
          spotId: item.spotId,
          formattedTimestamp: this._getJsDate(item.edit),
        };
      }
    });

    return Promise.all(promises);
  }

  private _getSpotWithCache(spotId: string): Promise<Spot | null> {
    const cached = this._spotCache.get(spotId);
    if (cached) {
      return cached;
    }

    const request = firstValueFrom(
      this._spotsService.getSpotById$(spotId as SpotId, this._locale)
    )
      .then((spot) => spot || null)
      .catch((error) => {
        this._spotCache.delete(spotId);
        throw error;
      });

    this._spotCache.set(spotId, request);
    return request;
  }

  private _getUserReferenceWithCache(
    editUser: UserReferenceSchema
  ): Promise<UserReferenceSchema> {
    const cached = this._userReferenceCache.get(editUser.uid);
    if (cached) {
      return cached.then((user) => this._mergeUserReference(editUser, user));
    }

    const request = this._usersService
      .getUserRefernceById(editUser.uid)
      .then((user) => user ?? null)
      .catch((error) => {
        this._userReferenceCache.delete(editUser.uid);
        console.error(`Could not load user ${editUser.uid}`, error);
        return null;
      });

    this._userReferenceCache.set(editUser.uid, request);
    return request.then((user) => this._mergeUserReference(editUser, user));
  }

  private _mergeUserReference(
    editUser: UserReferenceSchema,
    profileUser: UserReferenceSchema | null
  ): UserReferenceSchema {
    if (!profileUser) {
      return editUser;
    }

    return {
      ...editUser,
      display_name: profileUser.display_name?.trim()
        ? profileUser.display_name
        : editUser.display_name,
      profile_picture: profileUser.profile_picture ?? editUser.profile_picture,
    };
  }

  private _getJsDate(editOrTimestamp: unknown): Date {
    const rawMs = this._getRawMs(editOrTimestamp);
    const timestamp = this._getTimestampValue(editOrTimestamp);

    if (timestamp instanceof Timestamp) {
      return timestamp.toDate();
    } else if (timestamp instanceof Date) {
      return timestamp;
    } else if (this._hasToDate(timestamp)) {
      return timestamp.toDate();
    } else if (this._hasSeconds(timestamp)) {
      return new Date(timestamp.seconds * 1000);
    } else if (typeof rawMs === "number" && Number.isFinite(rawMs)) {
      return new Date(rawMs);
    }
    return new Date();
  }

  private _getTimestampMs(editOrTimestamp: unknown): number {
    const rawMs = this._getRawMs(editOrTimestamp);
    const timestamp = this._getTimestampValue(editOrTimestamp);

    if (timestamp instanceof Timestamp) {
      return timestamp.toMillis();
    } else if (timestamp instanceof Date) {
      return timestamp.getTime();
    } else if (this._hasToMillis(timestamp)) {
      return timestamp.toMillis();
    } else if (this._hasSeconds(timestamp)) {
      return timestamp.seconds * 1000;
    } else if (typeof rawMs === "number" && Number.isFinite(rawMs)) {
      return rawMs;
    }
    return 0;
  }

  private _sortFeedItems(items: FeedItem[]): FeedItem[] {
    return [...items].sort((a, b) => {
      const timeDiff = this._getTimestampMs(b.edit) - this._getTimestampMs(a.edit);
      if (timeDiff !== 0) return timeDiff;
      return this._itemKey(a).localeCompare(this._itemKey(b));
    });
  }

  private _getRawMs(value: unknown): number | undefined {
    if (!this._isRecord(value) || !("timestamp_raw_ms" in value)) {
      return undefined;
    }

    return Number(value["timestamp_raw_ms"]);
  }

  private _getTimestampValue(value: unknown): unknown {
    if (this._isRecord(value) && "timestamp" in value) {
      return value["timestamp"];
    }

    return value;
  }

  private _isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
  }

  private _hasToDate(value: unknown): value is { toDate: () => Date } {
    return this._isRecord(value) && typeof value["toDate"] === "function";
  }

  private _hasToMillis(value: unknown): value is { toMillis: () => number } {
    return this._isRecord(value) && typeof value["toMillis"] === "function";
  }

  private _hasSeconds(value: unknown): value is { seconds: number } {
    return this._isRecord(value) && typeof value["seconds"] === "number";
  }

  private _itemKey(item: FeedItem): string {
    if (item.editId) {
      return `${item.spotId}_${item.editId}`;
    }
    return `${item.spotId}_${this._getTimestampMs(item.edit)}_${item.edit.type}_${item.edit.user?.uid ?? ""}`;
  }

  private _resetFeed(): void {
    this._hasLoaded = false;
    this._lastDoc = null;
    this._spotCache.clear();
    this._userReferenceCache.clear();
    this.items$.next([]);
    this.newItemsBuffer$.next([]);
    this.isLoading$.next(false);
    this.hasMore$.next(true);
    if (this._realtimeSubscription) {
      this._realtimeSubscription.unsubscribe();
      this._realtimeSubscription = undefined;
    }
  }

  openSpot(spot: Spot | null) {
    if (spot) {
      this._router.navigateByUrl(buildSpotCanonicalPath(spot.slug ?? spot.id));
    }
  }

  getActionText(edit: SpotEditSchema): string {
    if (edit.type === "CREATE") {
      return "added a spot";
    } else if (
      edit.type === "UPDATE" &&
      edit.data &&
      Object.prototype.hasOwnProperty.call(edit.data, "media")
    ) {
      const media = edit.data.media;
      if (Array.isArray(media) && media.length === 0) {
        return "removed spot media";
      }
      return "added media to a spot";
    } else if (edit.type === "UPDATE") {
      return "updated a spot";
    }
    return "edited a spot";
  }
}
