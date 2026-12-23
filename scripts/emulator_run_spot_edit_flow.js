const assert = require("node:assert/strict");
const admin = require("firebase-admin");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    "Refusing to run spot edit integration tests without FIRESTORE_EMULATOR_HOST."
  );
}

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-pkspot";

admin.initializeApp({
  projectId: process.env.GCLOUD_PROJECT,
});

const { backfill } = require("./backfill_spot_time_updated.cjs");

const db = admin.firestore();
const { Timestamp } = admin.firestore;

const USER = {
  uid: "integration-user-spot-edits",
  display_name: "Spot Edit Integration Tester",
};

const SECOND_USER = {
  uid: "integration-user-other",
  display_name: "Other Integration Tester",
};

const THIRD_USER = {
  uid: "integration-user-third",
  display_name: "Third Integration Tester",
};

const ADMIN_USER = {
  uid: "integration-admin-spot-edits",
  display_name: "Admin Integration Tester",
};

const BASE_TIME_MS = Date.UTC(2026, 0, 15, 12, 0, 0);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function resetEmulatorFirestore() {
  const collections = await db.listCollections();
  await Promise.all(collections.map((collection) => db.recursiveDelete(collection)));
}

async function waitFor(predicate, label, timeoutMs = 30000, intervalMs = 250) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    const value = await predicate();
    if (value) {
      return value;
    }
    await sleep(intervalMs);
  }

  throw new Error(`Timed out waiting for ${label}`);
}

function assertCoordinate(raw, latitude, longitude, label) {
  assert.equal(typeof raw?.lat, "number", `${label}.lat should be a number`);
  assert.equal(typeof raw?.lng, "number", `${label}.lng should be a number`);
  assert.equal(raw.lat, latitude);
  assert.equal(raw.lng, longitude);
}

function timestampAt(offsetMs) {
  return Timestamp.fromMillis(BASE_TIME_MS + offsetMs);
}

function editPayload({ type, data, offsetMs, user = USER, modificationType }) {
  return {
    type,
    timestamp: timestampAt(offsetMs),
    timestamp_raw_ms: BASE_TIME_MS + offsetMs,
    likes: 0,
    approved: false,
    user,
    data,
    ...(modificationType ? { modification_type: modificationType } : {}),
  };
}

async function createEdit(spotId, editId, payload) {
  await db
    .collection("spots")
    .doc(spotId)
    .collection("edits")
    .doc(editId)
    .set({
      ...payload,
      target_type: "spot",
      target_id: spotId,
      schema_version: 1,
    });
  return waitFor(async () => {
    const snap = await db
      .collection("spots")
      .doc(spotId)
      .collection("edits")
      .doc(editId)
      .get();
    const data = snap.data();
    return data?.approved === true ? data : null;
  }, `edit ${spotId}/${editId} approval`);
}

async function createBlockedEdit(spotId, editId, payload, expectedStatus) {
  await db.collection("spots").doc(spotId).collection("edits").doc(editId).set(payload);
  return waitFor(async () => {
    const snap = await db
      .collection("spots")
      .doc(spotId)
      .collection("edits")
      .doc(editId)
      .get();
    const data = snap.data();
    return data?.approved === false && data?.processing_status === expectedStatus
      ? data
      : null;
  }, `edit ${spotId}/${editId} blocked as ${expectedStatus}`);
}

async function getEdit(spotId, editId) {
  const snap = await db
    .collection("spots")
    .doc(spotId)
    .collection("edits")
    .doc(editId)
    .get();
  assert.equal(snap.exists, true, `Expected edit ${spotId}/${editId} to exist`);
  return snap.data();
}

async function getSpot(spotId) {
  const snap = await db.collection("spots").doc(spotId).get();
  assert.equal(snap.exists, true, `Expected spot ${spotId} to exist`);
  return snap.data();
}

