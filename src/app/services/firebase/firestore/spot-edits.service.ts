import { inject, Injectable } from "@angular/core";
import { Timestamp } from "firebase/firestore";
import {
  catchError,
  filter,
  firstValueFrom,
  map,
  Observable,
  of,
  take,
  timeout,
} from "rxjs";
import { SpotEditSchema } from "../../../../db/schemas/SpotEditSchema";
import { ConsentAwareService } from "../../consent-aware.service";
import {
  removeUndefinedProperties,
  cleanDataForFirestore,
} from "../../../../scripts/Helpers";
import { SpotId, SpotSchema } from "../../../../db/schemas/SpotSchema";
import { UserReferenceSchema } from "../../../../db/schemas/UserSchema";
import { UsersService } from "./users.service";
import { AuthenticationService } from "../authentication.service";
import { MediaSchema } from "../../../../db/schemas/Media";
import {
  SpotEditVoteLabel,
  SpotEditVoteSchema,
  SpotEditVoteValue,
} from "../../../../db/schemas/SpotEditVoteSchema";
import {
  FirestoreAdapterService,
  QueryFilter,
  QueryConstraintOptions,
} from "../firestore-adapter.service";
import { FunctionsAdapterService } from "../functions-adapter.service";
import { EDIT_SCHEMA_VERSION } from "../../../../db/schemas/EditSchema";
import type {
  CreateSpotSubmissionRequest,
  CreateSpotSubmissionResponse,
  RecordSpotCreateGuardBlockRequest,
} from "../../../../db/schemas/SpotCreationSchema";
import { PlatformService } from "../../platform.service";
import { version } from "../../../../../package.json";

export interface ModerationSpotEditQueueItem {
  edit: SpotEditSchema & { id: string };
  spotId: string;
}

export interface CreatedSpotEdit {
  spotId: SpotId;
  editId: string;
}

const ORGANIZATION_REVIEW_PROCESSING_STATUSES = new Set([
  "PENDING_MANAGEMENT_REVIEW",
  "PENDING_STEWARD_REVIEW",
]);

const COMMUNITY_VOTE_PROCESSING_STATUSES = new Set([
  "VOTING_OPEN",
  "BLOCKED_ICONIC_SPOT",
  "BLOCKED_VERIFIED_SPOT",
  // Backward-compatible display for votes created before `community_voting`.
  "VOTING_FORCED_TEST",
]);

export function spotEditAwaitsReviewOutcome(edit: SpotEditSchema): boolean {
  return (
    edit.review_status === "pending" ||
    ORGANIZATION_REVIEW_PROCESSING_STATUSES.has(edit.processing_status ?? "") ||
    spotEditAwaitsCommunityVote(edit)
  );
}

export function spotEditAwaitsCommunityVote(edit: SpotEditSchema): boolean {
  return (
    edit.approved !== true &&
    COMMUNITY_VOTE_PROCESSING_STATUSES.has(edit.processing_status ?? "")
  );
}

export function spotEditAwaitsOrganizationReview(
  edit: SpotEditSchema,
): boolean {
  return (
    edit.review_status === "pending" &&
    (edit.review_kind === "managed" || edit.review_kind === "stewarded")
  );
}

export function spotEditProcessingFailed(edit: SpotEditSchema): boolean {
  return edit.processing_status === "ERROR" ||
    edit.processing_status === "VOTING_ERROR";
}

function spotEditHasProcessingDisposition(edit: SpotEditSchema): boolean {
  return Boolean(
    edit.processed_at ||
      edit.decision_at ||
      edit.decision_source ||
      edit.processing_status ||
      edit.review_status,
  );
}

type ReviewVerifiedSpotEditRequest = {
  spotId: string;
  editId: string;
  decision: "approve" | "reject";
  reviewNote?: string;
};

type ReviewVerifiedSpotEditResponse = { ok: true };

@Injectable({
  providedIn: "root",
})
export class SpotEditsService extends ConsentAwareService {
  private _firestoreAdapter = inject(FirestoreAdapterService);
  private _usersService = inject(UsersService);
  private _authenticationService = inject(AuthenticationService, { optional: true });
  private _functionsAdapter = inject(FunctionsAdapterService);
  private _platform = inject(PlatformService);

