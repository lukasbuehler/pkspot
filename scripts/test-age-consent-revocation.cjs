// Emulator test for a parent's withdrawn approval, against a real Firestore
// emulator: the store link, Apple's RESCIND_CONSENT notification (signed by
// a test chain, see scripts/testing/apple-jws-fixture.cjs), Google's revoked
// approvals import, what the next store signal does, and account deletion.
const {test, before, after} = require("node:test");
const assert = require("node:assert/strict");
const {X509Certificate} = require("node:crypto");
const {createRequire} = require("node:module");
const load = createRequire(require("node:path").resolve("functions/package.json"));
const admin = load("firebase-admin");
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Firestore emulator required");

admin.initializeApp({projectId: "demo-pkspot"});
const db = admin.firestore();
const {Timestamp} = admin.firestore;

const lib = "../functions/lib/functions/src";
const revocation = require(`${lib}/ageConsentRevocation.js`);
const {handleAppStoreNotification} =
  require(`${lib}/appStoreNotificationFunctions.js`);
const {storeAgePolicyWrite} = require(`${lib}/agePolicy.js`);
const {updateAgePolicyV2} = require(`${lib}/userFunctions.js`);
const {setLocalLegendParticipation} =
  require(`${lib}/trainingSummaryFunctions.js`);
const {importRevokedInstallIds} = require("./import_revoked_install_ids.cjs");
const {createAppleJwsFixture} = require("./testing/apple-jws-fixture.cjs");

const BUNDLE = "com.pkspot.app";
const ANDROID = {appId: "1:294969617102:android:7dc490ae0f078f00313e9f"};
const NOW = Date.now();
const fixture = createAppleJwsFixture();
const jwsOptions = {root: new X509Certificate(fixture.rootPem), nowMs: NOW};

const COLLECTIONS = [
  "users",
  "user_age",
  "spot_legend_tallies",
  revocation.STORE_LINK_COLLECTION,
  revocation.REVOCATION_EVENT_COLLECTION,
];
const reset = async () => {
  for (const name of COLLECTIONS) await db.recursiveDelete(db.collection(name));
};
before(reset);
after(async () => {
  await reset();
  await db.terminate();
  await admin.app().delete();
});

const user = async (uid) => (await db.doc(`users/${uid}`).get()).data();
const policyOf = async (uid) => (await user(uid)).age_policy;

/** A child account with a store policy and a verification record. */
const seedChild = async (uid, platform, signalAtMs = NOW - 3_600_000) => {
  await db.doc(`users/${uid}`).set({
    display_name: uid,
    account_privacy: "public",
    public_profile_enabled: true,
    profile_visibility: "public",
    public_search: true,
    age_policy: {
      source: platform === "ios" ?
        "ios_declared_age_range" : "android_play_age_signals",
      platform,
      participation_state: "allowed",
      adult_eligibility: "not_verified",
      age_band: "13_to_15",
      reason: "Participation allowed by current platform signal",
      signal_updated_at: Timestamp.fromMillis(signalAtMs),
      assurance: {verification_id: `record-${uid}`, status: "active"},
    },
  });
  await db.doc(`users/${uid}/age_assurance_records/record-${uid}`).set({
    verification_id: `record-${uid}`,
    status: "active",
  });
};

const link = (uid, platform, identifier, ageBand = "13_to_15") =>
  revocation.syncStoreLink(db, {uid, platform, identifier, ageBand});

const linkCount = async () =>
  (await db.collection(revocation.STORE_LINK_COLLECTION).get()).size;

/** An App Store Server Notification V2 as Apple signs it. */
const notification = (appTransactionId, overrides = {}) => {
  const {appData: appDataOverrides, appTransaction, ...top} = overrides;
  return fixture.sign({
    notificationType: "RESCIND_CONSENT",
    notificationUUID: `uuid-${appTransactionId}`,
    version: "2.0",
    signedDate: NOW - 1_000,
    appData: {
      bundleId: BUNDLE,
      environment: "Sandbox",
      signedAppTransactionInfo: fixture.sign({
        appTransactionId,
        bundleId: BUNDLE,
        receiptType: "Sandbox",
        // Signed just before the notification. The test certificates are
        // minutes old, and a JWS must be signed while they are valid.
        receiptCreationDate: NOW - 60_000,
        ...appTransaction,
      }),
      ...appDataOverrides,
    },
    ...top,
  });
};

