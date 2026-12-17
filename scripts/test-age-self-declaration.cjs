// Emulator test for age self-declaration: the setAgeDeclaration and
// refreshAgeEligibility callables, the protected-action region check and the
// restrict-list pass, against a real Firestore emulator. Residence signals
// (store country, platform age-law flags) lock at a native refresh; the
// restrict-list pass only pauses by the last IP region, because the store
// country is never stored. The declared
// range and decision live in owner-only `user_age/{uid}`; `users/{uid}` only
// carries the server-computed `adult_features` flag.
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {createRequire} = require("node:module");
const load = createRequire(require("node:path").resolve("functions/package.json"));
const admin = load("firebase-admin");
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Firestore emulator required");

const SECRET = "emulator-geo-token-secret-with-entropy";
Object.assign(process.env, {
  PKSPOT_GEO_TOKEN_SECRET: SECRET,
});
admin.initializeApp({projectId: "demo-pkspot"});
const db = admin.firestore();

const lib = "../functions/lib";
const {
  setAgeDeclaration,
  refreshAgeEligibility,
  applyAgeRegionRestriction,
  applyRestrictListSchedule,
  dueAgeHoldAccounts,
  claimAgeHoldDeletion,
  deleteDueAgeHoldAccounts,
  holdPlatformUnder13Accounts,
  confirmAgeAfterHold,
  reconcileAgeEligibility,
  revokeSelfDeclaredAdultFeatures,
  onAgeSelfDeclarationSwitchWritten,
} = require(`${lib}/functions/src/ageEligibilityFunctions.js`);
const {buildPublicUserProfile} =
  require(`${lib}/functions/src/userProfileProjection.js`);
const {sendDeletionReminders} =
  require(`${lib}/functions/src/ageAccountEmailFunctions.js`);
const {sessionAdult} = require(`${lib}/functions/src/plannedSessionPolicy.js`);
const {updateAgePolicy, updateAgePolicyV2} =
  require(`${lib}/functions/src/userFunctions.js`);
const {minimiseStoreAgeData} = require("./minimise_store_age_data.cjs");
const {setLocalLegendParticipation} =
  require(`${lib}/functions/src/trainingSummaryFunctions.js`);
const {requireAdultFeatureAction, loadAgeRegions, adultFeaturesAllowed} =
  require(`${lib}/functions/src/adultFeatureEligibility.js`);
const {signGeoRegionToken} = require(`${lib}/src/db/utils/geo-region-token.js`);
const {buildEventDiscoveryProjection, isEventOpenableByKnownReference} =
  require(`${lib}/src/db/schemas/EventDiscoverySchema.js`);

const ANDROID = {appId: "1:294969617102:android:7dc490ae0f078f00313e9f"};
const VERIFIED = {
  adult_eligibility: "verified",
  age_band: "18_plus",
  assurance: {
    status: "active",
    approval_basis: "tested",
    client_integrity: "play_integrity_request_bound",
  },
};
const WEB = {appId: "1:294969617102:web:test"};
const CH = {country: "CH"};
const GB = {country: "GB"};

const token = (region) => signGeoRegionToken(region, SECRET, Date.now());
const user = async (uid) => (await db.doc(`users/${uid}`).get()).data();
const age = async (uid) => (await db.doc(`user_age/${uid}`).get()).data() ?? {};
const decision = async (uid) => (await age(uid)).age_eligibility;
const declare = (uid, band, confirmed = true) =>
  setAgeDeclaration.run({auth: {uid}, app: WEB, data: {band, confirmed}});
const refresh = (uid, app, data) =>
  refreshAgeEligibility.run({auth: {uid}, app, data});
const nativeRefresh = async (uid, region = CH, extra = {}) =>
  refresh(uid, ANDROID, {
    ipToken: await token(region),
    storeCountry: region.country === "CH" ? "CHE" : "GBR",
    platform: {mandatorySharing: false},
    ...extra,
  });
const rejects = async (promise, code, reason) => {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    if (reason) assert.equal(error.details?.reason, reason);
    return true;
  });
};
const restrict = (code, extra = {}) => db.doc(`age_regions/${code}`).set({
  code,
  status: "verification_required",
  reason: "test",
  sources: [],
  reviewed_by: "test",
  reviewed_at_raw_ms: 0,
  policy_version: 1,
  ...extra,
});
const DAY = 24 * 60 * 60 * 1000;
// The store country is never stored in any form.
const assertNoStoreCountry = (data) => {
  assert.equal("store_country" in data, false);
  assert.equal("store_country_observed_at_raw_ms" in data, false);
};

// A published community event as `createCommunityEvent` stores it.
const seedEvent = async (id, uid, extra = {}) => {
  const start = admin.firestore.Timestamp.fromDate(new Date("2027-01-10T12:00:00Z"));
  const end = admin.firestore.Timestamp.fromDate(new Date("2027-01-10T14:00:00Z"));
  await db.doc(`events/${id}`).set({
    name: id,
    slug: `community-event-${id}`,
    start,
    end,
    country_code: "CH",
    region_keys: ["europe"],
    community_keys: ["country:ch"],
    owner: {type: "user", user_id: uid},
    created_by: {uid},
    organizer_user: {uid, display_name: uid, profile_picture: "p.jpg"},
    listing_tier: "community",
    community_broadcast: "on_publish",
    lifecycle_status: "planned",
    publication_state: "published",
    published: true,
    visibility: "public",
    discoverability: {audience: "global"},
    ...extra,
  });
  await db.doc(`event_slugs/community-event-${id}`).set({event_id: id});
};
const event = async (id) => (await db.doc(`events/${id}`).get()).data();
// Unlisted: out of the discovery projection (and so out of Typesense, lists,
// the map and previews), still openable through its slug.
const assertUnlisted = async (id, uid) => {
  const data = await event(id);
  assert.equal(data.visibility, "unlisted");
  assert.deepEqual(data.discoverability, {audience: "none"});
  assert.equal(data.community_broadcast, "none");
  assert.deepEqual(data.region_keys, []);
  assert.deepEqual(data.community_keys, []);
  assert.deepEqual(data.organizer_user, {uid});
  assert.equal(buildEventDiscoveryProjection(data), null);
  assert.equal(isEventOpenableByKnownReference(data), true);
  assert.equal(
    (await db.doc(`event_slugs/community-event-${id}`).get()).data().event_id,
    id,
  );
};
const assertListed = async (id) => {
  const data = await event(id);
  assert.equal(data.visibility, "public");
  assert.ok(buildEventDiscoveryProjection(data));
};

// Only Firestore is emulated, so writing the switch does not run its
// trigger: the flag stays set until a test runs the revocation itself.
const SWITCH = "age_settings/self_declaration";
const setSwitch = (enabled) => db.doc(SWITCH).set({enabled});
const withSwitchOff = async (run) => {
  await setSwitch(false);
  try {
    await run();
  } finally {
    await setSwitch(true);
  }
};
/** Runs the switch trigger for a change from `before` to `after`. */
const switchChanged = (before, after) =>
  onAgeSelfDeclarationSwitchWritten.run({
    params: {},
    data: {
      before: {data: () => before},
      after: {data: () => after},
    },
  });
const PUBLIC_PROFILE = {
  account_privacy: "public",
  profile_visibility: "public",
  public_profile_enabled: true,
  public_search: true,
};

before(async () => {
  await db.recursiveDelete(db.collection("events"));
  await db.recursiveDelete(db.collection("event_slugs"));
  await db.recursiveDelete(db.collection("users"));
  await db.recursiveDelete(db.collection("user_age"));
  await db.recursiveDelete(db.collection("age_regions"));
  await db.recursiveDelete(db.collection("spot_legend_tallies"));
  await setSwitch(true);
  await restrict("GB");
  // Australia's minimum account age, written before the first region read
  // (Functions cache the list for a minute).
  await restrict("AU", {
    status: "self_declaration_allowed",
    minimum_account_age: {age: 16, new_accounts_from_raw_ms: Date.UTC(2025, 11, 9, 13)},
  });
});

after(async () => {
  // Other suites read the switch and the region list, so a suite run in the
  // same emulator afterwards must not inherit this one's.
  await db.doc(SWITCH).delete();
  await db.recursiveDelete(db.collection("age_regions"));
  await db.terminate();
  await admin.app().delete();
});

test("a declaration needs a profile, a valid band and confirmation", async () => {
  await rejects(declare("nobody", "18_plus"), "failed-precondition");
  await db.doc("users/validation").set({display_name: "V"});
  await rejects(declare("validation", "12_and_under"), "invalid-argument");
  await rejects(declare("validation", "18_plus", false), "invalid-argument");
});