async function testCreateSpotFromPlainLocation() {
  const spotId = "integration-create-plain-location";
  await db.collection("spots").doc(spotId).set({});

  await createEdit(
    spotId,
    "create",
    editPayload({
      type: "CREATE",
      offsetMs: 1000,
      data: {
        name: { en: "Integration Plain Location" },
        description: { en: "Created through a real spot edit trigger." },
        location: { latitude: 47.3769, longitude: 8.5417 },
        address: null,
        media: [],
        type: "urban landscape",
        access: "public",
        amenities: { covered: false, lit: true },
        source: "client-should-not-win",
      },
    })
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Integration Plain Location" });
  assert.equal(spot.source, "pkspot");
  assert.equal(spot.is_iconic, false);
  assertCoordinate(spot.location_raw, 47.3769, 8.5417, "spot.location_raw");
  assert.ok(spot.location, "Expected function to write a Firestore GeoPoint");
  assert.ok(spot.tile_coordinates?.z16, "Expected tile coordinates for map queries");
  assert.ok(spot.time_updated?.seconds, "Expected CREATE edits to stamp time_updated");
}

async function testCreateSpotMaterializesWithoutPlaceholder() {
  const spotId = "integration-create-without-placeholder";

  await createEdit(
    spotId,
    "create",
    editPayload({
      type: "CREATE",
      offsetMs: 1250,
      user: SECOND_USER,
      data: {
        name: { en: "Integration No Placeholder" },
        location_raw: { lat: 47.3769, lng: 8.5417 },
        address: null,
        media: [],
        type: "urban landscape",
        access: "public",
        amenities: { outdoor: true },
      },
    })
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Integration No Placeholder" });
  assertCoordinate(spot.location_raw, 47.3769, 8.5417, "spot.location_raw");
  assert.ok(spot.location, "Expected create edit to write normalized location");
  assert.ok(spot.tile_coordinates?.z16, "Expected tile coordinates for map queries");
}

async function testCreateSpotFromRawOnlyLocationAndBounds() {
  const spotId = "integration-create-raw-only-location";
  await db.collection("spots").doc(spotId).set({});

  await createEdit(
    spotId,
    "create-raw-only",
    editPayload({
      type: "CREATE",
      offsetMs: 1500,
      data: {
        name: { en: "Integration Raw Only Location" },
        location_raw: { lat: 52.52, lng: 13.405 },
        bounds_raw: [
          { lat: 52.519, lng: 13.404 },
          { lat: 52.521, lng: 13.406 },
          { lat: 52.522, lng: 13.407 },
        ],
        address: null,
        media: [],
      },
    })
  );

  const spot = await getSpot(spotId);
  assertCoordinate(spot.location_raw, 52.52, 13.405, "spot.location_raw");
  assert.deepEqual(spot.bounds_raw, [
    { lat: 52.519, lng: 13.404 },
    { lat: 52.521, lng: 13.406 },
    { lat: 52.522, lng: 13.407 },
  ]);
  assert.ok(spot.location, "Expected raw-only create to write location");
  assert.ok(Array.isArray(spot.bounds), "Expected raw-only create to write bounds");
}

async function testLocationAndBoundsMobileShapes() {
  const spotId = "integration-mobile-location-edits";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Mobile Shape Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "update-internal-geopoint-shape",
    editPayload({
      type: "UPDATE",
      offsetMs: 2000,
      data: {
        location: { _latitude: 48.2082, _longitude: 16.3738 },
        bounds: [
          { _latitude: 48.208, _longitude: 16.373 },
          { latitude: 48.209, longitude: 16.374 },
          { lat: 48.21, lng: 16.375 },
        ],
      },
      modificationType: "OVERWRITE",
    })
  );

  let spot = await getSpot(spotId);
  assertCoordinate(spot.location_raw, 48.2082, 16.3738, "spot.location_raw");
  assert.deepEqual(spot.bounds_raw, [
    { lat: 48.208, lng: 16.373 },
    { lat: 48.209, lng: 16.374 },
    { lat: 48.21, lng: 16.375 },
  ]);

  await createEdit(
    spotId,
    "update-raw-only-location",
    editPayload({
      type: "UPDATE",
      offsetMs: 3000,
      data: {
        location_raw: { lat: 46.2044, lng: 6.1432 },
        bounds_raw: [
          { lat: 46.204, lng: 6.143 },
          { lat: 46.205, lng: 6.144 },
          { lat: 46.206, lng: 6.145 },
        ],
      },
      modificationType: "OVERWRITE",
    })
  );

  spot = await getSpot(spotId);
  assertCoordinate(spot.location_raw, 46.2044, 6.1432, "spot.location_raw");
  assert.deepEqual(spot.bounds_raw, [
    { lat: 46.204, lng: 6.143 },
    { lat: 46.205, lng: 6.144 },
    { lat: 46.206, lng: 6.145 },
  ]);
  assert.ok(spot.tile_coordinates?.z16, "Expected raw-only location to update tiles");
}

async function testSourceAndSystemFieldsAreIgnoredOnUpdate() {
  const spotId = "integration-source-protection";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Protected Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    rating: 4.2,
    num_reviews: 8,
    is_iconic: false,
  });

  await createEdit(
    spotId,
    "protected-update",
    editPayload({
      type: "UPDATE",
      offsetMs: 3500,
      data: {
        source: "malicious-import",
        rating: 1,
        num_reviews: 999,
        is_iconic: true,
        name: { en: "Protected Updated" },
      },
      modificationType: "OVERWRITE",
    })
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Protected Updated" });
  assert.equal(spot.source, "pkspot");
  assert.equal(spot.rating, 4.2);
  assert.equal(spot.num_reviews, 8);
  assert.equal(spot.is_iconic, false);
}

async function testMergedAndDeletedFields() {
  const spotId = "integration-merge-delete-edits";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Merge Base", de: "Zusammenführen", fr: "Fusion" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    external_references: {
      website_url: "https://old.example",
      google_maps_place_id: "old-place",
    },
    amenities: {
      covered: false,
      lit: true,
      toilets: true,
    },
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "merge-delete",
    editPayload({
      type: "UPDATE",
      offsetMs: 4000,
      data: {
        name: { en: "Merge Updated", fr: null },
        description: { en: "Nested fields should merge and delete correctly." },
        external_references: {
          website_url: "https://new.example",
          google_maps_place_id: null,
        },
        amenities: {
          covered: true,
          toilets: null,
        },
      },
      modificationType: "OVERWRITE",
    })
  );

  const spot = await getSpot(spotId);
  assert.ok((await getEdit(spotId, "merge-delete")).applied_at, "Expected the edit to be marked applied");
  assert.deepEqual(spot.name, { en: "Merge Updated", de: "Zusammenführen" });
  assert.equal(spot.external_references.website_url, "https://new.example");
  assert.equal("google_maps_place_id" in spot.external_references, false);
  assert.equal(spot.amenities.covered, true);
  assert.equal(spot.amenities.lit, true);
  assert.equal("toilets" in spot.amenities, false);
  assert.ok(spot.updated_at, "Expected UPDATE edits to stamp updated_at");
  assert.ok(
    spot.time_updated?.isEqual(spot.updated_at),
    "Expected UPDATE edits to stamp time_updated with the same moment"
  );
}

