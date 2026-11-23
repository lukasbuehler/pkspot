// Emulator test for age self-declaration: the setAgeDeclaration and
// refreshAgeEligibility callables, the protected-action region check and the
// restrict-list suspension, against a real Firestore emulator.
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {createRequire} = require("node:module");
const load = createRequire(require("node:path").resolve("functions/package.json"));
const admin = load("firebase-admin");
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Firestore emulator required");

const SECRET = "emulator-geo-token-secret-with-entropy";
Object.assign(process.env, {
  AGE_SELF_DECLARATION_ENABLED: "true",
  PKSPOT_GEO_TOKEN_SECRET: SECRET,
});
admin.initializeApp({projectId: "demo-pkspot"});
const db = admin.firestore();

const lib = "../functions/lib";
const {setAgeDeclaration, refreshAgeEligibility, suspendSelfDeclaredUsersInRegion} =
  require(`${lib}/functions/src/ageEligibilityFunctions.js`);
const {requireAdultFeatureAction, loadAgeRegions} =
  require(`${lib}/functions/src/adultFeatureEligibility.js`);
const {signGeoRegionToken} = require(`${lib}/src/db/utils/geo-region-token.js`);

const ANDROID = {appId: "1:294969617102:android:7dc490ae0f078f00313e9f"};
const WEB = {appId: "1:294969617102:web:test"};
const CH = {country: "CH"};
const GB = {country: "GB"};

const token = (region) => signGeoRegionToken(region, SECRET, Date.now());
const user = async (uid) => (await db.doc(`users/${uid}`).get()).data();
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

before(async () => {
  await db.recursiveDelete(db.collection("users"));
  await db.recursiveDelete(db.collection("age_regions"));
  await db.doc("age_regions/GB").set({
    code: "GB",
    status: "verification_required",
    reason: "test",
    sources: [],
    reviewed_by: "test",
    reviewed_at_raw_ms: 0,
    policy_version: 1,
  });
});

after(async () => {
  await db.terminate();
  await admin.app().delete();
});

test("a declaration needs a profile, a valid band and confirmation", async () => {
  await rejects(declare("nobody", "18_plus"), "failed-precondition");
  await db.doc("users/validation").set({display_name: "V"});
  await rejects(declare("validation", "under_13"), "invalid-argument");
  await rejects(declare("validation", "18_plus", false), "invalid-argument");
});

test("the app establishes a self-declared adult; the store country is not stored", async () => {
  await db.doc("users/adult").set({display_name: "Adult"});
  const declared = await declare("adult", "18_plus");
  assert.equal(declared.ok, true);
  assert.equal(declared.change, "initial");
  assert.equal(declared.eligibility.adult_features, "not_allowed");
  assert.equal(declared.self_declaration_enabled, true);

  const result = await nativeRefresh("adult");
  assert.equal(result.eligibility.adult_features, "allowed");
  const stored = await user("adult");
  assert.equal(stored.age_declaration.band, "18_plus");
  assert.equal(stored.age_eligibility.basis, "self_declared");
  assert.equal(stored.age_eligibility.self_declaration_established, true);
  assert.deepEqual(stored.age_eligibility.region, CH);
  assert.ok(stored.age_eligibility.evaluated_at instanceof admin.firestore.Timestamp);
  assert.equal(JSON.stringify(stored).includes("CHE"), false);
});

test("the web cannot establish, and its payload cannot claim native signals", async () => {
  await db.doc("users/web-only").set({display_name: "Web"});
  await declare("web-only", "18_plus");
  const result = await refresh("web-only", WEB, {
    ipToken: await token(CH),
    storeCountry: "CHE",
    platform: {mandatorySharing: true},
  });
  assert.equal(result.eligibility.reason, "app_required");
  assert.equal(result.eligibility.signals.store, undefined);
  assert.equal((await user("web-only")).age_policy, undefined);
});

