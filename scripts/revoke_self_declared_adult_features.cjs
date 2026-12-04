// Manual run of the self-declared 18+ revocation. Switching
// `age_settings/self_declaration` off already runs it
// (`onAgeSelfDeclarationSwitchWritten`), and `dailyAgeMaintenance` repeats it
// every night while the switch is off; use this only to check (dry run) or
// to finish a run the trigger could not. It clears the
// `users/{uid}.adult_features` flag of accounts without verified 18+
// evidence, makes their profiles private, unlists their community events and
// leaves the declaration and decision in `user_age/{uid}` alone.
//
// With the switch on it stops before changing anything: the next refresh
// would restore the flags, but the profiles would stay private.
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
  .then(({revoked, skipped}) => {
    console.log(`${apply ? "Cleared" : "Would clear"} 18+ access for ` +
      `${revoked} self-declared users` +
      (skipped ? `; ${skipped} changed during the run, run it again.` : "."));
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
