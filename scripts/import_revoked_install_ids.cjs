// Applies Google's "Revoked app approvals" list. A parent can withdraw the
// approval for PK Spot in Family Link. Google does not push that to us: it
// lists the Play install IDs on the Play Console "Age signals" page, tab
// "Revoked app approvals", as a CSV download, for 90 days. Download the CSV
// at least once a month and run this script on it.
//
// For every listed install it finds the linked accounts (see
// functions/src/ageConsentRevocation.ts) and puts them in
// `needs_parental_consent` until Play reports the child again. An account
// Play has reported after the revocation is left alone. A row without a
// readable time counts as revoked now.
//
// Dry run:  GCLOUD_PROJECT=<project> node scripts/import_revoked_install_ids.cjs --file <csv>
// Apply:    GCLOUD_PROJECT=<project> node scripts/import_revoked_install_ids.cjs --file <csv> --apply
// Build Functions first (`npm --prefix functions run build`): the matching
// and the decision come from the compiled server code, so both agree.
// The output is counts only: no install ID and no account ID is printed.
const fs = require("node:fs");
const {createRequire} = require("node:module");
const path = require("node:path");

const load = createRequire(path.resolve(__dirname, "../functions/package.json"));
const revocation = require(
  "../functions/lib/functions/src/ageConsentRevocation.js",
);

const add = (counts, key) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/**
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {string} csv Content of the Play Console CSV.
 * @param {{apply?: boolean, nowMs?: number}} options Dry run unless `apply`.
 * @return {Promise<object>} Counts of rows, matched accounts and decisions.
 */
async function importRevokedInstallIds(db, csv, options = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const {rows, skipped, columns} = revocation.parseRevokedInstallCsv(csv);
  const summary = {
    // The header names the importer used. Check them against the file: if
    // the install column is wrong, nothing will match.
    install_column: columns.install ?? "(no header: first column)",
    time_column: columns.time ?? "(none: rows count as revoked now)",
    rows: rows.length,
    skipped_rows: skipped,
    rows_without_time: rows.filter((row) => row.revokedAtMs === undefined).length,
    rows_with_linked_account: 0,
    matched_users: 0,
    decisions: {},
  };
  for (const row of rows) {
    const notice = {
      platform: "android",
      idHash: revocation.storeIdentifierHash("android", row.installId),
      revokedAtMs: row.revokedAtMs ?? nowMs,
      source: "play_console_revoked_approvals",
    };
    if (options.apply) {
      const outcome = await revocation.applyRevocationToLinkedUsers(db, notice);
      summary.matched_users += outcome.matched_users;
      if (outcome.matched_users) summary.rows_with_linked_account++;
      for (const [decision, count] of Object.entries(outcome.decisions)) {
        summary.decisions[decision] = (summary.decisions[decision] ?? 0) + count;
      }
      continue;
    }
    const uids = await revocation.linkedUserIds(db, "android", notice.idHash);
    summary.matched_users += uids.length;
    if (uids.length) summary.rows_with_linked_account++;
    for (const uid of uids) {
      const user = await db.collection("users").doc(uid).get();
      add(summary.decisions, user.exists ?
        revocation.decideRevocation(
          user.data().age_policy,
          "android",
          notice.revokedAtMs,
        ) :
        "no_policy");
    }
  }
  // Also for an empty file: the dated entry shows that the import ran.
  if (options.apply) {
    await db
      .collection(revocation.REVOCATION_EVENT_COLLECTION)
      .doc(`android_import_${nowMs}`)
      .set({
        platform: "android",
        source: "play_console_revoked_approvals",
        received_at: load("firebase-admin/firestore").Timestamp.fromMillis(nowMs),
        ...summary,
      });
  }
  return summary;
}

module.exports = {importRevokedInstallIds};

if (require.main === module) {
  const fileFlag = process.argv.indexOf("--file");
  const file = fileFlag >= 0 ? process.argv[fileFlag + 1] : undefined;
  const projectId = process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT;
  if (!file || !projectId) {
    console.error("Usage: GCLOUD_PROJECT=<project> node " +
      "scripts/import_revoked_install_ids.cjs --file <csv> [--apply]");
    process.exit(1);
  }
  const admin = load("firebase-admin");
  admin.initializeApp({projectId});
  const apply = process.argv.includes("--apply");
  importRevokedInstallIds(admin.firestore(), fs.readFileSync(file, "utf8"), {apply})
    .then((summary) => {
      console.log(apply ? "Applied:" : "Dry run, nothing changed:");
      console.log(JSON.stringify(summary, null, 2));
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
