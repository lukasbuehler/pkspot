// One-off cleanup for Texas Bus. & Com. Code s. 121.055: older Functions
// stored the raw Apple/Google age range and the store's declaration fields.
// This keeps only the PK Spot band (recomputed from the range, so a 13–17
// range becomes `under_18`) and deletes the raw fields from user documents
// and their age assurance records. OneID's own `{lower: 18}` threshold is not
// store data and stays.
//
// Dry run:  GCLOUD_PROJECT=<project> node scripts/minimise_store_age_data.cjs
// Apply:    GCLOUD_PROJECT=<project> node scripts/minimise_store_age_data.cjs --apply
// Build Functions first (`npm --prefix functions run build`): the band
// mapping comes from the compiled shared code, so it matches the app.
const {createRequire} = require("node:module");
const path = require("node:path");

const load = createRequire(path.resolve(__dirname, "../functions/package.json"));
const {FieldValue} = load("firebase-admin/firestore");
const {ageBandForRange} = require(
  "../functions/lib/src/db/utils/age-eligibility.js",
);

const RAW_ASSURANCE_FIELDS = ["age_range_source", "age_range_declaration"];

const isRecord = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

const bound = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Field updates for one user's `age_policy`, or null when it is clean. */
function userUpdate(policy) {
  if (!isRecord(policy)) return null;
  const update = {};
  if (isRecord(policy.age_range) && policy.source !== "oneid_age_check") {
    update["age_policy.age_band"] = ageBandForRange(
      bound(policy.age_range.lower),
      bound(policy.age_range.upper),
    );
    update["age_policy.age_range"] = FieldValue.delete();
  }
  for (const field of RAW_ASSURANCE_FIELDS) {
    if (isRecord(policy.assurance) && field in policy.assurance) {
      update[`age_policy.assurance.${field}`] = FieldValue.delete();
    }
  }
  return Object.keys(update).length ? update : null;
}

/** Field updates for one age assurance record, or null when it is clean. */
function recordUpdate(record) {
  const update = {};
  if ("age_range" in record && record.source !== "oneid_age_check") {
    update.age_range = FieldValue.delete();
  }
  for (const field of RAW_ASSURANCE_FIELDS) {
    if (isRecord(record.assurance) && field in record.assurance) {
      update[`assurance.${field}`] = FieldValue.delete();
    }
  }
  return Object.keys(update).length ? update : null;
}

/**
 * Runs the cleanup. Returns how many documents need (or got) a change.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {{apply: boolean}} options Writes only with `apply: true`.
 */
async function minimiseStoreAgeData(db, {apply}) {
  const counts = {users: 0, records: 0};
  const writer = db.bulkWriter();
  // A plain scan: no index needed, and only the policy is read.
  const users = await db.collection("users").select("age_policy").get();
  for (const doc of users.docs) {
    const update = userUpdate(doc.data().age_policy);
    if (!update) continue;
    counts.users++;
    if (apply) writer.update(doc.ref, update);
  }
  const records = await db.collectionGroup("age_assurance_records")
    .select("age_range", "assurance", "source").get();
  for (const doc of records.docs) {
    const update = recordUpdate(doc.data());
    if (!update) continue;
    counts.records++;
    if (apply) writer.update(doc.ref, update);
  }
  await writer.close();
  return counts;
}

module.exports = {minimiseStoreAgeData};

if (require.main === module) {
  const admin = load("firebase-admin");
  const projectId = process.env.GCLOUD_PROJECT ||
    process.env.GOOGLE_CLOUD_PROJECT || process.env.FIREBASE_PROJECT;
  if (!projectId) {
    console.error("Set GCLOUD_PROJECT before running the cleanup.");
    process.exit(1);
  }
  admin.initializeApp({projectId});
  const apply = process.argv.includes("--apply");
  minimiseStoreAgeData(admin.firestore(), {apply})
    .then((counts) => {
      console.log(`${apply ? "Cleaned" : "Would clean"} ${counts.users} users ` +
        `and ${counts.records} age assurance records.`);
      process.exit(0);
    })
    .catch((error) => {
      console.error(error);
      process.exit(1);
    });
}