async function testLastUpdatedFollowsOnlyAppliedEdits() {
  const spotId = "integration-last-updated";
  const spotRef = db.collection("spots").doc(spotId);
  const importedAt = timestampAt(0);
  await spotRef.set({
    name: { en: "Last Updated Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    time_updated: importedAt,
  });

  // A client cannot choose the date.
  await createEdit(
    spotId,
    "edit-with-own-date",
    editPayload({
      type: "UPDATE",
      offsetMs: 4100,
      user: SECOND_USER,
      data: { type: "park", time_updated: timestampAt(-1000) },
    })
  );
  const edited = await getSpot(spotId);
  assert.ok(
    edited.time_updated.toMillis() > importedAt.toMillis(),
    "Expected an applied edit to move time_updated forward"
  );

  await spotRef.collection("reviews").doc(USER.uid).set({
    spot: { id: spotId, name: "Last Updated Base" },
    user: USER,
    rating: 4,
  });
  const rated = await waitFor(async () => {
    const spot = await getSpot(spotId);
    return spot.num_reviews === 1 ? spot : null;
  }, "rating aggregate");
  assert.equal(rated.rating, 4);

  await spotRef.update({ recent_activity_min_30d: null });
  await sleep(1500);
  const after = await getSpot(spotId);
  assert.ok(
    after.time_updated.isEqual(edited.time_updated),
    "Ratings, activity and derived fields must not change time_updated"
  );
}

async function testRatingFollowsReviewsUntilTheLastOneIsDeleted() {
  const spotId = "integration-rating-aggregate";
  const spotRef = db.collection("spots").doc(spotId);
  await spotRef.set({ name: { en: "Rating Base" }, address: null, source: "pkspot" });
  const review = (user, rating) => spotRef.collection("reviews").doc(user.uid).set({
    spot: { id: spotId, name: "Rating Base" }, user, rating,
  });
  const ratingWith = (count) => waitFor(async () => {
    const spot = await getSpot(spotId);
    return spot.num_reviews === count ? spot : null;
  }, `${count} review(s) in the rating`);

  await review(USER, 5);
  assert.equal((await ratingWith(1)).rating, 5);
  await review(SECOND_USER, 2);
  const two = await ratingWith(2);
  assert.equal(two.rating, 3.5);
  assert.deepEqual(two.rating_histogram, { 1: 0, 2: 1, 3: 0, 4: 0, 5: 1 });

  await spotRef.collection("reviews").doc(USER.uid).delete();
  assert.equal((await ratingWith(1)).rating, 2);
  await spotRef.collection("reviews").doc(SECOND_USER.uid).delete();
  const none = await ratingWith(0);
  assert.equal(none.rating, 0, "0 means no rating; NaN breaks every reader");
  assert.deepEqual(none.rating_histogram, { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 });
}

async function testBackfillDatesOlderSpots() {
  const importedAt = timestampAt(0);
  const editedAt = timestampAt(60_000);
  const base = { address: null, source: "pkspot" };
  const ref = (id) => db.collection("spots").doc(`integration-backfill-${id}`);
  await ref("edited-import").set({
    ...base, name: { en: "Edited import" }, time_updated: importedAt, updated_at: editedAt,
  });
  await ref("history-only").set({ ...base, name: { en: "History only" } });
  // Written as already decided, so the edit trigger's stamp has to go first.
  await createEdit("integration-backfill-history-only", "old-create", editPayload({
    type: "UPDATE", offsetMs: 0, user: THIRD_USER, data: { type: "park" },
  }));
  await ref("history-only").update({
    time_updated: admin.firestore.FieldValue.delete(),
    updated_at: admin.firestore.FieldValue.delete(),
  });
  await ref("history-only").collection("edits").doc("old-create").update({ decision_at: editedAt });
  await ref("no-history").set({ ...base, name: { en: "No history" } });
  await ref("placeholder").set({});
  await db.doc("spots/typesense").set({ status: "control document" });
  await sleep(1500);

  const run = (apply) => backfill({ db, Timestamp, apply, log: () => {} });
  const dryRun = await run(false);
  assert.equal(dryRun.written, 0);
  assert.equal((await ref("history-only").get()).get("time_updated"), undefined);

  const applied = await run(true);
  assert.equal(applied.changedMeanwhile, 0);
  assert.equal(applied.written, dryRun.toWrite);
  assert.equal((await ref("edited-import").get()).get("time_updated").toMillis(), editedAt.toMillis());
  assert.equal((await ref("history-only").get()).get("time_updated").toMillis(), editedAt.toMillis());
  const untouched = await ref("no-history").get();
  assert.equal(untouched.get("time_updated").toMillis(), untouched.createTime.toMillis());
  assert.equal((await ref("placeholder").get()).get("time_updated"), undefined);
  assert.equal((await db.doc("spots/typesense").get()).get("time_updated"), undefined);

  await sleep(1500);
  assert.equal((await run(true)).toWrite, 0, "A second backfill run must have nothing to do");
}

async function testMediaAppendAndOverwrite() {
  const spotId = "integration-media-edits";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Media Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [
      {
        src: "https://example.test/old.jpg",
        type: "image",
        uid: USER.uid,
        isInStorage: false,
      },
    ],
    address: null,
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "append-media",
    editPayload({
      type: "UPDATE",
      offsetMs: 5000,
      data: {
        media: [
          {
            src: "https://example.test/old.jpg",
            type: "image",
            uid: USER.uid,
            isInStorage: false,
          },
          {
            src: "https://example.test/new.jpg",
            type: "image",
            uid: USER.uid,
            isInStorage: false,
          },
        ],
      },
    })
  );

  let spot = await getSpot(spotId);
  assert.deepEqual(
    spot.media.map((item) => item.src),
    ["https://example.test/old.jpg", "https://example.test/new.jpg"]
  );

  await createEdit(
    spotId,
    "overwrite-media",
    editPayload({
      type: "UPDATE",
      offsetMs: 6000,
      data: {
        media: [
          {
            src: "https://example.test/replacement.jpg",
            type: "image",
            uid: USER.uid,
            isInStorage: false,
          },
        ],
      },
      modificationType: "OVERWRITE",
    })
  );

  spot = await getSpot(spotId);
  assert.deepEqual(
    spot.media.map((item) => item.src),
    ["https://example.test/replacement.jpg"]
  );
}

