const admin = require("firebase-admin");
const { backfill } = require("./backfill_spot_addresses.cjs");

process.env.FIRESTORE_EMULATOR_HOST =
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-pkspot";

admin.initializeApp({
  projectId: process.env.GCLOUD_PROJECT,
});

const db = admin.firestore();
const { GeoPoint, Timestamp, FieldValue } = admin.firestore;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DEFAULT_WAIT_TIMEOUT_MS = 30000;
const COMMUNITY_MERGE_WAIT_TIMEOUT_MS = 90000;

async function deleteCollection(collectionName) {
  while (true) {
    const snapshot = await db.collection(collectionName).limit(200).get();
    if (snapshot.empty) {
      return;
    }

    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
  }
}

async function waitFor(predicate, label, timeoutMs = DEFAULT_WAIT_TIMEOUT_MS, intervalMs = 500) {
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

function buildSpotSeed({
  id,
  name,
  lat,
  lng,
  locality,
  regionCode,
  regionName,
  countryCode,
  countryName,
  rating,
  numReviews,
  covered = false,
  media = [],
  boundsRaw,
}) {
  const now = Timestamp.now();

  const data = {
      name: { en: name },
      location: new GeoPoint(lat, lng),
      location_raw: { lat, lng },
      address: {
        formatted: `${locality}, ${regionName}, ${countryName}`,
        locality,
        region: {
          code: regionCode,
          name: regionName,
        },
        country: {
          code: countryCode,
          name: countryName,
        },
      },
      rating,
      num_reviews: numReviews,
      amenities: covered ? { covered: true } : {},
      type: covered ? "parkour gym" : "urban landscape",
      time_created: now,
      time_updated: now,
      media,
  };

  if (boundsRaw) {
    data.bounds_raw = boundsRaw;
    data.bounds = boundsRaw.map((point) => new GeoPoint(point.lat, point.lng));
  }

  return {
    id,
    data,
  };
}

function distanceMeters(left, right) {
  const earthRadiusM = 6371000;
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const deltaLat = toRadians(right.lat - left.lat);
  const deltaLng = toRadians(right.lng - left.lng);
  const leftLat = toRadians(left.lat);
  const rightLat = toRadians(right.lat);
  const haversine =
    Math.sin(deltaLat / 2) ** 2 +
    Math.cos(leftLat) * Math.cos(rightLat) * Math.sin(deltaLng / 2) ** 2;

  return (
    2 *
    earthRadiusM *
    Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
  );
}

function spotFootprintPoints(spot) {
  return [
    spot.location_raw,
    ...(spot.bounds_raw ?? []),
  ].filter(
    (point) =>
      point &&
      Number.isFinite(point.lat) &&
      Number.isFinite(point.lng)
  );
}

function assertCommunityRadiusContainsSpots(page, spots, label) {
  const [lat, lng] = page.bounds_center ?? [];
  const radiusM = page.bounds_radius_m;

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    !Number.isFinite(radiusM)
  ) {
    throw new Error(`${label} is missing finite community bounds.`);
  }

  const center = { lat, lng };
  const outside = [];

  for (const spot of spots) {
    for (const point of spotFootprintPoints(spot)) {
      const distanceM = distanceMeters(center, point);
      if (distanceM > radiusM + 1) {
        outside.push({
          spotId: spot.id,
          point,
          distanceM: Math.round(distanceM),
          radiusM,
        });
      }
    }
  }

  if (outside.length > 0) {
    throw new Error(
      `${label} radius does not contain all member spot footprint points: ${JSON.stringify(outside)}`
    );
  }
}

function assertCommunityPicksPreferMediaButUseFallback(page) {
  const standoutSection = page.communityPicks?.find(
    (section) => section.category === "standout"
  );

  if (!standoutSection) {
    throw new Error("Expected Zurich community picks to include standout spots.");
  }

  const spotIds = standoutSection.spots.map((spot) => spot.id);
  if (spotIds[0] !== "zh-zurich-2") {
    throw new Error(
      `Expected media-backed Zurich spot to rank first in community picks, got ${spotIds.join(", ")}.`
    );
  }

  if (!standoutSection.spots.some((spot) => !spot.imageSrc)) {
    throw new Error(
      "Expected community picks to include media-less spots when not enough media-backed spots are available."
    );
  }
}

function assertEqual(actual, expected, label) {
  const [left, right] = [actual, expected].map((value) => JSON.stringify(value));
  if (left !== right) throw new Error(`${label}: expected ${right}, got ${left}.`);
}

/** Seeded gyms have a section of their own, and every Spot is in the list. */
async function assertZurichPlacesAndDirectory(page) {
  const gyms = ["zh-zurich-1", "zh-zurich-3", "zh-zurich-5"];
  assertEqual(page.places?.gyms?.map(({ id }) => id), gyms, "Gyms of Zurich");
  assertEqual([page.counts?.gyms, page.counts?.parks], [3, 0], "Counts of Zurich");
  assertEqual(
    page.communityPicks.map(({ category, spots }) => [category, spots.map(({ id }) => id)]),
    [["standout", ["zh-zurich-2", "zh-zurich-4"]], ["parkour", gyms]],
    "Picks of Zurich"
  );

  const town = await readDirectory("locality:ch:zh:zuerich");
  assertEqual(
    town.map(({ page, page_count, total, spots }) => [page, page_count, total, spots.map(({ name }) => name)]),
    [[1, 1, 5, [1, 2, 3, 4, 5].map((n) => `Zurich Spot ${n}`)]],
    "Spot list of Zurich"
  );
  const country = await readDirectory("country:ch");
  assertEqual([country[0].total, country[0].spots.length], [15, 15], "Spot list of Switzerland");
  assertEqual(
    [...new Set(country[0].spots.map(({ locality }) => locality))],
    ["Pf\u00e4ffikon", "Z\u00fcrich"],
    "Towns in the Spot list of Switzerland"
  );
}

