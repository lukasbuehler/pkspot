import * as admin from "firebase-admin";
import {
  onDocumentCreated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { FieldValue, GeoPoint } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import {recordAppliedSpotCreation} from "./spotCreationFunctions";
import { CallableRequest, HttpsError, onCall } from "firebase-functions/v2/https";
import { computeTileCoordinates } from "../../src/scripts/TileCoordinateHelpers";
import { DEFAULT_STORAGE_BUCKET } from "./storageBucket";
import {
  getStewardshipState,
  makeManagedSpotIndexData,
  makeSpotManagementData,
  makeSpotStewardshipData,
  makeUsedSpotIndexData,
  makeVerifiedSpotIndexData,
} from "./organizationVerificationHelpers";
import {
  isAdminUser,
  isOrganizationReviewer,
  reviewOrganizationIds as getReviewOrganizationIds,
} from "./organizationReviewers";
import {editsAppliedSince, outdatedSpotEditFields} from "./spotEditConflicts";

interface SpotEditSchema {
  target_type?: "spot";
  target_id?: string;
  schema_version?: number;
  type: "CREATE" | "UPDATE";
  timestamp: any;
  likes: number;
  approved: boolean;
  visibility?: "public" | "private";
  review_status?: "pending" | "approved" | "rejected";
  review_organization_id?: string;
  review_organization_ids?: string[];
  review_kind?: "stewarded" | "managed";
  reviewed_by?: {
    uid: string;
    [key: string]: any;
  };
  reviewed_by_organization_id?: string;
  reviewed_at?: FirebaseFirestore.Timestamp;
  review_note?: string;
  user: {
    uid: string;
    [key: string]: any;
  };
  data: any;
  prevData?: any;
  modification_type?: "APPEND" | "OVERWRITE";
  timestamp_raw_ms?: number;
  processing_status?: string;
  /** Written together with the Spot's data, before the edit is `approved`. */
  applied_at?: FirebaseFirestore.Timestamp;
  vote_summary?: SpotEditVoteSummary;
  creation_submission_id?: string;
  creation_channel?: "callable" | "legacy";
  creation_platform?: "web" | "ios" | "android";
  creation_app_version?: string;
}

interface SpotEditVoteSchema {
  value: 1 | -1;
  vote: "yes" | "no";
  user: {
    uid: string;
    [key: string]: any;
  };
  timestamp?: FirebaseFirestore.Timestamp;
  timestamp_raw_ms?: number;
}

interface SpotEditVoteSummary {
  yes_count: number;
  no_count: number;
  total_count: number;
  ratio_yes_to_no: number | null;
  submitter_vote: "yes" | "no" | null;
  eligible_for_auto_approval: boolean;
}

interface AppliedEditSummary {
  mediaAddedCount?: number;
  inferredPrevData?: Record<string, unknown>;
}

interface SpotMediaReference {
  src: string;
  isInStorage?: boolean;
}

/** Set by imports, admins and moderation, never by a Spot edit. */
const SERVER_OWNED_MEDIA_FIELDS = [
  "attribution",
  "source_page_url",
  "attribution_text",
] as const;

/**
 * Credits on stored media come from imports and admin tooling. A Spot edit may
 * reorder or remove an item, but it keeps that item's stored credit. Older
 * clients sent media without these fields, which erased the credits. The same
 * goes for a report: an edit written before it must not show the photo again.
 */
export function keepServerOwnedMediaFields(
  next: SpotMediaReference[],
  current: SpotMediaReference[],
): SpotMediaReference[] {
  const stored = new Map(current.map((item) => [item.src, item]));
  return next.map((item) => {
    const previous = stored.get(item.src) as Record<string, unknown> | undefined;
    if (!previous) return item;
    const merged: Record<string, unknown> = { ...item };
    for (const field of SERVER_OWNED_MEDIA_FIELDS) {
      if (previous[field] === undefined) delete merged[field];
      else merged[field] = previous[field];
    }
    if (merged["isReported"] !== undefined || previous["isReported"] !== undefined) {
      merged["isReported"] = previous["isReported"] === true;
    }
    return merged as unknown as SpotMediaReference;
  });
}

interface Coordinate {
  latitude: number;
  longitude: number;
}

const VOTE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MIN_TOTAL_VOTES = 2;
const MIN_YES_NO_RATIO = 3;
const PENDING_VOTE_EDITS_LIMIT = 300;
const PENDING_VOTE_EDITS_FALLBACK_SCAN_LIMIT = 900;
const CALLABLE_CORS_OPTIONS = { cors: true, invoker: "public" as const };

type CommunityVoteProcessingStatus =
  | "VOTING_OPEN"
  | "BLOCKED_ICONIC_SPOT"
  | "BLOCKED_VERIFIED_SPOT"
  | "VOTING_FORCED_TEST";

const LEGACY_COMMUNITY_VOTE_PROCESSING_STATUSES = new Set<CommunityVoteProcessingStatus>([
  "BLOCKED_ICONIC_SPOT",
  "BLOCKED_VERIFIED_SPOT",
  "VOTING_FORCED_TEST",
]);

// Rollout control for iconic community Spots. Explicit `community_voting`
// policies are already live and do not depend on this broader rollout flag.
const VOTING_ON_LOCKED_SPOTS_ENABLED = false;

const PROTECTED_SPOT_EDIT_FIELDS = new Set([
  "address",
  "duplicate_check",
  "highlighted_reviews",
  "isMiniSpot",
  "isReported",
  "is_reported",
  "is_iconic",
  "landing",
  "name_search",
  "num_challenges",
  "num_reviews",
  "rating",
  "rating_histogram",
  "report_count",
  "reportReason",
  "report_reason",
  "public_import_provenance",
  "source_posts",
  "latest_report_at",
  "thumbnail_medium_url",
  "thumbnail_small_url",
  "tile_coordinates",
  "time_created",
  "time_updated",
  "top_challenges",
  "edit_policy",
]);
const ADMIN_PROTECTED_SPOT_EDIT_FIELDS = new Set(["is_iconic"]);

/**
 * Triggered when a new spot edit is created.
 * For now, applies the edit to the spot immediately.
 * In the future, this might be based on votes associated with the spot edit.
 */
export const applySpotEditOnCreate = onDocumentCreated(
  "spots/{spotId}/edits/{editId}",
  async (event) => {
    const spotId = event.params.spotId;
    const editId = event.params.editId;

    try {
      const editSnapshot = event.data;

      if (!editSnapshot) {
        console.error("Edit snapshot is missing for edit", editId);
        return;
      }

      const editData = editSnapshot.data() as SpotEditSchema;

      // Only the server may say that an edit is on the Spot. Forged, it would
      // stop approvals of other edits.
      if (editData.applied_at !== undefined) {
        await editSnapshot.ref.update({ applied_at: FieldValue.delete() });
      }

      if (editData.target_type !== "spot" || editData.target_id !== spotId) {
        await editSnapshot.ref.set(
          {
            target_type: "spot",
            target_id: spotId,
            ...(typeof editData.schema_version === "number"
              ? {}
              : { schema_version: 1 }),
          },
          { merge: true },
        );
      } else if (typeof editData.schema_version !== "number") {
        await editSnapshot.ref.set({ schema_version: 1 }, { merge: true });
      }

      console.log(
        `Processing spot edit ${editId} for spot ${spotId}`,
        `Edit type: ${editData.type}`
      );

      const db = admin.firestore();
      const spotRef = db.collection("spots").doc(spotId);
      const spotSnapshot = await spotRef.get();
      const spotData = spotSnapshot.exists ? (spotSnapshot.data() as any) : null;

      // Managed spots are authoritative org-controlled spots. Stewarded spots
      // are public spots verified by one or more orgs. Trusted organization
      // editors may apply their own edits immediately; other editors are routed
      // to the configured community-vote or organization-review flow.
      if (editData.type === "UPDATE" && spotData) {
        const submitterUid = editData.user?.uid;
        const submitterIsAdmin =
          typeof submitterUid === "string" && (await isAdminUser(submitterUid));
        const managementOrganizationId = spotData.management?.organization_id;
        const stewardOrganizationIds = Array.isArray(
          spotData.stewardship?.organization_ids
        )
          ? spotData.stewardship.organization_ids.filter(
              (id: unknown): id is string => typeof id === "string"
            )
          : [];
        const reviewOrganizationIds = managementOrganizationId
          ? [managementOrganizationId]
          : stewardOrganizationIds.length > 0
          ? stewardOrganizationIds
          : [];
        const reviewOrganizationId = reviewOrganizationIds[0];
        const submitterReviewOrganizationId =
          typeof submitterUid === "string" && !submitterIsAdmin
            ? await firstReviewableOrganizationId(
              submitterUid,
              reviewOrganizationIds,
            )
            : null;
        const submitterCanApplyImmediately =
          submitterIsAdmin || submitterReviewOrganizationId !== null;
        const communityVoteStatus = getCommunityVoteProcessingStatus(spotData);

        if (!submitterCanApplyImmediately && communityVoteStatus) {
          await openCommunityVote(
            editSnapshot.ref,
            communityVoteStatus,
          );
          return;
        }

        if (reviewOrganizationId && !submitterCanApplyImmediately) {
          const isManagedSpot = typeof managementOrganizationId === "string";
          await editSnapshot.ref.update({
            approved: false,
            visibility: "private",
            review_status: "pending",
            review_organization_id: reviewOrganizationId,
            review_organization_ids: reviewOrganizationIds,
            review_kind: isManagedSpot ? "managed" : "stewarded",
            processing_status: isManagedSpot
              ? "PENDING_MANAGEMENT_REVIEW"
              : "PENDING_STEWARD_REVIEW",
            blocked_reason: isManagedSpot
              ? "Spot is managed and requires manager review."
              : "Spot is verified by an organization and requires steward review.",
            processed_at: FieldValue.serverTimestamp(),
          });
          return;
        }
      }

      let appliedSummary: AppliedEditSummary = {};

      // For CREATE edits, update the existing (initially empty) spot document with the data
      if (editData.type === "CREATE") {
        const { source: _ignoredSource, ...rawCreatePayload } =
          editData.data || {};
        const createPayload = removeProtectedSpotEditFields(rawCreatePayload);
        const createData: any = {
          ...createPayload,
          // Set source to pkspot for user-created spots
          source: "pkspot",
          // Initialize is_iconic to false (will be computed by scheduled function)
          is_iconic: false,
          time_updated: FieldValue.serverTimestamp(),
        };

        applyLocationFields(createData, spotId);
        applyBoundsFields(createData, spotId);

        await spotRef.set(createData, { merge: true });
        console.log(
          `Updated spot ${spotId} with data from CREATE edit ${editId}`
        );
      }
      // For UPDATE edits, merge the changes into the existing spot
      else if (editData.type === "UPDATE") {
        appliedSummary = await applyUpdateEditToSpot(spotRef, editSnapshot.ref, editData, spotId);
        console.log(`Updated spot ${spotId} from edit ${editId}`);
      }

      await markEditApprovedAndUpdateContributions(
        editSnapshot.ref,
        editData,
        db,
        "APPROVED_IMMEDIATE",
        appliedSummary
      );
      await recordAppliedSpotCreation(editData).catch((diagnosticError) => {
        console.error("Failed to record Spot creation diagnostics:", diagnosticError);
      });
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.error(
        `Error processing spot edit ${editId} for spot ${spotId}:`,
        error
      );
      await event.data?.ref.update({
        approved: false,
        processing_status: "ERROR",
        blocked_reason: errorMessage,
        processed_at: FieldValue.serverTimestamp(),
      });
    }
  }
);

function getEditTimestampMs(editData: SpotEditSchema): number {
  if (typeof editData.timestamp_raw_ms === "number") {
    return editData.timestamp_raw_ms;
  }
  const ts = editData.timestamp as FirebaseFirestore.Timestamp | undefined;
  if (ts && typeof ts.toMillis === "function") {
    return ts.toMillis();
  }
  return Date.now();
}

function createEmptyVoteSummary(): SpotEditVoteSummary {
  return {
    yes_count: 0,
    no_count: 0,
    total_count: 0,
    ratio_yes_to_no: null,
    submitter_vote: null,
    eligible_for_auto_approval: false,
  };
}

function getCommunityVoteProcessingStatus(
  spotData: Record<string, unknown>,
): "VOTING_OPEN" | "BLOCKED_ICONIC_SPOT" | null {
  const editPolicy = spotData["edit_policy"];
  if (
    editPolicy &&
    typeof editPolicy === "object" &&
    (editPolicy as Record<string, unknown>)["community_voting"] === true
  ) {
    return "VOTING_OPEN";
  }

  return VOTING_ON_LOCKED_SPOTS_ENABLED && spotData["is_iconic"] === true
    ? "BLOCKED_ICONIC_SPOT"
    : null;
}

function isCommunityVoteProcessingStatus(
  status: unknown,
): status is CommunityVoteProcessingStatus {
  return status === "VOTING_OPEN" ||
    LEGACY_COMMUNITY_VOTE_PROCESSING_STATUSES.has(
      status as CommunityVoteProcessingStatus,
    );
}

async function openCommunityVote(
  editRef: FirebaseFirestore.DocumentReference,
  processingStatus: "VOTING_OPEN" | "BLOCKED_ICONIC_SPOT",
): Promise<void> {
  const blockedReason = processingStatus === "BLOCKED_ICONIC_SPOT"
    ? "Spot is iconic and locked for public edits."
    : "Community voting is enabled for this Spot.";

  await editRef.update({
    approved: false,
    visibility: "public",
    processing_status: processingStatus,
    blocked_reason: blockedReason,
    vote_summary: createEmptyVoteSummary(),
    processed_at: FieldValue.serverTimestamp(),
  });
}

function getErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return "";
  }

  const code = (error as { code?: string | number }).code;
  return typeof code === "number" ? String(code) : (code ?? "");
}