async function testConcurrentMediaAppendsPreserveAllPhotos() {
  const spotId = "integration-concurrent-media-appends";
  const user = { uid: "integration-concurrent-uploader" };
  const existing = { src: "https://example.test/existing.jpg", type: "image", uid: user.uid };
  await db.doc(`users/${user.uid}`).set({});
  await db.doc(`spots/${spotId}`).set({ media: [existing], source: "pkspot" });
  const photos = Array.from({ length: 12 }, (_, index) => ({
    src: `https://example.test/concurrent-${index}.jpg`, type: "image", uid: user.uid,
  }));
  // A single commit starts independent Function invocations together, matching
  // simultaneous media-scanner approvals rather than sequential UI edits.
  const batch = db.batch();
  photos.forEach((photo, index) => batch.set(db.doc(`spots/${spotId}/edits/photo-${index}`), {
    ...editPayload({ type: "UPDATE", data: { media: [photo] }, user,
      offsetMs: 6500 + index, modificationType: "APPEND" }),
    target_type: "spot", target_id: spotId, schema_version: 1,
  }));
  await batch.commit();
  await waitFor(async () => {
    const edits = await db.collection(`spots/${spotId}/edits`).get();
    return edits.size === photos.length && edits.docs.every((edit) => edit.get("approved"));
  }, "concurrent photo edits", 60000);
  const spot = await getSpot(spotId);
  assert.deepEqual(new Set(spot.media.map((photo) => photo.src)),
    new Set([existing, ...photos].map((photo) => photo.src)));
  assert.equal(spot.media.length, photos.length + 1);
  const contributor = (await db.doc(`users/${user.uid}`).get()).data();
  assert.equal(contributor.media_added_count, photos.length);
}