async function readDirectory(communityKey) {
  const snapshot = await db
    .collection("community_pages")
    .doc(communityKey)
    .collection("spot_directory")
    .get();
  return snapshot.docs.map((doc) => doc.data()).sort((a, b) => a.page - b.page);
}

function buildSeedSpots() {
  const spots = [];

  for (let index = 0; index < 5; index += 1) {
    spots.push(
      buildSpotSeed({
        id: `zh-zurich-${index + 1}`,
        name: `Zurich Spot ${index + 1}`,
        lat: 47.3769 + index * 0.001,
        lng: 8.5417 + index * 0.001,
        locality: "Zurich",
        regionCode: "ZH",
        regionName: "Zurich",
        countryCode: "CH",
        countryName: "Switzerland",
        rating: 4.9 - index * 0.1,
        numReviews: 20 - index,
        covered: index % 2 === 0,
        media:
          index === 1
            ? [
                {
                  type: "image",
                  src: "https://example.test/zurich-spot-2.jpg",
                  isInStorage: false,
                },
              ]
            : [],
        boundsRaw:
          index === 4
            ? [
                { lat: 47.3809, lng: 8.5457 },
                { lat: 47.3809, lng: 8.5857 },
                { lat: 47.3909, lng: 8.5857 },
              ]
            : undefined,
      })
    );

    spots.push(
      buildSpotSeed({
        id: `zh-pfaeffikon-${index + 1}`,
        name: `Pfaeffikon ZH Spot ${index + 1}`,
        lat: 47.3688 + index * 0.0006,
        lng: 8.7854 + index * 0.0006,
        locality: "Pfaffikon",
        regionCode: "ZH",
        regionName: "Zurich",
        countryCode: "CH",
        countryName: "Switzerland",
        rating: 4.7 - index * 0.08,
        numReviews: 16 - index,
        covered: index % 2 === 1,
      })
    );

    spots.push(
      buildSpotSeed({
        id: `sz-pfaeffikon-${index + 1}`,
        name: `Pfaeffikon SZ Spot ${index + 1}`,
        lat: 47.2018 + index * 0.0006,
        lng: 8.7785 + index * 0.0006,
        locality: "Pfaffikon",
        regionCode: "SZ",
        regionName: "Schwyz",
        countryCode: "CH",
        countryName: "Switzerland",
        rating: 4.6 - index * 0.08,
        numReviews: 14 - index,
        covered: index % 2 === 0,
      })
    );

    spots.push(
      buildSpotSeed({
        id: `fr-paris-${index + 1}`,
        name: `Paris Spot ${index + 1}`,
        lat: 48.8566 + index * 0.001,
        lng: 2.3522 + index * 0.001,
        locality: "Paris",
        regionCode: "IDF",
        regionName: "Ile-de-France",
        countryCode: "FR",
        countryName: "France",
        rating: 4.8 - index * 0.07,
        numReviews: 18 - index,
        covered: index % 2 === 0,
      })
    );
  }

  return spots;
}

async function seedSpots() {
  const batch = db.batch();
  for (const spot of buildSeedSpots()) {
    batch.set(db.collection("spots").doc(spot.id), spot.data);
  }
  await batch.commit();
}