test("the app establishes a self-declared adult; age data stays off the user document", async () => {
  await db.doc("users/adult").set({display_name: "Adult"});
  const declared = await declare("adult", "18_plus");
  assert.equal(declared.ok, true);
  assert.equal(declared.change, "initial");
  assert.equal(declared.self_declaration_enabled, true);
  assert.equal((await decision("adult")).adult_features, "not_allowed");

  assert.deepEqual(await nativeRefresh("adult"), {
    self_declaration_enabled: true,
    upcoming_verification: null,
  });
  const stored = await age("adult");
  assert.equal(stored.age_declaration.band, "18_plus");
  assert.equal(stored.age_eligibility.adult_features, "allowed");
  assert.equal(stored.age_eligibility.basis, "self_declared");
  assert.deepEqual(stored.age_eligibility.region, CH);
  assert.ok(stored.age_eligibility.evaluated_at instanceof admin.firestore.Timestamp);
  // The store country is used for the decision and never stored; only its
  // state is part of the decision.
  assert.equal(JSON.stringify(stored).includes("CHE"), false);
  assertNoStoreCountry(stored);
  assert.equal(stored.age_eligibility.signals.store, "clear");

  const profile = await user("adult");
  assert.equal(profile.adult_features, true);
  assert.equal(profile.age_declaration, undefined);
  assert.equal(profile.age_eligibility, undefined);
});

test("an evidence-free probe changes nothing and keeps the region", async () => {
  const before = await age("adult");
  // It also says that a region has a minimum account age (this suite's
  // Australia entry); only then does the app send where a 13 to 17 account is.
  assert.deepEqual(await refresh("adult", WEB, {}), {
    self_declaration_enabled: true,
    minimum_account_age_rules: true,
  });
  assert.deepEqual(await age("adult"), before);
});

test("with the switch off nothing is evaluated or written", async () => {
  await withSwitchOff(async () => {
    const before = await age("adult");
    const result = await refresh("adult", ANDROID, {ipToken: await token(GB)});
    assert.deepEqual(result, {self_declaration_enabled: false});
    assert.deepEqual(await age("adult"), before);
  });
  // A missing switch document means off too.
  await db.doc(SWITCH).delete();
  try {
    assert.deepEqual(await refresh("adult", WEB, {}),
      {self_declaration_enabled: false, minimum_account_age_rules: true});
  } finally {
    await setSwitch(true);
  }
});

test("the web cannot establish, and its payload cannot claim native signals", async () => {
  await db.doc("users/web-only").set({display_name: "Web"});
  await declare("web-only", "18_plus");
  await refresh("web-only", WEB, {
    ipToken: await token(CH),
    storeCountry: "CHE",
    platform: {mandatorySharing: true},
  });
  const stored = await decision("web-only");
  assert.equal(stored.reason, "app_required");
  assert.equal(stored.signals.store, undefined);
  assertNoStoreCountry(await age("web-only"));
  const profile = await user("web-only");
  assert.equal(profile.age_policy, undefined);
  assert.equal(profile.adult_features, undefined);
});

test("a web session pauses abroad and resumes at home; the flag stays", async () => {
  await refresh("adult", WEB, {ipToken: await token(GB)});
  assert.equal((await decision("adult")).adult_features, "paused");
  assert.equal((await user("adult")).adult_features, true);
  await refresh("adult", WEB, {ipToken: await token(CH)});
  assert.equal((await decision("adult")).adult_features, "allowed");
  assert.equal((await user("adult")).adult_features, true);
});

test("a forged IP token keeps the stored decision", async () => {
  const forged = await signGeoRegionToken(CH, "wrong-secret", Date.now());
  await refresh("adult", ANDROID, {ipToken: forged, storeCountry: "CHE"});
  const stored = await decision("adult");
  assert.equal(stored.adult_features, "allowed");
  assert.equal(stored.signals.ip, "missing");
  assert.deepEqual(stored.region, CH);
});

test("a platform age-law flag is a residence lock: profile private, events unlisted", async () => {
  await db.doc("users/adult").update(PUBLIC_PROFILE);
  await seedEvent("adult-jam", "adult");
  await nativeRefresh("adult", CH, {platform: {mandatorySharing: true}});
  const locked = await decision("adult");
  assert.equal(locked.adult_features, "suspended");
  assert.equal(locked.reason, "platform_requirement");
  assert.equal(locked.self_declaration_established, true);
  const profile = await user("adult");
  assert.equal(profile.age_policy.platform_age_requirement, "mandatory_sharing");
  assert.equal(profile.adult_features, undefined);
  assert.equal(profile.public_profile_enabled, false);
  assert.equal(profile.public_search, false);
  assert.equal(profile.account_privacy, "private");
  assert.equal(buildPublicUserProfile(profile), null);
  await assertUnlisted("adult-jam", "adult");

  // A check that did not run keeps it, and a web check with a clear IP
  // never lifts it.
  await nativeRefresh("adult", CH, {platform: {}});
  assert.equal((await user("adult")).age_policy.platform_age_requirement, "mandatory_sharing");
  await refresh("adult", WEB, {ipToken: await token(CH)});
  assert.equal((await decision("adult")).adult_features, "suspended");

  // A native refresh with a clear store and no platform flag lifts it. The
  // profile stays private until the person turns it public again.
  await nativeRefresh("adult");
  assert.equal((await decision("adult")).adult_features, "allowed");
  const restored = await user("adult");
  assert.equal(restored.age_policy.platform_age_requirement, undefined);
  assert.equal(restored.adult_features, true);
  assert.equal(restored.public_profile_enabled, false);
});

test("protected actions need a fresh clear IP for self-declared adults", async () => {
  const adult = await user("adult");
  await rejects(
    requireAdultFeatureAction("adult", adult, undefined),
    "failed-precondition",
    "age_region_check_required",
  );
  await requireAdultFeatureAction("adult", adult, await token(CH));
  await rejects(
    requireAdultFeatureAction("adult", adult, await token(GB)),
    "permission-denied",
    "region_requires_verification",
  );
  assert.equal((await decision("adult")).adult_features, "paused");
  assert.equal((await user("adult")).adult_features, true);
  // Back in an allowed region, the action lifts the IP-only pause itself.
  await requireAdultFeatureAction("adult", await user("adult"), await token(CH));
  assert.equal((await decision("adult")).adult_features, "allowed");
});

test("a restrict-list entry pauses people last seen there; residents lock at their next app open", async () => {
  // Resident: store country DE, last IP DE. Traveller: store CH, last IP DE.
  // The pass cannot tell them apart (no store country is stored).
  for (const uid of ["resident", "traveller"]) {
    await db.doc(`users/${uid}`).set({display_name: uid, ...PUBLIC_PROFILE});
    await declare(uid, "18_plus");
    await refresh(uid, ANDROID, {
      ipToken: await token({country: "DE"}),
      storeCountry: uid === "resident" ? "DEU" : "CHE",
      platform: {mandatorySharing: false},
    });
    assert.equal((await decision(uid)).adult_features, "allowed");
    await seedEvent(`${uid}-jam`, uid);
  }
  await restrict("DE");
  const nowMs = Date.now();
  const regions = await loadAgeRegions(nowMs, true);
  const entry = regions.find((region) => region.code === "DE");
  assert.deepEqual(await applyAgeRegionRestriction(entry, regions, nowMs), {paused: 2});

  // Both are paused: everything they published stays.
  for (const uid of ["resident", "traveller"]) {
    assert.equal((await decision(uid)).adult_features, "paused");
    const paused = await user(uid);
    assert.equal(paused.adult_features, true);
    assert.equal(paused.public_profile_enabled, true);
    assert.ok(buildPublicUserProfile(paused));
    await assertListed(`${uid}-jam`);
    await rejects(
      requireAdultFeatureAction(uid, paused, await token({country: "DE"})),
      "permission-denied",
      "region_requires_verification",
    );
    assertNoStoreCountry(await age(uid));
  }
  // A second pass changes nothing.
  assert.deepEqual(await applyAgeRegionRestriction(entry, regions, nowMs), {paused: 0});

  // The resident's next app open sees the store country: residence lock,
  // like switching self-declaration off, even from an allowed IP.
  await refresh("resident", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "DEU",
    platform: {mandatorySharing: false},
  });
  const locked = await decision("resident");
  assert.equal(locked.adult_features, "suspended");
  assert.equal(locked.reason, "residence_requires_verification");
  const resident = await user("resident");
  assert.equal(resident.adult_features, undefined);
  assert.equal(resident.public_profile_enabled, false);
  assert.equal(resident.public_search, false);
  assert.equal(resident.account_privacy, "private");
  assert.equal(buildPublicUserProfile(resident), null);
  await assertUnlisted("resident-jam", "resident");
  assert.equal((await age("resident")).age_declaration.band, "18_plus");
  assertNoStoreCountry(await age("resident"));

  // The traveller back home resumes on the web.
  await refresh("traveller", WEB, {ipToken: await token(CH)});
  assert.equal((await decision("traveller")).adult_features, "allowed");

  // The lock survives web checks with a clear IP, and actions refuse.
  await refresh("resident", WEB, {ipToken: await token(CH)});
  assert.equal((await decision("resident")).adult_features, "suspended");
  await rejects(
    requireAdultFeatureAction("resident", await user("resident"), await token(CH)),
    "permission-denied",
    "age_eligibility",
  );

  // The store country leaving the list: web checks still keep the lock
  // (they never see a store country); the next native refresh lifts it.
  // The profile stays private until the person turns it public again.
  await db.doc("age_regions/DE").delete();
  await loadAgeRegions(Date.now(), true);
  await refresh("resident", WEB, {ipToken: await token(CH)});
  assert.equal((await decision("resident")).adult_features, "suspended");
  await refresh("resident", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "DEU",
    platform: {mandatorySharing: false},
  });
  assert.equal((await decision("resident")).adult_features, "allowed");
  const restored = await user("resident");
  assert.equal(restored.adult_features, true);
  assert.equal(restored.public_profile_enabled, false);
});