async function testOverwriteMediaEditRecordsOnlyNewMediaInHistory() {
  const spotId = "integration-media-history-diff";
  const initialMedia = [
    {
      src: "https://example.test/history-existing-1.jpg",
      type: "image",
      uid: USER.uid,
      isInStorage: false,
    },
    {
      src: "https://example.test/history-existing-2.jpg",
      type: "image",
      uid: USER.uid,
      isInStorage: false,
    },
  ];
  const uploadedMedia = {
    src: "https://example.test/history-new-upload.jpg",
    type: "image",
    uid: USER.uid,
    isInStorage: false,
  };
  const beforeUserSnap = await db.collection("users").doc(USER.uid).get();
  const previousMediaAddedCount = beforeUserSnap.data()?.media_added_count ?? 0;

  await db.collection("spots").doc(spotId).set({
    name: { en: "Media History Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: initialMedia,
    address: null,
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "single-upload-overwrite",
    editPayload({
      type: "UPDATE",
      offsetMs: 6750,
      data: {
        media: [...initialMedia, uploadedMedia],
      },
      modificationType: "OVERWRITE",
    })
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(
    spot.media.map((item) => item.src),
    [
      "https://example.test/history-existing-1.jpg",
      "https://example.test/history-existing-2.jpg",
      "https://example.test/history-new-upload.jpg",
    ]
  );

  const edit = await getEdit(spotId, "single-upload-overwrite");
  assert.deepEqual(
    edit.prevData?.media?.map((item) => item.src),
    [
      "https://example.test/history-existing-1.jpg",
      "https://example.test/history-existing-2.jpg",
    ],
    "Overwrite media edits should retain previous media so edit history can show only newly added media."
  );

  const newMediaInHistory = edit.data.media.filter(
    (item) =>
      !edit.prevData.media.some((previousItem) => previousItem.src === item.src)
  );
  assert.deepEqual(
    newMediaInHistory.map((item) => item.src),
    ["https://example.test/history-new-upload.jpg"],
    "A single uploaded image should be counted as one added media item in history."
  );

  const userSnap = await db.collection("users").doc(USER.uid).get();
  assert.equal(
    userSnap.data()?.media_added_count,
    previousMediaAddedCount + 1,
    "Contribution counters should increment by the one newly uploaded item, not the full resulting media array."
  );
}

async function testFullSpotEditAppliesAllEditableFieldsAndKeepsHistoryData() {
  const spotId = "integration-full-edit-contract";
  const existingMedia = {
    src: "https://example.test/full-existing.jpg",
    type: "image",
    uid: USER.uid,
    isInStorage: false,
  };
  const uploadedMedia = {
    src: "https://example.test/full-new.jpg",
    type: "image",
    uid: USER.uid,
    isInStorage: false,
  };
  const prevData = {
    name: { en: "Full Base" },
    description: { en: "Old description" },
    location_raw: { lat: 47.0, lng: 8.0 },
    bounds_raw: [
      { lat: 47.0, lng: 8.0 },
      { lat: 47.001, lng: 8.001 },
    ],
    media: [existingMedia],
    external_references: {
      google_maps_place_id: "old-place",
      website_url: "https://old.example",
    },
    type: "park",
    access: "public",
    amenities: {
      indoor: false,
      outdoor: true,
      covered: false,
      lighting: false,
      wc: false,
      entry_fee: false,
    },
    slug: "full-base",
    hide_streetview: false,
  };
  const nextData = {
    name: { en: "Full Updated", de: "Voll Aktualisiert" },
    description: { en: "New description", de: "Neue Beschreibung" },
    location_raw: { lat: 47.3769, lng: 8.5417 },
    bounds_raw: [
      { lat: 47.376, lng: 8.541 },
      { lat: 47.377, lng: 8.542 },
      { lat: 47.378, lng: 8.543 },
    ],
    media: [existingMedia, uploadedMedia],
    external_references: {
      google_maps_place_id: "new-place",
      website_url: "https://new.example",
    },
    type: "parkour park",
    access: "commercial",
    amenities: {
      indoor: true,
      outdoor: true,
      covered: true,
      lighting: true,
      wc: true,
      changing_room: true,
      lockers: false,
      heated: true,
      ac: false,
      drinking_water: true,
      parking_on_site: false,
      power_outlets: true,
      maybe_overgrown: false,
      water_feature: true,
      entry_fee: true,
    },
    slug: "full-updated",
    hide_streetview: true,
  };

  await db.collection("spots").doc(spotId).set({
    ...prevData,
    location: new admin.firestore.GeoPoint(
      prevData.location_raw.lat,
      prevData.location_raw.lng
    ),
    bounds: prevData.bounds_raw.map(
      (point) => new admin.firestore.GeoPoint(point.lat, point.lng)
    ),
    address: null,
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "full-field-update",
    {
      ...editPayload({
        type: "UPDATE",
        offsetMs: 5750,
        data: nextData,
        modificationType: "OVERWRITE",
      }),
      prevData,
    }
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(spot.name, nextData.name);
  assert.deepEqual(spot.description, nextData.description);
  assertCoordinate(spot.location_raw, 47.3769, 8.5417, "spot.location_raw");
  assert.deepEqual(spot.bounds_raw, nextData.bounds_raw);
  assert.deepEqual(
    spot.media.map((item) => item.src),
    [existingMedia.src, uploadedMedia.src]
  );
  assert.deepEqual(spot.external_references, nextData.external_references);
  assert.equal(spot.type, "parkour park");
  assert.equal(spot.access, "commercial");
  assert.deepEqual(spot.amenities, nextData.amenities);
  assert.equal(spot.slug, "full-updated");
  assert.equal(spot.hide_streetview, true);
  assert.ok(spot.location, "Expected full edit to write normalized location");
  assert.ok(Array.isArray(spot.bounds), "Expected full edit to write normalized bounds");
  assert.ok(spot.tile_coordinates?.z16, "Expected full edit to update tile coordinates");

  const edit = await getEdit(spotId, "full-field-update");
  assert.deepEqual(edit.data, nextData);
  assert.deepEqual(edit.prevData.name, prevData.name);
  assert.deepEqual(edit.prevData.description, prevData.description);
  assert.deepEqual(edit.prevData.location_raw, prevData.location_raw);
  assert.deepEqual(edit.prevData.bounds_raw, prevData.bounds_raw);
  assert.deepEqual(
    edit.prevData.media.map((item) => item.src),
    [existingMedia.src],
    "Full edit history should keep the pre-edit media baseline."
  );
  assert.deepEqual(edit.prevData.external_references, prevData.external_references);
  assert.deepEqual(edit.prevData.amenities, prevData.amenities);
  assert.equal(edit.prevData.type, prevData.type);
  assert.equal(edit.prevData.access, prevData.access);
  assert.equal(edit.prevData.slug, prevData.slug);
  assert.equal(edit.prevData.hide_streetview, prevData.hide_streetview);
}

async function testEmptyMediaAppendDoesNotDeleteExistingMedia() {
  const spotId = "integration-empty-media-append";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Empty Media Append Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [
      {
        src: "https://example.test/keep.jpg",
        type: "image",
        uid: USER.uid,
        isInStorage: false,
      },
    ],
    address: null,
    source: "pkspot",
  });

  await createEdit(
    spotId,
    "empty-media-append",
    editPayload({
      type: "UPDATE",
      offsetMs: 6500,
      data: { media: [] },
    })
  );

  const spot = await getSpot(spotId);
  assert.deepEqual(
    spot.media.map((item) => item.src),
    ["https://example.test/keep.jpg"]
  );
}

async function testInvalidLocationEditDoesNotMutateSpot() {
  const spotId = "integration-invalid-location";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Invalid Location Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
  });

  await db
    .collection("spots")
    .doc(spotId)
    .collection("edits")
    .doc("invalid-location")
    .set(
      editPayload({
        type: "UPDATE",
        offsetMs: 50,
        data: { location: { latitude: "47.1", longitude: 8.1 } },
      })
    );

  await sleep(1500);

  const edit = await getEdit(spotId, "invalid-location");
  const spot = await getSpot(spotId);
  assert.equal(edit.approved, false);
  assert.equal(edit.processing_status, "ERROR");
  assert.equal(edit.blocked_reason, "Invalid location format");
  assertCoordinate(spot.location_raw, 47.0, 8.0, "spot.location_raw");
}

async function testActivityQueriesUseRawTimestampDeterministically() {
  const otherSpotId = "integration-other-user-activity";
  await db.collection("spots").doc(otherSpotId).set({
    name: { en: "Other User Activity" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
  });

  await createEdit(
    otherSpotId,
    "other-user-edit",
    editPayload({
      type: "UPDATE",
      offsetMs: 7000,
      user: SECOND_USER,
      data: { description: { en: "This edit should not appear in the user query." } },
    })
  );

  const globalSnapshot = await db
    .collectionGroup("edits")
    .where("target_type", "==", "spot")
    .orderBy("timestamp_raw_ms", "desc")
    .limit(4)
    .get();
  const globalIds = globalSnapshot.docs.map((doc) => doc.id);

  assert.deepEqual(globalIds.slice(0, 2), [
    "other-user-edit",
    "single-upload-overwrite",
  ]);

  const userSnapshot = await db
    .collectionGroup("edits")
    .where("target_type", "==", "spot")
    .where("user.uid", "==", USER.uid)
    .orderBy("timestamp_raw_ms", "desc")
    .limit(3)
    .get();
  const userIds = userSnapshot.docs.map((doc) => doc.id);

  assert.deepEqual(userIds, [
    "single-upload-overwrite",
    "empty-media-append",
    "overwrite-media",
  ]);

  const firstPage = await db
    .collectionGroup("edits")
    .where("target_type", "==", "spot")
    .where("user.uid", "==", USER.uid)
    .orderBy("timestamp_raw_ms", "desc")
    .limit(2)
    .get();
  const secondPage = await db
    .collectionGroup("edits")
    .where("target_type", "==", "spot")
    .where("user.uid", "==", USER.uid)
    .orderBy("timestamp_raw_ms", "desc")
    .startAfter(firstPage.docs[firstPage.docs.length - 1])
    .limit(2)
    .get();

  assert.deepEqual(
    firstPage.docs.map((doc) => doc.id),
    ["single-upload-overwrite", "empty-media-append"]
  );
  assert.deepEqual(
    secondPage.docs.map((doc) => doc.id),
    ["overwrite-media", "full-field-update"]
  );
}

async function testCommunityVotingFlowAppliesOnlyAfterEligibleVotes() {
  const spotId = "integration-community-voting";
  const editId = "community-vote-update";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Voting Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    edit_policy: { community_voting: true },
  });

  const oldEnoughForAutoApproval = Date.now() - 25 * 60 * 60 * 1000;
  const blockedEdit = await createBlockedEdit(
    spotId,
    editId,
    {
      ...editPayload({
        type: "UPDATE",
        offsetMs: 8000,
        data: {
          name: { en: "Voting Applied" },
          location_raw: { lat: 45.5017, lng: -73.5673 },
        },
        modificationType: "OVERWRITE",
      }),
      timestamp: Timestamp.fromMillis(oldEnoughForAutoApproval),
      timestamp_raw_ms: oldEnoughForAutoApproval,
    },
    "VOTING_OPEN"
  );

  assert.equal(blockedEdit.vote_summary.total_count, 0);
  let spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Voting Base" });

  await db
    .collection("spots")
    .doc(spotId)
    .collection("edits")
    .doc(editId)
    .collection("votes")
    .doc(USER.uid)
    .set({
      value: 1,
      vote: "yes",
      user: USER,
      timestamp: timestampAt(8100),
      timestamp_raw_ms: BASE_TIME_MS + 8100,
    });

  await waitFor(async () => {
    const edit = await getEdit(spotId, editId);
    return edit.vote_summary?.total_count === 1 ? edit : null;
  }, "single vote summary");

  spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Voting Base" });

  await db
    .collection("spots")
    .doc(spotId)
    .collection("edits")
    .doc(editId)
    .collection("votes")
    .doc(THIRD_USER.uid)
    .set({
      value: 1,
      vote: "yes",
      user: THIRD_USER,
      timestamp: timestampAt(8200),
      timestamp_raw_ms: BASE_TIME_MS + 8200,
    });

  const approvedEdit = await waitFor(async () => {
    const edit = await getEdit(spotId, editId);
    return edit.approved === true && edit.processing_status === "APPROVED_VOTING"
      ? edit
      : null;
  }, "community voting edit approval");

  spot = await getSpot(spotId);
  assert.deepEqual(spot.name, { en: "Voting Applied" });
  assertCoordinate(spot.location_raw, 45.5017, -73.5673, "spot.location_raw");
  assert.equal(approvedEdit.approval_reason, "vote_write");
  assert.equal(approvedEdit.vote_summary.yes_count, 2);
  assert.equal(approvedEdit.vote_summary.no_count, 0);
  assert.equal(approvedEdit.vote_summary.submitter_vote, "yes");
  assert.equal(approvedEdit.vote_summary.eligible_for_auto_approval, true);
}

