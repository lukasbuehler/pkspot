// Runs `updateEventFieldsOnWrite` and the discovery projection in the
// emulator: events must reach the community of their place without an
// organizer picking it.
const assert = require("node:assert/strict");
const admin = require("firebase-admin");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    "Refusing to run event community integration tests without FIRESTORE_EMULATOR_HOST."
  );
}

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-pkspot";
admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT });

const db = admin.firestore();
const { Timestamp } = admin.firestore;

const ZURICH = "locality:ch:zh:zuerich";
const OERLIKON = "locality:ch:zh:oerlikon";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(read, label, timeoutMs = 30000) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    last = await read();
    if (last) return last;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function publishedEvent(name, patch) {
  const start = Date.now() + 7 * 86_400_000;
  return {
    name,
    published: true,
    publication_state: "published",
    visibility: "public",
    start: Timestamp.fromMillis(start),
    end: Timestamp.fromMillis(start + 4 * 3_600_000),
    ...patch,
  };
}

async function discoveryKeys(eventId) {
  return waitFor(async () => {
    const snapshot = await db.collection("event_discovery").doc(eventId).get();
    const keys = snapshot.get("community_keys");
    const derived = (await db.collection("events").doc(eventId).get()).get(
      "resolved_community_keys"
    );
    // The projection is rewritten after the trigger stores the derived keys.
    return Array.isArray(keys) &&
      Array.isArray(derived) &&
      derived.every((key) => keys.includes(key))
      ? { keys, derived }
      : null;
  }, `community keys of ${eventId}`);
}

async function main() {
  // Community areas and merges must exist before the first event write,
  // because the trigger caches them per instance.
  await db.collection("community_pages").doc(ZURICH).set({
    communityKey: ZURICH,
    scope: "locality",
    displayName: "Zürich",
    published: true,
    geography: {
      countryCode: "CH",
      countryName: "Switzerland",
      regionCode: "ZH",
      localityName: "Zürich",
    },
    bounds_center: [47.3769, 8.5417],
    bounds_radius_m: 8000,
  });
  await db.collection("community_merges").doc(OERLIKON).set({
    source_community_key: OERLIKON,
    target_community_key: ZURICH,
    status: "active",
  });

  await db.collection("events").doc("zurich-area-jam").set(
    publishedEvent("Zurich area jam", {
      country_code: "CH",
      location_raw: { lat: 47.38, lng: 8.53 },
    })
  );
  const area = await discoveryKeys("zurich-area-jam");
  assert.deepEqual(area.derived, ["country:ch", ZURICH]);
  assert.ok(area.keys.includes(ZURICH), "the discovery projection lists the area community");

  await db.collection("events").doc("merged-pick-jam").set(
    publishedEvent("Merged pick jam", { community_keys: [OERLIKON] })
  );
  const merged = await waitFor(async () => {
    const result = await discoveryKeys("merged-pick-jam");
    return result.derived.includes("country:ch") ? result : null;
  }, "the country derived from the merged pick");
  // The merged pick resolves to Zürich, and Zürich's country fills in the
  // event's country, so the country community is added too.
  assert.deepEqual(merged.keys, [OERLIKON, "country:ch", ZURICH]);

  // Pfäffikon ZH is in the emulator geocoder's mock data, so the Spot keeps
  // this address after the address trigger runs.
  await db.collection("spots").doc("pfaeffikon-spot").set({
    name: { en: "Pfäffikon spot" },
    location_raw: { lat: 47.3688, lng: 8.7854 },
    address: {
      locality: "Pfäffikon",
      region: { code: "ZH", name: "Zürich" },
      country: { code: "CH", name: "Schweiz" },
    },
  });
  await db.collection("events").doc("spot-jam").set(
    publishedEvent("Spot jam", {
      spot_ids: ["pfaeffikon-spot"],
      // Inside the Zürich area; the linked Spot is the more precise source.
      location_raw: { lat: 47.38, lng: 8.53 },
    })
  );
  const spot = await discoveryKeys("spot-jam");
  const derived = spot.derived.join(", ");
  assert.ok(spot.derived.includes("country:ch"), `the Spot's country is added: ${derived}`);
  assert.ok(
    spot.derived.some((key) => /^locality:ch:zh:pf.*ikon$/u.test(key)),
    `the Spot's locality is added: ${derived}`
  );
  assert.ok(!spot.derived.includes(ZURICH), `the overlapping area is not added: ${derived}`);
  assert.equal(
    (await db.collection("events").doc("spot-jam").get()).get("country_code"),
    "CH",
    "the country comes from the Spot"
  );

  // Moving the venue to a Spot in another country moves the inferred country.
  // Paris is in the emulator geocoder's mock data too.
  await db.collection("spots").doc("paris-spot").set({
    name: { en: "Paris spot" },
    location_raw: { lat: 48.8566, lng: 2.3522 },
    address: {
      locality: "Paris",
      region: { code: "IDF", name: "Île-de-France" },
      country: { code: "FR", name: "France" },
    },
  });
  await db.collection("events").doc("spot-jam").update({
    spot_ids: ["paris-spot"],
    location_raw: { lat: 48.8566, lng: 2.3522 },
  });
  const moved = await waitFor(async () => {
    const snapshot = await db.collection("events").doc("spot-jam").get();
    return snapshot.get("country_code") === "FR" ? snapshot : null;
  }, "the country of the new venue");
  assert.equal(moved.get("country_code_inferred"), true);
  assert.deepEqual(moved.get("region_keys"), ["europe"]);
  assert.ok(
    !moved.get("resolved_community_keys").includes("country:ch"),
    "the old country community is gone"
  );

  // An organizer's country stays, wherever the venue is.
  assert.equal(
    (await db.collection("events").doc("zurich-area-jam").get()).get(
      "country_code_inferred"
    ),
    undefined,
    "a chosen country is not marked as inferred"
  );

  console.log("Event community integration tests passed.");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
