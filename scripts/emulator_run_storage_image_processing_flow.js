const assert = require("node:assert/strict");
const path = require("node:path");
const admin = require("firebase-admin");
const { deleteApp, initializeApp } = require("firebase/app");
const { CustomProvider, initializeAppCheck } = require("firebase/app-check");
const {
  connectAuthEmulator,
  getAuth,
  signInWithCustomToken,
} = require("firebase/auth");
const {
  connectFunctionsEmulator,
  getFunctions,
  httpsCallable,
} = require("firebase/functions");
const sharp = require("../functions/node_modules/sharp");

if (!process.env.FIREBASE_STORAGE_EMULATOR_HOST) {
  throw new Error(
    "Refusing to run image processing tests without FIREBASE_STORAGE_EMULATOR_HOST."
  );
}

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    "Refusing to run image processing tests without FIRESTORE_EMULATOR_HOST."
  );
}

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-pkspot";

const PROJECT_ID = process.env.GCLOUD_PROJECT;
const STORAGE_BUCKET = `${PROJECT_ID}.appspot.com`;
const ORIGINAL_IMAGE = path.resolve(
  __dirname,
  "../src/assets/events/swissjam/swissjam0.jpg"
);
const SIZES = [200, 400, 800];
const ARCHIVE_PREFIX = "resized_originals";
const PROFILE_CACHE_CONTROL = "public, max-age=31536000";

admin.initializeApp({
  projectId: PROJECT_ID,
  storageBucket: STORAGE_BUCKET,
});

const bucket = admin.storage().bucket();
const db = admin.firestore();
let clientApp;

