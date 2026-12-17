import * as admin from "firebase-admin";

export interface ModerationReporterSnapshot {
  uid?: string;
  email?: string;
  email_verified?: boolean;
  display_name?: string;
  profile_picture?: string;
}

const stringValue = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * Raw Spot reports can be read by every client, also without an account,
 * until the report privacy migration has run (firestore.rules,
 * `spotReportPrivacyMigrationComplete`). They must never hold the reporter's
 * e-mail address, name or picture.
 * @param {admin.firestore.DocumentReference} reportRef Report document.
 * @return {boolean} Whether clients other than staff can read the document.
 */
export const isPubliclyReadableReport = (
  reportRef: admin.firestore.DocumentReference,
): boolean => /^spots\/[^/]+\/reports\/[^/]+$/.test(reportRef.path);

/**
 * Replaces client-provided identity fields with authoritative Auth/profile
 * values. Historical records without a uid and system scanner records remain
 * unchanged because no Auth account can be resolved for them.
 *
 * A publicly readable report keeps only the uid, which rules and older
 * clients match on. The full snapshot is still returned, for staff
 * notifications and the private safety case.
 * @param {admin.firestore.DocumentReference} reportRef Report document.
 * @param {ModerationReporterSnapshot|undefined} submitted Submitted identity.
 * @return {Promise<ModerationReporterSnapshot>} Authoritative snapshot.
 */
export const persistAuthoritativeReporter = async (
  reportRef: admin.firestore.DocumentReference,
  submitted: ModerationReporterSnapshot | undefined,
): Promise<ModerationReporterSnapshot> => {
  const uid = stringValue(submitted?.uid);
  const publiclyReadable = isPubliclyReadableReport(reportRef);
  if (!uid || uid === "system_media_scanner") {
    // update() replaces the whole map, so identity fields that a client
    // submitted are removed as well.
    if (publiclyReadable && submitted) {
      await reportRef.update({user: uid ? {uid} : {}});
    }
    return submitted ?? {};
  }

  const [authResult, profileResult] = await Promise.allSettled([
    admin.auth().getUser(uid),
    admin.firestore().doc(`users/${uid}`).get(),
  ]);
  const authUser =
    authResult.status === "fulfilled" ? authResult.value : undefined;
  const profile =
    profileResult.status === "fulfilled" ?
      profileResult.value.data() :
      undefined;
  const email = stringValue(authUser?.email);
  const profileDisplayName = stringValue(profile?.["display_name"]);
  const authDisplayName = stringValue(authUser?.displayName);
  const profilePicture = stringValue(profile?.["profile_picture"]);

  const reporter: ModerationReporterSnapshot = {
    uid,
    ...(email ? {email} : {}),
    email_verified: Boolean(authUser?.emailVerified),
    ...(profileDisplayName ?
      {display_name: profileDisplayName} :
      authDisplayName ?
        {display_name: authDisplayName} :
        {}),
    ...(profilePicture ? {profile_picture: profilePicture} : {}),
  };

  if (publiclyReadable) {
    // update() replaces the whole map: a merge would keep an e-mail address,
    // name or picture that an older client or an earlier version of this
    // function wrote.
    await reportRef.update({user: {uid}});
  } else {
    await reportRef.set({user: reporter}, {merge: true});
  }
  return reporter;
};
