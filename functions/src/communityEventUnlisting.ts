import * as admin from "firebase-admin";
import {Timestamp} from "firebase-admin/firestore";

/**
 * Public community events a user published, in any lifecycle state.
 * Equality filters only, so the single-field indexes serve it.
 * @param {string} uid Organizer.
 * @return {admin.firestore.Query} Query.
 */
export const publicCommunityEventsQuery = (
  uid: string,
): admin.firestore.Query =>
  admin
    .firestore()
    .collection("events")
    .where("owner.user_id", "==", uid)
    .where("listing_tier", "==", "community")
    .where("visibility", "==", "public");

/**
 * Turns a public community event into the shape of an unlisted one, as
 * `createCommunityEvent` would build it. The discovery projection trigger
 * then deletes `event_discovery/{id}`, which removes the event from
 * Typesense, lists, the map, calendars, Spot and community previews, the
 * sitemap and share cards. The event and its slug stay, so existing links,
 * saved events and RSVPs keep working.
 *
 * The organizer's name and picture are dropped as for a new unlisted
 * event: the profile is private at this point, and the event stays
 * readable by anyone with the link.
 * @param {string} uid Organizer.
 * @return {object} Fields to update.
 */
export const unlistedCommunityEventFields = (
  uid: string,
): Record<string, unknown> => ({
  visibility: "unlisted",
  discoverability: {audience: "none"},
  community_broadcast: "none",
  region_keys: [],
  community_keys: [],
  organizer_user: {uid},
  time_updated: Timestamp.now(),
});

/**
 * Unlists every public community event of one organizer, in batches.
 * Idempotent: unlisted events no longer match the query.
 * @param {string} uid Organizer.
 * @return {Promise<number>} Events unlisted.
 */
export async function unlistPublicCommunityEvents(
  uid: string,
): Promise<number> {
  const snapshot = await publicCommunityEventsQuery(uid).get();
  for (let index = 0; index < snapshot.docs.length; index += 400) {
    const batch = admin.firestore().batch();
    for (const document of snapshot.docs.slice(index, index + 400)) {
      batch.update(document.ref, unlistedCommunityEventFields(uid));
    }
    await batch.commit();
  }
  return snapshot.size;
}