function isFailedPreconditionError(error: unknown): boolean {
  const code = getErrorCode(error);
  if (
    code === "9" ||
    code === "FAILED_PRECONDITION" ||
    code === "failed-precondition"
  ) {
    return true;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    const message = (error as { message: string }).message;
    return message.includes("FAILED_PRECONDITION");
  }

  return false;
}

function readCoordinate(value: unknown): Coordinate | null {
  if (!value || typeof value !== "object") {
    return null;
  }

  const candidate = value as Record<string, unknown>;
  const latitude =
    typeof candidate["latitude"] === "number"
      ? candidate["latitude"]
      : typeof candidate["_latitude"] === "number"
      ? candidate["_latitude"]
      : typeof candidate["lat"] === "number"
      ? candidate["lat"]
      : null;
  const longitude =
    typeof candidate["longitude"] === "number"
      ? candidate["longitude"]
      : typeof candidate["_longitude"] === "number"
      ? candidate["_longitude"]
      : typeof candidate["lng"] === "number"
      ? candidate["lng"]
      : null;

  if (typeof latitude !== "number" || typeof longitude !== "number") {
    return null;
  }

  return { latitude, longitude };
}

function applyLocationFields(data: Record<string, unknown>, spotId: string): void {
  const coordinate =
    readCoordinate(data["location"]) ?? readCoordinate(data["location_raw"]);

  if (!coordinate) {
    if (data["location"] || data["location_raw"]) {
      console.error("Invalid location format for spot", spotId);
      throw new Error("Invalid location format");
    }
    return;
  }

  data["location"] = new GeoPoint(coordinate.latitude, coordinate.longitude);
  data["tile_coordinates"] = computeTileCoordinates(
    coordinate.latitude,
    coordinate.longitude
  );
  data["location_raw"] = {
    lat: coordinate.latitude,
    lng: coordinate.longitude,
  };
}