test("a store link keeps only a hash, and ends when the store reports 18+", async () => {
  await reset();
  await seedChild("kid", "ios");
  assert.equal(await link("kid", "ios", "apple-transaction-1"), "linked");
  assert.equal(await link("kid", "ios", "apple-transaction-1"), "linked");
  const links = await db.collection(revocation.STORE_LINK_COLLECTION).get();
  assert.equal(links.size, 1, "the same identifier is one link");
  const stored = JSON.stringify({id: links.docs[0].id, ...links.docs[0].data()});
  assert.ok(!stored.includes("apple-transaction-1"), "the raw identifier is never stored");
  assert.equal(links.docs[0].data().id_hash,
    revocation.storeIdentifierHash("ios", "apple-transaction-1"));

  // No identifier (an older build, or an adult): nothing is written.
  assert.equal(await link("kid", "ios", undefined), "none");
  assert.equal(await link("kid", "ios", "bad id"), "none");
  // A second device on Android is its own link.
  assert.equal(await link("kid", "android", "play-install-1"), "linked");
  assert.equal(await linkCount(), 2);

  // Apple now reports 18 or older: only the Apple link goes.
  assert.equal(await link("kid", "ios", "apple-transaction-1", "18_plus"), "removed");
  assert.equal(await link("kid", "ios", undefined, "18_plus"), "none");
  const left = await db.collection(revocation.STORE_LINK_COLLECTION).get();
  assert.deepEqual(left.docs.map((doc) => doc.data().platform), ["android"]);
});

test("Apple's RESCIND_CONSENT restricts the linked account", async () => {
  await reset();
  await seedChild("kid", "ios");
  await seedChild("bystander", "ios");
  await link("kid", "ios", "apple-transaction-1");
  await link("bystander", "ios", "apple-transaction-2");

  const result = await handleAppStoreNotification(
    db, notification("apple-transaction-1"), jwsOptions);
  assert.deepEqual(result, {
    status: 200,
    handled: "revocation",
    outcome: {matched_users: 1, decisions: {apply: 1}},
  });

  const kid = await user("kid");
  assert.equal(kid.age_policy.participation_state, "needs_parental_consent");
  assert.equal(kid.age_policy.reason, revocation.CONSENT_WITHDRAWN_REASON);
  assert.equal(kid.age_policy.adult_eligibility, "not_verified");
  assert.equal(kid.age_policy.age_band, "13_to_15", "the age band is untouched");
  assert.equal(kid.age_policy.consent_revocation.platform, "ios");
  assert.equal(kid.age_policy.consent_revocation.source, "app_store_server_notification");
  assert.equal(kid.age_policy.consent_revocation.revoked_at.toMillis(), NOW - 1_000);
  assert.equal(kid.age_policy.assurance.status, "invalidated");
  assert.equal(kid.age_policy.assurance.status_reason, "parental_consent_withdrawn");
  assert.equal(kid.account_privacy, "private");
  assert.equal(kid.public_profile_enabled, false);
  assert.equal(kid.public_search, false);
  const record = await db.doc("users/kid/age_assurance_records/record-kid").get();
  assert.equal(record.data().status, "invalidated");

  assert.equal((await policyOf("bystander")).participation_state, "allowed");
  assert.equal((await user("bystander")).public_profile_enabled, true);

  // The audit line holds counts only.
  const event = await db
    .doc(`${revocation.REVOCATION_EVENT_COLLECTION}/ios_uuid-apple-transaction-1`).get();
  assert.equal(event.data().matched_users, 1);
  assert.equal(event.data().environment, "Sandbox");
  const audit = JSON.stringify(event.data());
  assert.ok(!audit.includes("kid") && !audit.includes("apple-transaction-1"));

  // Apple retries and duplicates: the same notice changes nothing more.
  const again = await handleAppStoreNotification(
    db, notification("apple-transaction-1"), jwsOptions);
  assert.deepEqual(again.outcome, {matched_users: 1, decisions: {already_applied: 1}});
});

test("one Apple account restricts every PK Spot account linked to it", async () => {
  await reset();
  await seedChild("first", "ios");
  await seedChild("second", "ios");
  await link("first", "ios", "shared-transaction");
  await link("second", "ios", "shared-transaction");
  const result = await handleAppStoreNotification(
    db, notification("shared-transaction"), jwsOptions);
  assert.deepEqual(result.outcome, {matched_users: 2, decisions: {apply: 2}});
  for (const uid of ["first", "second"]) {
    assert.equal((await policyOf(uid)).participation_state, "needs_parental_consent");
  }
});