async function testCommunityVotingRejectsWithoutSubmitterSupport() {
  const spotId = "integration-community-voting-no-submitter";
  const editId = "community-vote-without-submitter";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Voting No Submitter Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    edit_policy: { community_voting: true },
  });

  const oldEnoughForAutoApproval = Date.now() - 25 * 60 * 60 * 1000;
  await createBlockedEdit(
    spotId,
    editId,
    {
      ...editPayload({
        type: "UPDATE",
        offsetMs: 8500,
        data: { name: { en: "Should Not Apply" } },
      }),
      timestamp: Timestamp.fromMillis(oldEnoughForAutoApproval),
      timestamp_raw_ms: oldEnoughForAutoApproval,
    },
    "VOTING_OPEN"
  );

  for (const voter of [SECOND_USER, THIRD_USER]) {
    await db
      .collection("spots")
      .doc(spotId)
      .collection("edits")
      .doc(editId)
      .collection("votes")
      .doc(voter.uid)
      .set({
        value: 1,
        vote: "yes",
        user: voter,
        timestamp: timestampAt(8600),
        timestamp_raw_ms: BASE_TIME_MS + 8600,
      });
  }

  const edit = await waitFor(async () => {
    const latest = await getEdit(spotId, editId);
    return latest.vote_summary?.total_count === 2 ? latest : null;
  }, "non-submitter vote summary");
  const spot = await getSpot(spotId);

  assert.equal(edit.approved, false);
  assert.equal(edit.processing_status, "VOTING_OPEN");
  assert.equal(edit.vote_summary.submitter_vote, null);
  assert.equal(edit.vote_summary.eligible_for_auto_approval, false);
  assert.deepEqual(spot.name, { en: "Voting No Submitter Base" });
}