test("a native refresh locks a resident and pauses a traveller", async () => {
  // Store country allowed + IP restricted = pause.
  await db.doc("users/visitor").set({display_name: "Visitor", ...PUBLIC_PROFILE});
  await declare("visitor", "18_plus");
  await nativeRefresh("visitor");
  await seedEvent("visitor-jam", "visitor");
  await refresh("visitor", ANDROID, {
    ipToken: await token(GB),
    storeCountry: "CHE",
    platform: {mandatorySharing: false},
  });
  assert.equal((await decision("visitor")).adult_features, "paused");
  assert.equal((await user("visitor")).public_profile_enabled, true);
  await assertListed("visitor-jam");

  // Store country restricted = lock, even with an allowed IP.
  await db.doc("users/uk-resident").set({display_name: "UK", ...PUBLIC_PROFILE});
  await declare("uk-resident", "18_plus");
  await nativeRefresh("uk-resident");
  await seedEvent("uk-jam", "uk-resident");
  await refresh("uk-resident", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "GBR",
    platform: {mandatorySharing: false},
  });
  const locked = await decision("uk-resident");
  assert.equal(locked.adult_features, "suspended");
  assert.equal(locked.reason, "residence_requires_verification");
  assertNoStoreCountry(await age("uk-resident"));
  const profile = await user("uk-resident");
  assert.equal(profile.adult_features, undefined);
  assert.equal(profile.public_profile_enabled, false);
  await assertUnlisted("uk-jam", "uk-resident");
  await rejects(
    requireAdultFeatureAction("uk-resident", profile, await token(CH)),
    "permission-denied",
    "age_eligibility",
  );

  // Verifying restores access in every region.
  await db.doc("users/uk-resident").update({age_policy: VERIFIED});
  await reconcileAgeEligibility("uk-resident");
  assert.equal((await decision("uk-resident")).basis, "verified");
  assert.equal((await user("uk-resident")).adult_features, true);
  await requireAdultFeatureAction("uk-resident", await user("uk-resident"), undefined);
});

test("verified evidence that lapses closes the profile and unlists events", async () => {
  // Verified only, never established by the app: the flag goes.
  await db.doc("users/lapsed").set({
    display_name: "Lapsed",
    age_policy: VERIFIED,
    ...PUBLIC_PROFILE,
  });
  await declare("lapsed", "18_plus");
  assert.equal((await user("lapsed")).adult_features, true);
  await seedEvent("lapsed-jam", "lapsed");
  await db.doc("users/lapsed").update({
    age_policy: admin.firestore.FieldValue.delete(),
  });
  await reconcileAgeEligibility("lapsed");
  const profile = await user("lapsed");
  assert.equal(profile.adult_features, undefined);
  assert.equal(profile.public_profile_enabled, false);
  assert.equal(profile.public_search, false);
  await assertUnlisted("lapsed-jam", "lapsed");

  // Established and verified, last seen by the app with a restricted store
  // country: the lapse is a residence lock (only the state was kept).
  await db.doc("users/lapsed-uk").set({display_name: "Lapsed UK", ...PUBLIC_PROFILE});
  await declare("lapsed-uk", "18_plus");
  await nativeRefresh("lapsed-uk");
  await db.doc("users/lapsed-uk").update({age_policy: VERIFIED});
  await reconcileAgeEligibility("lapsed-uk");
  await refresh("lapsed-uk", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "GBR",
    platform: {mandatorySharing: false},
  });
  assert.equal((await decision("lapsed-uk")).basis, "verified");
  assert.equal((await decision("lapsed-uk")).signals.store, "restricted");
  assert.equal((await user("lapsed-uk")).public_profile_enabled, true);
  await seedEvent("lapsed-uk-jam", "lapsed-uk");
  await db.doc("users/lapsed-uk").update({
    age_policy: admin.firestore.FieldValue.delete(),
  });
  await reconcileAgeEligibility("lapsed-uk");
  const lock = await decision("lapsed-uk");
  assert.equal(lock.adult_features, "suspended");
  assert.equal(lock.reason, "residence_requires_verification");
  assert.equal((await user("lapsed-uk")).adult_features, undefined);
  assert.equal((await user("lapsed-uk")).public_profile_enabled, false);
  await assertUnlisted("lapsed-uk-jam", "lapsed-uk");
});

test("an upcoming entry for the store country returns its date and writes no region", async () => {
  const from = Date.now() + 30 * DAY;
  await restrict("FR", {effective_from_raw_ms: from});
  await restrict("IT", {effective_from_raw_ms: Date.now() + 120 * DAY});
  await loadAgeRegions(Date.now(), true);
  await db.doc("users/soon").set({display_name: "Soon"});
  await declare("soon", "18_plus");
  const before = await refresh("soon", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "FRA",
    platform: {mandatorySharing: false},
  });
  assert.deepEqual(before, {
    self_declaration_enabled: true,
    upcoming_verification: {from_raw_ms: from},
  });
  const stored = await age("soon");
  assert.equal(stored.age_eligibility.adult_features, "allowed");
  assertNoStoreCountry(stored);
  assert.equal(JSON.stringify(stored).includes("FR"), false);
  assert.equal(JSON.stringify(await user("soon")).includes("FR"), false);

  // Outside the notice window, from the web, or for a verified adult:
  // no date.
  const later = await refresh("soon", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "ITA",
    platform: {mandatorySharing: false},
  });
  assert.equal(later.upcoming_verification, null);
  const web = await refresh("soon", WEB, {
    ipToken: await token(CH),
    storeCountry: "FRA",
  });
  assert.equal("upcoming_verification" in web, false);
  await db.doc("users/soon").update({age_policy: VERIFIED});
  await reconcileAgeEligibility("soon");
  const verified = await refresh("soon", ANDROID, {
    ipToken: await token(CH),
    storeCountry: "FRA",
    platform: {mandatorySharing: false},
  });
  assert.equal(verified.upcoming_verification, null);
  await db.doc("age_regions/FR").delete();
  await db.doc("age_regions/IT").delete();
  await loadAgeRegions(Date.now(), true);
});

test("daily maintenance applies entries that became effective or expired", async () => {
  const start = Date.now() + DAY;
  const end = Date.now() + 3 * DAY;
  await restrict("NL", {effective_from_raw_ms: start, effective_until_raw_ms: end});
  await db.doc("users/dutch").set({display_name: "Dutch", ...PUBLIC_PROFILE});
  await declare("dutch", "18_plus");
  await refresh("dutch", ANDROID, {
    ipToken: await token({country: "NL"}),
    storeCountry: "CHE",
    platform: {mandatorySharing: false},
  });
  assert.equal((await decision("dutch")).adult_features, "allowed");

  // Before the start date nothing changes.
  await applyRestrictListSchedule(Date.now());
  assert.equal((await decision("dutch")).adult_features, "allowed");

  // From the start date the daily run pauses; a second run changes nothing.
  const first = await applyRestrictListSchedule(start + 1);
  assert.ok(first.paused >= 1);
  const paused = await decision("dutch");
  assert.equal(paused.adult_features, "paused");
  assert.equal((await user("dutch")).adult_features, true);
  assert.deepEqual(await applyRestrictListSchedule(start + 2), {paused: 0, resumed: 0});
  assert.deepEqual(await decision("dutch"), paused);

  // After the end date the daily run lifts the IP pause.
  const lifted = await applyRestrictListSchedule(end + 1);
  assert.ok(lifted.resumed >= 1);
  assert.equal((await decision("dutch")).adult_features, "allowed");
  assert.equal((await applyRestrictListSchedule(end + 2)).resumed, 0);
  await db.doc("age_regions/NL").delete();
  await loadAgeRegions(Date.now(), true);
});

