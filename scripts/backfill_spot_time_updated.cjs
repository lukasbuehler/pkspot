// Fills `spots/<id>.time_updated`, the public "last updated" date that the
// sitemap and the community pages read.
//
// Until December 2026 only imports set it. Applied edits wrote `updated_at`
// (since November 2025) or nothing at all, so the date of an edited Spot was
// missing or stuck at its import. `applySpotEditOnCreate` now sets it on every
// applied edit; this script repairs the Spots from before that.
//
// The date is the latest of: the stored `time_updated`, `updated_at`,
// `time_created` and the Spot's newest approved edit. A Spot with none of them
// gets the creation time of its Firestore document. Dates only move forward,
// so a second run finds nothing to do.
//
//   node scripts/backfill_spot_time_updated.cjs             # dry run
//   node scripts/backfill_spot_time_updated.cjs --apply     # write
//   node scripts/backfill_spot_time_updated.cjs --apply --limit=200
//
// Deploy the Spot edit Functions first; an edit between the backfill and that
// deploy would leave the date behind again.
//
// Every write runs `updateSpotFieldsOnWrite`. It does not rebuild community
// pages for this field, but it geocodes a Spot that still has no usable
// address and checks a Spot without `duplicate_check` for duplicates. The dry
// run counts both. Use --limit to spread the writes.
//
// Uses gcloud Application Default Credentials; see lib/firebase-admin-app.cjs.
// Against the emulator, set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT.
// Tests: node --test scripts/backfill_spot_time_updated.test.cjs, and
// `npm run test:emulator:spot-edits` for the Firestore run.

const path = require("node:path");

const PAGE_SIZE = 500;

/** Reads a Timestamp, or the plain map that some scripts stored instead. */
function toMillis(value) {
  if (!value || typeof value !== "object") return 0;
  if (typeof value.toMillis === "function") return value.toMillis();
  const seconds = value.seconds ?? value._seconds;
  const nanoseconds = value.nanoseconds ?? value._nanoseconds ?? 0;
  return Number.isFinite(seconds) ? seconds * 1000 + Math.floor(nanoseconds / 1e6) : 0;
}

/** `spots/typesense` and `spots/run-*` are control documents, not Spots. */
function isSpotDocument(id) {
  return id !== "typesense" && !id.startsWith("run-");
}

/**
 * When an approved edit reached its Spot. A voted or reviewed edit was applied
 * at `decision_at`, which can be days after the person sent it.
 */
function appliedEditMillis(edit) {
  if (edit?.approved !== true) return 0;
  const decided = toMillis(edit.decision_at);
  if (decided > 0) return decided;
  const sent = toMillis(edit.timestamp);
  if (sent > 0) return sent;
  return Number.isFinite(edit.timestamp_raw_ms) ? edit.timestamp_raw_ms : 0;
}

/**
 * The date a Spot should have and where it comes from, or null when the stored
 * date is already right.
 */
function plannedTimeUpdated({ spot, latestEditMillis = 0, documentCreatedMillis = 0 }) {
  const stored = toMillis(spot.time_updated);
  const candidates = [
    ["updated_at", toMillis(spot.updated_at)],
    ["edit_history", latestEditMillis],
    ["time_created", toMillis(spot.time_created)],
  ].filter(([, millis]) => millis > 0);
  if (stored === 0 && candidates.length === 0 && documentCreatedMillis > 0) {
    candidates.push(["document_created", documentCreatedMillis]);
  }
  let best = null;
  for (const [source, millis] of candidates) {
    if (!best || millis > best.millis) best = { source, millis };
  }
  return best && best.millis > stored ? best : null;
}

/** Mirrors `_hasUsableAddress` in functions/src/spotFunctions.ts. */
function hasUsableAddress(address) {
  const filled = (value) => typeof value === "string" && value.trim() !== "";
  return Boolean(
    ["formatted", "formattedLocal", "locality", "localityLocal", "sublocality", "sublocalityLocal"]
      .some((field) => filled(address?.[field]))
      || filled(address?.region?.name)
      || filled(address?.region?.localName)
      || (address?.country?.code && address?.country?.name),
  );
}