function applyBoundsFields(data: Record<string, unknown>, spotId: string): void {
  const rawBounds = data["bounds"] ?? data["bounds_raw"];

  if (rawBounds === undefined) {
    return;
  }

  if (!Array.isArray(rawBounds)) {
    console.error("Invalid bounds format for spot", spotId);
    throw new Error("Invalid bounds format");
  }

  const coordinates = rawBounds.map((point) => readCoordinate(point));
  if (coordinates.some((point) => point === null)) {
    console.error("Invalid bounds coordinate format for spot", spotId);
    throw new Error("Invalid bounds coordinate format");
  }

  const normalizedCoordinates = coordinates as Coordinate[];
  data["bounds"] = normalizedCoordinates.map(
    (point) => new GeoPoint(point.latitude, point.longitude)
  );
  data["bounds_raw"] = normalizedCoordinates.map((point) => ({
    lat: point.latitude,
    lng: point.longitude,
  }));
}

function buildNestedMergeUpdate(
  fieldName: string,
  values: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [
      `${fieldName}.${key}`,
      value === null ? FieldValue.delete() : value,
    ])
  );
}

function isPlainMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function removeProtectedSpotEditFields(
  data: Record<string, unknown>,
  options?: { allowAdminProtectedFields?: boolean }
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([key]) => {
      if (key === "recent_activity_min_30d" || key.startsWith("recent_activity_min_30d.")) return false;
      if (!PROTECTED_SPOT_EDIT_FIELDS.has(key)) {
        return true;
      }

      return (
        options?.allowAdminProtectedFields === true &&
        ADMIN_PROTECTED_SPOT_EDIT_FIELDS.has(key)
      );
    })
  );
}