test("a notification Apple did not sign changes nothing", async () => {
  await reset();
  await seedChild("kid", "ios");
  await link("kid", "ios", "apple-transaction-1");
  // Without the test root the verifier trusts only Apple Root CA G3.
  const forged = await handleAppStoreNotification(
    db, notification("apple-transaction-1"));
  assert.deepEqual(forged, {status: 400, handled: "rejected", step: "root"});
  for (const body of [undefined, "", "not.a.jws", 42]) {
    const result = await handleAppStoreNotification(db, body, jwsOptions);
    assert.equal(result.status, 400);
  }
  const tampered = await handleAppStoreNotification(
    db,
    fixture.sign({notificationType: "RESCIND_CONSENT"}, {tamper: true}),
    jwsOptions);
  assert.deepEqual(tampered, {status: 400, handled: "rejected", step: "signature"});
  assert.equal((await policyOf("kid")).participation_state, "allowed");
});

test("notices that are not a usable revocation for this app are acknowledged", async () => {
  await reset();
  await seedChild("kid", "ios");
  await link("kid", "ios", "apple-transaction-1");
  const handle = (jws) => handleAppStoreNotification(db, jws, jwsOptions);

  assert.deepEqual(
    await handle(fixture.sign({notificationType: "REFUND", signedDate: NOW})),
    {status: 200, handled: "ignored", type: "REFUND"});
  assert.deepEqual(
    await handle(fixture.sign({notificationType: "RESCIND_CONSENT", signedDate: NOW})),
    {status: 200, handled: "unusable", reason: "no_app_data"});
  assert.deepEqual(
    await handle(notification("apple-transaction-1", {appData: {bundleId: "com.other.app"}})),
    {status: 200, handled: "unusable", reason: "other_bundle"});
  assert.deepEqual(
    await handle(notification("apple-transaction-1",
      {appData: {signedAppTransactionInfo: undefined}})),
    {status: 200, handled: "unusable", reason: "app_transaction_rejected"});
  assert.deepEqual(
    await handle(notification("apple-transaction-1",
      {appTransaction: {bundleId: "com.other.app"}})),
    {status: 200, handled: "unusable", reason: "app_transaction_unusable"});
  assert.deepEqual(
    await handle(notification("apple-transaction-1",
      {appTransaction: {appTransactionId: undefined}})),
    {status: 200, handled: "unusable", reason: "app_transaction_unusable"});

  // A real revocation for an Apple account nobody linked.
  const unknown = await handle(notification("apple-transaction-unknown"));
  assert.deepEqual(unknown.outcome, {matched_users: 0, decisions: {}});
  assert.equal((await policyOf("kid")).participation_state, "allowed");
});

test("a revocation older than the last store signal is not applied", async () => {
  await reset();
  // The store reported the child after the revocation: approved again.
  await seedChild("reapproved", "ios", NOW);
  await link("reapproved", "ios", "apple-transaction-1");
  // The account now relies on the other store.
  await seedChild("switched", "android");
  await link("switched", "ios", "apple-transaction-2");

  const first = await handleAppStoreNotification(
    db, notification("apple-transaction-1"), jwsOptions);
  assert.deepEqual(first.outcome, {matched_users: 1, decisions: {superseded: 1}});
  const second = await handleAppStoreNotification(
    db, notification("apple-transaction-2"), jwsOptions);
  assert.deepEqual(second.outcome, {matched_users: 1, decisions: {other_source: 1}});
  for (const uid of ["reapproved", "switched"]) {
    const policy = await policyOf(uid);
    assert.equal(policy.participation_state, "allowed");
    assert.equal(policy.consent_revocation, undefined);
  }
});