test("a new decision drops the subdivision of the previous region", async () => {
  await db.doc("users/zurich").set({display_name: "Zurich"});
  await declare("zurich", "18_plus");
  await nativeRefresh("zurich", {country: "CH", subdivision: "CH-ZH"});
  assert.deepEqual((await decision("zurich")).region, {country: "CH", subdivision: "CH-ZH"});
  await nativeRefresh("zurich", CH);
  assert.deepEqual((await decision("zurich")).region, CH);
});

test("moving down is immediate and closes the public profile; moving up waits", async () => {
  await db.doc("users/adult").update({
    account_privacy: "public",
    profile_visibility: "public",
    public_profile_enabled: true,
    public_search: true,
  });
  const down = await declare("adult", "16_to_17");
  assert.equal(down.change, "down");
  const stored = await age("adult");
  assert.equal(stored.age_eligibility.reason, "minor");
  assert.equal(stored.age_eligibility.self_declaration_established, false);
  const profile = await user("adult");
  assert.equal(profile.adult_features, undefined);
  assert.equal(profile.public_profile_enabled, false);
  assert.equal(profile.public_search, false);
  assert.equal(profile.account_privacy, "private");

  const early = await declare("adult", "18_plus");
  assert.equal(early.ok, false);
  assert.equal(early.reason, "cooldown");
  assert.equal(
    early.retry_at_ms,
    stored.age_declaration.declared_at_raw_ms + 7 * 24 * 60 * 60 * 1000,
  );
  assert.equal((await age("adult")).age_declaration.band, "16_to_17");
  const same = await declare("adult", "16_to_17");
  assert.equal(same.change, "same");
  assert.equal(
    (await age("adult")).age_declaration.declared_at_raw_ms,
    stored.age_declaration.declared_at_raw_ms,
  );
});

test("a checked store age taken after a wrong choice lifts the wait, up to that age", async () => {
  const checkedAt = (ms, extra = {}) => ({
    source: "ios_declared_age_range",
    platform: "ios",
    participation_state: "allowed",
    age_band: "18_plus",
    adult_eligibility: "verified",
    assurance: {
      status: "active",
      client_integrity: "apple_app_attest_request_bound",
      evidence_strength: "independently_checked",
      approval_basis: "apple:platform_age_signal:confirmed:request_bound:v1",
      verification_id: "check-1",
      evaluated_at: new Date(ms),
      verified_at: new Date(ms),
      ...extra,
    },
  });
  await db.doc("users/misclick").set({display_name: "Misclick"});
  await declare("misclick", "18_plus");
  const down = await declare("misclick", "16_to_17");
  assert.equal(down.change, "down");
  const chosenAt = down.declaration.declared_at_raw_ms;

  // A checked 18+ from before the lower choice does not count: the person
  // chose lower knowing it.
  await db.doc("users/misclick").update({age_policy: checkedAt(chosenAt - 60_000)});
  assert.equal((await declare("misclick", "18_plus")).reason, "cooldown");
  // A store range the person declared in the store counts for nothing. The
  // server stores it as not verified, without an approval basis.
  const selfDeclared = checkedAt(chosenAt + 1_000, {evidence_strength: "self_declared"});
  delete selfDeclared.assurance.approval_basis;
  await db.doc("users/misclick").update({
    age_policy: {...selfDeclared, adult_eligibility: "not_verified"},
  });
  assert.equal((await declare("misclick", "18_plus")).reason, "cooldown");
  // Not bound to the request: no evidence.
  await db.doc("users/misclick").update({age_policy: checkedAt(chosenAt + 1_000, {
    client_integrity: "unverified_client",
  })});
  assert.equal((await declare("misclick", "18_plus")).reason, "cooldown");

  // A checked, request-bound 18+ from after the choice: corrected at once.
  await db.doc("users/misclick").update({age_policy: checkedAt(chosenAt + 1_000)});
  const up = await declare("misclick", "18_plus");
  assert.equal(up.ok, true);
  assert.equal(up.change, "up");
  const stored = await age("misclick");
  assert.equal(stored.age_declaration.band, "18_plus");
  assert.equal(stored.age_declaration.raised_on, "checked_evidence");
  const note = (await db.doc("users/misclick/age_assurance_records/check-1").get()).data();
  assert.equal(note.declared_range_raised.from, "16_to_17");
  assert.equal(note.declared_range_raised.to, "18_plus");

  // A checked 16 or 17 lifts the wait only up to 16 or 17.
  await db.doc("users/teen").set({display_name: "Teen"});
  await declare("teen", "16_to_17");
  const teenDown = await declare("teen", "13_to_15");
  await db.doc("users/teen").update({age_policy: {
    ...checkedAt(teenDown.declaration.declared_at_raw_ms + 1_000, {evidence_strength: "guardian_managed"}),
    age_band: "16_to_17",
    adult_eligibility: "not_verified",
  }});
  assert.equal((await declare("teen", "18_plus")).reason, "cooldown");
  assert.equal((await declare("teen", "16_to_17")).change, "up");
});

test("moving down unlists the person's public community events at once", async () => {
  await db.doc("users/organizer-down").set({display_name: "Organizer"});
  await declare("organizer-down", "18_plus");
  await nativeRefresh("organizer-down");
  await db.doc("users/organizer-down").update({public_profile_enabled: true});
  assert.equal((await user("organizer-down")).adult_features, true);
  await seedEvent("down-planned", "organizer-down");
  await seedEvent("down-cancelled", "organizer-down", {lifecycle_status: "cancelled"});
  await seedEvent("down-formal", "organizer-down", {listing_tier: "formal"});
  await seedEvent("down-other", "someone-else");

  assert.equal((await declare("organizer-down", "16_to_17")).change, "down");
  await assertUnlisted("down-planned", "organizer-down");
  await assertUnlisted("down-cancelled", "organizer-down");
  assert.equal((await event("down-cancelled")).lifecycle_status, "cancelled");
  // Only their community events: formal events and others' events stay.
  await assertListed("down-formal");
  await assertListed("down-other");

  // Moving down again (or staying) is a no-op for events already unlisted.
  const unlisted = await event("down-planned");
  await declare("organizer-down", "13_to_15");
  assert.deepEqual(await event("down-planned"), unlisted);
});

test("below 18, region evidence only checks the minimum account age", async () => {
  await db.doc("users/teen").set({display_name: "Teen"});
  await declare("teen", "16_to_17");
  const before = await age("teen");
  await nativeRefresh("teen", GB);
  const after = await age("teen");
  assert.deepEqual(after.age_eligibility, before.age_eligibility);
  assert.equal(before.age_eligibility.region, undefined);
  // No minimum in GB: the result is kept without any region.
  assert.equal(after.minimum_age_check.source, "app_store");
  assert.equal("minimum_band" in after.minimum_age_check, false);
  assert.equal("region" in after.minimum_age_check, false);
});

test("verified evidence needs a declared range, and the lower range wins", async () => {
  await withSwitchOff(async () => {
    await db.doc("users/verified").set({display_name: "V", age_policy: VERIFIED});
    await reconcileAgeEligibility("verified");
    assert.equal((await user("verified")).adult_features, undefined);

    await declare("verified", "18_plus");
    assert.equal((await user("verified")).adult_features, true);
    assert.equal((await decision("verified")).basis, "verified");

    await declare("verified", "16_to_17");
    assert.equal((await user("verified")).adult_features, undefined);
    assert.equal((await decision("verified")).reason, "minor");
  });
});

test("new evidence after the declaration opens 18+ through a reconcile", async () => {
  await db.doc("users/later").set({display_name: "Later"});
  await declare("later", "18_plus");
  assert.equal((await user("later")).adult_features, undefined);
  await db.doc("users/later").update({age_policy: VERIFIED});
  await reconcileAgeEligibility("later");
  assert.equal((await user("later")).adult_features, true);
});