function extractFirestoreIndexUrl(error: unknown): string | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("message" in error) ||
    typeof (error as { message?: unknown }).message !== "string"
  ) {
    return null;
  }

  const message = (error as { message: string }).message;
  const urlMatch = message.match(/https:\/\/console\.firebase\.google\.com\/\S+/);
  if (!urlMatch || !urlMatch[0]) {
    return null;
  }

  return urlMatch[0].replace(/[),.;]+$/, "");
}

function summarizeVotes(
  votes: SpotEditVoteSchema[],
  submitterUid: string | undefined,
  isVoteWindowElapsed: boolean
): SpotEditVoteSummary {
  const yesCount = votes.filter((v) => v.value === 1).length;
  const noCount = votes.filter((v) => v.value === -1).length;
  const totalCount = yesCount + noCount;
  const ratioYesToNo = noCount === 0 ? null : yesCount / noCount;

  let submitterVote: "yes" | "no" | null = null;
  if (submitterUid) {
    const voteBySubmitter = votes.find((v) => v.user?.uid === submitterUid);
    if (voteBySubmitter?.value === 1) {
      submitterVote = "yes";
    } else if (voteBySubmitter?.value === -1) {
      submitterVote = "no";
    }
  }

  const meetsVoteCount = totalCount >= MIN_TOTAL_VOTES;
  const meetsRatio =
    (noCount === 0 && yesCount > 0) ||
    (ratioYesToNo !== null && ratioYesToNo >= MIN_YES_NO_RATIO);
  const submitterSupports = submitterVote === "yes";

  return {
    yes_count: yesCount,
    no_count: noCount,
    total_count: totalCount,
    ratio_yes_to_no:
      ratioYesToNo === null ? null : Number(ratioYesToNo.toFixed(2)),
    submitter_vote: submitterVote,
    eligible_for_auto_approval:
      isVoteWindowElapsed && meetsVoteCount && meetsRatio && submitterSupports,
  };
}

async function applyUpdateEditToSpot(
  spotRef: FirebaseFirestore.DocumentReference,
  editRef: FirebaseFirestore.DocumentReference,
  editData: SpotEditSchema,
  spotId: string,
  /** Runs in the same transaction, before any write; throws to stop the edit. */
  check?: (transaction: FirebaseFirestore.Transaction) => Promise<void>,
): Promise<AppliedEditSummary> {
  const submitterUid = editData.user?.uid;
  const submitterIsAdmin =
    typeof submitterUid === "string" && (await isAdminUser(submitterUid));
  // Extract fields that need special merge logic
  const { media, external_references, amenities, name, description, ...regularData } =
    editData.data;
  const { source: _ignoredSource, ...rawRegularDataWithoutSource } =
    regularData || {};
  const regularDataWithoutSource = removeProtectedSpotEditFields(
    rawRegularDataWithoutSource,
    { allowAdminProtectedFields: submitterIsAdmin }
  );

  // Media merges must read and write the same Spot atomically. Concurrent
  // scanner approvals previously read the same list and overwrote each other.
  const { summary, removedMedia } = await spotRef.firestore.runTransaction(
    async (transaction) => {
      await check?.(transaction);
      const summary: AppliedEditSummary = {};
      let removedMedia: SpotMediaReference[] = [];
      // `time_updated` is the public "last updated" date of the Spot's content.
      // The sitemap and the community pages read it, so only applied edits and
      // imports may set it: ratings, activity, geocoding and other background
      // writes must leave it alone. `updated_at` is the older name for the same
      // moment and stays filled.
      const appliedAt = FieldValue.serverTimestamp();
      const updateData: Record<string, unknown> = {
        ...regularDataWithoutSource,
        updated_at: appliedAt,
        time_updated: appliedAt,
      };

      applyLocationFields(updateData, spotId);
      applyBoundsFields(updateData, spotId);

      // For media, we handle two cases based on modification_type:
      // 1. OVERWRITE: Completely replace the media list (used by new clients supporting deletions)
      // 2. APPEND (default): Add new items only (used by legacy clients)
      if (media && Array.isArray(media)) {
        const spotSnapshot = await transaction.get(spotRef);
        const storedMedia: unknown = spotSnapshot.get("media");
        const currentMedia = Array.isArray(storedMedia)
          ? storedMedia as SpotMediaReference[] : [];
        const currentMediaSrcs = new Set(currentMedia.map((item) => item.src));

        if (editData.modification_type === "OVERWRITE") {
          summary.mediaAddedCount = media.filter(
            (item: SpotMediaReference) => !currentMediaSrcs.has(item.src)
          ).length;

          if (
            !Object.prototype.hasOwnProperty.call(editData.prevData ?? {}, "media")
          ) {
            summary.inferredPrevData = {
              ...(editData.prevData ?? {}),
              media: currentMedia,
            };
          }

          // Return cleanup work from the successful transaction attempt only.
          const nextSources = new Set(media.map((item: SpotMediaReference) => item.src));
          removedMedia = currentMedia.filter((item) => !nextSources.has(item.src) && item.isInStorage);

          updateData.media = keepServerOwnedMediaFields(media, currentMedia);
        } else {
          // Legacy/Default behavior: Append only
          if (spotSnapshot.exists) {
            // Append new media items to existing ones, avoiding duplicates
            const newMedia = media.filter(
              (newItem: SpotMediaReference) =>
                !currentMediaSrcs.has(newItem.src)
            );
            summary.mediaAddedCount = newMedia.length;
            updateData.media = [...currentMedia, ...newMedia];
          } else {
            // Spot doesn't exist yet, just set the media
            summary.mediaAddedCount = media.length;
            updateData.media = media;
          }
        }
      }

      // Handle external references: merge instead of replace
      if (external_references) {
        Object.assign(
          updateData,
          buildNestedMergeUpdate("external_references", external_references)
        );
      }

      // Handle amenities: merge instead of replace
      if (amenities) {
        Object.assign(updateData, buildNestedMergeUpdate("amenities", amenities));
      }

      // The editor sends only the languages that changed, so the others stay.
      for (const [field, texts] of Object.entries({ name, description })) {
        if (texts === undefined) continue;
        if (isPlainMap(texts)) {
          Object.assign(updateData, buildNestedMergeUpdate(field, texts));
        } else {
          updateData[field] = texts;
        }
      }
      transaction.update(spotRef, updateData);
      // Approvals of other edits look at this: see `editsAppliedSince`.
      transaction.update(editRef, { applied_at: appliedAt });
      return { summary, removedMedia };
    }
  );

  // Storage operations are not transactional and must never run in a retry.
  if (removedMedia.length > 0) {
    console.log(
      `Found ${removedMedia.length} removed media items. Attempting deletion.`
    );
    const bucket = getStorage().bucket(DEFAULT_STORAGE_BUCKET);

    for (const item of removedMedia) {
      try {
        // Extract path from URL.
        // Format: https://firebasestorage.googleapis.com/v0/b/[bucket]/o/[path]?alt=media...
        // Or gs://[bucket]/[path]
        let path = "";
        if (item.src.startsWith("gs://")) {
          path = item.src.split(bucket.name + "/")[1];
        } else if (item.src.includes("/o/")) {
          const urlObj = new URL(item.src);
          const pathWithToken = urlObj.pathname.split("/o/")[1];
          path = decodeURIComponent(pathWithToken);
        }

        if (path) {
          console.log(`Deleting orphaned file: ${path}`);
          await bucket.file(path).delete();
        }
      } catch (e) {
        console.error(
          `Failed to delete orphaned media ${item.src}:`,
          e
        );
        // Continue execution, do not fail the spot update
      }
    }
  }
  return summary;
}

