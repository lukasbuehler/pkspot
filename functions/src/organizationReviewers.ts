import * as admin from "firebase-admin";

/** Every organization that may review this Spot edit. */
export function reviewOrganizationIds(edit: {
  review_organization_id?: unknown;
  review_organization_ids?: unknown;
}): string[] {
  if (Array.isArray(edit.review_organization_ids)) {
    return edit.review_organization_ids.filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
  }
  return typeof edit.review_organization_id === "string" &&
    edit.review_organization_id.length > 0
    ? [edit.review_organization_id]
    : [];
}

export async function isOrganizationReviewer(
  uid: string,
  organizationId: string,
): Promise<boolean> {
  const memberSnap = await admin
    .firestore()
    .doc(`organizations/${organizationId}/members/${uid}`)
    .get();
  const role = memberSnap.data()?.["role"];
  return role === "owner" || role === "admin" || role === "reviewer";
}

export async function isAdminUser(uid: string): Promise<boolean> {
  const userSnap = await admin.firestore().doc(`users/${uid}`).get();
  return userSnap.data()?.["is_admin"] === true;
}