test("only a bound store signal with an age range ends the restriction", async () => {
  await reset();
  await seedChild("kid", "android");
  await link("kid", "android", "play-install-1");
  await revocation.applyRevocationToLinkedUsers(db, {
    platform: "android",
    idHash: revocation.storeIdentifierHash("android", "play-install-1"),
    revokedAtMs: NOW - 1_000,
    source: "play_console_revoked_approvals",
  });
  assert.equal((await policyOf("kid")).participation_state, "needs_parental_consent");

  // The unbound compatibility flow reports an allowed child: it must not
  // lift a parent's withdrawn approval.
  const response = await updateAgePolicyV2.run({
    auth: {uid: "kid"},
    app: ANDROID,
    data: {signal: {
      platform: "android",
      source: "android_play_age_signals",
      available: true,
      response: "shared",
      ageSignalsStatus: "shared",
      ageLower: 13,
      ageUpper: 15,
      ageRangeSource: "tier_b",
    }},
  });
  assert.equal(response.participation_state, "needs_parental_consent");
  let policy = await policyOf("kid");
  assert.equal(policy.participation_state, "needs_parental_consent");
  assert.equal(policy.consent_revocation.platform, "android");
  assert.equal((await user("kid")).public_profile_enabled, false);

  // The write the bound flows make for a declined or unavailable signal.
  const allowedPolicy = {
    source: "android_play_age_signals",
    platform: "android",
    participation_state: "allowed",
    adult_eligibility: "not_verified",
    age_band: "13_to_15",
    reason: "Participation allowed by current platform signal",
    assurance: {},
  };
  await db.doc("users/kid").set({age_policy: storeAgePolicyWrite(
    allowedPolicy, {status: "active"}, Timestamp.now(), {keepConsentRevocation: true},
  )}, {merge: true});
  policy = await policyOf("kid");
  assert.equal(policy.participation_state, "needs_parental_consent");
  assert.ok(policy.consent_revocation);

  // The write the bound flows make for a shared age range: Play only lets
  // the app run again after a parent approved again.
  await db.doc("users/kid").set({age_policy: storeAgePolicyWrite(
    allowedPolicy, {status: "active"}, Timestamp.now(),
  )}, {merge: true});
  policy = await policyOf("kid");
  assert.equal(policy.participation_state, "allowed");
  assert.equal(policy.consent_revocation, undefined);
  assert.equal(policy.assurance.status, "active");
});

test("Google's revoked approvals file: a dry run reports, apply restricts", async () => {
  await reset();
  await seedChild("kid", "android", Date.UTC(2026, 11, 1));
  await seedChild("reapproved", "android", Date.UTC(2026, 11, 10));
  await seedChild("untimed", "android", Date.UTC(2026, 11, 10));
  await link("kid", "android", "play-install-1");
  await link("reapproved", "android", "play-install-2");
  await link("untimed", "android", "play-install-3");
  const csv = [
    "Install ID,Revocation date",
    "play-install-1,2026-12-05T10:00:00Z",
    "play-install-2,2026-12-05T10:00:00Z",
    "play-install-3,",
    "play-install-nobody,2026-12-05T10:00:00Z",
    "bad id,2026-12-05T10:00:00Z",
  ].join("\n");

  const dry = await importRevokedInstallIds(db, csv, {nowMs: NOW});
  assert.deepEqual(dry, {
    install_column: "Install ID",
    time_column: "Revocation date",
    rows: 4,
    skipped_rows: 1,
    rows_without_time: 1,
    rows_with_linked_account: 3,
    matched_users: 3,
    decisions: {apply: 2, superseded: 1},
  });
  for (const uid of ["kid", "reapproved", "untimed"]) {
    assert.equal((await policyOf(uid)).participation_state, "allowed", "a dry run changes nothing");
  }
  assert.equal(
    (await db.collection(revocation.REVOCATION_EVENT_COLLECTION).get()).size, 0);

  const applied = await importRevokedInstallIds(db, csv, {apply: true, nowMs: NOW});
  assert.deepEqual(applied.decisions, dry.decisions, "apply does what the dry run said");
  const kid = await policyOf("kid");
  assert.equal(kid.participation_state, "needs_parental_consent");
  assert.equal(kid.consent_revocation.source, "play_console_revoked_approvals");
  assert.equal(kid.consent_revocation.revoked_at.toMillis(), Date.UTC(2026, 11, 5, 10));
  assert.equal((await policyOf("reapproved")).participation_state, "allowed");
  // No time in the file: counts as revoked now, so it applies.
  assert.equal((await policyOf("untimed")).participation_state, "needs_parental_consent");

  const events = await db.collection(revocation.REVOCATION_EVENT_COLLECTION).get();
  assert.equal(events.size, 1);
  assert.ok(!JSON.stringify(events.docs[0].data()).includes("play-install"));

  // Running the same file again is safe.
  const repeat = await importRevokedInstallIds(db, csv, {apply: true, nowMs: NOW});
  assert.deepEqual(repeat.decisions, {already_applied: 2, superseded: 1});

  // A month without revocations still leaves a dated entry.
  const empty = await importRevokedInstallIds(db, "", {apply: true, nowMs: NOW + 1});
  assert.equal(empty.rows, 0);
  const logged = await db.doc(`${revocation.REVOCATION_EVENT_COLLECTION}/android_import_${NOW + 1}`).get();
  assert.equal(logged.data().rows, 0);
});