async function markEditApprovedAndUpdateContributions(
  editRef: FirebaseFirestore.DocumentReference,
  editData: SpotEditSchema,
  db: FirebaseFirestore.Firestore,
  processingStatus: string,
  appliedSummary: AppliedEditSummary = {}
): Promise<void> {
  const editUpdateData: Record<string, unknown> = {
    approved: true,
    visibility: "public",
    processing_status: processingStatus,
    blocked_reason: FieldValue.delete(),
    processed_at: FieldValue.serverTimestamp(),
    decision_at: FieldValue.serverTimestamp(),
    decision_source:
      processingStatus === "APPROVED_ORG_REVIEW"
        ? "organization_review"
        : processingStatus === "APPROVED_VOTING"
          ? "community_vote"
          : "automatic_immediate",
  };
  if (editData.review_status) {
    editUpdateData["review_status"] =
      editData.review_status === "pending" ? "approved" : editData.review_status;
  }

  if (appliedSummary.inferredPrevData) {
    editUpdateData["prevData"] = appliedSummary.inferredPrevData;
  }

  await editRef.update(editUpdateData);

  console.log(`Marked edit ${editRef.id} as approved`);

  // Increment user contribution counters
  const userRef = db.collection("users").doc(editData.user.uid);
  const incrementData: Record<string, FirebaseFirestore.FieldValue> = {
    spot_edits_count: FieldValue.increment(1),
  };

  if (editData.type === "CREATE") {
    incrementData["spot_creates_count"] =
      FieldValue.increment(1);
  }

  const mediaAddedCount =
    editData.type === "UPDATE" && appliedSummary.mediaAddedCount !== undefined
      ? appliedSummary.mediaAddedCount
      : Array.isArray(editData.data?.media)
      ? editData.data.media.length
      : 0;

  if (mediaAddedCount > 0) {
    incrementData["media_added_count"] = FieldValue.increment(mediaAddedCount);
  }

  await userRef.set(incrementData, { merge: true });
  console.log(`Updated user ${editData.user.uid} contribution counters`);
  // The leaderboards follow the user document (syncPublicUserProfileOnWrite),
  // and only list people who opted in.
}

async function firstReviewableOrganizationId(
  uid: string,
  organizationIds: string[]
): Promise<string | null> {
  for (const organizationId of organizationIds) {
    if (await isOrganizationReviewer(uid, organizationId)) {
      return organizationId;
    }
  }
  return null;
}

/**
 * Stops an approval that would undo a later change. Compared field by field, so
 * an older edit stays approvable while nobody touched its fields since.
 */
async function assertSpotEditIsCurrent(
  transaction: FirebaseFirestore.Transaction,
  spotRef: FirebaseFirestore.DocumentReference,
  editId: string,
): Promise<void> {
  const [spotSnap, editsSnap] = await Promise.all([
    transaction.get(spotRef),
    transaction.get(spotRef.collection("edits")),
  ]);
  // The server's own time: `timestamp` comes from the author's device.
  const edits = editsSnap.docs.map((doc) => ({
    id: doc.id,
    createdAtMs: doc.createTime.toMillis(),
    edit: doc.data(),
  }));
  const stored = edits.find((other) => other.id === editId);
  if (!stored) throw new HttpsError("not-found", "Spot edit was not found.");
  const fields = outdatedSpotEditFields(
    stored.edit,
    editsAppliedSince(stored, edits),
    spotSnap.data() ?? {},
  );
  if (fields.length > 0) {
    throw new HttpsError(
      "aborted",
      `The Spot changed after this edit was written: ${fields.join(", ")}.`,
      {reason: "newer-change", fields},
    );
  }
}