async function testCommunityVotingTakesPrecedenceForExternalEditors() {
  const spotId = "integration-stewarded-community-voting";
  const editId = "external-community-vote";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Community Voting Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    edit_policy: { community_voting: true },
    stewardship: {
      organization_ids: ["wpf"],
      organizations: {
        wpf: {
          status: "active",
          organization_id: "wpf",
          organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
          stewarded_by_user_id: "admin",
          stewarded_at: timestampAt(8650),
        },
      },
    },
  });

  const edit = await createBlockedEdit(
    spotId,
    editId,
    editPayload({
      type: "UPDATE",
      offsetMs: 8700,
      user: SECOND_USER,
      data: { name: { en: "Community Vote Proposal" } },
    }),
    "VOTING_OPEN"
  );

  assert.equal(edit.visibility, "public");
  assert.equal(edit.review_status, undefined);
  assert.equal(edit.vote_summary.total_count, 0);
}

async function testVerifiedSpotRoutesToOrganizationReview() {
  const spotId = "integration-verified-review";
  const editId = "verified-pending";
  await db.collection("spots").doc(spotId).set({
    name: { en: "Verified Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    stewardship: {
      organization_ids: ["pk-spot", "wpf"],
      organizations: {
        "pk-spot": {
          status: "active",
          organization_id: "pk-spot",
          organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
          stewarded_by_user_id: "admin",
          stewarded_at: timestampAt(8700),
        },
        wpf: {
          status: "active",
          organization_id: "wpf",
          organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
          stewarded_by_user_id: "admin",
          stewarded_at: timestampAt(8700),
        },
      },
    },
  });

  await db.collection("spots").doc(spotId).collection("edits").doc(editId).set(
    editPayload({
      type: "UPDATE",
      offsetMs: 8800,
      data: { name: { en: "Should Wait For Review" } },
    })
  );
  const forgedRef = db.collection("spots").doc(spotId).collection("edits").doc("forged");
  await forgedRef.set({
    ...editPayload({
      type: "UPDATE",
      offsetMs: 8801,
      data: { name: { en: "Claims to be applied" } },
    }),
    applied_at: timestampAt(8801),
  });
  await waitFor(async () => {
    const forged = (await forgedRef.get()).data();
    return forged.processing_status === "PENDING_STEWARD_REVIEW" && !("applied_at" in forged);
  }, "forged applied_at removed");

  const edit = await waitFor(async () => {
    const latest = await getEdit(spotId, editId);
    return latest.processing_status === "PENDING_STEWARD_REVIEW" ? latest : null;
  }, "verified edit pending organization review");
  const spot = await getSpot(spotId);

  assert.equal(edit.approved, false);
  assert.equal(edit.visibility, "private");
  assert.equal(edit.review_status, "pending");
  assert.equal(edit.review_organization_id, "pk-spot");
  assert.deepEqual(edit.review_organization_ids, ["pk-spot", "wpf"]);
  assert.equal(edit.review_kind, "stewarded");
  assert.deepEqual(spot.name, { en: "Verified Base" });
}

async function testTrustedOrganizationReviewerEditAppliesImmediately() {
  const spotId = "integration-reviewer-verified-direct-edit";
  const editId = "reviewer-direct-update";
  await db
    .collection("organizations")
    .doc("wpf")
    .collection("members")
    .doc(USER.uid)
    .set({ role: "reviewer" });
  await db.collection("spots").doc(spotId).set({
    name: { en: "Reviewer Verified Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    stewardship: {
      organization_ids: ["wpf"],
      organizations: {
        wpf: {
          status: "active",
          organization_id: "wpf",
          organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
          stewarded_by_user_id: "admin",
          stewarded_at: timestampAt(8950),
        },
      },
    },
  });

  const edit = await createEdit(
    spotId,
    editId,
    editPayload({
      type: "UPDATE",
      offsetMs: 9000,
      data: { name: { en: "Reviewer Direct Update" } },
    })
  );
  const spot = await getSpot(spotId);

  assert.equal(edit.approved, true);
  assert.equal(edit.visibility, "public");
  assert.equal(edit.processing_status, "APPROVED_IMMEDIATE");
  assert.equal(edit.review_status, undefined);
  assert.deepEqual(spot.name, { en: "Reviewer Direct Update" });
}

