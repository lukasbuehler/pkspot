const admin = require("firebase-admin");

const projectCandidates = [
  process.env.GCLOUD_PROJECT,
  process.env.GOOGLE_CLOUD_PROJECT,
  process.env.FIREBASE_PROJECT,
].filter(Boolean);

if (new Set(projectCandidates).size > 1) {
  console.error(
    `Conflicting Firebase project variables: ${[...new Set(projectCandidates)].join(", ")}.`
  );
  process.exit(1);
}

const projectId = projectCandidates[0];

if (!projectId) {
  console.error(
    "Set GCLOUD_PROJECT, GOOGLE_CLOUD_PROJECT, or FIREBASE_PROJECT before requesting a community rebuild."
  );
  process.exit(1);
}

admin.initializeApp({ projectId });

const db = admin.firestore();
const { FieldValue } = admin.firestore;

async function main() {
  const triggerRef = db
    .collection("maintenance")
    .doc("run-rebuild-community-pages");
  // rebuildAllCommunityPages is an onDocumentCreated trigger and leaves the
  // completed document in place. Refuse to replace a pending or running rebuild,
  // and condition deletion on the observed updateTime before creating a new doc.
  const existing = await triggerRef.get();
  if (existing.exists) {
    const status = existing.data()?.status;
    if (status !== "DONE" && status !== "FAILED") {
      throw new Error(
        `Community rebuild is already in progress (status: ${status ?? "PENDING"}).`
      );
    }
    await triggerRef.delete({ lastUpdateTime: existing.updateTime });
  }
  await triggerRef.create({
    requested_at: FieldValue.serverTimestamp(),
    requested_by: "request_community_rebuild.js",
  });

  console.log(
    `Requested community page rebuild for ${projectId}. Watch maintenance/run-rebuild-community-pages for status DONE.`
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => {
    void admin.app().delete();
  });