test("a withdrawal takes the account out of Local Legend and keeps earlier ranks", async () => {
  await reset();
  const notice = {
    platform: "ios",
    revokedAtMs: NOW,
    source: "app_store_server_notification",
  };
  const settings = (uid) => db.doc(`users/${uid}/training_settings/local_legend`);
  const month = new Date(NOW).toISOString().slice(0, 7);
  await seedChild("legend", "ios");
  await seedChild("bystander", "ios");
  await settings("legend").set({enabled: true, decided_at_raw_ms: 1, enabled_since_raw_ms: 1});
  await settings("bystander").set({enabled: true, decided_at_raw_ms: 1, enabled_since_raw_ms: 1});
  await db.doc("spot_legend_tallies/legend-tally").set({uid: "legend", spot_id: "spot", month, days: 3});
  await db.doc("spot_legend_tallies/bystander-tally").set({uid: "bystander", spot_id: "spot", month, days: 2});
  await db.doc("users/legend/training_ranks/2026-01").set({month: "2026-01", spots: []});

  assert.equal(await revocation.applyStoreConsentRevocation(db, "legend", notice), "apply");
  assert.equal((await settings("legend").get()).data().enabled, false);
  const tallies = await db.collection("spot_legend_tallies").get();
  assert.deepEqual(tallies.docs.map((doc) => doc.id), ["bystander-tally"], "only this account's tallies go");
  assert.ok((await db.doc("users/legend/training_ranks/2026-01").get()).exists, "an earlier rank stays");
  assert.equal((await settings("bystander").get()).data().enabled, true);
  assert.equal((await policyOf("legend")).consent_revocation.local_legend_left, true);
  assert.equal((await policyOf("legend")).consent_revocation.platform, "ios", "the flag keeps the rest");

  // Someone who never joined gets no Local Legend note.
  await seedChild("plain", "ios");
  assert.equal(await revocation.applyStoreConsentRevocation(db, "plain", notice), "apply");
  assert.equal((await policyOf("plain")).consent_revocation.local_legend_left, undefined);
  assert.equal((await settings("plain").get()).exists, false);

  // Joining again waits until the store reports the person again.
  await db.doc("users/legend").set({age_policy: {age_band: "16_to_17"}}, {merge: true});
  await db.doc("user_age/legend").set({
    age_declaration: {band: "16_to_17", source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1},
  });
  const join = () => setLocalLegendParticipation.run({auth: {uid: "legend"}, data: {enabled: true}});
  await assert.rejects(join, /Local Legend is paused for this account/);
  await db.doc("users/legend").set(
    {age_policy: storeAgePolicyWrite({participation_state: "allowed", age_band: "16_to_17"}, {}, Timestamp.now())},
    {merge: true});
  assert.equal((await join()).enabled, true, "open again once the restriction ended");

  // A repeated notice finishes a step that was missed the first time.
  await settings("plain").set({enabled: true, decided_at_raw_ms: 1, enabled_since_raw_ms: 1});
  assert.equal(await revocation.applyStoreConsentRevocation(db, "plain", notice), "already_applied");
  assert.equal((await settings("plain").get()).data().enabled, false);
  assert.equal((await policyOf("plain")).consent_revocation.local_legend_left, true);
});

test("deleting an account removes its store links", async () => {
  await reset();
  await seedChild("kid", "ios");
  await seedChild("other", "ios");
  await link("kid", "ios", "apple-transaction-1");
  await link("kid", "android", "play-install-1");
  await link("other", "ios", "apple-transaction-2");
  await revocation.deleteStoreLinksForUser(db, "kid");
  const left = await db.collection(revocation.STORE_LINK_COLLECTION).get();
  assert.deepEqual(left.docs.map((doc) => doc.data().uid), ["other"]);
  await revocation.deleteStoreLinksForUser(db, "nobody");
});