async function testAdminEditBypassesCommunityVoting() {
  const spotId = "integration-admin-verified-direct-edit";
  const editId = "admin-direct-update";
  await db.collection("users").doc(ADMIN_USER.uid).set({
    display_name: ADMIN_USER.display_name,
    is_admin: true,
  });
  await db.collection("spots").doc(spotId).set({
    name: { en: "Admin Verified Base" },
    location: new admin.firestore.GeoPoint(47.0, 8.0),
    location_raw: { lat: 47.0, lng: 8.0 },
    media: [],
    address: null,
    source: "pkspot",
    edit_policy: { community_voting: true },
    stewardship: {
      organization_ids: ["wpf"],
      organizations: {
        wpf: {
          status: "active",
          organization_id: "wpf",
          organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
          stewarded_by_user_id: "admin",
          stewarded_at: timestampAt(8900),
        },
      },
    },
  });

  const edit = await createEdit(
    spotId,
    editId,
    editPayload({
      type: "UPDATE",
      offsetMs: 9000,
      user: ADMIN_USER,
      data: { name: { en: "Admin Direct Update" } },
    })
  );
  const spot = await getSpot(spotId);

  assert.equal(edit.approved, true);
  assert.equal(edit.visibility, "public");
  assert.equal(edit.processing_status, "APPROVED_IMMEDIATE");
  assert.equal(edit.review_status, undefined);
  assert.deepEqual(spot.name, { en: "Admin Direct Update" });
}

async function testUserContributionCounters() {
  const userSnap = await db.collection("users").doc(USER.uid).get();
  const data = userSnap.data();

  assert.equal(data?.spot_creates_count, 2);
  assert.equal(data?.spot_edits_count, 13);
  assert.equal(data?.media_added_count, 4);
}

async function testLeaderboardsReflectApprovedEdits() {
  // Contributors are listed only after they opt in (functions/src/leaderboards.ts).
  const before = await db.collection("leaderboards").doc("spots_edited").get();
  assert.equal(
    (before.data()?.entries ?? []).some((entry) => entry.uid === USER.uid),
    false,
  );
  await db.doc(`users/${USER.uid}`).set(
    { leaderboard_opt_in: true, adult_features: true },
    { merge: true },
  );

  const editedLeaderboard = await waitFor(async () => {
    const snapshot = await db.collection("leaderboards").doc("spots_edited").get();
    return snapshot.data()?.entries.find((entry) => entry.uid === USER.uid)?.count === 13
      ? snapshot : null;
  }, "all approved edits reflected in leaderboard");
  const createdLeaderboard = await db.collection("leaderboards").doc("spots_created").get();
  const mediaLeaderboard = await db.collection("leaderboards").doc("media_added").get();

  const editedEntry = editedLeaderboard
    .data()
    ?.entries.find((entry) => entry.uid === USER.uid);
  const createdEntry = createdLeaderboard
    .data()
    ?.entries.find((entry) => entry.uid === USER.uid);
  const mediaEntry = mediaLeaderboard
    .data()
    ?.entries.find((entry) => entry.uid === USER.uid);

  assert.equal(editedEntry?.count, 13);
  assert.equal("profile_picture" in editedEntry, false);
  assert.equal(createdEntry?.count, 2);
  assert.equal(mediaEntry?.count, 4);
}

async function main() {
  console.log("Resetting Firestore emulator...");
  await resetEmulatorFirestore();

  console.log("Running spot creation/edit integration flow...");
  await testCreateSpotFromPlainLocation();
  await testCreateSpotMaterializesWithoutPlaceholder();
  await testCreateSpotFromRawOnlyLocationAndBounds();
  await testLocationAndBoundsMobileShapes();
  await testSourceAndSystemFieldsAreIgnoredOnUpdate();
  await testMergedAndDeletedFields();
  await testLastUpdatedFollowsOnlyAppliedEdits();
  await testMediaAppendAndOverwrite();
  await testConcurrentMediaAppendsPreserveAllPhotos();
  await testOverwriteMediaEditRecordsOnlyNewMediaInHistory();
  await testFullSpotEditAppliesAllEditableFieldsAndKeepsHistoryData();
  await testEmptyMediaAppendDoesNotDeleteExistingMedia();
  await testInvalidLocationEditDoesNotMutateSpot();
  await testActivityQueriesUseRawTimestampDeterministically();
  await testCommunityVotingFlowAppliesOnlyAfterEligibleVotes();
  await testCommunityVotingRejectsWithoutSubmitterSupport();
  await testCommunityVotingTakesPrecedenceForExternalEditors();
  await testVerifiedSpotRoutesToOrganizationReview();
  await testTrustedOrganizationReviewerEditAppliesImmediately();
  await testAdminEditBypassesCommunityVoting();
  await testUserContributionCounters();
  await testLeaderboardsReflectApprovedEdits();
  await testRatingFollowsReviewsUntilTheLastOneIsDeleted();
  await testBackfillDatesOlderSpots();

  console.log("Spot edit integration flow passed.");
}

main()
  .then(() => admin.app().delete())
  .catch(async (error) => {
    console.error(error);
    await admin.app().delete();
    process.exit(1);
  });