test("a web session suspends abroad and resumes at home", async () => {
  const away = await refresh("adult", WEB, {ipToken: await token(GB)});
  assert.equal(away.eligibility.adult_features, "suspended");
  assert.equal(away.eligibility.suspended_by, "web");
  const home = await refresh("adult", WEB, {ipToken: await token(CH)});
  assert.equal(home.eligibility.adult_features, "allowed");
  assert.equal((await user("adult")).age_eligibility.suspended_by, undefined);
});

test("a forged or missing IP token keeps the stored decision", async () => {
  const forged = await signGeoRegionToken(CH, "wrong-secret", Date.now());
  const result = await refresh("adult", WEB, {ipToken: forged});
  assert.equal(result.eligibility.adult_features, "allowed");
  assert.equal(result.eligibility.signals.ip, "missing");
});

test("a platform age-law flag is stored and later cleared", async () => {
  const flagged = await nativeRefresh("adult", CH, {platform: {mandatorySharing: true}});
  assert.equal(flagged.eligibility.reason, "platform_requirement");
  assert.equal((await user("adult")).age_policy.platform_age_requirement, "mandatory_sharing");

  const cleared = await nativeRefresh("adult");
  assert.equal(cleared.eligibility.adult_features, "allowed");
  assert.equal((await user("adult")).age_policy.platform_age_requirement, undefined);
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
  const suspended = (await user("adult")).age_eligibility;
  assert.equal(suspended.adult_features, "suspended");
  assert.equal(suspended.suspended_by, "action");
  await rejects(
    requireAdultFeatureAction("adult", await user("adult"), await token(CH)),
    "permission-denied",
    "age_eligibility",
  );
  await refresh("adult", WEB, {ipToken: await token(CH)});
  assert.equal((await user("adult")).age_eligibility.adult_features, "allowed");
});

test("a restrict-list entry suspends stored decisions until a clean app refresh", async () => {
  await db.doc("users/traveller").set({display_name: "Traveller"});
  await declare("traveller", "18_plus");
  await nativeRefresh("traveller");
  await db.doc("users/traveller").update({"age_eligibility.region": {country: "DE"}});
  await db.doc("age_regions/DE").set({
    code: "DE",
    status: "verification_required",
    reason: "test",
    sources: [],
    reviewed_by: "test",
    reviewed_at_raw_ms: 0,
    policy_version: 1,
  });
  const nowMs = Date.now();
  const regions = await loadAgeRegions(nowMs, true);
  const entry = regions.find((region) => region.code === "DE");
  assert.equal(await suspendSelfDeclaredUsersInRegion(entry, regions, nowMs), 1);
  const suspended = (await user("traveller")).age_eligibility;
  assert.equal(suspended.adult_features, "suspended");
  assert.equal(suspended.suspended_by, "restrict_list");

  const web = await refresh("traveller", WEB, {ipToken: await token(CH)});
  assert.equal(web.eligibility.adult_features, "suspended");
  const app = await nativeRefresh("traveller");
  assert.equal(app.eligibility.adult_features, "allowed");
  await db.doc("age_regions/DE").delete();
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
  assert.equal(down.eligibility.reason, "minor");
  const stored = await user("adult");
  assert.equal(stored.age_eligibility.adult_features, "not_allowed");
  assert.equal(stored.age_eligibility.self_declaration_established, false);
  assert.equal(stored.public_profile_enabled, false);
  assert.equal(stored.public_search, false);
  assert.equal(stored.account_privacy, "private");

  const early = await declare("adult", "18_plus");
  assert.equal(early.ok, false);
  assert.equal(early.reason, "cooldown");
  assert.equal(
    early.retry_at_ms,
    stored.age_declaration.declared_at_raw_ms + 7 * 24 * 60 * 60 * 1000,
  );
  assert.equal((await user("adult")).age_declaration.band, "16_to_17");
  const same = await declare("adult", "16_to_17");
  assert.equal(same.change, "same");
  assert.equal(
    (await user("adult")).age_declaration.declared_at_raw_ms,
    stored.age_declaration.declared_at_raw_ms,
  );
});