async function reviewVerifiedSpotEditImpl(
  request: CallableRequest<Record<string, unknown>>
): Promise<{ ok: true }> {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Sign in to review spot edits.");
  }

  const { spotId, editId, decision, reviewNote } = request.data ?? {};
  if (
    typeof spotId !== "string" ||
    typeof editId !== "string" ||
    (decision !== "approve" && decision !== "reject")
  ) {
    throw new HttpsError("invalid-argument", "Invalid review request.");
  }

  const db = admin.firestore();
  const editRef = db.doc(`spots/${spotId}/edits/${editId}`);
  const spotRef = db.doc(`spots/${spotId}`);

  const reviewerSnap = await db.doc(`users/${uid}`).get();
  // Firestore refuses `undefined`, and many people have no profile picture.
  const displayName = reviewerSnap.data()?.["display_name"];
  const profilePicture = reviewerSnap.data()?.["profile_picture"];
  const reviewer = {
    uid,
    ...(displayName !== undefined ? {display_name: displayName} : {}),
    ...(profilePicture !== undefined ? {profile_picture: profilePicture} : {}),
  };

  await db.runTransaction(async (tx) => {
    const [editSnap, spotSnap] = await Promise.all([
      tx.get(editRef),
      tx.get(spotRef),
    ]);
    if (!editSnap.exists || !spotSnap.exists) {
      throw new HttpsError("not-found", "Spot edit was not found.");
    }

    const editData = editSnap.data() as SpotEditSchema;
    const reviewOrganizationIds = getReviewOrganizationIds(editData);
    if (
      editData.review_status !== "pending" ||
      reviewOrganizationIds.length === 0 ||
      editData.type !== "UPDATE" ||
      editData.processing_status === "APPLYING_ORG_REVIEW"
    ) {
      throw new HttpsError("failed-precondition", "Edit is not pending review.");
    }

    const reviewerIsAdmin = reviewerSnap.data()?.["is_admin"] === true;
    const reviewerOrganizationId = reviewerIsAdmin
      ? reviewOrganizationIds[0]
      : await firstReviewableOrganizationId(uid, reviewOrganizationIds);
    if (!reviewerOrganizationId) {
      throw new HttpsError("permission-denied", "Not allowed to review this edit.");
    }

    if (decision === "reject") {
      tx.update(editRef, {
        approved: false,
        visibility: "private",
        review_status: "rejected",
        reviewed_by: reviewer,
        reviewed_by_organization_id: reviewerOrganizationId,
        reviewed_at: FieldValue.serverTimestamp(),
        review_note:
          typeof reviewNote === "string" && reviewNote.trim().length > 0
            ? reviewNote.trim()
            : FieldValue.delete(),
        processing_status: "REJECTED_ORG_REVIEW",
        decision_source: "organization_review",
        decision_at: FieldValue.serverTimestamp(),
      });
      return;
    }

    await assertSpotEditIsCurrent(tx, spotRef, editId);
    tx.update(editRef, {
      processing_status: "APPLYING_ORG_REVIEW",
      reviewed_by: reviewer,
      reviewed_by_organization_id: reviewerOrganizationId,
      reviewed_at: FieldValue.serverTimestamp(),
    });
  });

  const refreshedEdit = await editRef.get();
  const editData = refreshedEdit.data() as SpotEditSchema;
  if (decision === "approve") {
    try {
      // Checked again with the write: a newer edit may have landed meanwhile.
      await applyUpdateEditToSpot(spotRef, editRef, editData, spotId, (transaction) =>
        assertSpotEditIsCurrent(transaction, spotRef, editId));
    } catch (error) {
      // Nothing was applied, so the edit goes back to its reviewers.
      await editRef.update({
        processing_status: editData.review_kind === "managed"
          ? "PENDING_MANAGEMENT_REVIEW"
          : "PENDING_STEWARD_REVIEW",
        reviewed_by: FieldValue.delete(),
        reviewed_by_organization_id: FieldValue.delete(),
        reviewed_at: FieldValue.delete(),
      });
      throw error;
    }
    await editRef.update({
      reviewed_by: reviewer,
      reviewed_by_organization_id: editData.reviewed_by_organization_id,
      reviewed_at: FieldValue.serverTimestamp(),
      review_note:
        typeof reviewNote === "string" && reviewNote.trim().length > 0
          ? reviewNote.trim()
          : FieldValue.delete(),
    });
    await markEditApprovedAndUpdateContributions(
      editRef,
      editData,
      db,
      "APPROVED_ORG_REVIEW"
    );
  }

  return { ok: true };
}

export const reviewVerifiedSpotEdit = onCall(
  CALLABLE_CORS_OPTIONS,
  reviewVerifiedSpotEditImpl
);

interface SetSpotOrganizationRelationshipRequest {
  spotId?: unknown;
  organizationId?: unknown;
  relationship?: unknown;
  enabled?: unknown;
}

