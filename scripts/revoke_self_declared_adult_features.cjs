// One-off cleanup for the moment `AGE_SELF_DECLARATION_ENABLED` is turned
// off again after it was on. While the switch is off, a self-declared age
// does not count: Functions already refuse those accounts, and this clears
// the `users/{uid}.adult_features` flag the Firestore rules still trust,
// makes their profiles private and leaves the declaration and decision in
// `user_age/{uid}` alone. Accounts with verified 18+ evidence keep access.
// `dailyAgeMaintenance` does the same every night while the switch is off;
// this script does it at once and without the per-run page limit.
//
// Run it only after the switch is off and the Functions were redeployed:
// with the switch on, the next refresh would restore the flags, but the
// profiles would stay private.
//
// Dry run:  GCLOUD_PROJECT=<project> node scripts/revoke_self_declared_adult_features.cjs
// Apply:    GCLOUD_PROJECT=<project> node scripts/revoke_self_declared_adult_features.cjs --apply
// Build Functions first (`npm --prefix functions run build`): the script
// runs the same compiled code as the daily job.
const {createRequire} = require("node:module");
const path = require("node:path");

const load = createRequire(path.resolve(__dirname, "../functions/package.json"));
const admin = load("firebase-admin");

const projectId = process.env.GCLOUD_PROJECT ||
  process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT;
if (!projectId) {
  console.error("Set GCLOUD_PROJECT before running the cleanup.");
  process.exit(1);
}
admin.initializeApp({projectId});
const {revokeSelfDeclaredAdultFeatures} = require(
  "../functions/lib/functions/src/ageEligibilityFunctions.js",
);

const apply = process.argv.includes("--apply");
revokeSelfDeclaredAdultFeatures({apply, maxPages: Number.MAX_SAFE_INTEGER})
  .then((count) => {
    console.log(`${apply ? "Cleared" : "Would clear"} 18+ access for ` +
      `${count} self-declared users.`);
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