async function fetchCollection(collectionName) {
  const snapshot = await db.collection(collectionName).get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

async function testImportChunkRetryIdempotency() {
  console.log("Testing import chunk retry idempotency...");
  const importId = "missing-parent-import-regression";
  const chunkRef = db
    .collection("imports")
    .doc(importId)
    .collection("chunks")
    .doc("chunk-00001");
  const spots = [
    { name: "Retry Spot 1", language: "en", location: { lat: 47.37, lng: 8.54 } },
    { name: "Retry Spot 2", language: "en", location: { lat: 47.38, lng: 8.55 } },
  ];

  // The missing parent makes final import accounting fail after the spot batch
  // commits. Retrying must overwrite those same spot IDs rather than duplicate them.
  await chunkRef.set({
    status: "PENDING",
    spots,
    chunk_index: 0,
    spot_count: spots.length,
    created_at: FieldValue.serverTimestamp(),
  });
  await waitFor(async () => {
    const snapshot = await chunkRef.get();
    return snapshot.data()?.status === "FAILED" ? snapshot.data() : null;
  }, "missing-parent import chunk failure");

  const spotsAfterFailedAttempt = (await fetchCollection("spots")).filter(
    (spot) => spot.import_id === importId
  );
  if (spotsAfterFailedAttempt.length !== spots.length) {
    throw new Error(
      `Expected ${spots.length} committed spots before retry, got ${spotsAfterFailedAttempt.length}.`
    );
  }

  await db.collection("imports").doc(importId).set({
    status: "PROCESSING",
    spot_count_total: spots.length,
    spot_count_imported: 0,
    spot_count_skipped: 0,
    chunk_count_total: 1,
    chunk_count_processed: 0,
    chunk_count_failed: 1,
    created_at: FieldValue.serverTimestamp(),
  });
  await chunkRef.parent.doc("retry").set({
    created_at: FieldValue.serverTimestamp(),
  });

  await waitFor(async () => {
    const snapshot = await db.collection("imports").doc(importId).get();
    return snapshot.data()?.status === "COMPLETED" ? snapshot.data() : null;
  }, "retried import completion");

  const spotsAfterRetry = (await fetchCollection("spots")).filter(
    (spot) => spot.import_id === importId
  );
  if (spotsAfterRetry.length !== spots.length) {
    throw new Error(
      `Expected retry to preserve ${spots.length} deterministic spots, got ${spotsAfterRetry.length}.`
    );
  }

  await waitFor(async () => {
    const snapshot = await db
      .collection("maintenance")
      .doc(`last-import-community-rebuild-${importId}`)
      .get();
    return snapshot.exists ? snapshot.data() : null;
  }, "retried import community finalization");
  await sleep(1000);
}

/**
 * The address of an imported Spot arrives after the import is complete. The
 * rebuild waits for most of them, and a very late one rebuilds its community.
 */
async function testLateImportedSpotFields() {
  console.log("Testing imported spots whose address arrives late...");
  const importId = "late-address-import";
  const communityKey = "locality:at:9:wien";
  const ids = [1, 2, 3, 4, 5].map((n) => `late-address-${n}`);
  const address = {
    formatted: "Wien, Austria",
    locality: "Wien",
    region: { code: "9", name: "Wien" },
    country: { code: "AT", name: "Austria" },
  };
  for (const [index, id] of ids.entries()) {
    const { data } = buildSpotSeed({
      id, name: `Late Spot ${index + 1}`, lat: 48.2 + index * 0.001, lng: 16.37,
      locality: "", regionCode: "", regionName: "", countryCode: "", countryName: "",
      rating: 0, numReviews: 0,
    });
    await db.collection("spots").doc(id).set({
      ...data, address: null, import_id: importId, source: importId,
      type: index === 0 ? "gymnastics gym" : "urban landscape",
      community_rebuild_deferred: true,
    });
  }
  await db.collection("imports").doc(importId).set({
    status: "COMPLETED", spot_count_total: 5, chunk_count_total: 1,
    chunk_count_processed: 1, chunk_count_failed: 0,
  });
  await sleep(4000);
  for (const id of ids.slice(0, 4)) {
    await db.collection("spots").doc(id).update({ address });
  }
  const done = await waitFor(async () => {
    const snapshot = await db
      .collection("maintenance")
      .doc(`last-import-community-rebuild-${importId}`)
      .get();
    return snapshot.exists ? snapshot.data() : null;
  }, "import rebuild with late addresses", 45000, 500);
  // Austria and Vienna, from the addresses that arrived after the import.
  assertEqual(done.generated_count, 2, "Communities of the late import");

  await db.collection("spots").doc(ids[4]).update({ address });
  const page = await waitFor(async () => {
    const data = (await db.collection("community_pages").doc(communityKey).get()).data();
    return data?.published === true && data.counts?.totalSpots === 5 ? data : null;
  }, `community ${communityKey} with the last imported spot`);
  // Apps up to 1.3.3 do not know `places`; they find it where it always was.
  assertEqual(page.places.indoor.map(({ id }) => id), [ids[0]], "Indoor options of Vienna");
  assertEqual(
    page.communityPicks.map(({ category, spots }) => [category, spots.map(({ id }) => id).sort()]),
    [["parkour", [ids[0]]], ["fallback", ids.slice(1)]],
    "Picks of Vienna",
  );
}

async function testImportedSpotCommunityRebuild() {
  console.log("Testing deferred community rebuild for imported spots...");
  const importId = "community-import-regression";
  const communityKey = "locality:ch:zh:zuerich";
  const importRef = db.collection("imports").doc(importId);
  await importRef.set({
    status: "PROCESSING",
    spot_count_total: 5,
    spot_count_imported: 0,
    spot_count_skipped: 0,
    chunk_count_total: 2,
    chunk_count_processed: 0,
    chunk_count_failed: 0,
    created_at: FieldValue.serverTimestamp(),
  });

  const batch = db.batch();
  for (let index = 0; index < 5; index += 1) {
    const spot = buildSpotSeed({
      id: `import-regression-${index + 1}`,
      name: `Import Regression Spot ${index + 1}`,
      lat: 47.3769 + index * 0.001,
      lng: 8.5417 + index * 0.001,
      locality: "Importdorf",
      regionCode: "ZH",
      regionName: "Zurich",
      countryCode: "CH",
      countryName: "Switzerland",
      rating: 0,
      numReviews: 0,
    });
    batch.set(db.collection("spots").doc(spot.id), {
      ...spot.data,
      source: importId,
      // Scripted imports wrote only `source`; the rebuild must find them too.
      ...(index < 3 ? { import_id: importId } : {}),
      community_rebuild_deferred: true,
      landing: {
        countryCode: "CH",
        countryNameEn: "Switzerland",
        countrySlug: "switzerland",
        regionCode: "ZH",
        regionName: "Zurich",
        regionSlug: "zh",
        localityName: "Importdorf",
        localitySlug: "importdorf",
        isDry: false,
        organizationVerified: false,
      },
    });
  }
  await batch.commit();

  await sleep(5000);
  const prematurePages = await fetchCollection("community_pages");
  if (prematurePages.some((page) => page.id === communityKey)) {
    throw new Error(
      "Expected imported spot creates to wait for import completion before rebuilding community pages."
    );
  }

  await importRef.set(
    {
      status: "PARTIAL",
      chunk_count_failed: 1,
      updated_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  await sleep(3000);
  const nonTerminalPartialPages = await fetchCollection("community_pages");
  if (nonTerminalPartialPages.some((page) => page.id === communityKey)) {
    throw new Error(
      "Expected a non-terminal partial import to keep community rebuilding deferred."
    );
  }

  await importRef.set(
    {
      status: "COMPLETED",
      spot_count_imported: 5,
      chunk_count_processed: 2,
      chunk_count_failed: 0,
      updated_at: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  await waitFor(async () => {
    const snapshot = await db
      .collection("maintenance")
      .doc(`last-import-community-rebuild-${importId}`)
      .get();
    return snapshot.data()?.generated_count ? snapshot.data() : null;
  }, "import community rebuild completion", 30000, 1000);

  const communityPages = await fetchCollection("community_pages");
  const page = communityPages.find((candidate) => candidate.id === communityKey);
  if (!page) {
    console.table(
      communityPages.map((candidate) => ({
        id: candidate.id,
        displayName: candidate.displayName,
        totalSpots: candidate.counts?.totalSpots,
      }))
    );
    throw new Error(`Expected imported community page ${communityKey} to exist.`);
  }

  if (page.displayName !== "Z\u00fcrich") {
    throw new Error(
      `Expected imported community display name to be Z\u00fcrich, got ${page.displayName}.`
    );
  }
  if (page.counts?.totalSpots !== 5) {
    throw new Error(
      `Expected imported community to contain 5 spots, got ${page.counts?.totalSpots}.`
    );
  }

  const importedSpots = await fetchCollection("spots");
  const stillDeferred = importedSpots.filter(
    (spot) =>
      String(spot.id).startsWith("import-regression-") &&
      spot.community_rebuild_deferred === true
  );
  if (stillDeferred.length > 0) {
    throw new Error("Expected import completion to clear deferred rebuild flags.");
  }

  await testLateImportedSpotFields();

  console.log("Testing community deactivation below five spots...");
  const pageRef = db.collection("community_pages").doc(communityKey);
  const privateInfoRef = pageRef.collection("private_info").doc("link_cards");
  const publicInfoCards = [
    {
      id: "aarau-regression-public",
      title: { en: "Established community knowledge" },
      category: "spots",
    },
  ];
  const privateInfoCards = [
    {
      id: "aarau-regression-private",
      title: { en: "Private community chat" },
      category: "chat",
      ctaVisibility: "signed-in",
      cta: {
        label: { en: "Join" },
        target: "url",
        url: "https://example.test/community-chat",
      },
    },
  ];
  await Promise.all([
    pageRef.set({ infoCards: publicInfoCards }, { merge: true }),
    privateInfoRef.set({ infoCards: privateInfoCards }),
  ]);

  await db.collection("spots").doc("import-regression-5").delete();
  const dormantBelowThresholdPage = await waitFor(async () => {
    const snapshot = await pageRef.get();
    const data = snapshot.data();
    return data?.published === false && data?.counts?.totalSpots === 0
      ? data
      : null;
  }, "community deactivation below creation threshold");
  assertEqual(await readDirectory(communityKey), [], "Spot list of a dormant community");
  if (JSON.stringify(dormantBelowThresholdPage.infoCards) !== JSON.stringify(publicInfoCards)) {
    throw new Error("Expected public community knowledge to survive deactivation.");
  }

  const dormantBelowThresholdPrivateInfo = (await privateInfoRef.get()).data();
  if (
    JSON.stringify(dormantBelowThresholdPrivateInfo?.infoCards) !==
    JSON.stringify(privateInfoCards)
  ) {
    throw new Error("Expected private community knowledge to survive deactivation.");
  }

  console.log("Testing that aliases cannot revive a community below five spots...");
  await db
    .collection("spots")
    .doc("import-regression-1")
    .update({ "name.en": "Import Regression Spot 1 updated" });
  await sleep(1000);
  const pageAfterBelowThresholdUpdate = (await pageRef.get()).data();
  if (pageAfterBelowThresholdUpdate?.published !== false) {
    throw new Error("Expected aliases to keep a below-threshold community unpublished.");
  }

  console.log("Testing recovery once the community reaches five spots again...");
  const restoredSpot = buildSpotSeed({
    id: "import-regression-5",
    name: "Import Regression Spot 5 restored",
    lat: 47.382,
    lng: 8.547,
    locality: "Importdorf",
    regionCode: "ZH",
    regionName: "Zurich",
    countryCode: "CH",
    countryName: "Switzerland",
    rating: 0,
    numReviews: 0,
  });
  await db.collection("spots").doc(restoredSpot.id).set(restoredSpot.data);
  const recoveredPage = await waitFor(async () => {
    const snapshot = await pageRef.get();
    const data = snapshot.data();
    return data?.published === true && data?.counts?.totalSpots === 5
      ? data
      : null;
  }, "community recovery at creation threshold");
  if (
    JSON.stringify(recoveredPage.infoCards) !== JSON.stringify(publicInfoCards)
  ) {
    throw new Error("Expected recovered community knowledge to remain stored.");
  }
  if (!(await privateInfoRef.get()).exists) {
    throw new Error("Expected recovered private community knowledge to remain stored.");
  }

  console.log("Testing that a new one-spot country creates no placeholder page...");
  const icelandSpot = buildSpotSeed({
    id: "is-reykjavik-1",
    name: "Reykjavik Spot",
    lat: 64.1466,
    lng: -21.9426,
    locality: "Reykjavik",
    regionCode: "1",
    regionName: "Capital Region",
    countryCode: "IS",
    countryName: "Iceland",
    rating: 0,
    numReviews: 0,
  });
  await db.collection("spots").doc(icelandSpot.id).set({
    ...icelandSpot.data,
    landing: {
      countryCode: "IS",
      countryNameEn: "Iceland",
      countrySlug: "iceland",
      regionCode: "1",
      regionName: "Capital Region",
      regionSlug: "1",
      localityName: "Reykjavik",
      localitySlug: "reykjavik",
      isDry: false,
      organizationVerified: false,
    },
  });
  await sleep(1000);
  if ((await db.collection("community_pages").doc("country:is").get()).exists) {
    throw new Error("Expected a one-spot country to have no community page document.");
  }
}

async function main() {
  console.log("Resetting emulator collections...");
  await deleteCollection("community_slugs");
  await deleteCollection("community_merges");
  await deleteCollection("community_pages");
  await deleteCollection("maintenance");
  await deleteCollection("imports");
  await deleteCollection("spots");

  await testImportChunkRetryIdempotency();

  await deleteCollection("spots");
  await sleep(1000);
  await deleteCollection("community_slugs");
  await deleteCollection("community_merges");
  await deleteCollection("community_pages");
  await deleteCollection("maintenance");
  await deleteCollection("imports");

  await testImportedSpotCommunityRebuild();

  await deleteCollection("community_slugs");
  await deleteCollection("community_merges");
  await deleteCollection("community_pages");
  await deleteCollection("maintenance");
  await deleteCollection("imports");
  await deleteCollection("spots");

  console.log("Seeding spots...");
  await seedSpots();

  console.log("Waiting for derived landing fields on spots...");
  await waitFor(async () => {
    const spots = await fetchCollection("spots");
    const readySpots = spots.filter((spot) => spot.landing?.countryCode);
    return readySpots.length >= 20 ? readySpots : null;
  }, "spot derived fields");

  console.log("Triggering localized address backfill...");
  await db.collection("maintenance").doc("run-update-addresses").set({
    created_at: FieldValue.serverTimestamp(),
  });

  await waitFor(async () => {
    const triggerDoc = await db
      .collection("maintenance")
      .doc("run-update-addresses")
      .get();
    if (!triggerDoc.exists) {
      return true;
    }

    const data = triggerDoc.data();
    return data?.status === "DONE" || data?.status === "DONE_WITH_ERRORS"
      ? data
      : null;
  }, "address backfill completion", 30000, 1000);

  const refreshedSpots = await fetchCollection("spots");
  const localizedSpotCount = refreshedSpots.filter(
    (spot) =>
      spot.address?.localityLocal ||
      spot.address?.country?.localName ||
      spot.address?.region?.localName
  ).length;

  console.log(`Localized spots after backfill: ${localizedSpotCount}`);

  console.log("Replacing the older addresses...");
  // Spots from before 2027 have no town number, and their region can be spelled another way than GeoNames does.
  const older = {
    "fr-paris": { locality: "Paris", region: { code: "IDF", name: "Île-de-France" }, country: { code: "FR", name: "France" }, formatted: "1 Rue de Rivoli, 75004 Paris, France" },
    "sz-": { locality: "Pfäffikon", region: { code: "SZ", name: "Schwyz" }, country: { code: "CH", name: "Switzerland" } },
  };
  const olderSpots = refreshedSpots.flatMap(({ id }) => {
    const address = Object.entries(older).find(([prefix]) => String(id).startsWith(prefix))?.[1];
    return address ? [{ id, address }] : [];
  });
  for (const { id, address } of olderSpots) await db.collection("spots").doc(id).update({ address });
  await waitFor(async () => {
    const page = (await db.collection("community_pages").doc("locality:fr:idf:paris").get()).data();
    return page?.counts?.totalSpots === 5;
  }, "the page of Paris under its older address");

  // Paris has names in other languages, and they stay although the code of its region goes away.
  const { communityPlaceFingerprint, currentPlaceLocalization } = require("../functions/lib/src/scripts/CommunityPlaceNames.js");
  const parisRef = db.collection("community_pages").doc("locality:fr:idf:paris");
  await parisRef.update({
    place_localization: { source: "geonames", version: 2, geonamesId: 2988507, names: { it: "Parigi" }, center: [48.85, 2.35], updatedAtMs: 1, fingerprint: communityPlaceFingerprint((await parisRef.get()).data()) },
  });

  const schwyzTown = 2659218;
  const towns = [
    { at: [47.2018, 8.7785], geonamesId: schwyzTown, name: "Pfäffikon", nameEn: "Pfaeffikon", region: { name: "Schwyz", code: "SZ" }, countryCode: "CH" },
    { at: [48.8566, 2.3522], geonamesId: 2988507, name: "Paris", nameEn: "Paris", region: { name: "Île-de-France", code: "11" }, countryCode: "FR" },
  ];
  const replaceAddresses = (apply) =>
    backfill({
      db,
      // Outside of these two towns the lookup knows no border, so those Spots keep what they have.
      lookUp: async ({ lat, lng }) => {
        const town = towns.find(({ at }) => Math.hypot(lat - at[0], lng - at[1]) < 0.05);
        return town ? { town, how: "inside" } : null;
      },
      apply,
    });
  const keysFirst = (await replaceAddresses("keys")).summary;
  // A Spot that a Function is still updating is left out, so the script runs until nothing is missing.
  const runs = [];
  do runs.push((await replaceAddresses("all")).summary);
  while (runs.at(-1).toWrite && runs.length < 5);
  const total = (field) => runs.reduce((sum, run) => sum + run[field], 0);
  const olderIds = new Set(olderSpots.map(({ id }) => id));
  const replaced = (await fetchCollection("spots")).filter(({ id, address }) => olderIds.has(id) && address?.geonames_id).length;
  if (
    keysFirst.written || !keysFirst.mergeWrites || total("mergeWrites") || total("failed") ||
    replaced !== olderSpots.length || runs.at(-1).toWrite
  ) {
    throw new Error(
      `Expected the backfill to replace ${olderSpots.length} addresses, not ${replaced}, got ${JSON.stringify([keysFirst, ...runs])}.`
    );
  }

  console.log("Moving a Spot that has no town number yet...");
  const pageSpots = async (key) => (await db.collection("community_pages").doc(key).get()).data()?.counts?.totalSpots ?? 0;
  const movedRef = db.collection("spots").doc(olderSpots.find(({ id }) => id.startsWith("fr-paris")).id);
  const atHome = (await movedRef.get()).data();
  const newTown = "locality:ch:zh:zuerich", spotsThere = await pageSpots(newTown);
  await movedRef.update({ address: older["fr-paris"] });
  await movedRef.update({ location: new GeoPoint(47.3769, 8.5417), location_raw: { lat: 47.3769, lng: 8.5417 } });
  await waitFor(async () => (await pageSpots(newTown)) === spotsThere + 1, "the moved Spot on the page of its new town");
  await movedRef.update({ location: atHome.location, location_raw: atHome.location_raw });
  await waitFor(async () => (await pageSpots(newTown)) === spotsThere && (await pageSpots("locality:fr:idf:paris")) === 5, "the moved Spot back on its own page");

  console.log("Triggering manual community rebuild...");
  await db.collection("maintenance").doc("run-rebuild-community-pages").set({
    created_at: FieldValue.serverTimestamp(),
  });

  await waitFor(async () => {
    const triggerDoc = await db
      .collection("maintenance")
      .doc("run-rebuild-community-pages")
      .get();
    const data = triggerDoc.data();
    return data?.status === "DONE" ? data : null;
  }, "community rebuild completion", 30000, 1000);

  const communityPages = await fetchCollection("community_pages");
  const communitySlugs = await fetchCollection("community_slugs");

  const pageSummaries = communityPages
    .filter((page) => !String(page.id).startsWith("run-"))
    .map((page) => ({
      id: page.id,
      scope: page.scope,
      displayName: page.displayName,
      preferredSlug: page.preferredSlug,
      totalSpots: page.counts?.totalSpots,
    }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));

  const slugSummaries = communitySlugs
    .map((slug) => ({
      slug: slug.id,
      communityKey: slug.communityKey,
      isPreferred: slug.isPreferred,
    }))
    .sort((left, right) => String(left.slug).localeCompare(String(right.slug)));

  console.log("Community pages:");
  console.table(pageSummaries);

  console.log("Community slugs:");
  console.table(slugSummaries);

  const zhSlug = slugSummaries.find((slug) => slug.slug === "pfaeffikon-zh");
  const zhPreferredSlug = slugSummaries.find((slug) => slug.slug === "pfaeffikon");
  const szSlug = slugSummaries.find((slug) => slug.slug === "pfaeffikon-sz");

  if (!zhSlug || !zhPreferredSlug || !szSlug) {
    throw new Error(
      "Expected pfaeffikon, pfaeffikon-zh, and pfaeffikon-sz slugs to exist."
    );
  }

  if (zhPreferredSlug.communityKey !== "locality:ch:zh:pfaeffikon") {
    throw new Error("Expected pfaeffikon to point to the ZH community.");
  }

  const unexpectedRuntimePageDoc = communityPages.find((page) =>
    String(page.id).startsWith("run-")
  );

  if (unexpectedRuntimePageDoc) {
    throw new Error(
      `Unexpected runtime document found in community_pages: ${unexpectedRuntimePageDoc.id}`
    );
  }

  const schwyzPage = communityPages.find(
    (page) => page.id === "locality:ch:sz:pfaeffikon"
  );
  if (schwyzPage?.towns?.[0]?.geonames_id !== schwyzTown) {
    throw new Error(
      `Expected the backfilled number on the page of Pfaffikon SZ, got ${JSON.stringify(schwyzPage?.towns)}.`
    );
  }

  const parisPage = communityPages.find((page) => page.id === "locality:fr:idf:paris");
  if (
    !parisPage?.published ||
    parisPage.geography?.regionCode ||
    currentPlaceLocalization(parisPage)?.names?.it !== "Parigi" ||
    parisPage.geography?.regionName !== "Île-de-France" ||
    parisPage.towns?.[0]?.geonames_id !== 2988507 ||
    !parisPage.merged_community_keys?.includes("locality:fr:ile-de-france:paris") ||
    communityPages.some((page) => page.id === "locality:fr:ile-de-france:paris" && page.published)
  ) {
    throw new Error(`Expected the page of Paris to keep its address, got ${JSON.stringify(parisPage?.geography)}.`);
  }

  const zurichPage = communityPages.find(
    (page) => page.id === "locality:ch:zh:zuerich"
  );
  if (!zurichPage) {
    throw new Error("Expected Zurich locality community page to exist.");
  }

  const zurichSpots = (await fetchCollection("spots")).filter((spot) =>
    String(spot.id).startsWith("zh-zurich-")
  );
  assertCommunityRadiusContainsSpots(
    zurichPage,
    zurichSpots,
    "Zurich locality community"
  );
  assertCommunityPicksPreferMediaButUseFallback(zurichPage);
  await assertZurichPlacesAndDirectory(zurichPage);

  // Pfaffikon ZH is 18 km away, Pfaffikon SZ 26 km and Paris 490 km.
  const nearby = (page) =>
    page?.nearby_communities?.map(({ communityKey, distance_km, totalSpotCount }) => [communityKey, distance_km, totalSpotCount]);
  assertEqual(
    nearby(zurichPage),
    [["locality:ch:zh:pfaeffikon", 18, 5], ["locality:ch:sz:pfaeffikon", 26, 5]],
    "Communities near Zurich"
  );
  assertEqual(
    nearby(communityPages.find((page) => page.id === "locality:fr:idf:paris")) ?? [],
    [],
    "Communities near Paris"
  );

  const maintenanceDocs = await fetchCollection("maintenance");
  const rebuildDoc = maintenanceDocs.find(
    (doc) => doc.id === "run-rebuild-community-pages"
  );

  if (!rebuildDoc || rebuildDoc.status !== "DONE") {
    throw new Error("Expected maintenance rebuild document to finish with DONE.");
  }

  console.log("Testing configurable community merge patching...");
  const zurichBeforeMerge = (
    await db.collection("community_pages").doc("locality:ch:zh:zuerich").get()
  ).data();
  await db
    .collection("community_pages")
    .doc("locality:ch:zh:pfaeffikon")
    .set(
      {
        infoCards: [
          {
            id: "local-chat",
            title: { en: "Pfaffikon chat" },
            category: "chat",
            visibility: "public",
          },
        ],
        merge_into: {
          target_community_key: "locality:ch:zh:zuerich",
          info_cards: "move",
          status: "pending",
        },
      },
      { merge: true }
    );

  await waitFor(async () => {
    const mergeDoc = await db
      .collection("community_merges")
      .doc("locality:ch:zh:pfaeffikon")
      .get();
    return mergeDoc.data()?.status === "active" ? mergeDoc.data() : null;
  }, "community merge patch completion", COMMUNITY_MERGE_WAIT_TIMEOUT_MS, 1000);

  await waitFor(async () => {
    const mergeDoc = await db.collection("maintenance").doc("last-community-merge").get();
    return mergeDoc.data()?.status === "DONE" ? mergeDoc.data() : null;
  }, "community merge rebuild completion", COMMUNITY_MERGE_WAIT_TIMEOUT_MS, 1000);

  const mergedSourcePage = (
    await db.collection("community_pages").doc("locality:ch:zh:pfaeffikon").get()
  ).data();
  const mergedTargetPage = (
    await db.collection("community_pages").doc("locality:ch:zh:zuerich").get()
  ).data();
  const forwardedPfaeffikonSlug = (
    await db.collection("community_slugs").doc("pfaeffikon").get()
  ).data();

  if (mergedSourcePage?.published !== false) {
    throw new Error("Expected merged source community to be unpublished.");
  }

  if (
    mergedSourcePage?.redirect_to_community_key !== "locality:ch:zh:zuerich" ||
    mergedSourcePage?.merge_into?.status !== "active"
  ) {
    throw new Error("Expected merged source community to redirect to Zurich.");
  }

  // The border on the map is drawn from these, so it follows the merge.
  const townIds = (page) =>
    (page?.towns ?? []).map((town) => town.geonames_id).sort().join();
  if (
    townIds(zurichBeforeMerge) !== "2657896" ||
    townIds(mergedTargetPage) !== "2657896,2659219"
  ) {
    throw new Error(
      `Expected the merge to add Pfaffikon to the towns of Zurich, got ${JSON.stringify([zurichBeforeMerge?.towns, mergedTargetPage?.towns])}.`
    );
  }

  assertEqual(
    [(await readDirectory("locality:ch:zh:zuerich"))[0]?.total, await readDirectory("locality:ch:zh:pfaeffikon")],
    [10, []],
    "Spot lists after the merge"
  );
  assertEqual(nearby(mergedTargetPage)?.length, 1, "Communities near the merged Zurich");

  if (mergedTargetPage?.counts?.totalSpots !== 10) {
    throw new Error(
      `Expected Zurich to contain merged Zurich + Pfaffikon spots, got ${mergedTargetPage?.counts?.totalSpots}.`
    );
  }

  if (
    !mergedTargetPage?.merged_community_keys?.includes("locality:ch:zh:pfaeffikon") ||
    !mergedTargetPage?.search_aliases?.includes("Pfäffikon") ||
    !mergedTargetPage?.redirected_from_slugs?.includes("pfaeffikon")
  ) {
    throw new Error("Expected Zurich target page to retain merge metadata.");
  }

  if (
    !mergedTargetPage?.infoCards?.some(
      (card) =>
        card.origin_community_key === "locality:ch:zh:pfaeffikon" &&
        card.title?.en === "Pfaffikon chat"
    )
  ) {
    throw new Error("Expected source info card to move into the target community.");
  }

  if (
    forwardedPfaeffikonSlug?.communityKey !== "locality:ch:zh:zuerich" ||
    forwardedPfaeffikonSlug?.alias_for_community_key !== "locality:ch:zh:pfaeffikon"
  ) {
    throw new Error("Expected source community slugs to forward to the target.");
  }

  console.log("Re-running manual rebuild to verify merge stability...");
  await db.collection("maintenance").doc("run-rebuild-community-pages").delete().catch(() => {});
  await db.collection("maintenance").doc("run-rebuild-community-pages").set({
    created_at: FieldValue.serverTimestamp(),
  });

  await waitFor(async () => {
    const triggerDoc = await db
      .collection("maintenance")
      .doc("run-rebuild-community-pages")
      .get();
    const data = triggerDoc.data();
    return data?.status === "DONE" ? data : null;
  }, "second community rebuild completion", 30000, 1000);

  const stableSourcePage = (
    await db.collection("community_pages").doc("locality:ch:zh:pfaeffikon").get()
  ).data();
  const stableTargetPage = (
    await db.collection("community_pages").doc("locality:ch:zh:zuerich").get()
  ).data();

  if (stableSourcePage?.published !== false) {
    throw new Error("Expected merged source to remain unpublished after rebuild.");
  }

  if (
    stableTargetPage?.counts?.totalSpots !== 10 ||
    !stableTargetPage?.search_aliases?.includes("Pfäffikon")
  ) {
    throw new Error("Expected target merge behavior to remain stable after rebuild.");
  }

  console.log("Testing rejected community merge inputs...");
  await db
    .collection("community_pages")
    .doc("locality:ch:zh:zuerich")
    .set(
      {
        merge_into: {
          target_community_key: "locality:ch:zh:zuerich",
          info_cards: "move",
          status: "pending",
        },
      },
      { merge: true }
    );

  await waitFor(async () => {
    const page = await db
      .collection("community_pages")
      .doc("locality:ch:zh:zuerich")
      .get();
    return page.data()?.merge_into?.status === "failed" ? page.data() : null;
  }, "self merge rejection", 30000, 1000);

  await db
    .collection("community_merges")
    .doc("locality:ch:sz:pfaeffikon")
    .set({
      source_community_key: "locality:ch:sz:pfaeffikon",
      target_community_key: "locality:ch:zh:zuerich",
      status: "active",
      source_scope: "locality",
      target_scope: "locality",
      source_display_name: "Pfaffikon SZ",
      target_display_name: "Zurich",
      source_geography: {
        countryCode: "CH",
        countryName: "Switzerland",
        regionCode: "SZ",
        regionName: "Schwyz",
        regionSlug: "sz",
        localityName: "Pfaffikon",
        localitySlug: "pfaeffikon",
      },
      target_geography: {
        countryCode: "CH",
        countryName: "Switzerland",
        regionCode: "ZH",
        regionName: "Zurich",
        regionSlug: "zh",
        localityName: "Zurich",
        localitySlug: "zuerich",
      },
      source_slugs: ["pfaeffikon-sz"],
      source_search_aliases: ["Pfaffikon SZ"],
      info_cards: "skip",
    });

  await db
    .collection("community_pages")
    .doc("locality:ch:zh:zuerich")
    .set(
      {
        merge_into: {
          target_community_key: "locality:ch:sz:pfaeffikon",
          info_cards: "skip",
          status: "pending",
        },
      },
      { merge: true }
    );

  await waitFor(async () => {
    const page = await db
      .collection("community_pages")
      .doc("locality:ch:zh:zuerich")
      .get();
    const merge_into = page.data()?.merge_into;
    return merge_into?.status === "failed" &&
      String(merge_into.error ?? "").includes("cycle")
      ? page.data()
      : null;
  }, "cycle merge rejection", 30000, 1000);

  console.log("Testing rebuild resilience with corrupt active merge cycles...");
  await db
    .collection("community_merges")
    .doc("locality:ch:zh:zuerich")
    .set({
      source_community_key: "locality:ch:zh:zuerich",
      target_community_key: "locality:ch:sz:pfaeffikon",
      status: "active",
      source_scope: "locality",
      target_scope: "locality",
      source_display_name: "Zurich",
      target_display_name: "Pfaffikon SZ",
      source_geography: {
        countryCode: "CH",
        countryName: "Switzerland",
        regionCode: "ZH",
        regionName: "Zurich",
        regionSlug: "zh",
        localityName: "Zurich",
        localitySlug: "zuerich",
      },
      target_geography: {
        countryCode: "CH",
        countryName: "Switzerland",
        regionCode: "SZ",
        regionName: "Schwyz",
        regionSlug: "sz",
        localityName: "Pfaffikon",
        localitySlug: "pfaeffikon",
      },
      source_slugs: ["zurich"],
      source_search_aliases: ["Zurich"],
      info_cards: "skip",
    });

  await db.collection("maintenance").doc("run-rebuild-community-pages").delete().catch(() => {});
  await db.collection("maintenance").doc("run-rebuild-community-pages").set({
    created_at: FieldValue.serverTimestamp(),
  });

  await waitFor(async () => {
    const triggerDoc = await db
      .collection("maintenance")
      .doc("run-rebuild-community-pages")
      .get();
    const data = triggerDoc.data();
    return data?.status === "DONE" ? data : null;
  }, "corrupt active-cycle rebuild completion", 30000, 1000);

  console.log("Emulator community flow completed successfully.");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