async function latestAppliedEdits(db) {
  const latest = new Map();
  let last = null;
  for (;;) {
    let query = db.collectionGroup("edits")
      .orderBy("__name__")
      .select("approved", "decision_at", "timestamp", "timestamp_raw_ms")
      .limit(PAGE_SIZE);
    if (last) query = query.startAfter(last);
    const page = await query.get();
    for (const doc of page.docs) {
      const target = doc.ref.parent.parent;
      if (target?.parent.id !== "spots") continue;
      const millis = appliedEditMillis(doc.data());
      if (millis > (latest.get(target.id) ?? 0)) latest.set(target.id, millis);
    }
    if (page.size < PAGE_SIZE) return latest;
    last = page.docs[page.docs.length - 1];
  }
}

async function backfill({ db, Timestamp, apply, limit = Infinity, log = console.log }) {
  const latestEdits = await latestAppliedEdits(db);
  const summary = {
    spots: 0,
    alreadyRight: 0,
    emptyPlaceholders: 0,
    withoutAnyDate: 0,
    toWrite: 0,
    written: 0,
    changedMeanwhile: 0,
    bySource: {},
    writesThatGeocode: 0,
    writesThatCheckDuplicates: 0,
  };
  let last = null;
  for (;;) {
    let query = db.collection("spots")
      .orderBy("__name__")
      .select(
        "name", "address", "duplicate_check.status",
        "time_updated", "updated_at", "time_created",
      )
      .limit(PAGE_SIZE);
    if (last) query = query.startAfter(last);
    const page = await query.get();

    for (const doc of page.docs) {
      if (!isSpotDocument(doc.id)) continue;
      const spot = doc.data();
      // A new Spot is empty until its CREATE edit is applied and dates it.
      if (!spot.name) {
        summary.emptyPlaceholders += 1;
        continue;
      }
      summary.spots += 1;
      const planned = plannedTimeUpdated({
        spot,
        latestEditMillis: latestEdits.get(doc.id),
        documentCreatedMillis: doc.createTime?.toMillis(),
      });
      if (!planned) {
        if (toMillis(spot.time_updated) > 0) summary.alreadyRight += 1;
        else summary.withoutAnyDate += 1;
        continue;
      }
      if (summary.toWrite >= limit) continue;

      summary.toWrite += 1;
      summary.bySource[planned.source] = (summary.bySource[planned.source] ?? 0) + 1;
      if (!hasUsableAddress(spot.address)) summary.writesThatGeocode += 1;
      if (!spot.duplicate_check) summary.writesThatCheckDuplicates += 1;
      if (!apply) continue;

      try {
        // The precondition keeps an edit that lands during the run: its newer
        // date must not be replaced by the one planned from the older read.
        await doc.ref.update(
          { time_updated: Timestamp.fromMillis(planned.millis) },
          { lastUpdateTime: doc.updateTime },
        );
        summary.written += 1;
      } catch (error) {
        if (error.code !== 9 && error.code !== 5) throw error;
        summary.changedMeanwhile += 1;
        log(`skip ${doc.id}: it changed during the run, run the script again`);
      }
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

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const limit = readLimit(args);
  const admin = require("firebase-admin");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" });
  } else {
    require(path.resolve(__dirname, "lib/firebase-admin-app.cjs")).initAdminApp(admin);
  }
  const { projectId } = admin.app().options;
  console.log(`${apply ? "Applying" : "Dry run"} on ${projectId}`);
  const summary = await backfill({
    db: admin.firestore(),
    Timestamp: admin.firestore.Timestamp,
    apply,
    limit,
  });
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  appliedEditMillis,
  backfill,
  hasUsableAddress,
  plannedTimeUpdated,
  readLimit,
  toMillis,
};