test("with the switch off a self-declared adult's new 18+ actions are refused at once", async () => {
  await db.doc("users/switched").set({display_name: "Switched"});
  await declare("switched", "18_plus");
  await nativeRefresh("switched");
  await db.doc("users/switched").update(PUBLIC_PROFILE);
  await db.doc("users/switched-verified").set({
    display_name: "Switched verified",
    age_policy: VERIFIED,
    ...PUBLIC_PROFILE,
  });
  await declare("switched-verified", "18_plus");
  await db.doc("users/switched-again").set({display_name: "Again"});
  await declare("switched-again", "18_plus");
  await nativeRefresh("switched-again");

  const declared = await user("switched");
  const verified = await user("switched-verified");
  assert.equal(declared.adult_features, true);
  assert.equal(verified.adult_features, true);
  assert.equal(adultFeaturesAllowed(declared), true);
  assert.equal(sessionAdult(declared), true);
  assert.ok(buildPublicUserProfile(declared));

  await withSwitchOff(async () => {
    // The flag is still on the document (before the revocation runs); new
    // 18+ actions read the switch and refuse it anyway, as do the rules.
    assert.equal((await user("switched")).adult_features, true);
    assert.equal(adultFeaturesAllowed(declared, false), false);
    await rejects(
      requireAdultFeatureAction("switched", declared, await token(CH)),
      "permission-denied",
      "age_eligibility",
    );
    // A decision stored now reads the switch in its transaction: saving the
    // declaration again keeps the decision but cannot keep the flag.
    assert.equal((await user("switched-again")).adult_features, true);
    await declare("switched-again", "18_plus");
    assert.equal((await user("switched-again")).adult_features, undefined);
    assert.equal((await decision("switched-again")).basis, "self_declared");

    // A store-verified adult keeps every 18+ feature, without an IP check.
    assert.equal(adultFeaturesAllowed(verified, false), true);
    assert.equal(sessionAdult(verified), true);
    assert.ok(buildPublicUserProfile(verified));
    await requireAdultFeatureAction("switched-verified", verified, undefined);
  });
});

test("with the switch off the cleanup clears the flag, closes the profile and keeps the decision", async () => {
  await seedEvent("switched-jam", "switched");
  await seedEvent("verified-jam", "switched-verified");
  await withSwitchOff(async () => {
    const kept = await age("switched");
    assert.ok(
      (await revokeSelfDeclaredAdultFeatures({apply: false})).revoked >= 1);
    assert.equal((await user("switched")).adult_features, true);
    await assertListed("switched-jam");

    const result = await revokeSelfDeclaredAdultFeatures();
    assert.ok(result.revoked >= 1);
    assert.equal(result.skipped, 0);
    assert.equal(result.complete, true);
    const profile = await user("switched");
    assert.equal(profile.adult_features, undefined);
    assert.equal(profile.account_privacy, "private");
    assert.equal(profile.profile_visibility, "followers");
    assert.equal(profile.public_profile_enabled, false);
    assert.equal(profile.public_search, false);
    assert.equal(buildPublicUserProfile(profile), null);
    assert.deepEqual(await age("switched"), kept);
    await assertUnlisted("switched-jam", "switched");

    const verified = await user("switched-verified");
    assert.equal(verified.adult_features, true);
    assert.equal(verified.public_profile_enabled, true);
    assert.ok(buildPublicUserProfile(verified));
    await assertListed("verified-jam");
    assert.deepEqual((await event("verified-jam")).organizer_user.display_name,
      "switched-verified");
    assert.equal(
      (await revokeSelfDeclaredAdultFeatures({apply: false})).revoked, 0);
  });
});

test("switching off revokes self-declared access at once; other switch writes change nothing", async () => {
  await db.doc("users/trigger").set({display_name: "Trigger"});
  await declare("trigger", "18_plus");
  await nativeRefresh("trigger");
  await db.doc("users/trigger").update(PUBLIC_PROFILE);
  assert.equal((await user("trigger")).adult_features, true);

  // Switching on, or writing it while it stays off, does not revoke.
  await switchChanged(undefined, {enabled: true});
  await switchChanged({enabled: false}, {enabled: false});
  await switchChanged(undefined, undefined);
  assert.equal((await user("trigger")).adult_features, true);

  await setSwitch(false);
  try {
    await switchChanged({enabled: true}, {enabled: false});
    const profile = await user("trigger");
    assert.equal(profile.adult_features, undefined);
    assert.equal(profile.public_profile_enabled, false);
    assert.equal(profile.public_search, false);
    assert.equal(buildPublicUserProfile(profile), null);
    assert.equal((await user("switched-verified")).adult_features, true);
  } finally {
    await setSwitch(true);
  }

  // A late event for an earlier switch-off (deleting the document counts as
  // off) stops when the switch is on again by then, so it closes nothing.
  await nativeRefresh("trigger");
  assert.equal((await user("trigger")).adult_features, true);
  await switchChanged({enabled: true}, undefined);
  assert.equal((await user("trigger")).adult_features, true);
});

test("switching back on restores the flag on the next refresh, from the kept decision", async () => {
  const kept = await decision("switched");
  assert.equal(adultFeaturesAllowed(await user("switched")), false);
  await nativeRefresh("switched");
  const restored = await user("switched");
  assert.equal(restored.adult_features, true);
  assert.equal(adultFeaturesAllowed(restored), true);
  // The unchanged decision is not rewritten; only the flag is.
  assert.deepEqual(await decision("switched"), kept);
  // Profile privacy is the person's own choice again.
  assert.equal(restored.public_profile_enabled, false);

  // An IP-only web refresh restores it too.
  await withSwitchOff(() => revokeSelfDeclaredAdultFeatures());
  assert.equal((await user("switched")).adult_features, undefined);
  await refresh("switched", WEB, {ipToken: await token(CH)});
  assert.equal((await user("switched")).adult_features, true);
});

test("under 13 suspends the account, schedules deletion and locks the range", async () => {
  await db.doc("users/child").set({
    display_name: "Child",
    account_privacy: "public",
    public_profile_enabled: true,
  });
  const result = await declare("child", "under_13");
  assert.equal(result.ok, true);
  const profile = await user("child");
  assert.equal(profile.moderation_state.status, "suspended");
  assert.equal(profile.account_privacy, "private");
  assert.equal(profile.public_profile_enabled, false);
  const due = (await age("child")).deletion_due_raw_ms;
  assert.equal(due, result.deletion_due_raw_ms);
  assert.ok(due > Date.now() + 29 * 24 * 60 * 60 * 1000);

  assert.deepEqual(await declare("child", "18_plus"), {ok: false, reason: "locked"});
  assert.equal((await dueAgeHoldAccounts(Date.now())).includes("child"), false);
  assert.equal((await dueAgeHoldAccounts(due)).includes("child"), true);
});

const storeUnder13 = {
  source: "android_play_age_signals",
  platform: "android",
  age_band: "under_13",
  adult_eligibility: "not_verified",
  participation_state: "read_only_age_restricted",
};

test("a store under-13 signal suspends like a declared one; a corrected signal lifts it", async () => {
  await db.doc("users/store-kid").set({
    display_name: "Store kid",
    account_privacy: "public",
    public_profile_enabled: true,
  });
  await declare("store-kid", "18_plus");
  await db.doc("users/store-kid").update({age_policy: storeUnder13});
  assert.equal(await reconcileAgeEligibility("store-kid"), "hold");

  const held = await user("store-kid");
  assert.equal(held.moderation_state.status, "suspended");
  assert.equal(held.account_privacy, "private");
  assert.equal(held.public_profile_enabled, false);
  const hold = await age("store-kid");
  assert.equal(hold.deletion_reason, "platform_under_13");
  assert.equal(hold.held_from_moderation_status, "active");
  assert.ok(hold.deletion_due_raw_ms > Date.now() + 29 * DAY);
  assert.equal((await dueAgeHoldAccounts(hold.deletion_due_raw_ms)).includes("store-kid"), true);
  // A second reconcile with the same signal changes nothing.
  assert.equal(await reconcileAgeEligibility("store-kid"), "none");

  await db.doc("users/store-kid").update({
    age_policy: {...storeUnder13, age_band: "13_to_15", participation_state: "allowed"},
  });
  assert.equal(await reconcileAgeEligibility("store-kid"), "lift");
  assert.equal((await user("store-kid")).moderation_state.status, "active");
  const lifted = await age("store-kid");
  assert.equal(lifted.deletion_due_raw_ms, undefined);
  assert.equal(lifted.deletion_reason, undefined);
  assert.equal(lifted.held_at_raw_ms, undefined);
  // Access returns, but the profile stays private until they open it again.
  assert.equal((await user("store-kid")).account_privacy, "private");
});