  constructor() {
    super();
  }

  getSpotEditById(spotId: string, editId: string): Promise<SpotEditSchema> {
    return this._firestoreAdapter
      .getDocument<SpotEditSchema & { id: string }>(
        `spots/${spotId}/edits/${editId}`
      )
      .then((data) => {
        if (!data) {
          return Promise.reject("No edit found for this edit id.");
        }
        return data as SpotEditSchema;
      });
  }

  getSpotEditsBySpotId(spotId: string): Promise<SpotEditSchema[]> {
    console.log("getting all edits for a spot");
    return this._firestoreAdapter
      .getCollection<SpotEditSchema & { id: string }>(`spots/${spotId}/edits`)
      .then((docs) => {
        if (docs.length === 0) {
          return [];
        }
        return docs as SpotEditSchema[];
      });
  }

  // Now uses adapter for full native support
  getSpotEditsByUserId(userId: string): Promise<SpotEditSchema[]> {
    console.log("getting all edits for a user");
    const filters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      { fieldPath: "user.uid", opStr: "==", value: userId },
    ];

    return this._firestoreAdapter
      .getCollectionGroup<SpotEditSchema & { id: string }>("edits", filters)
      .then((docs) => {
        if (docs.length === 0) {
          return [];
        }
        return docs as SpotEditSchema[];
      });
  }

  getSpotEditById$(spotId: string, editId: string): Observable<SpotEditSchema> {
    console.debug("Getting edit with id: ", editId);
    return this._firestoreAdapter
      .documentSnapshots<SpotEditSchema & { id: string }>(
        `spots/${spotId}/edits/${editId}`
      )
      .pipe(
        map((d) => {
          if (!d) throw new Error("No edit found for this edit id.");
          return d as SpotEditSchema;
        })
      );
  }

  waitForReviewOutcomeDisposition(
    spotId: string,
    editId: string,
  ): Promise<boolean> {
    return this.waitForProcessingDisposition(spotId, editId).then(
      (edit) => edit ? spotEditAwaitsReviewOutcome(edit) : false,
    );
  }

  waitForProcessingDisposition(
    spotId: string,
    editId: string,
  ): Promise<SpotEditSchema | null> {
    return firstValueFrom(
      this.getSpotEditById$(spotId, editId).pipe(
        filter(spotEditHasProcessingDisposition),
        take(1),
        timeout({ first: 10_000 }),
        catchError(() => of(null)),
      ),
    );
  }

  getSpotEditsBySpotId$(
    spotId: string
  ): Observable<Array<{ id: string; schema: SpotEditSchema }>> {
    console.debug("Getting all edits for spot: ", spotId);

    return this._firestoreAdapter
      .collectionSnapshots<SpotEditSchema & { id: string }>(
        `spots/${spotId}/edits`
      )
      .pipe(
        map((arr) =>
          arr.map((d) => ({
            id: d.id,
            schema: d as SpotEditSchema,
          }))
        )
      );
  }

  // Now uses adapter for full native support
  getSpotEditsByUserId$(userId: string): Observable<SpotEditSchema[]> {
    console.debug("Getting all edits for user: ", userId);
    const filters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      { fieldPath: "user.uid", opStr: "==", value: userId },
    ];

    return this._firestoreAdapter
      .collectionGroupSnapshots<SpotEditSchema & { id: string }>(
        "edits",
        filters
      )
      .pipe(map((arr) => arr as SpotEditSchema[]));
  }

  /**
   * Get a page of recent spot edits.
   * @param limitCount Number of items to fetch
   * @param startAfterDoc Optional cursor for pagination
   */
  async getSpotEditsPage(
    limitCount: number = 10,
    startAfterDoc?: any
  ): Promise<{
    edits: Array<{ edit: SpotEditSchema; spotId: string }>;
    lastDoc: any;
  }> {
    const constraints: QueryConstraintOptions[] = [
      { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
      { type: "limit", limit: limitCount },
    ];

    const publicFilters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      { fieldPath: "visibility", opStr: "==", value: "public" },
    ];
    const result = await this._firestoreAdapter.getCollectionGroupWithMetadata<
      SpotEditSchema & { id: string }
    >("edits", publicFilters, constraints, startAfterDoc);

    const edits = result.data.map((item) => {
      const spotId = this._extractSpotIdFromPath(item.path);
      return {
        edit: item,
        spotId: spotId,
      };
    });

    return {
      edits,
      lastDoc: result.lastDoc,
    };
  }

  /**
   * Get a page of recent spot edits submitted by a specific user.
   * Check-ins are intentionally stored elsewhere and are not part of this feed.
   * Use only from appropriately gated moderation/admin surfaces.
   */
  async getSpotEditsPageByUserId(
    userId: string,
    limitCount: number = 10,
    startAfterDoc?: unknown
  ): Promise<{
    edits: Array<{ edit: SpotEditSchema; spotId: string }>;
    lastDoc: unknown;
  }> {
    const filters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      { fieldPath: "user.uid", opStr: "==", value: userId },
    ];
    const constraints: QueryConstraintOptions[] = [
      { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
      { type: "limit", limit: limitCount },
    ];

    const result = await this._firestoreAdapter.getCollectionGroupWithMetadata<
      SpotEditSchema & { id: string }
    >("edits", filters, constraints, startAfterDoc);

    const edits = result.data.map((item) => ({
      edit: item,
      spotId: this._extractSpotIdFromPath(item.path),
    }));

    return {
      edits,
      lastDoc: result.lastDoc,
    };
  }

  /**
   * Listen for new spot edits since a given timestamp.
   * @param timestampRawMs Numeric timestamp to filter by
   */
  getNewSpotEditsSince(
    timestampRawMs: number
  ): Observable<Array<{ edit: SpotEditSchema; spotId: string }>> {
    const constraints: QueryConstraintOptions[] = [
      { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
    ];

    const filters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      { fieldPath: "visibility", opStr: "==", value: "public" },
      { fieldPath: "timestamp_raw_ms", opStr: ">", value: timestampRawMs },
    ];

    return this._firestoreAdapter
      .collectionGroupSnapshotsWithMetadata<SpotEditSchema & { id: string }>(
        "edits",
        filters,
        constraints
      )
      .pipe(
        map((arr) => {
          return arr.map((item) => {
            const spotId = this._extractSpotIdFromPath(item.path);
            return {
              edit: item,
              spotId: spotId,
            };
          });
        })
      );
  }

  /**
   * Helper to extract spot ID from edit path.
   * Path format: spots/{spotId}/edits/{editId}
   */
  private _extractSpotIdFromPath(path: string): string {
    const parts = path.split("/");
    if (parts.length >= 4 && parts[parts.length - 2] === "edits") {
      return parts[parts.length - 3];
    }
    return "";
  }

  /**
   * @deprecated Use getSpotEditsPage or getNewSpotEditsSince instead.
   */
  getMostRecentSpotEdits(
    limitCount: number = 5
  ): Observable<Array<{ edit: SpotEditSchema; spotId: string }>> {
    console.debug(`Getting ${limitCount} most recent spot edits`);

    const constraints: QueryConstraintOptions[] = [
      { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
      { type: "limit", limit: limitCount },
    ];

    return this._firestoreAdapter
      .collectionGroupSnapshotsWithMetadata<SpotEditSchema & { id: string }>(
        "edits",
        [
          { fieldPath: "target_type", opStr: "==", value: "spot" },
          { fieldPath: "visibility", opStr: "==", value: "public" },
        ],
        constraints
      )
      .pipe(
        map((arr) => {
          return arr.map((item) => {
            // Path format: spots/{spotId}/edits/{editId}
            const pathParts = item.path.split("/");
            let spotId = "";
            // Verify path structure
            if (
              pathParts.length >= 4 &&
              pathParts[pathParts.length - 2] === "edits"
            ) {
              spotId = pathParts[pathParts.length - 3];
            }

            return {
              edit: item as SpotEditSchema,
              spotId: spotId,
            };
          });
        })
      );
  }

  async addSpotEdit(spotId: string, edit: SpotEditSchema): Promise<string> {
    const spot = await this._firestoreAdapter.getDocument<SpotSchema>(
      `spots/${spotId}`
    );
    const requiresOrganizationReview =
      edit.type === "UPDATE" &&
      (spot?.management?.status === "managed" ||
        (spot?.stewardship?.organization_ids?.length ?? 0) > 0);
    const visibility = requiresOrganizationReview ? "private" : "public";
    const user = await this._resolveEditUserReference(edit.user);
    const cleanEdit = cleanDataForFirestore({
      visibility,
      ...edit,
      user,
      target_type: "spot",
      target_id: spotId,
      schema_version: EDIT_SCHEMA_VERSION,
    }) as SpotEditSchema;

    // Check if the edit data is empty - if so, don't create an edit
    if (!cleanEdit.data || Object.keys(cleanEdit.data).length === 0) {
      console.warn("Skipping empty edit for spot", spotId);
      if (cleanEdit.type === "UPDATE") {
        return "";
      }
      return Promise.reject(
        new Error("Cannot create an edit with no data changes")
      );
    }

    this.trackEventWithConsent("Add Spot Edit", {
      props: { spotId: spotId },
    });

    return this._firestoreAdapter.addDocument(
      `spots/${spotId}/edits`,
      cleanEdit
    );
  }

  private async _resolveEditUserReference(
    user: UserReferenceSchema | undefined
  ): Promise<UserReferenceSchema | undefined> {
    if (!user?.uid) {
      return user;
    }

    if (this._hasPublicDisplayName(user.display_name)) {
      return user;
    }

    try {
      const profileUser = await this._usersService.getUserRefernceById(user.uid);
      if (profileUser) {
        return this._mergeUserReference(user, profileUser);
      }
    } catch (error) {
      console.warn("Could not load profile for spot edit user reference", error);
    }

    return this._withoutEmailLikeDisplayName(user);
  }

  private _mergeUserReference(
    editUser: UserReferenceSchema,
    profileUser: UserReferenceSchema
  ): UserReferenceSchema {
    const displayName = this._hasPublicDisplayName(profileUser.display_name)
      ? profileUser.display_name
      : undefined;

    return this._withoutEmailLikeDisplayName({
      ...editUser,
      ...(displayName ? { display_name: displayName } : {}),
      profile_picture: profileUser.profile_picture ?? editUser.profile_picture,
    });
  }

  private _withoutEmailLikeDisplayName(
    user: UserReferenceSchema
  ): UserReferenceSchema {
    if (!user.display_name || !this._looksLikeEmail(user.display_name)) {
      return user;
    }

    const { display_name: _displayName, ...safeUser } = user;
    return safeUser;
  }

  private _hasPublicDisplayName(displayName: string | undefined): boolean {
    return !!displayName?.trim() && !this._looksLikeEmail(displayName);
  }

  private _looksLikeEmail(value: string): boolean {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(value.trim());
  }

  updateSpotEdit(
    spotId: string,
    editId: string,
    editData: Partial<SpotEditSchema>
  ): Promise<void> {
    const cleanEditData = removeUndefinedProperties(editData);

    console.log("updating edit", editId);

    return this._firestoreAdapter.updateDocument(
      `spots/${spotId}/edits/${editId}`,
      cleanEditData
    );
  }

  approveSpotEdit(spotId: string, editId: string): Promise<void> {
    console.log("approving edit", editId);

    return this._firestoreAdapter.updateDocument(
      `spots/${spotId}/edits/${editId}`,
      { approved: true }
    );
  }

  rejectSpotEdit(spotId: string, editId: string): Promise<void> {
    console.log("rejecting edit", editId);

    return this._firestoreAdapter.updateDocument(
      `spots/${spotId}/edits/${editId}`,
      { approved: false }
    );
  }

  async getPendingOrganizationReviewEdits(
    organizationId: string
  ): Promise<Array<{ edit: SpotEditSchema & { id: string }; spotId: string }>> {
    const filters: QueryFilter[] = [
      { fieldPath: "target_type", opStr: "==", value: "spot" },
      {
        fieldPath: "review_organization_ids",
        opStr: "array-contains",
        value: organizationId,
      },
      { fieldPath: "review_status", opStr: "==", value: "pending" },
    ];
    const constraints: QueryConstraintOptions[] = [
      { type: "orderBy", fieldPath: "timestamp_raw_ms", direction: "desc" },
    ];
    const result = await this._firestoreAdapter.getCollectionGroupWithMetadata<
      SpotEditSchema & { id: string }
    >("edits", filters, constraints);
    return result.data.map((edit) => ({
      edit,
      spotId: this._extractSpotIdFromPath(edit.path),
    }));
  }

  async getPendingModerationSpotEditQueues(
    limitCount: number = 100
  ): Promise<{
    voting: ModerationSpotEditQueueItem[];
    organizationReview: ModerationSpotEditQueueItem[];
  }> {
    const constraints: QueryConstraintOptions[] = [
      { type: "limit", limit: limitCount },
    ];
    const result = await this._firestoreAdapter.getCollectionGroupWithMetadata<
      SpotEditSchema & { id: string }
    >(
      "edits",
      [
        { fieldPath: "target_type", opStr: "==", value: "spot" },
        { fieldPath: "approved", opStr: "==", value: false },
      ],
      constraints
    );

    const pendingItems = result.data
      .map((edit) => ({
        edit,
        spotId: this._extractSpotIdFromPath(edit.path),
      }))
      .filter((item) => item.edit.type === "UPDATE")
      .sort(
        (left, right) =>
          this._spotEditTimestampMillis(right.edit) -
          this._spotEditTimestampMillis(left.edit)
      );

    return {
      voting: pendingItems.filter((item) => this._isPendingVoteEdit(item.edit)),
      organizationReview: pendingItems.filter((item) =>
        this._isPendingOrganizationReviewEdit(item.edit)
      ),
    };
  }

  private _isPendingVoteEdit(edit: SpotEditSchema): boolean {
    return (
      edit.review_status !== "pending" &&
      edit.visibility !== "private" &&
      edit.approved === false
    );
  }

  private _isPendingOrganizationReviewEdit(edit: SpotEditSchema): boolean {
    return (
      edit.approved === false &&
      edit.review_status === "pending" &&
      (edit.review_organization_ids?.length ?? 0) +
        (edit.review_organization_id ? 1 : 0) >
        0
    );
  }

  private _spotEditTimestampMillis(edit: SpotEditSchema): number {
    if (typeof edit.timestamp_raw_ms === "number") {
      return edit.timestamp_raw_ms;
    }
    if (edit.timestamp && typeof edit.timestamp.toMillis === "function") {
      return edit.timestamp.toMillis();
    }
    const timestamp = edit.timestamp as
      | { seconds?: unknown; nanoseconds?: unknown }
      | undefined;
    return typeof timestamp?.seconds === "number"
      ? timestamp.seconds * 1000
      : 0;
  }

  async reviewVerifiedSpotEdit(
    spotId: string,
    editId: string,
    decision: "approve" | "reject",
    reviewNote?: string
  ): Promise<void> {
    await this._functionsAdapter.call<
      ReviewVerifiedSpotEditRequest,
      ReviewVerifiedSpotEditResponse
    >("reviewVerifiedSpotEdit", { spotId, editId, decision, reviewNote });
  }

  setSpotEditVote(
    spotId: string,
    editId: string,
    voteValue: SpotEditVoteValue,
    userReference: UserReferenceSchema
  ): Promise<void> {
    const voteLabel: SpotEditVoteLabel = voteValue === 1 ? "yes" : "no";
    const voteData: SpotEditVoteSchema = {
      value: voteValue,
      vote: voteLabel,
      user: userReference,
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
    };

    return this._firestoreAdapter.setDocument(
      `spots/${spotId}/edits/${editId}/votes/${userReference.uid}`,
      voteData
    );
  }

  getSpotEditVoteByUserId$(
    spotId: string,
    editId: string,
    userId: string
  ): Observable<SpotEditVoteSchema | null> {
    return this._firestoreAdapter.documentSnapshots<
      SpotEditVoteSchema & { id: string }
    >(`spots/${spotId}/edits/${editId}/votes/${userId}`) as Observable<
      SpotEditVoteSchema | null
    >;
  }

  /**
   * Remove forbidden fields from spot data that should not be in edits.
   * These are metadata, computed, and system fields that should only be set by cloud functions.
   */
  private _removeForbiddenFieldsFromSpotData(
    spotData: Partial<SpotSchema>,
    options?: { allowAdminProtectedFields?: boolean }
  ): Partial<SpotSchema> {
    const allowedProtectedFields = new Set<string>(
      options?.allowAdminProtectedFields ? ["is_iconic"] : []
    );
    // Only these fields are allowed in spot edits according to SpotEditDataSchema
    const fieldsToRemove: string[] = [
      // Metadata fields (should not be in edits)
      "rating",
      "num_reviews",
      "rating_histogram",
      "highlighted_reviews",
      // Computed fields (calculated server-side)
      "recent_activity_min_30d",
      "tile_coordinates",
      "is_iconic",
      "stewardship",
      "management",
      "verification",
      "address",
      "landing",
      "top_challenges",
      "num_challenges",
      // System fields
      "isMiniSpot",
      "time_created",
      "time_updated",
      "isReported",
      "is_reported",
      "reportReason",
      "report_reason",
      "report_count",
      "latest_report_at",
      "public_import_provenance",
      "source_posts",
    ].filter((field) => !allowedProtectedFields.has(field));
    return cleanDataForFirestore(
      spotData,
      fieldsToRemove
    ) as Partial<SpotSchema>;
  }

  /**
   * Update spot external references (e.g., Google Maps Place ID) via a spot edit.
   *
   * @param spotId - The ID of the spot
   * @param externalReferences - The external references to update
   * @param userReference - The user making the edit
   * @returns Promise<string> - The ID of the created edit
   */
  updateSpotExternalReferenceEdit(
    spotId: SpotId,
    externalReferences: Partial<SpotSchema["external_references"]>,
    userReference: UserReferenceSchema
  ): Promise<string> {
    const editData = {
      type: "UPDATE" as const,
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
      likes: 0,
      approved: false,
      user: userReference,
      data: { external_references: externalReferences },
    };
    return this.addSpotEdit(spotId, editData);
  }

  /**
   * Append a media item to a spot via a spot edit.
   *
   * @param spotId - The ID of the spot
   * @param mediaItem - The media item to append
   * @param userReference - The user making the edit
   * @returns Promise<string> - The ID of the created edit
   */
  appendSpotMediaEdit(
    spotId: SpotId,
    mediaItem: MediaSchema,
    userReference: UserReferenceSchema
  ): Promise<string> {
    const editData = {
      type: "UPDATE" as const,
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
      likes: 0,
      approved: false,
      user: userReference,
      data: { media: [mediaItem] }, // Note: Cloud function will need to handle appending
    };
    return this.addSpotEdit(spotId, editData);
  }

  /**
   * Claims a stable submission id and creates the Spot and CREATE edit atomically.
   * A retry never falls back to direct Firestore creation.
   */
  async createSpotWithEdit(
    spotData: Partial<SpotSchema>,
    submissionId: string,
  ): Promise<CreatedSpotEdit> {
    // Clean and filter the data before creating the edit
    spotData = this._removeForbiddenFieldsFromSpotData(spotData);
    spotData = cleanDataForFirestore(spotData) as Partial<SpotSchema>;

    if (spotData.location) {
      spotData.location = this._convertGeoPointToPlainObject(
        spotData.location,
      ) as SpotSchema["location"];
    }
    if (!spotData.location_raw && spotData.location) {
      const location = this._convertGeoPointToPlainObject(spotData.location);
      spotData.location_raw = {
        lat: location.latitude,
        lng: location.longitude,
      };
    }

    const result = await this._functionsAdapter.call<
      CreateSpotSubmissionRequest,
      CreateSpotSubmissionResponse
    >("createSpotSubmission", {
      submissionId,
      data: spotData,
      client: {
        platform: this._platform.getPlatform(),
        appVersion: version,
      },
    });
    return {
      spotId: result.spotId as SpotId,
      editId: result.editId,
    };
  }

  async recordCreateGuardBlock(submissionId: string): Promise<void> {
    await this._functionsAdapter.call<
      RecordSpotCreateGuardBlockRequest,
      { ok: true }
    >("recordSpotCreateGuardBlock", { submissionId });
  }

  /**
   * Create a new spot edit for a new spot (CREATE type).
   * The spot edit will be processed by the cloud function and create the actual spot.
   *
   * @param spotId - The ID for the new spot (can be generated)
   * @param spotData - The data for the new spot
   * @param userReference - The user creating the spot
   * @returns Promise<string> - The ID of the created edit
   */
  createSpotEdit(
    spotId: SpotId,
    spotData: Partial<SpotSchema>,
    userReference: UserReferenceSchema
  ): Promise<string> {
    // Convert GeoPoint to plain object for native compatibility
    if (spotData.location) {
      spotData.location = this._convertGeoPointToPlainObject(
        spotData.location
      ) as any;
    }

    const editData = {
      type: "CREATE" as const,
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
      user: userReference,
      data: spotData,
    };
    return this.addSpotEdit(spotId, editData);
  }

  /**
   * Create a spot edit for an existing spot (UPDATE type).
   * The spot edit will be processed by the cloud function and update the actual spot.
   *
   * @param spotId - The ID of the spot to update
   * @param spotUpdateData - The partial data to update
   * @param userReference - The user making the edit
   * @param prevData - Optional: the previous data before the change
   * @returns Promise<string> - The ID of the created edit
   */
  createSpotUpdateEdit(
    spotId: SpotId,
    spotUpdateData: Partial<SpotSchema>,
    userReference: UserReferenceSchema,
    prevData?: Partial<SpotSchema>
  ): Promise<string> {
    spotUpdateData = this._removeForbiddenFieldsFromSpotData(spotUpdateData, {
      allowAdminProtectedFields:
        this._authenticationService?.user.data?.isAdmin === true,
    });
    // Clean the data to remove undefined values and convert class instances
    spotUpdateData = cleanDataForFirestore(
      spotUpdateData
    ) as Partial<SpotSchema>;
    if (prevData) {
      prevData = cleanDataForFirestore(prevData) as Partial<SpotSchema>;
    }

    // Convert GeoPoint to plain object for native compatibility
    if (spotUpdateData.location) {
      spotUpdateData.location = this._convertGeoPointToPlainObject(
        spotUpdateData.location
      ) as any;
    }
    if (prevData && prevData.location) {
      prevData.location = this._convertGeoPointToPlainObject(
        prevData.location
      ) as any;
    }

    const editData = {
      type: "UPDATE" as const,
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
      user: userReference,
      data: spotUpdateData,
      prevData: prevData,
      modification_type: "OVERWRITE" as const,
    };
    return this.addSpotEdit(spotId, editData);
  }

  /**
   * Helper to convert a GeoPoint (or similar object) to a plain JSON object { latitude, longitude }.
   * This ensures safe serialization on native devices where GeoPoint might fail.
   */
  private _convertGeoPointToPlainObject(location: any): {
    latitude: number;
    longitude: number;
  } {
    // If it's already a plain object with the right keys, return it
    if (
      typeof location.latitude === "number" &&
      typeof location.longitude === "number" &&
      !location.toJSON // GeoPoint usually has methods
    ) {
      return { latitude: location.latitude, longitude: location.longitude };
    }

    // Attempt to extract latitude/longitude
    let lat: number | undefined;
    let lng: number | undefined;

    if (typeof location.latitude === "number") lat = location.latitude;
    else if (typeof location._lat === "number") lat = location._lat;
    else if (typeof location.lat === "number") lat = location.lat;
    else if (typeof location.lat === "function") lat = location.lat();

    if (typeof location.longitude === "number") lng = location.longitude;
    else if (typeof location._long === "number") lng = location._long;
    else if (typeof location.lng === "number") lng = location.lng;
    else if (typeof location.lng === "function") lng = location.lng();

    if (lat !== undefined && lng !== undefined) {
      return { latitude: lat, longitude: lng };
    }

    // Fallback: return as is (might be null or unknown format)
    return location;
  }
}