async function setSpotOrganizationRelationshipImpl(
  request: CallableRequest<SetSpotOrganizationRelationshipRequest>
) {
  const uid = request.auth?.uid;
  if (!uid || !(await isAdminUser(uid))) {
    throw new HttpsError("permission-denied", "Admin access required.");
  }

  const { spotId, organizationId, relationship, enabled } = request.data ?? {};
  if (typeof spotId !== "string") {
    throw new HttpsError("invalid-argument", "spotId is required.");
  }

  const relationshipKind =
    relationship === "manager"
      ? "manager"
      : relationship === "used"
      ? "used"
      : "steward";
  const shouldEnable = enabled !== false && organizationId !== null;
  if (shouldEnable && typeof organizationId !== "string") {
    throw new HttpsError(
      "invalid-argument",
      "organizationId must be a string when enabling a relationship."
    );
  }

  const db = admin.firestore();
  const spotRef = db.doc(`spots/${spotId}`);

  await db.runTransaction(async (transaction) => {
    const spotSnap = await transaction.get(spotRef);
    if (!spotSnap.exists) {
      throw new HttpsError("not-found", "Spot was not found.");
    }

    const spotData = spotSnap.data() as Record<string, unknown>;

    if (relationshipKind === "used") {
      if (!shouldEnable) {
        if (typeof organizationId !== "string") {
          throw new HttpsError(
            "invalid-argument",
            "organizationId must be a string when removing a used spot."
          );
        }
        transaction.delete(
          db.doc(`organizations/${organizationId}/used_spots/${spotId}`)
        );
        return;
      }

      const usedByOrganizationId = organizationId as string;
      const organizationRef = db.doc(`organizations/${usedByOrganizationId}`);
      const organizationSnap = await transaction.get(organizationRef);
      if (!organizationSnap.exists) {
        throw new HttpsError("not-found", "Organization was not found.");
      }

      transaction.set(
        db.doc(`organizations/${usedByOrganizationId}/used_spots/${spotId}`),
        makeUsedSpotIndexData(
          spotId,
          spotData,
          usedByOrganizationId,
          organizationSnap.data() as Record<string, unknown>,
          uid
        ),
        { merge: true }
      );
      return;
    }

    if (relationshipKind === "manager") {
      const previousManagement = spotData["management"] as
        | { organization_id?: unknown }
        | undefined;
      const previousManagerId =
        typeof previousManagement?.organization_id === "string"
          ? previousManagement.organization_id
          : null;

      if (!shouldEnable) {
        transaction.update(spotRef, { management: FieldValue.delete() });
        if (previousManagerId) {
          transaction.delete(
            db.doc(`organizations/${previousManagerId}/managed_spots/${spotId}`)
          );
        }
        return;
      }

      const managerOrganizationId = organizationId as string;
      const organizationRef = db.doc(`organizations/${managerOrganizationId}`);
      const organizationSnap = await transaction.get(organizationRef);
      if (!organizationSnap.exists) {
        throw new HttpsError("not-found", "Organization was not found.");
      }

      if (previousManagerId && previousManagerId !== managerOrganizationId) {
        transaction.delete(
          db.doc(`organizations/${previousManagerId}/managed_spots/${spotId}`)
        );
      }

      const organization = organizationSnap.data() as Record<string, unknown>;
      const management = makeSpotManagementData(
        managerOrganizationId,
        organization,
        uid
      );
      transaction.update(spotRef, { management, verification: FieldValue.delete() });
      transaction.set(
        db.doc(`organizations/${managerOrganizationId}/managed_spots/${spotId}`),
        makeManagedSpotIndexData(spotId, spotData, management),
        { merge: true }
      );
      return;
    }

    const stewardship = getStewardshipState(spotData);

    if (!shouldEnable) {
      if (typeof organizationId === "string") {
        delete stewardship.organizations[organizationId];
        stewardship.organization_ids = stewardship.organization_ids.filter(
          (id) => id !== organizationId
        );
        transaction.delete(
          db.doc(`organizations/${organizationId}/verified_spots/${spotId}`)
        );
      } else {
        for (const stewardOrganizationId of stewardship.organization_ids) {
          transaction.delete(
            db.doc(
              `organizations/${stewardOrganizationId}/verified_spots/${spotId}`
            )
          );
        }
        stewardship.organization_ids = [];
        stewardship.organizations = {};
      }

      transaction.update(spotRef, {
        stewardship:
          stewardship.organization_ids.length > 0
            ? stewardship
            : FieldValue.delete(),
        verification: FieldValue.delete(),
      });
      return;
    }

    const stewardOrganizationId = organizationId as string;
    const organizationRef = db.doc(`organizations/${stewardOrganizationId}`);
    const organizationSnap = await transaction.get(organizationRef);
    if (!organizationSnap.exists) {
      throw new HttpsError("not-found", "Organization was not found.");
    }

    const organization = organizationSnap.data() as Record<string, unknown>;
    const steward = makeSpotStewardshipData(
      stewardOrganizationId,
      organization,
      uid
    );
    stewardship.organizations[stewardOrganizationId] = steward;
    stewardship.organization_ids = Array.from(
      new Set([...stewardship.organization_ids, stewardOrganizationId])
    );

    transaction.update(spotRef, {
      stewardship,
      verification: FieldValue.delete(),
    });
    transaction.set(
      db.doc(`organizations/${stewardOrganizationId}/verified_spots/${spotId}`),
      makeVerifiedSpotIndexData(spotId, spotData, steward),
      { merge: true }
    );
  });

  return { ok: true };
}

export const setSpotOrganizationRelationship = onCall(
  CALLABLE_CORS_OPTIONS,
  setSpotOrganizationRelationshipImpl
);

async function tryAcquireEditApplyLock(
  editRef: FirebaseFirestore.DocumentReference
): Promise<boolean> {
  const db = editRef.firestore;
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(editRef);
    if (!snap.exists) {
      return false;
    }
    const data = snap.data() as SpotEditSchema;
    if (data.approved === true || data.processing_status === "APPLYING_VOTE") {
      return false;
    }
    tx.update(editRef, {
      processing_status: "APPLYING_VOTE",
      processed_at: FieldValue.serverTimestamp(),
    });
    return true;
  });
}