test("a declared under 13 is never lifted by a store signal", async () => {
  await db.doc("users/declared-kid").set({display_name: "Declared kid"});
  await declare("declared-kid", "under_13");
  assert.equal((await age("declared-kid")).deletion_reason, "declared_under_13");
  await db.doc("users/declared-kid").update({
    age_policy: {...storeUnder13, age_band: "18_plus", participation_state: "allowed"},
  });
  assert.equal(await reconcileAgeEligibility("declared-kid"), "none");
  assert.ok((await age("declared-kid")).deletion_due_raw_ms);
  assert.equal((await user("declared-kid")).moderation_state.status, "suspended");
});

const confirmAge = (uid) =>
  confirmAgeAfterHold.run({auth: {uid}, app: ANDROID, data: {}});
const freshReading = (age_band, evidence_strength, readAt = new Date()) => ({
  source: "android_play_age_signals",
  age_band,
  participation_state: "allowed",
  // The server marks 18+ verified only for checked evidence.
  adult_eligibility: age_band === "18_plus" && evidence_strength !== "self_declared" ?
    "verified" :
    "not_verified",
  assurance: {
    status: "active",
    client_integrity: "play_integrity_request_bound",
    evidence_strength,
    approval_basis: "tested",
    evaluated_at: admin.firestore.Timestamp.fromDate(readAt),
  },
});

test("a declared under 13 is undone only by fresh, parent-set or checked evidence", async () => {
  await db.doc("users/mistap").set({display_name: "Mis-tap"});
  await declare("mistap", "under_13");
  const hold = await age("mistap");
  assert.equal(hold.held_from_moderation_status, "active");
  assert.ok(hold.held_at_raw_ms);

  // No reading, a self-declared store range, or an old reading: refused.
  assert.deepEqual(await confirmAge("mistap"), {ok: false, reason: "no_evidence"});
  await db.doc("users/mistap").update({age_policy: freshReading("18_plus", "self_declared")});
  assert.deepEqual(await confirmAge("mistap"), {ok: false, reason: "not_confirmed"});
  await db.doc("users/mistap").update({
    age_policy: freshReading("16_to_17", "guardian_managed", new Date(Date.now() - 60 * 60 * 1000)),
  });
  assert.deepEqual(await confirmAge("mistap"), {ok: false, reason: "stale"});
  assert.equal((await user("mistap")).moderation_state.status, "suspended");

  // A parent-set 16–17 read just now restores that range, not 18+.
  await db.doc("users/mistap").update({age_policy: freshReading("16_to_17", "guardian_managed")});
  assert.deepEqual(await confirmAge("mistap"), {ok: true, band: "16_to_17"});
  const corrected = await age("mistap");
  assert.equal(corrected.age_declaration.band, "16_to_17");
  assert.equal(corrected.age_declaration.matches_store, true);
  assert.equal(corrected.deletion_due_raw_ms, undefined);
  assert.equal(corrected.deletion_reason, undefined);
  assert.equal(corrected.hold_correction.evidence, "android_play_age_signals");
  assert.equal(
    corrected.hold_correction.declared_at_raw_ms,
    hold.age_declaration.declared_at_raw_ms,
  );
  assert.equal((await user("mistap")).moderation_state.status, "active");
  assert.equal((await dueAgeHoldAccounts(hold.deletion_due_raw_ms)).includes("mistap"), false);
  // Nothing left to undo.
  assert.deepEqual(await confirmAge("mistap"), {ok: false, reason: "not_held"});
});

test("undoing under 13 keeps a moderation suspension and needs checked 18+ for 18+", async () => {
  await db.doc("users/mistap-adult").set({display_name: "Mis-tap adult"});
  await declare("mistap-adult", "under_13");
  await db.doc("users/mistap-adult").update({
    moderation_state: {
      status: "suspended",
      case_id: "case-2",
      applied_at: admin.firestore.Timestamp.now(),
    },
    age_policy: freshReading("18_plus", "independently_checked"),
  });
  assert.deepEqual(await confirmAge("mistap-adult"), {ok: true, band: "18_plus"});
  assert.equal((await age("mistap-adult")).age_declaration.band, "18_plus");
  const moderation = (await user("mistap-adult")).moderation_state;
  assert.equal(moderation.status, "suspended");
  assert.equal(moderation.case_id, "case-2");
});

test("a store hold is not undone this way; the store lifts it", async () => {
  await db.doc("users/store-held").set({display_name: "Store held", age_policy: storeUnder13});
  await reconcileAgeEligibility("store-held");
  await db.doc("users/store-held").update({age_policy: {...storeUnder13, age_band: "under_13"}});
  assert.deepEqual(await confirmAge("store-held"), {ok: false, reason: "not_held"});
});

const AU = {country: "AU"};
// An app open with this store country (and IP region).
const appOpen = async (uid, store, ip = store) => refresh(uid, ANDROID, {
  ipToken: await token(ip),
  storeCountry: store.country,
  platform: {mandatorySharing: false},
});

test("a range under the minimum account age is suspended where the person lives", async () => {
  await db.doc("users/au-teen").set({display_name: "AU teen"});
  await declare("au-teen", "13_to_15");
  assert.equal((await age("au-teen")).deletion_due_raw_ms, undefined);

  // Travelling: the Swiss store account decides over the Australian IP.
  await appOpen("au-teen", CH, AU);
  assert.equal((await age("au-teen")).deletion_due_raw_ms, undefined);

  // An Australian store account: suspended and deleted after 30 days.
  await appOpen("au-teen", AU, CH);
  const held = await age("au-teen");
  assert.equal(held.deletion_reason, "regional_minimum_age");
  assert.ok(held.deletion_due_raw_ms > Date.now() + 29 * DAY);
  assert.equal(held.minimum_age_check.source, "app_store");
  assert.equal(held.minimum_age_check.minimum_band, "16_to_17");
  assert.equal(held.minimum_age_check.region, "AU");
  assert.equal((await user("au-teen")).moderation_state.status, "suspended");
  assert.equal((await user("au-teen")).account_privacy, "private");
  assert.equal((await dueAgeHoldAccounts(held.deletion_due_raw_ms)).includes("au-teen"), true);

  // The range cannot be raised while suspended, not even after the cooldown.
  assert.deepEqual(await declare("au-teen", "16_to_17"), {ok: false, reason: "locked"});

  // A later app open with a store account elsewhere ends it.
  await appOpen("au-teen", CH);
  const lifted = await age("au-teen");
  assert.equal(lifted.deletion_due_raw_ms, undefined);
  assert.equal(lifted.deletion_reason, undefined);
  assert.equal("region" in lifted.minimum_age_check, false);
  assert.equal((await user("au-teen")).moderation_state.status, "active");
});

test("a web-only account is checked by its IP country until the app sees its store", async () => {
  await db.doc("users/au-web").set({display_name: "AU web"});
  await declare("au-web", "13_to_15");
  // The web cannot claim a store country.
  await refresh("au-web", WEB, {ipToken: await token(AU), storeCountry: "CH"});
  const held = await age("au-web");
  assert.equal(held.deletion_reason, "regional_minimum_age");
  assert.equal(held.minimum_age_check.source, "ip");

  // The app sees a Swiss store account: it decides, and the suspension ends.
  await appOpen("au-web", CH, AU);
  assert.equal((await age("au-web")).deletion_due_raw_ms, undefined);
  // Later web visits from Australia do not override the store country.
  await refresh("au-web", WEB, {ipToken: await token(AU)});
  assert.equal((await age("au-web")).deletion_due_raw_ms, undefined);
  assert.equal((await age("au-web")).minimum_age_check.source, "app_store");
});

test("after an Australian check, declaring 13 to 15 suspends at once", async () => {
  await db.doc("users/au-down").set({display_name: "AU down"});
  await declare("au-down", "16_to_17");
  await appOpen("au-down", AU);
  assert.equal((await age("au-down")).deletion_due_raw_ms, undefined);
  assert.equal((await age("au-down")).minimum_age_check.minimum_band, "16_to_17");

  const result = await declare("au-down", "13_to_15");
  assert.equal(result.ok, true);
  assert.equal(result.hold_reason, "regional_minimum_age");
  assert.ok(result.deletion_due_raw_ms > Date.now() + 29 * DAY);
  assert.equal((await age("au-down")).deletion_reason, "regional_minimum_age");
  assert.equal((await user("au-down")).moderation_state.status, "suspended");
});

