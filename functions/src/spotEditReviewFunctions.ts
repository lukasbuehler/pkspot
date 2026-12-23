import * as admin from "firebase-admin";
import {GeoPoint, Timestamp} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {
  isAdminUser,
  isOrganizationReviewer,
  reviewOrganizationIds,
} from "./organizationReviewers";

const MAX_INBOX_EDITS = 200;

interface OrganizationSpotEdit {
  spotId: string;
  editId: string;
  edit: Record<string, unknown>;
}

/**
 * Lists the Spot edits an organization's reviewers may see, for one
 * organization (`organizationId`, pending edits only) or for one Spot
 * (`spotId`, pending and rejected edits).
 *
 * Firestore rules can check these edits one by one, but not a list: that would
 * need a loop over `review_organization_ids`.
 */
export const listOrganizationSpotEdits = onCall(
  {cors: true, invoker: "public"},
  async (request): Promise<{edits: OrganizationSpotEdit[]}> => {
    const uid = request.auth?.uid;
    if (!uid) {
      throw new HttpsError("unauthenticated", "Sign in to review Spot edits.");
    }
    const {spotId, organizationId} = (request.data ?? {}) as Record<string, unknown>;
    if (isDocumentId(organizationId) && spotId === undefined) {
      return {edits: await pendingEditsForOrganization(uid, organizationId)};
    }
    if (isDocumentId(spotId) && organizationId === undefined) {
      return {edits: await reviewEditsForSpot(uid, spotId)};
    }
    throw new HttpsError("invalid-argument", "Name one organization or one Spot.");
  },
);

async function pendingEditsForOrganization(
  uid: string,
  organizationId: string,
): Promise<OrganizationSpotEdit[]> {
  if (!(await isOrganizationReviewer(uid, organizationId)) && !(await isAdminUser(uid))) {
    throw new HttpsError("permission-denied", "Not a reviewer of this organization.");
  }
  const snapshot = await admin.firestore()
    .collectionGroup("edits")
    .where("review_organization_ids", "array-contains", organizationId)
    .where("target_type", "==", "spot")
    .where("review_status", "==", "pending")
    .orderBy("timestamp_raw_ms", "desc")
    .limit(MAX_INBOX_EDITS)
    .get();
  return snapshot.docs.map(toOrganizationSpotEdit);
}

async function reviewEditsForSpot(
  uid: string,
  spotId: string,
): Promise<OrganizationSpotEdit[]> {
  const snapshot = await admin.firestore()
    .collection(`spots/${spotId}/edits`)
    .where("review_status", "in", ["pending", "rejected"])
    .get();
  if (snapshot.empty) return [];

  const organizationIds = [...new Set(
    snapshot.docs.flatMap((doc) => reviewOrganizationIds(doc.data())),
  )];
  const isAdmin = await isAdminUser(uid);
  const reviewed = new Set(isAdmin ? organizationIds : (await Promise.all(
    organizationIds.map(async (id) => (await isOrganizationReviewer(uid, id)) ? id : null),
  )).filter((id) => id !== null));
  return snapshot.docs
    .filter((doc) => reviewOrganizationIds(doc.data()).some((id) => reviewed.has(id)))
    .map(toOrganizationSpotEdit);
}

function toOrganizationSpotEdit(
  doc: FirebaseFirestore.QueryDocumentSnapshot,
): OrganizationSpotEdit {
  return {
    spotId: doc.ref.parent.parent?.id ?? "",
    editId: doc.id,
    edit: plain(doc.data()) as Record<string, unknown>,
  };
}

/** Timestamps and points in the shape the apps read from Firestore. */
function plain(value: unknown): unknown {
  if (value instanceof Timestamp) {
    return {seconds: value.seconds, nanoseconds: value.nanoseconds};
  }
  if (value instanceof GeoPoint) {
    return {latitude: value.latitude, longitude: value.longitude};
  }
  if (Array.isArray(value)) return value.map(plain);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, plain(nested)]),
    );
  }
  return value;
}

function isDocumentId(value: unknown): value is string {
  return typeof value === "string" && /^[^/]{1,200}$/u.test(value) &&
    value !== "." && value !== "..";
}