async function evaluatePendingEditVotes(
  spotId: string,
  editId: string,
  reason: "vote_write" | "scheduled"
): Promise<void> {
  const db = admin.firestore();
  const editRef = db.collection("spots").doc(spotId).collection("edits").doc(editId);
  const context = {
    reason,
    spotId,
    editId,
    editPath: editRef.path,
  };

  const editSnap = await editRef.get();

  if (!editSnap.exists) {
    console.warn("Pending vote evaluation skipped because edit was not found", context);
    return;
  }

  const editData = editSnap.data() as SpotEditSchema;
  if (!editData) {
    console.warn(
      "Pending vote evaluation skipped because edit payload is missing",
      context
    );
    return;
  }

  if (editData.type !== "UPDATE" || editData.approved === true) {
    return;
  }

  if (!isCommunityVoteProcessingStatus(editData.processing_status)) {
    return;
  }

  if (!editData.user?.uid) {
    console.error(
      "Pending vote evaluation skipped because edit.user.uid is missing",
      context
    );
    await editRef.update({
      processing_status: "VOTING_ERROR",
      blocked_reason: "Missing required field edit.user.uid",
      processed_at: FieldValue.serverTimestamp(),
    });
    return;
  }

  if (!editData.data || typeof editData.data !== "object") {
    console.error(
      "Pending vote evaluation skipped because edit.data is missing or invalid",
      context
    );
    await editRef.update({
      processing_status: "VOTING_ERROR",
      blocked_reason: "Missing required field edit.data",
      processed_at: FieldValue.serverTimestamp(),
    });
    return;
  }

  const votesSnap = await editRef.collection("votes").get();
  const votes = votesSnap.docs.map((doc) => doc.data() as SpotEditVoteSchema);
  const editAgeMs = Date.now() - getEditTimestampMs(editData);
  const isVoteWindowElapsed = editAgeMs >= VOTE_WINDOW_MS;
  const voteSummary = summarizeVotes(votes, editData.user?.uid, isVoteWindowElapsed);

  // Keep summary fields fresh even before eligibility.
  await editRef.update({
    vote_summary: voteSummary,
    processing_status: editData.processing_status,
    processed_at: FieldValue.serverTimestamp(),
  });

  if (!voteSummary.eligible_for_auto_approval) {
    return;
  }

  const hasLock = await tryAcquireEditApplyLock(editRef);
  if (!hasLock) {
    return;
  }

  try {
    const spotRef = db.collection("spots").doc(spotId);
    const spotSnap = await spotRef.get();
    if (!spotSnap.exists) {
      await editRef.update({
        processing_status: "VOTING_ERROR",
        blocked_reason: `Referenced spot missing at ${spotRef.path}`,
        processed_at: FieldValue.serverTimestamp(),
      });
      console.error("Pending vote evaluation failed because spot is missing", {
        ...context,
        spotPath: spotRef.path,
      });
      return;
    }

    const appliedSummary = await applyUpdateEditToSpot(spotRef, editRef, editData, spotId);
    await markEditApprovedAndUpdateContributions(
      editRef,
      editData,
      db,
      "APPROVED_VOTING",
      appliedSummary
    );

    await editRef.update({
      vote_summary: {
        ...voteSummary,
        eligible_for_auto_approval: true,
      },
      approval_reason: reason,
    });
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error("Pending vote evaluation threw an error", {
      ...context,
      code: getErrorCode(error),
      message: errorMessage,
    });

    try {
      await editRef.update({
        processing_status: "VOTING_ERROR",
        blocked_reason: errorMessage,
        processed_at: FieldValue.serverTimestamp(),
      });
    } catch (updateError) {
      console.error("Failed to write VOTING_ERROR state for edit", {
        ...context,
        updateCode: getErrorCode(updateError),
        updateMessage:
          updateError instanceof Error ? updateError.message : String(updateError),
      });
    }

    throw error;
  }
}

export const evaluateSpotEditVotesOnVoteWrite = onDocumentWritten(
  "spots/{spotId}/edits/{editId}/votes/{userId}",
  async (event) => {
    const spotId = event.params.spotId;
    const editId = event.params.editId;

    if (!event.data?.after.exists) {
      return;
    }

    await evaluatePendingEditVotes(spotId, editId, "vote_write");
  }
);

export const evaluatePendingSpotEditVotesOnSchedule = onSchedule(
  "every 60 minutes",
  async () => {
    const db = admin.firestore();
    let pendingEditDocs: FirebaseFirestore.QueryDocumentSnapshot[] = [];

    try {
      const pendingEditsSnap = await db
        .collectionGroup("edits")
        .where("target_type", "==", "spot")
        .where("approved", "==", false)
        .limit(PENDING_VOTE_EDITS_LIMIT)
        .get();
      pendingEditDocs = pendingEditsSnap.docs;
    } catch (error) {
      const errorCode = getErrorCode(error);
      const indexUrl = extractFirestoreIndexUrl(error);

      if (!isFailedPreconditionError(error)) {
        console.error(
          "Failed loading pending spot edit votes from Firestore query",
          {
            errorCode,
            message: error instanceof Error ? error.message : String(error),
          }
        );
        throw error;
      }

      console.error(
        "Primary pending-edits query hit FAILED_PRECONDITION. " +
          "Use the Firestore index URL from this error (if present) or deploy firestore.indexes.json.",
        {
          errorCode,
          message: error instanceof Error ? error.message : String(error),
          indexUrl,
          fallback: "collectionGroup(edits).limit + in-memory approved===false",
        }
      );

      const fallbackSnap = await db
        .collectionGroup("edits")
        .limit(PENDING_VOTE_EDITS_FALLBACK_SCAN_LIMIT)
        .get();
      pendingEditDocs = fallbackSnap.docs
        .filter(
          (doc) =>
            doc.get("target_type") === "spot" &&
            doc.get("approved") === false,
        )
        .slice(0, PENDING_VOTE_EDITS_LIMIT);
      console.warn("Running scheduled vote evaluation with fallback query result", {
        scanned: fallbackSnap.size,
        pendingCount: pendingEditDocs.length,
      });
    }

    for (const editDoc of pendingEditDocs) {
      const spotRef = editDoc.ref.parent.parent;
      const expectedParentCollection = spotRef?.parent?.id;
      if (!spotRef || expectedParentCollection !== "spots") {
        console.warn("Skipping edit outside expected spots/{spotId}/edits/{editId} path", {
          editPath: editDoc.ref.path,
          parentCollection: expectedParentCollection ?? null,
        });
        continue;
      }

      try {
        await evaluatePendingEditVotes(spotRef.id, editDoc.id, "scheduled");
      } catch (error) {
        console.error(
          "Error evaluating pending edit votes during scheduled run",
          {
            spotId: spotRef.id,
            editId: editDoc.id,
            editPath: editDoc.ref.path,
            errorCode: getErrorCode(error),
            message: error instanceof Error ? error.message : String(error),
          }
        );
      }
    }
  }
);