test("a store range under 16 counts against a declared 18+ in Australia", async () => {
  await db.doc("users/au-adult").set({display_name: "AU adult"});
  await declare("au-adult", "18_plus");
  await appOpen("au-adult", AU);
  assert.equal((await age("au-adult")).deletion_due_raw_ms, undefined);
  assert.equal((await age("au-adult")).minimum_age_check.minimum_band, "16_to_17");

  await db.doc("users/au-adult").update({age_policy: freshReading("13_to_15", "self_declared")});
  assert.equal(await reconcileAgeEligibility("au-adult"), "hold");
  assert.equal((await age("au-adult")).deletion_reason, "regional_minimum_age");
});

test("a minimum-age suspension is undone only by checked evidence of 16 or older", async () => {
  await db.doc("users/au-fix").set({display_name: "AU fix"});
  await declare("au-fix", "13_to_15");
  await appOpen("au-fix", AU);
  assert.equal((await age("au-fix")).deletion_reason, "regional_minimum_age");

  await db.doc("users/au-fix").update({age_policy: freshReading("13_to_15", "guardian_managed")});
  assert.deepEqual(await confirmAge("au-fix"), {ok: false, reason: "not_confirmed"});
  await db.doc("users/au-fix").update({age_policy: freshReading("16_to_17", "self_declared")});
  assert.deepEqual(await confirmAge("au-fix"), {ok: false, reason: "not_confirmed"});

  await db.doc("users/au-fix").update({age_policy: freshReading("16_to_17", "guardian_managed")});
  assert.deepEqual(await confirmAge("au-fix"), {ok: true, band: "16_to_17"});
  const fixed = await age("au-fix");
  assert.equal(fixed.deletion_due_raw_ms, undefined);
  assert.equal(fixed.hold_correction.reason, "regional_minimum_age");
  assert.equal(fixed.age_declaration.band, "16_to_17");
  assert.equal((await user("au-fix")).moderation_state.status, "active");
  // The next app open in Australia keeps it: 16 to 17 is old enough.
  await appOpen("au-fix", AU);
  assert.equal((await age("au-fix")).deletion_due_raw_ms, undefined);
});

test("one deletion reminder goes out 7 days before, to verified addresses only", async () => {
  const now = Date.now();
  await Promise.all([
    db.doc("user_age/remind-me").set({deletion_due_raw_ms: now + 3 * DAY, deletion_reason: "declared_under_13"}),
    db.doc("user_age/remind-unverified").set({deletion_due_raw_ms: now + 5 * DAY}),
    db.doc("user_age/remind-later").set({deletion_due_raw_ms: now + 20 * DAY}),
  ]);
  const sent = [];
  const deps = {
    apiKey: "test-key",
    recipientFor: async (uid) => uid === "remind-me" ? {to: "kid@example.org", locale: "de", name: "Sky"} : undefined,
    send: async (url, init) => {
      sent.push({url, headers: init.headers, body: JSON.parse(init.body)});
      return {ok: true, status: 200};
    },
  };
  assert.equal(await sendDeletionReminders(now, deps), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "https://api.resend.com/emails");
  assert.deepEqual(sent[0].body.to, ["kid@example.org"]);
  // The days actually left, not the 7 the reminder window starts at.
  assert.equal(sent[0].body.subject, "Dein PK Spot-Konto wird in 3 Tagen gelöscht");
  assert.match(sent[0].headers["Idempotency-Key"], /^age-deletion_reminder-remind-me-/);
  // Both accounts in the window are marked; the later one is not yet.
  assert.ok((await age("remind-me")).deletion_reminder_sent_raw_ms);
  assert.ok((await age("remind-unverified")).deletion_reminder_sent_raw_ms);
  assert.equal((await age("remind-later")).deletion_reminder_sent_raw_ms, undefined);
  // The next day sends nothing again.
  assert.equal(await sendDeletionReminders(now + DAY, deps), 0);
  assert.equal(sent.length, 1);
});

test("a reminder the provider refused is sent again the next day", async () => {
  const now = Date.now();
  await db.doc("user_age/remind-retry").set({deletion_due_raw_ms: now + 6.5 * DAY});
  const sent = [];
  let accept = false;
  const deps = {
    apiKey: "test-key",
    recipientFor: async (uid) => uid === "remind-retry" ? {to: "kid@example.org"} : undefined,
    send: async (url, init) => {
      sent.push({headers: init.headers, body: JSON.parse(init.body)});
      return accept ? {ok: true, status: 200} : {ok: false, status: 503};
    },
  };
  assert.equal(await sendDeletionReminders(now, deps), 0);
  assert.equal(sent.length, 1);
  assert.equal((await age("remind-retry")).deletion_reminder_sent_raw_ms, undefined);

  accept = true;
  assert.equal(await sendDeletionReminders(now + DAY, deps), 1);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body.subject, "Your PK Spot account will be deleted in 6 days");
  // The same key, so a repeat within the provider's 24 hours is not doubled.
  assert.equal(sent[1].headers["Idempotency-Key"], sent[0].headers["Idempotency-Key"]);
  assert.ok((await age("remind-retry")).deletion_reminder_sent_raw_ms);

  assert.equal(await sendDeletionReminders(now + 2 * DAY, deps), 0);
  assert.equal(sent.length, 2);
});

test("lifting a hold clears the reminder mark for a later hold", async () => {
  await db.doc("users/remind-lift").set({display_name: "Remind lift", age_policy: storeUnder13});
  await reconcileAgeEligibility("remind-lift");
  await db.doc("user_age/remind-lift").set({deletion_reminder_sent_raw_ms: Date.now()}, {merge: true});
  await db.doc("users/remind-lift").update({age_policy: {...storeUnder13, age_band: "13_to_15"}});
  assert.equal(await reconcileAgeEligibility("remind-lift"), "lift");
  assert.equal((await age("remind-lift")).deletion_reminder_sent_raw_ms, undefined);
});

test("lifting a store hold keeps a suspension moderation applied in the meantime", async () => {
  await db.doc("users/moderated-kid").set({display_name: "Moderated kid"});
  await db.doc("users/moderated-kid").update({age_policy: storeUnder13});
  await reconcileAgeEligibility("moderated-kid");
  await db.doc("users/moderated-kid").update({
    moderation_state: {
      status: "suspended",
      case_id: "case-1",
      applied_at: admin.firestore.Timestamp.now(),
    },
  });
  await db.doc("users/moderated-kid").update({
    age_policy: admin.firestore.FieldValue.delete(),
  });
  assert.equal(await reconcileAgeEligibility("moderated-kid"), "lift");
  const moderation = (await user("moderated-kid")).moderation_state;
  assert.equal(moderation.status, "suspended");
  assert.equal(moderation.case_id, "case-1");
  assert.equal((await age("moderated-kid")).deletion_due_raw_ms, undefined);
});

test("the nightly job holds accounts that already had a store under-13 signal", async () => {
  await db.doc("users/old-signal").set({display_name: "Old signal", age_policy: storeUnder13});
  assert.ok((await holdPlatformUnder13Accounts()) >= 1);
  assert.equal((await age("old-signal")).deletion_reason, "platform_under_13");
  assert.equal((await user("old-signal")).moderation_state.status, "suspended");
  // Already held: the next run skips it.
  const before = (await age("old-signal")).deletion_due_raw_ms;
  await holdPlatformUnder13Accounts();
  assert.equal((await age("old-signal")).deletion_due_raw_ms, before);
});

test("declaring under 16 withdraws Local Legend and deletes all its data", async () => {
  await db.doc("users/legend").set({display_name: "Legend"});
  await declare("legend", "16_to_17");
  await setLocalLegendParticipation.run({auth: {uid: "legend"}, data: {enabled: true}});
  await db.doc("users/legend/training_ranks/2026-01").set({spots: {}});
  await db.collection("spot_legend_tallies").add({uid: "legend"});

  await declare("legend", "13_to_15");
  const settings = (await db.doc("users/legend/training_settings/local_legend").get()).data();
  assert.equal(settings.enabled, false);
  assert.equal((await db.collection("users/legend/training_ranks").get()).size, 0);
  const tallies = await db.collection("spot_legend_tallies").where("uid", "==", "legend").get();
  assert.equal(tallies.size, 0);

  await rejects(
    setLocalLegendParticipation.run({auth: {uid: "legend"}, data: {enabled: true}}),
    "failed-precondition",
  );
});

