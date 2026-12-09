// Rebuilds the three contributor leaderboards (`leaderboards/spots_edited`,
// `spots_created`, `media_added`) from the people who opted in.
//
// Until December 2026 every contributor was listed with name, picture and
// user ID, without asking. Since 1.3 the boards only list users with
// `leaderboard_opt_in == true` and `adult_features == true`, kept in sync by
// syncPublicUserProfileOnWrite. Run this once after deploying that Function:
// at that point nobody has opted in, so the boards become empty and fill as
// people switch "Show me on the leaderboard" on. Running it again later is
// harmless and repairs any drift.
//
//   node scripts/rebuild_leaderboards.cjs           # dry run
//   node scripts/rebuild_leaderboards.cjs --apply   # write
//
// Uses gcloud Application Default Credentials; see lib/firebase-admin-app.cjs.
// Against the emulator, set FIRESTORE_EMULATOR_HOST and GCLOUD_PROJECT.

const path = require("node:path");

/** Mirrors functions/src/leaderboards.ts. */
const BOARDS = {
  spots_edited: "spot_edits_count",
  spots_created: "spot_creates_count",
  media_added: "media_added_count",
};
const LEADERBOARD_SIZE = 50;

function countOf(user, field) {
  const value = user?.[field];
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}

function eligible(user) {
  return user?.leaderboard_opt_in === true && user?.adult_features === true;
}

function entryFor(uid, user, field) {
  const count = countOf(user, field);
  if (!eligible(user) || count === 0) return null;
  const name = typeof user.display_name === "string" && user.display_name.trim()
    ? user.display_name.trim().slice(0, 80)
    : "Anonymous";
  return {
    uid,
    display_name: name,
    ...(typeof user.profile_picture === "string" && user.profile_picture
      ? { profile_picture: user.profile_picture }
      : {}),
    count,
    spot_edits_count: countOf(user, "spot_edits_count"),
    spot_creates_count: countOf(user, "spot_creates_count"),
    media_added_count: countOf(user, "media_added_count"),
  };
}

/** Builds every board from user documents ({id, data}). */
function buildBoards(users) {
  const boards = {};
  for (const [board, field] of Object.entries(BOARDS)) {
    boards[board] = users
      .map((user) => entryFor(user.id, user.data, field))
      .filter(Boolean)
      .sort((left, right) => right.count - left.count)
      .slice(0, LEADERBOARD_SIZE);
  }
  return boards;
}

async function rebuild({ db, FieldValue, apply }) {
  const snapshot = await db.collection("users").where("leaderboard_opt_in", "==", true).get();
  const boards = buildBoards(snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() })));
  const summary = { opted_in: snapshot.size, boards: {} };
  for (const [board, entries] of Object.entries(boards)) {
    const current = await db.doc(`leaderboards/${board}`).get();
    const before = Array.isArray(current.data()?.entries) ? current.data().entries.length : 0;
    summary.boards[board] = { before, after: entries.length };
    if (apply) {
      await db.doc(`leaderboards/${board}`).set({
        entries,
        updated_at: FieldValue.serverTimestamp(),
      });
    }
  }
  return summary;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const admin = require("firebase-admin");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" });
  } else {
    require(path.resolve(__dirname, "lib/firebase-admin-app.cjs")).initAdminApp(admin);
  }
  const db = admin.firestore();
  const { projectId } = admin.app().options;
  console.log(`${apply ? "Applying" : "Dry run"} on ${projectId}`);
  const summary = await rebuild({ db, FieldValue: admin.firestore.FieldValue, apply });
  console.log(JSON.stringify(summary, null, 2));
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { buildBoards, rebuild };