async function createAdminCallables(uid) {
  await admin.auth().createUser({ uid });
  await db.doc(`users/${uid}`).set({ is_admin: true });
  clientApp = initializeApp(
    {
      apiKey: "demo-api-key",
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
      storageBucket: STORAGE_BUCKET,
    },
    `media-moderation-admin-${Date.now()}`
  );
  // The Functions emulator decodes synthetic App Check JWTs locally. Keep
  // production enforcement enabled while exercising the actual callable SDK.
  initializeAppCheck(clientApp, { provider: new CustomProvider({
    getToken: async () => ({
      token: [
        Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url"),
        Buffer.from(JSON.stringify({ sub: "emulator-test-app", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url"),
        "emulator-only",
      ].join("."),
      expireTimeMillis: Date.now() + 3600000,
    }),
  }) });
  const auth = getAuth(clientApp);
  const [authHost, authPort] = process.env.FIREBASE_AUTH_EMULATOR_HOST.split(":");
  connectAuthEmulator(auth, `http://${authHost}:${authPort}`, {
    disableWarnings: true,
  });
  await signInWithCustomToken(auth, await admin.auth().createCustomToken(uid));

  const functions = getFunctions(clientApp, "europe-west1");
  connectFunctionsEmulator(functions, "127.0.0.1", 5001);
  return {
    markSafe: httpsCallable(functions, "markMediaUploadSafe"),
    markFalsePositive: httpsCallable(functions, "markMediaUploadFalsePositive"),
    createIncident: httpsCallable(functions, "createSafetyIncident"),
    getPreview: httpsCallable(functions, "getModerationMediaPreview"),
    updateIncident: httpsCallable(functions, "updateSafetyIncident"),
    beginSubmission: httpsCallable(functions, "beginSpotMediaSubmission"),
    failTransfers: httpsCallable(functions, "failSpotMediaSubmissionUploads"),
    cleanup: httpsCallable(functions, "cleanupAllOrphanedMedia"),
  };
}

async function assertCallableRejected(operation, expectedCode) {
  try {
    await operation();
  } catch (error) {
    assert.equal(error.code, expectedCode);
    return;
  }
  assert.fail(`Callable should have failed with ${expectedCode}`);
}

async function waitForFile(filePath, timeoutMs = 60_000) {
  const startedAt = Date.now();
  const file = bucket.file(filePath);

  while (Date.now() - startedAt < timeoutMs) {
    const [exists] = await file.exists();
    if (exists) return file;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for ${filePath}`);
}

async function waitForDeletedDoc(docRef, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await docRef.get();
    if (!snapshot.exists) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for ${docRef.path} to be deleted`);
}

async function waitForSpotPhotos(spotId, expectedCount, expectedEditCount = 1) {
  const start = Date.now();
  while (Date.now() - start < 60000) {
    const [spot, edits] = await Promise.all([
      db.doc(`spots/${spotId}`).get(), db.collection(`spots/${spotId}/edits`).get(),
    ]);
    if (spot.get("media")?.length === expectedCount && edits.size === expectedEditCount &&
        edits.docs.every((edit) => edit.get("approved"))) return edits;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${expectedCount} photos on ${spotId}`);
}

async function testSpotMediaSubmissions(callables, suffix) {
  const uid = "media-moderation-admin";
  async function upload(spotId, id, decision = "allow") {
    await bucket.upload(ORIGINAL_IMAGE, {
      destination: `media_intake/${uid}/${id}/${id}.jpg`, resumable: false,
      metadata: { contentType: "image/jpeg", metadata: {
        uid, upload_id: id, destination_folder: "spot_pictures", destination_filename: id,
        target_kind: "spot", target_id: spotId, emulator_safety_result: decision,
      } },
    });
  }
  console.log("Checking one submission produces one edit for two independently scanned photos...");
  const spotId = `submission-${suffix}`;
  const ids = [`batch-first-${suffix}`, `batch-second-${suffix}`];
  await db.doc(`spots/${spotId}`).set({ media: [], source: "pkspot" });
  const payload = { submission_id: `batch-${suffix}`, spot_id: spotId, upload_ids: ids };
  await callables.beginSubmission(payload);
  await callables.beginSubmission(payload); // A retried reservation is idempotent.
  await Promise.all(ids.map((id) => upload(spotId, id)));
  const edits = await waitForSpotPhotos(spotId, 2);
  assert.equal(edits.docs[0].get("data.media").length, 2);
  await Promise.all(ids.map((id) => waitForReviewStatus(id, "approved")));
  // Repeated terminal snapshots must not create another edit or lose siblings.
  await db.doc(`media_upload_status/${ids[0]}`).update({ replay_test: true });
  await waitForSpotPhotos(spotId, 2);
  await assertCallableRejected(() => callables.cleanup({}), "functions/failed-precondition");
  await waitForFile(`spot_pictures/${ids[0]}_800x800.jpg`);

  console.log("Checking failed transfers and held photos do not block approved siblings...");
  const mixedSpot = `mixed-submission-${suffix}`;
  const mixedIds = [`batch-safe-${suffix}`, `batch-held-${suffix}`, `batch-failed-${suffix}`];
  await db.doc(`spots/${mixedSpot}`).set({ media: [], source: "pkspot" });
  await callables.beginSubmission({ submission_id: `mixed-${suffix}`, spot_id: mixedSpot, upload_ids: mixedIds });
  await Promise.all([
    upload(mixedSpot, mixedIds[0]), upload(mixedSpot, mixedIds[1], "needs_review"),
    callables.failTransfers({ upload_ids: [mixedIds[2]] }),
  ]);
  await waitForSpotPhotos(mixedSpot, 1);
  await waitForReviewStatus(mixedIds[1], "needs_review");
  await callables.markSafe({ review_id: mixedIds[1] });
  await waitForSpotPhotos(mixedSpot, 2, 2);
  await assertCallableRejected(() => callables.failTransfers({ upload_ids: [`moderated-${suffix}`] }),
    "functions/permission-denied");

  console.log("Checking abandoned transfers expire and delayed approvals remain recoverable...");
  const abandonedSpot = `abandoned-submission-${suffix}`;
  const abandonedIds = [`batch-ready-${suffix}`, `batch-late-${suffix}`];
  await db.doc(`spots/${abandonedSpot}`).set({ media: [], source: "pkspot" });
  const reservation = await callables.beginSubmission({
    submission_id: `abandoned-${suffix}`, spot_id: abandonedSpot, upload_ids: abandonedIds,
  });
  await upload(abandonedSpot, abandonedIds[0]);
  await waitForReviewStatus(abandonedIds[0], "approved");
  // Published status follows the review update; wait before simulating age.
  const ready = db.doc(`media_upload_status/${abandonedIds[0]}`);
  const statusWaitStart = Date.now();
  while ((await ready.get()).get("status") !== "published") {
    if (Date.now() - statusWaitStart > 60000) throw new Error("Timed out waiting for upload publication");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const old = admin.firestore.Timestamp.fromMillis(Date.now() - 2 * 3600000);
  await db.doc(`spot_media_submissions/${reservation.data.submission_id}`).update({ created_at: old });
  await db.doc(`media_upload_status/${abandonedIds[1]}`).update({ updated_at: old });
  // Scheduled Functions do not run on a clock in the emulator. Invoke the
  // real compiled handler against the same isolated emulator database.
  const maintenanceAdmin = require("../functions/node_modules/firebase-admin");
  const maintenanceApp = maintenanceAdmin.initializeApp({ projectId: PROJECT_ID });
  try {
    const { expireSpotMediaSubmissions } = require("../functions/lib/functions/src/spotMediaSubmissionFunctions");
    await expireSpotMediaSubmissions.run({});
    await waitForSpotPhotos(abandonedSpot, 1);
    await upload(abandonedSpot, abandonedIds[1]);
    await waitForSpotPhotos(abandonedSpot, 2, 2);
  } finally {
    await maintenanceApp.delete();
  }
}

function getDerivativePath(originalPath, size) {
  return originalPath.includes(".")
    ? originalPath.replace(/(\.[^.]+)$/, `_${size}x${size}$1`)
    : `${originalPath}_${size}x${size}`;
}

async function assertOriginalArchived(
  originalPath,
  expectedMetadata,
  expectedCacheControl
) {
  const archivedFile = await waitForFile(`${ARCHIVE_PREFIX}/${originalPath}`);
  const [archivedMetadata] = await archivedFile.getMetadata();

  assert.equal(archivedMetadata.contentType, "image/jpeg");
  assert.equal(
    archivedMetadata.metadata.firebaseStorageDownloadTokens,
    expectedMetadata.firebaseStorageDownloadTokens
  );
  assert.equal(archivedMetadata.metadata.uid, expectedMetadata.uid);
  if (expectedCacheControl) {
    assert.equal(archivedMetadata.cacheControl, expectedCacheControl);
  }

  const [originalStillExists] = await bucket.file(originalPath).exists();
  assert.equal(originalStillExists, false);
}

// The moderation Function writes the "approved" review status before it
// deletes the intake upload, so an intake file can outlive that status briefly.
async function waitForFileMissing(filePath, timeoutMs = 15_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const [exists] = await bucket.file(filePath).exists();
    if (!exists) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.fail(`${filePath} should not exist`);
}

async function assertFileMissing(filePath) {
  const [exists] = await bucket.file(filePath).exists();
  assert.equal(exists, false, `${filePath} should not exist`);
}

async function waitForReviewStatus(reviewId, status, timeoutMs = 60_000) {
  const startedAt = Date.now();
  const reviewRef = db.collection("media_upload_reviews").doc(reviewId);

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await reviewRef.get();
    if (snapshot.exists && snapshot.data().status === status) {
      return snapshot;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for media_upload_reviews/${reviewId}=${status}`);
}

async function waitForIncident(reviewPath, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await db
      .collection("safety_incidents")
      .where("review_path", "==", reviewPath)
      .get();
    if (!snapshot.empty) {
      return snapshot.docs[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for csam incident for ${reviewPath}`);
}

async function waitForMediaReport(reviewPath, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await db
      .collection("reports")
      .where("review_path", "==", reviewPath)
      .get();
    if (!snapshot.empty) {
      return snapshot.docs[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for media report for ${reviewPath}`);
}

async function waitForAuditedReview(storagePath, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await db
      .collection("media_upload_reviews")
      .where("audited_path", "==", storagePath)
      .get();
    if (!snapshot.empty) {
      return snapshot.docs[0];
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(`Timed out waiting for audited review for ${storagePath}`);
}

async function assertDerivative(
  originalPath,
  size,
  expectedMetadata,
  originalMinDimension
) {
  const derivativePath = getDerivativePath(originalPath, size);
  const file = await waitForFile(derivativePath);
  const [bytes] = await file.download();
  const [metadata] = await file.getMetadata();
  const imageMetadata = await sharp(bytes).metadata();

  assert.equal(metadata.contentType, "image/jpeg");
  assert.equal(
    metadata.metadata.firebaseStorageDownloadTokens,
    expectedMetadata.firebaseStorageDownloadTokens
  );
  assert.equal(metadata.metadata.uid, expectedMetadata.uid);
  assert.equal(
    Math.min(imageMetadata.width, imageMetadata.height),
    Math.min(size, originalMinDimension)
  );

  return derivativePath;
}

async function assertDerivativesForOriginal(originalPath, customMetadata) {
  const originalMinDimension = await getOriginalMinDimension();
  const derivativePaths = [];

  for (const size of SIZES) {
    derivativePaths.push(
      await assertDerivative(
        originalPath,
        size,
        customMetadata,
        originalMinDimension
      )
    );
  }

  return derivativePaths;
}

async function getOriginalMinDimension() {
  const originalMetadata = await sharp(ORIGINAL_IMAGE).metadata();
  return Math.min(originalMetadata.width, originalMetadata.height);
}

async function main() {
  const suffix = `${Date.now()}-${Math.round(Math.random() * 1_000_000)}`;
  const uid = "image-processing-uploader";
  const customMetadata = {
    uid,
    firebaseStorageDownloadTokens: `test-token-${suffix}`,
  };
  const originalPath = `spot_pictures/${suffix}.jpg`;

  console.log("Checking spot image upload derivatives and archiving...");
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: originalPath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: customMetadata,
    },
  });

  const derivativePaths = await assertDerivativesForOriginal(
    originalPath,
    customMetadata
  );
  await assertOriginalArchived(originalPath, customMetadata);

  console.log("Checking moderated intake approval promotes image before resizing...");
  const moderatedUploadId = `moderated-${suffix}`;
  const moderatedIntakePath = `media_intake/${uid}/${moderatedUploadId}/${moderatedUploadId}.jpg`;
  const moderatedApprovedPath = `spot_pictures/${moderatedUploadId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: moderatedIntakePath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: {
        uid,
        upload_id: moderatedUploadId,
        destination_folder: "spot_pictures",
        destination_filename: moderatedUploadId,
        target_kind: "post",
      },
    },
  });
  const moderatedReview = await waitForReviewStatus(moderatedUploadId, "approved");
  assert.equal(moderatedReview.data().approved_path, moderatedApprovedPath);
  assert.equal(moderatedReview.data().scan_result.reason, undefined);
  await waitForFileMissing(moderatedIntakePath);
  await assertDerivativesForOriginal(moderatedApprovedPath, {
    uid,
    upload_id: moderatedUploadId,
    moderated: "true",
  });
  await assertOriginalArchived(moderatedApprovedPath, {
    uid,
    upload_id: moderatedUploadId,
    moderated: "true",
  });

  console.log("Checking organization logo approval and derivatives...");
  const organizationUploadId = `organization-${suffix}`;
  const organizationId = `organization-${suffix}`;
  const organizationIntakePath =
    `media_intake/${uid}/${organizationUploadId}/${organizationUploadId}.jpg`;
  const organizationApprovedPath =
    `organization_media/${organizationId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: organizationIntakePath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: {
        uid,
        upload_id: organizationUploadId,
        destination_folder: "organization_media",
        destination_filename: organizationId,
        target_kind: "organization",
        target_id: organizationId,
      },
    },
  });
  const organizationReview = await waitForReviewStatus(
    organizationUploadId,
    "approved"
  );
  assert.equal(
    organizationReview.data().approved_path,
    organizationApprovedPath
  );
  assert.equal(organizationReview.data().target_kind, "organization");
  assert.equal(organizationReview.data().target_id, organizationId);
  await waitForFileMissing(organizationIntakePath);
  await assertDerivativesForOriginal(organizationApprovedPath, {
    uid,
    upload_id: organizationUploadId,
    moderated: "true",
  });
  await assertOriginalArchived(organizationApprovedPath, {
    uid,
    upload_id: organizationUploadId,
    moderated: "true",
  });

  console.log("Checking audit records approved legacy media for the stream...");
  const mediaAuditDoc = db
    .collection("maintenance")
    .doc("run-audit-media-moderation");
  await mediaAuditDoc.set({
    requestedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await waitForDeletedDoc(mediaAuditDoc);
  const auditedReview = await waitForAuditedReview(
    `${ARCHIVE_PREFIX}/${moderatedApprovedPath}`
  );
  assert.equal(auditedReview.data().status, "approved");
  assert.equal(auditedReview.data().scan_result.decision, "allow");
  assert.equal(auditedReview.data().scan_result.reason, undefined);
  assert.equal(
    auditedReview.data().approved_path,
    `${ARCHIVE_PREFIX}/${moderatedApprovedPath}`
  );

  console.log("Checking reportable safety matches stay quarantined and create incidents...");
  const blockedUploadId = `blocked-${suffix}`;
  const blockedIntakePath = `media_intake/${uid}/${blockedUploadId}/${blockedUploadId}.jpg`;
  const blockedApprovedPath = `spot_pictures/${blockedUploadId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: blockedIntakePath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: {
        uid,
        upload_id: blockedUploadId,
        destination_folder: "spot_pictures",
        destination_filename: blockedUploadId,
        target_kind: "post",
        emulator_safety_result: "reportable_match",
      },
    },
  });
  const blockedReview = await waitForReviewStatus(blockedUploadId, "blocked");
  assert.equal(blockedReview.data().scan_result.decision, "reportable_match");
  const blockedReviewPath = `media_upload_reviews/${blockedUploadId}`;
  const blockedIncident = await waitForIncident(blockedReviewPath);
  const blockedReport = await waitForMediaReport(blockedReviewPath);
  assert.equal(blockedReport.data().source, "scanner");
  assert.equal(blockedReport.data().reason, "known_csam_match");
  assert.equal(blockedReport.data().media.storage_path, blockedIntakePath);
  await waitForFile(blockedIntakePath);
  await assertFileMissing(blockedApprovedPath);

  console.log("Checking administrator review releases ordinary Vision flags only...");
  const callables = await createAdminCallables("media-moderation-admin");
  await testSpotMediaSubmissions(callables, suffix);
  await assertCallableRejected(
    () => callables.getPreview({ review_id: blockedUploadId }),
    "functions/failed-precondition"
  );
  await assertCallableRejected(
    () => callables.markSafe({ review_id: blockedUploadId }),
    "functions/failed-precondition"
  );
  await assertCallableRejected(
    () =>
      callables.updateIncident({
        incident_id: blockedIncident.id,
        status: "closed",
        classification: "csea",
        uk_link: "yes",
        retention_state: "reporting_hold",
        reporting_route: "nca_csea_irp",
        reporting_status: "preparing",
        runbook: {
          evidence_preserved: true,
          access_restricted: true,
          context_collected: false,
          uk_link_assessed: true,
          reporting_route_assessed: true,
          external_action_recorded: false,
        },
      }),
    "functions/failed-precondition"
  );
  const incidentUpdate = await callables.updateIncident({
    incident_id: blockedIncident.id,
    status: "reported",
    classification: "csea",
    uk_link: "yes",
    retention_state: "reporting_hold",
    reporting_route: "nca_csea_irp",
    reporting_status: "submitted",
    runbook: {
      evidence_preserved: true,
      access_restricted: true,
      context_collected: true,
      uk_link_assessed: true,
      reporting_route_assessed: true,
      external_action_recorded: true,
    },
    containment_summary: "Upload remained quarantined.",
    reporting_decision_summary:
      "Detected and unreported CSEA with a UK link.",
    external_report_reference: "NCA-TEST-REFERENCE",
  });
  assert.equal(incidentUpdate.data.ok, true);
  const updatedIncident = await db
    .collection("safety_incidents")
    .doc(blockedIncident.id)
    .get();
  assert.equal(updatedIncident.data().reporting_status, "submitted");
  assert.equal(
    updatedIncident.data().external_report_reference,
    "NCA-TEST-REFERENCE"
  );
  assert.ok(updatedIncident.data().external_reported_at);

  const reviewUploadId = `manual-review-${suffix}`;
  const reviewIntakePath =
    `media_intake/${uid}/${reviewUploadId}/${reviewUploadId}.jpg`;
  const reviewApprovedPath = `spot_pictures/${reviewUploadId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: reviewIntakePath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: {
        uid,
        upload_id: reviewUploadId,
        destination_folder: "spot_pictures",
        destination_filename: reviewUploadId,
        target_kind: "post",
        emulator_safety_result: "block",
      },
    },
  });
  await waitForReviewStatus(reviewUploadId, "needs_review");
  await waitForMediaReport(`media_upload_reviews/${reviewUploadId}`);
  const releaseResult = await callables.markSafe({ review_id: reviewUploadId });
  assert.equal(releaseResult.data.ok, true);
  const releasedReview = await waitForReviewStatus(reviewUploadId, "approved");
  assert.equal(releasedReview.data().manual_review.decision, "safe");
  assert.equal(
    releasedReview.data().manual_review.reviewed_by,
    "media-moderation-admin"
  );
  assert.equal(releasedReview.data().approved_path, reviewApprovedPath);
  await waitForFileMissing(reviewIntakePath);
  await waitForFile(`${ARCHIVE_PREFIX}/${reviewApprovedPath}`);
  const resolvedReport = await db
    .collection("reports")
    .doc(`scanner_${reviewUploadId}`)
    .get();
  assert.equal(resolvedReport.data().status, "resolved");
  assert.equal(resolvedReport.data().moderation_resolution, "manual_safe");

  console.log("Checking exact re-uploads fold into one moderation decision...");
  const duplicateTarget = `dup-target-${suffix}`;
  const uploadHeld = async (uploadId) => {
    await bucket.upload(ORIGINAL_IMAGE, {
      destination: `media_intake/${uid}/${uploadId}/${uploadId}.jpg`,
      resumable: false,
      metadata: {
        contentType: "image/jpeg",
        metadata: {
          uid,
          upload_id: uploadId,
          destination_folder: "spot_pictures",
          destination_filename: uploadId,
          target_kind: "post",
          target_id: duplicateTarget,
          emulator_safety_result: "block",
        },
      },
    });
    return waitForReviewStatus(uploadId, "needs_review");
  };
  const originalHeldId = `held-original-${suffix}`;
  const duplicateHeldId = `held-duplicate-${suffix}`;
  await uploadHeld(originalHeldId);
  await waitForMediaReport(`media_upload_reviews/${originalHeldId}`);
  const duplicateHeld = await uploadHeld(duplicateHeldId);
  assert.equal(
    duplicateHeld.data().duplicate_of,
    `media_upload_reviews/${originalHeldId}`
  );
  assert.equal(
    (await db.doc(`reports/scanner_${duplicateHeldId}`).get()).exists,
    false,
    "an exact re-upload must not open a second scanner report"
  );
  const heldStatus = await db.doc(`media_upload_status/${duplicateHeldId}`).get();
  assert.equal(heldStatus.data().status, "failed");
  assert.equal(heldStatus.data().held_for_review, true);

  await callables.markSafe({ review_id: originalHeldId });
  await waitForReviewStatus(originalHeldId, "approved");
  const closedDuplicate = await waitForReviewStatus(duplicateHeldId, "dismissed");
  assert.equal(closedDuplicate.data().manual_review.decision, "duplicate");
  const closedStatus = await db.doc(`media_upload_status/${duplicateHeldId}`).get();
  assert.equal(closedStatus.data().status, "failed");
  assert.equal(closedStatus.data().held_for_review, false);
  const originalStatus = await db.doc(`media_upload_status/${originalHeldId}`).get();
  assert.equal(originalStatus.data().status, "published");
  assert.equal(originalStatus.data().held_for_review, false);

  console.log("Checking reconciliation of legacy false scan failures...");
  const staleUploadId = `stale-approved-${suffix}`;
  const staleDestinationFilename = `released-${suffix}`;
  const staleIntakePath =
    `media_intake/${uid}/${staleUploadId}/${staleUploadId}.jpg`;
  const staleApprovedPath =
    `spot_pictures/${staleDestinationFilename}.jpg`;
  const staleArchivedPath =
    `${ARCHIVE_PREFIX}/${staleApprovedPath}`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: staleApprovedPath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      metadata: {
        uid,
        upload_id: staleUploadId,
        moderated: "true",
      },
    },
  });
  await waitForFile(staleArchivedPath);
  const staleDisplayPath =
    `spot_pictures/${staleDestinationFilename}_800x800.jpg`;
  await waitForFile(staleDisplayPath);
  await db.collection("media_upload_reviews").doc(staleUploadId).set({
    status: "scan_failed",
    source: "upload",
    uid,
    target_kind: "spot",
    target_id: "test-spot",
    intake_path: staleIntakePath,
    content_type: "image/jpeg",
    destination_folder: "spot_pictures",
    destination_filename: staleDestinationFilename,
    failure_reason:
      'Cannot use "undefined" as a Firestore value (found in field "scan_result.reason").',
    created_at: admin.firestore.FieldValue.serverTimestamp(),
    completed_at: admin.firestore.FieldValue.serverTimestamp(),
  });

  const unresolvedUploadId = `unresolved-${suffix}`;
  await db.collection("media_upload_reviews").doc(unresolvedUploadId).set({
    status: "scan_failed",
    source: "upload",
    uid,
    intake_path:
      `media_intake/${uid}/${unresolvedUploadId}/${unresolvedUploadId}.jpg`,
    content_type: "image/jpeg",
    destination_folder: "spot_pictures",
    destination_filename: unresolvedUploadId,
    failure_reason:
      'Cannot use "undefined" as a Firestore value (found in field "scan_result.reason").',
  });
  await assertCallableRejected(
    () => callables.getPreview({ review_id: unresolvedUploadId }),
    "functions/not-found"
  );

  const reconciliationDoc = db
    .collection("maintenance")
    .doc("run-reconcile-published-media-reviews");
  await reconciliationDoc.set({
    requestedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await waitForDeletedDoc(reconciliationDoc);
  const reconciledReview = await waitForReviewStatus(staleUploadId, "approved");
  assert.equal(reconciledReview.data().approved_path, staleDisplayPath);
  assert.equal(reconciledReview.data().scan_result.decision, "allow");
  assert.equal(reconciledReview.data().failure_reason, undefined);
  assert.equal(
    reconciledReview.data().reconciliation_reason,
    "legacy_undefined_scan_reason_after_publish"
  );
  const unresolvedReview = await waitForReviewStatus(
    unresolvedUploadId,
    "scan_failed"
  );
  assert.equal(unresolvedReview.exists, true);
  const reconciliationSummary = await db
    .collection("maintenance")
    .doc("last-published-media-review-reconciliation")
    .get();
  assert.equal(reconciliationSummary.data().recovered, 1);
  assert.ok(reconciliationSummary.data().unresolved >= 1);

  console.log("Checking media intake backfill maintenance trigger...");
  const intakeBackfillDoc = db
    .collection("maintenance")
    .doc("run-process-media-intake-backfill");
  await intakeBackfillDoc.set({
    requestedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  await waitForDeletedDoc(intakeBackfillDoc);
  const intakeBackfillSummary = await db
    .collection("maintenance")
    .doc("last-media-intake-backfill")
    .get();
  assert.equal(intakeBackfillSummary.exists, true);
  assert.equal(intakeBackfillSummary.data().scan_failed, 0);

  console.log("Creating a quarantined profile upload before its replacement...");
  const oldProfileId = `false-positive-profile-${suffix}`;
  const oldProfileIntake = `media_intake/${uid}/${oldProfileId}/${oldProfileId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: oldProfileIntake, resumable: false,
    metadata: { contentType: "image/jpeg", metadata: {
      uid, upload_id: oldProfileId, destination_folder: "profile_pictures",
      destination_filename: uid, target_kind: "profile", emulator_safety_result: "block",
    } },
  });
  await waitForReviewStatus(oldProfileId, "needs_review");
  await waitForMediaReport(`media_upload_reviews/${oldProfileId}`);

  console.log("Checking extensionless profile picture derivatives and archiving...");
  const profilePath = `profile_pictures/${uid}`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: profilePath,
    resumable: false,
    metadata: {
      contentType: "image/jpeg",
      cacheControl: PROFILE_CACHE_CONTROL,
      metadata: customMetadata,
    },
  });
  const profileDerivativePaths = await assertDerivativesForOriginal(
    profilePath,
    customMetadata
  );
  await assertOriginalArchived(
    profilePath,
    customMetadata,
    PROFILE_CACHE_CONTROL
  );

  console.log("Checking false-positive dismissal preserves the replacement profile picture...");
  const profileUrl = `https://example.test/current-profile/${uid}`;
  await db.doc(`users/${uid}`).set({ profile_picture: profileUrl }, { merge: true });
  const protectedPaths = [...profileDerivativePaths, `${ARCHIVE_PREFIX}/${profilePath}`];
  const beforeObjects = await Promise.all(protectedPaths.map(async (p) => {
    const [bytes] = await bucket.file(p).download();
    const [metadata] = await bucket.file(p).getMetadata();
    return { bytes, generation: metadata.generation };
  }));
  await Promise.all([
    callables.markFalsePositive({ review_id: oldProfileId }),
    callables.markFalsePositive({ review_id: oldProfileId }),
  ]);
  const dismissed = await waitForReviewStatus(oldProfileId, "dismissed");
  assert.equal(dismissed.data().manual_review.decision, "false_positive");
  assert.equal(dismissed.data().approved_url, undefined);
  assert.equal((await db.doc(`users/${uid}`).get()).data().profile_picture, profileUrl);
  assert.equal((await db.doc(`media_upload_status/${oldProfileId}`).get()).data().status, "failed");
  assert.equal((await db.doc(`reports/scanner_${oldProfileId}`).get()).data().status, "dismissed");
  assert.equal((await db.collection("moderation_actions").where("source_path", "==", dismissed.ref.path).get()).size, 1);
  await waitForFile(oldProfileIntake);
  await assertFileMissing(profilePath);
  for (let i = 0; i < protectedPaths.length; i++) {
    const [bytes] = await bucket.file(protectedPaths[i]).download();
    const [metadata] = await bucket.file(protectedPaths[i]).getMetadata();
    assert.deepEqual(bytes, beforeObjects[i].bytes);
    assert.equal(metadata.generation, beforeObjects[i].generation);
  }
  await assertCallableRejected(() => callables.markSafe({ review_id: oldProfileId }), "functions/failed-precondition");
  await assertCallableRejected(() => callables.markFalsePositive({ review_id: blockedUploadId }), "functions/failed-precondition");

  console.log("Checking incident escalation is idempotent and holds quarantined media...");
  const escalateId = `escalate-${suffix}`;
  const escalatePath = `media_intake/${uid}/${escalateId}/${escalateId}.jpg`;
  await bucket.upload(ORIGINAL_IMAGE, {
    destination: escalatePath, resumable: false,
    metadata: { contentType: "image/jpeg", metadata: {
      uid, upload_id: escalateId, destination_folder: "spot_pictures",
      destination_filename: escalateId, target_kind: "post", emulator_safety_result: "block",
    } },
  });
  await waitForReviewStatus(escalateId, "needs_review");
  await waitForMediaReport(`media_upload_reviews/${escalateId}`);
  const escalations = await Promise.all([
    callables.createIncident({ report_path: `reports/scanner_${escalateId}` }),
    callables.createIncident({ report_path: `reports/scanner_${escalateId}` }),
  ]);
  const incidentPath = escalations[0].data.incident_path;
  assert.equal(escalations[1].data.incident_path, incidentPath);
  const incidentData = (await db.doc(incidentPath).get()).data();
  assert.equal(incidentData.classification, "undetermined");
  assert.equal(incidentData.reporting_status, "not_assessed");
  assert.equal(incidentData.storage_path, escalatePath);
  assert.ok(incidentData.sha256);
  assert.equal((await db.doc(incidentPath).collection("events").get()).size, 1);
  assert.equal((await db.doc(`media_upload_reviews/${escalateId}`).get()).data().incident_path, incidentPath);
  await assertCallableRejected(() => callables.markSafe({ review_id: escalateId }), "functions/failed-precondition");
  await assertCallableRejected(() => callables.markFalsePositive({ review_id: escalateId }), "functions/failed-precondition");
  await assertCallableRejected(() => callables.getPreview({ review_id: escalateId }), "functions/failed-precondition");
  await assertCallableRejected(() => callables.getPreview({ report_path: `reports/scanner_${escalateId}` }), "functions/failed-precondition");
  await waitForFile(escalatePath);
  await assertFileMissing(`spot_pictures/${escalateId}.jpg`);

  const manualDecisionBackfill = db.doc("maintenance/run-process-media-intake-backfill");
  await manualDecisionBackfill.set({ requestedAt: admin.firestore.FieldValue.serverTimestamp() });
  await waitForDeletedDoc(manualDecisionBackfill);
  assert.equal((await dismissed.ref.get()).data().status, "dismissed");
  assert.equal((await db.doc(`media_upload_reviews/${escalateId}`).get()).data().incident_path, incidentPath);
  await assertFileMissing(profilePath);
  await assertFileMissing(`spot_pictures/${escalateId}.jpg`);

  // Older clients cannot dismiss while a release holds the review, or bypass admin access.
  await db.doc(`media_upload_reviews/locked-${suffix}`).set({ status: "needs_review", release_in_progress: true });
  await assertCallableRejected(() => callables.markFalsePositive({ review_id: `locked-${suffix}` }), "functions/failed-precondition");
  await db.doc("users/media-moderation-admin").update({ is_admin: false });
  await assertCallableRejected(() => callables.markFalsePositive({ review_id: oldProfileId }), "functions/permission-denied");
  await assertCallableRejected(() => callables.cleanup({}), "functions/permission-denied");
  await db.doc("users/media-moderation-admin").update({ is_admin: true });

  console.log("Checking maintenance backfill creates missing derivatives for spot and profile images...");
  const missingDerivative = derivativePaths[1];
  const missingProfileDerivative = profileDerivativePaths[1];
  await bucket.file(missingDerivative).delete();
  await bucket.file(missingProfileDerivative).delete();

  const backfillDoc = db
    .collection("maintenance")
    .doc("run-backfill-storage-image-sizes");
  await backfillDoc.set({ requestedAt: admin.firestore.FieldValue.serverTimestamp() });

  await waitForDeletedDoc(backfillDoc);
  await assertDerivative(
    originalPath,
    400,
    customMetadata,
    await getOriginalMinDimension()
  );
  await assertDerivative(
    profilePath,
    400,
    customMetadata,
    await getOriginalMinDimension()
  );

  const summary = await db
    .collection("maintenance")
    .doc("last-storage-image-size-backfill")
    .get();
  assert.equal(summary.exists, true);
  assert.equal(summary.data().failed, 0);
  assert.ok(summary.data().created >= 2);

  console.log("Checking optional 1600px backfill for spot and profile images...");
  const optionalDerivative = getDerivativePath(originalPath, 1600);
  const optionalProfileDerivative = getDerivativePath(profilePath, 1600);
  await assertFileMissing(optionalDerivative);
  await assertFileMissing(optionalProfileDerivative);

  await backfillDoc.set({
    include1600: true,
    requestedAt: admin.firestore.FieldValue.serverTimestamp(),
  });

  await waitForDeletedDoc(backfillDoc);
  await assertDerivative(
    originalPath,
    1600,
    customMetadata,
    await getOriginalMinDimension()
  );
  await assertDerivative(
    profilePath,
    1600,
    customMetadata,
    await getOriginalMinDimension()
  );

  console.log("Storage image processing emulator tests passed.");
}

main()
  .catch((error) => {
    console.error("Storage image processing emulator tests failed.");
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (clientApp) {
      await deleteApp(clientApp).catch(() => undefined);
    }
    await admin.app().delete().catch(() => undefined);
  });