test("a known age under 16 removes follows, followers and requests, both ways", async () => {
  const exists = async (path) => (await db.doc(path).get()).exists;
  const seedFollows = async (uid) => {
    const edge = {display_name: "x"};
    await Promise.all([
      db.doc(`users/${uid}/following/friend`).set(edge),
      db.doc(`users/friend/followers/${uid}`).set(edge),
      db.doc(`users/${uid}/followers/fan`).set(edge),
      db.doc(`users/fan/following/${uid}`).set(edge),
      db.doc(`users/${uid}/follow_requests/asker`).set(edge),
      db.doc(`users/private-friend/follow_requests/${uid}`).set(edge),
    ]);
    return [
      `users/${uid}/following/friend`,
      `users/friend/followers/${uid}`,
      `users/${uid}/followers/fan`,
      `users/fan/following/${uid}`,
      `users/${uid}/follow_requests/asker`,
      `users/private-friend/follow_requests/${uid}`,
    ];
  };
  // Somebody else's follow and request, which must stay.
  await db.doc("users/fan/following/friend").set({display_name: "Friend"});
  await db.doc("users/private-friend/follow_requests/fan").set({display_name: "Fan"});

  // 16 or older keeps them.
  await db.doc("users/follow-16").set({display_name: "Sixteen"});
  const kept = await seedFollows("follow-16");
  await declare("follow-16", "16_to_17");
  for (const path of kept) assert.equal(await exists(path), true, path);

  // A declared 13 to 15 loses them.
  await db.doc("users/follow-15").set({display_name: "Fifteen"});
  const removed = await seedFollows("follow-15");
  await declare("follow-15", "13_to_15");
  for (const path of removed) assert.equal(await exists(path), false, path);

  // So does a declared 18+ that a store range under 16 contradicts.
  await db.doc("users/follow-store").set({
    display_name: "Store",
    age_policy: {source: "ios_declared_age_range", age_band: "13_to_15"},
  });
  const storeRemoved = await seedFollows("follow-store");
  await declare("follow-store", "18_plus");
  for (const path of storeRemoved) assert.equal(await exists(path), false, path);

  assert.equal(await exists("users/fan/following/friend"), true);
  assert.equal(await exists("users/private-friend/follow_requests/fan"), true);
  for (const path of kept) assert.equal(await exists(path), true, path);
});

test("a declaration records whether it matches the store's band", async () => {
  await db.doc("users/store-teen").set({
    display_name: "Teen",
    age_policy: {source: "ios_declared_age_range", age_band: "16_to_17"},
  });
  await declare("store-teen", "16_to_17");
  assert.equal((await age("store-teen")).age_declaration.matches_store, true);
  await declare("store-teen", "13_to_15");
  assert.equal((await age("store-teen")).age_declaration.matches_store, undefined);
});

test("store age signals keep only the band and delete older raw fields", async () => {
  const legacy = {
    source: "android_play_age_signals",
    age_range: {lower: 13, upper: 17},
    assurance: {age_range_source: "tier_a", age_range_declaration: "selfdeclared"},
  };
  await db.doc("users/store-raw").set({display_name: "Raw", age_policy: legacy});
  await updateAgePolicyV2.run({
    auth: {uid: "store-raw"},
    app: ANDROID,
    data: {signal: {
      platform: "android",
      source: "android_play_age_signals",
      available: true,
      response: "shared",
      ageSignalsStatus: "shared",
      ageLower: 13,
      ageUpper: 17,
      ageRangeSource: "tier_b",
    }},
  });
  const policy = (await user("store-raw")).age_policy;
  assert.equal(policy.age_band, "under_18");
  assert.equal(policy.age_range, undefined);
  assert.equal(policy.assurance.age_range_source, undefined);
  assert.equal(policy.assurance.age_range_declaration, undefined);
  const records = await db.collection("users/store-raw/age_assurance_records").get();
  assert.equal(records.size, 1);
  assert.equal(records.docs[0].data().age_band, "under_18");
  assert.equal("age_range" in records.docs[0].data(), false);

  // Older apps still send the client-asserted policy with a raw range.
  await db.doc("users/store-raw").update({age_policy: legacy});
  await updateAgePolicy.run({
    auth: {uid: "store-raw"},
    data: {policy: {
      participation_state: "allowed",
      source: "ios_declared_age_range",
      platform: "ios",
      age_range: {lower: 16, upper: 17},
    }},
  });
  const old = (await user("store-raw")).age_policy;
  assert.equal(old.age_band, "16_to_17");
  assert.equal(old.age_range, undefined);
  assert.equal(old.assurance.age_range_source, undefined);
});

test("the one-off cleanup keeps bands, deletes raw store fields, leaves OneID", async () => {
  await db.doc("users/old-teen").set({
    display_name: "Old",
    age_policy: {
      source: "ios_declared_age_range",
      age_band: "mixed_or_custom",
      age_range: {lower: 13, upper: 17},
      assurance: {age_range_declaration: "selfdeclared", status: "active"},
    },
  });
  await db.doc("users/old-teen/age_assurance_records/r1").set({
    source: "ios_declared_age_range",
    age_range: {lower: 13, upper: 17},
    assurance: {age_range_declaration: "selfdeclared"},
  });
  await db.doc("users/oneid-adult").set({
    display_name: "OneID",
    age_policy: {source: "oneid_age_check", age_band: "18_plus", age_range: {lower: 18}},
  });

  const dry = await minimiseStoreAgeData(db, {apply: false});
  assert.ok(dry.users >= 1 && dry.records >= 1);
  assert.deepEqual((await user("old-teen")).age_policy.age_range, {lower: 13, upper: 17});

  await minimiseStoreAgeData(db, {apply: true});
  const policy = (await user("old-teen")).age_policy;
  assert.equal(policy.age_band, "under_18");
  assert.equal(policy.age_range, undefined);
  assert.equal(policy.assurance.age_range_declaration, undefined);
  assert.equal(policy.assurance.status, "active");
  const record = (await db.doc("users/old-teen/age_assurance_records/r1").get()).data();
  assert.equal(record.age_range, undefined);
  assert.equal(record.assurance.age_range_declaration, undefined);
  assert.deepEqual((await user("oneid-adult")).age_policy.age_range, {lower: 18});
  assert.deepEqual(await minimiseStoreAgeData(db, {apply: false}), {users: 0, records: 0});
});

// Last of the hold tests: the job claims every account that is due.
test("the nightly deletion and a recovery exclude each other", async () => {
  await db.doc("users/au-race").set({display_name: "AU race"});
  await declare("au-race", "13_to_15");
  await appOpen("au-race", AU);
  const first = (await age("au-race")).deletion_due_raw_ms;
  assert.equal((await dueAgeHoldAccounts(first)).includes("au-race"), true);
  // Not due yet: nothing to claim.
  assert.equal(await claimAgeHoldDeletion("au-race", Date.now()), false);

  // Recovered after the job's query and before its claim: not deleted.
  await appOpen("au-race", CH);
  assert.equal(await claimAgeHoldDeletion("au-race", first), false);
  assert.equal((await age("au-race")).deletion_started_raw_ms, undefined);

  // Claimed first: a recovery while the job deletes changes nothing.
  await appOpen("au-race", AU);
  const due = (await age("au-race")).deletion_due_raw_ms;
  const deleted = [];
  const emailed = [];
  await deleteDueAgeHoldAccounts(due, {
    recipientFor: async (uid) => {
      if (uid !== "au-race") return undefined;
      await appOpen("au-race", CH);
      assert.deepEqual(await confirmAge("au-race"), {ok: false, reason: "expired"});
      return {to: "teen@example.org"};
    },
    deleteUser: async (uid) => {
      deleted.push(uid);
    },
    sendDeleted: async (recipient, uid) => {
      emailed.push(uid);
    },
  });
  assert.equal(deleted.includes("au-race"), true);
  assert.deepEqual(emailed, ["au-race"]);
  const claimed = await age("au-race");
  assert.equal(claimed.deletion_due_raw_ms, due);
  assert.ok(claimed.deletion_started_raw_ms);
  assert.equal((await user("au-race")).moderation_state.status, "suspended");
  // A run that failed after the claim deletes on the next one.
  assert.equal(await claimAgeHoldDeletion("au-race", due + DAY), true);
});

test("no store country is ever written", async () => {
  for (const collection of ["user_age", "users"]) {
    const snapshot = await db.collection(collection).get();
    for (const document of snapshot.docs) {
      const data = document.data();
      assertNoStoreCountry(data);
      assert.equal(JSON.stringify(data).includes("storeCountry"), false);
    }
  }
});
