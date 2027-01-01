// Fills `spots/<id>.address.geonames_id`, the GeoNames number of the town a Spot
// lies in. The community pages read it to know whose border to draw.
//
// `updateSpotFieldsOnWrite` sets it for new and moved Spots; this script gives
// it to the Spots from before that, and to those whose lookup failed. Run it
// again after a new border file: it writes only numbers that differ. A Spot
// outside of towns keeps what it has.
//
//   npm --prefix functions run build
//   export GCLOUD_PROJECT=<project>
//   export GEO_SERVER_KEY=...     # the secret of the same name
//   node scripts/backfill_spot_town_numbers.cjs             # dry run
//   node scripts/backfill_spot_town_numbers.cjs --apply     # write
//   node scripts/backfill_spot_town_numbers.cjs --apply --limit=50
//
// Against the emulator, also set FIRESTORE_EMULATOR_HOST and GEO_REVERSE_URL.
//
// The dry run looks up every Spot too. Deploy `updateSpotFieldsOnWrite` first:
// it does not rebuild the community pages for a Spot's first number. The older
// version does, for every single write. Request one rebuild at the end:
//   GCLOUD_PROJECT=<project> npm run rebuild:communities
//
// Uses gcloud Application Default Credentials; see lib/firebase-admin-app.cjs.
// Against the emulator, set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT.
// Tests: `npm run emulators:test:community`.

const path = require("node:path");

const PAGE_SIZE = 500;
/** Every write starts Functions, so they come in small groups. */
const AT_ONCE = 10;

function position(spot) {
  const lat = spot.location?.latitude ?? spot.location_raw?.lat;
  const lng = spot.location?.longitude ?? spot.location_raw?.lng;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

async function backfill({ db, lookUp, apply, limit = Infinity, log = console.log }) {
  const summary = {
    spots: 0,
    withoutLocalityOrPosition: 0,
    outsideOfTowns: 0,
    alreadyRight: 0,
    toWrite: 0,
    ofTheseWithAnotherNumber: 0,
    written: 0,
    changedMeanwhile: 0,
    failed: 0,
  };

  const handle = async (doc) => {
    const spot = doc.data();
    const at = position(spot);
    // A Spot without a locality gets it together with its number on its next write.
    if (!at || !(spot.address?.locality || spot.address?.sublocality)) {
      summary.withoutLocalityOrPosition += 1;
      return;
    }
    const stored = spot.address.geonames_id;
    let number;
    try {
      number = await lookUp(at);
    } catch (error) {
      summary.failed += 1;
      log(`skip ${doc.id}: ${error.message}`);
      return;
    }
    if (!number) summary.outsideOfTowns += 1;
    else if (number === stored) summary.alreadyRight += 1;
    if (!number || number === stored || summary.toWrite >= limit) return;

    summary.toWrite += 1;
    if (stored) summary.ofTheseWithAnotherNumber += 1;
    if (!apply) return;
    try {
      // The precondition keeps an address that changed during the run.
      await doc.ref.update({ "address.geonames_id": number }, { lastUpdateTime: doc.updateTime });
      summary.written += 1;
    } catch (error) {
      if (error.code === 9 || error.code === 5) summary.changedMeanwhile += 1;
      else summary.failed += 1;
      log(`skip ${doc.id}: ${error.message}`);
    }
  };

  let last = null;
  for (;;) {
    let query = db.collection("spots")
      .orderBy("__name__")
      .select("location", "location_raw", "address")
      .limit(PAGE_SIZE);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    // `spots/typesense` and `spots/run-*` are control documents, not Spots.
    const docs = page.docs.filter(({ id }) => id !== "typesense" && !id.startsWith("run-"));
    summary.spots += docs.length;
    for (let i = 0; i < docs.length; i += AT_ONCE) {
      if (summary.toWrite >= limit) return summary;
      await Promise.all(docs.slice(i, i + AT_ONCE).map(handle));
    }
    if (page.size < PAGE_SIZE) return summary;
    last = page.docs[page.docs.length - 1];
  }
}

function readLimit(args) {
  const argument = args.find((arg) => arg.startsWith("--limit="));
  if (!argument) return Infinity;
  const limit = Number(argument.slice("--limit=".length));
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive integer.");
  return limit;
}

function resolveExplicitProjectId() {
  const candidates = [
    process.env.GCLOUD_PROJECT,
    process.env.GOOGLE_CLOUD_PROJECT,
    process.env.FIREBASE_PROJECT,
  ].filter(Boolean);
  const unique = [...new Set(candidates)];
  if (unique.length > 1) {
    throw new Error(`Conflicting project environment variables: ${unique.join(", ")}.`);
  }
  if (!unique.length) {
    throw new Error("Set GCLOUD_PROJECT, GOOGLE_CLOUD_PROJECT, or FIREBASE_PROJECT explicitly.");
  }
  return unique[0];
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const limit = readLimit(args);
  const serverKey = process.env.GEO_SERVER_KEY;
  if (!serverKey) throw new Error("Set GEO_SERVER_KEY first.");
  const reverseUrl = process.env.GEO_REVERSE_URL;
  if (process.env.FIRESTORE_EMULATOR_HOST && !reverseUrl) {
    throw new Error("Set GEO_REVERSE_URL when running against FIRESTORE_EMULATOR_HOST.");
  }
  const { lookUpTownNumber } = require(path.resolve(__dirname, "../functions/lib/functions/src/townNumber.js"));
  const admin = require("firebase-admin");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" });
  } else {
    const projectId = resolveExplicitProjectId();
    require(path.resolve(__dirname, "lib/firebase-admin-app.cjs")).initAdminApp(admin, { projectId });
  }
  console.log(`${apply ? "Applying" : "Dry run"} on ${admin.app().options.projectId}`);
  const summary = await backfill({
    db: admin.firestore(),
    lookUp: (at) => lookUpTownNumber(at, serverKey, reverseUrl),
    apply,
    limit,
  });
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed > 0) {
    process.exitCode = 1;
  }
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { backfill };
