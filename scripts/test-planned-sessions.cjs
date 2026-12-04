const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
const admin = load('firebase-admin');
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
process.env.PLANNED_SESSIONS_ENABLED = 'true';
admin.initializeApp({ projectId: 'demo-pkspot' });
const { plannedSessions, plannedSessionReminderAllowed, refreshPlannedSessionPlans, schedulePlannedSessionReminder, deletePlannedSessionData } = require('../functions/lib/functions/src/plannedSessionFunctions.js');
const db = admin.firestore();
const { revokeSelfDeclaredAdultFeatures } = require('../functions/lib/functions/src/ageEligibilityFunctions.js');
const setSwitch = enabled => db.doc('age_settings/self_declaration').set({ enabled });
const call = (uid, data) => plannedSessions.run({ data, auth: uid ? { uid, token: {} } : undefined });
const adult = { adult_eligibility: 'verified', age_band: '18_plus', assurance: { status: 'active', approval_basis: 'tested', client_integrity: 'apple_app_attest_request_bound' } };
let id, communityId;
const details = { title: 'Training', notes: '', spotId: 'session-test-spot', startsAt: Date.now() + 3600000, endsAt: Date.now() + 7200000, timeZone: 'Europe/Zurich', audience: 'private' };
before(async () => {
  for (const [uid, age_policy] of [['host', {}], ['friend', {}], ['stranger', {}], ['adult', adult]]) await db.doc(`users/${uid}`).set({ display_name: uid, age_policy, ...(uid === 'adult' ? { adult_features: true } : {}) });
  await db.doc('spots/session-test-spot').set({ name: 'Test Spot' });
  await db.doc('users/host/following/friend').set({});
  await db.doc('users/friend/following/host').set({});
});
after(async () => { await admin.app().delete(); });
test('unverified host can plan privately, not publish to community', async () => {
  id = (await call('host', { action: 'create', session: details })).id;
  await assert.rejects(call('host', { action: 'create', session: { ...details, audience: 'community' } }), { code: 'permission-denied' });
});
test('forwarded private links reveal nothing; explicit mutual invitation grants access', async () => {
  for (const uid of [undefined, 'stranger', 'friend']) await assert.rejects(call(uid, { action: 'get', id }), { code: 'permission-denied' });
  await assert.rejects(call('host', { action: 'invite', id, uid: 'stranger' }), { code: 'permission-denied' });
  await call('host', { action: 'invite', id, uid: 'friend' });
  assert.equal((await call('friend', { action: 'get', id })).session.title, 'Training');
});
test('ending mutual following also ends private invitation access', async () => {
  await db.doc('users/friend/following/host').delete();
  await assert.rejects(call('friend', { action: 'get', id }), { code: 'permission-denied' });
  await db.doc('users/friend/following/host').set({});
});
test('private save is not attendance and has no public count or owner notification', async () => {
  await call('friend', { action: 'save', id, plan: { saved: true, reminder: true, attendance: 'private' } });
  assert.deepEqual(await call('host', { action: 'attendees', id }), []);
  const host = await call('host', { action: 'get', id });
  assert.equal(host.mine.reminder, false);
  assert.equal(JSON.stringify(host).includes('friend'), false);
  assert.equal((await db.doc(`planned_sessions/${id}`).get()).data().rsvp_counts, undefined);
});
test('private attendee explicitly shares only with host', async () => {
  await call('friend', { action: 'save', id, plan: { saved: true, reminder: true, attendance: 'visible' } });
  assert.deepEqual(await call('host', { action: 'attendees', id }), [{ uid: 'friend', name: 'friend' }]);
  await assert.rejects(call('friend', { action: 'attendees', id }), { code: 'permission-denied' });
  await db.doc('users/friend/following/host').delete();
  assert.deepEqual(await call('host', { action: 'attendees', id }), []);
  await db.doc('users/friend/following/host').set({});
});
test('revocation invalidates reads, attendance, and queued reminders', async () => {
  assert.equal(await plannedSessionReminderAllowed('friend', id, '1'), true);
  await call('host', { action: 'revoke', id, uid: 'friend' });
  await assert.rejects(call('friend', { action: 'get', id }), { code: 'permission-denied' });
  assert.equal(await plannedSessionReminderAllowed('friend', id, '1'), false);
  assert.deepEqual(await call('host', { action: 'attendees', id }), []);
});
test('adult public details are link-readable, discovery and attendance remain gated', async () => {
  communityId = (await call('adult', { action: 'create', session: { ...details, audience: 'community' } })).id;
  const anonymous = await call(undefined, { action: 'get', id: communityId });
  assert.equal(anonymous.session.title, 'Training');
  assert.equal(anonymous.session.ownerUid, '');
  assert.equal(anonymous.mine, null);
  await assert.rejects(call('friend', { action: 'list', scope: 'community' }), { code: 'permission-denied' });
  assert.equal((await call('adult', { action: 'list', scope: 'community' })).length, 1);
  await call('friend', { action: 'save', id: communityId, plan: { saved: true, reminder: true, attendance: 'private' } });
  await assert.rejects(call('friend', { action: 'save', id: communityId, plan: { saved: true, reminder: true, attendance: 'visible' } }), { code: 'permission-denied' });
  await assert.rejects(call('friend', { action: 'attendees', id: communityId }), { code: 'permission-denied' });
});
test('block on either side invalidates private access and reminders', async () => {
  await db.doc('users/friend').update({ blocked_users: ['adult'] });
  await assert.rejects(call('friend', { action: 'get', id: communityId }), { code: 'permission-denied' });
  assert.equal(await plannedSessionReminderAllowed('friend', communityId, '1'), false);
  await db.doc('users/friend').update({ blocked_users: [] });
});
test('edits invalidate old reminders and refresh private plans with latest revision', async () => {
  const updated = { ...details, audience: 'community', startsAt: details.startsAt + 60000, endsAt: details.endsAt + 60000 };
  await call('adult', { action: 'update', id: communityId, session: updated });
  assert.equal(await plannedSessionReminderAllowed('friend', communityId, '1'), false);
  await refreshPlannedSessionPlans.run({ params: { id: communityId } });
  const plan = await db.doc(`users/friend/session_plans/${communityId}`).get();
  assert.equal(plan.data().revision, 2);
  await schedulePlannedSessionReminder.run({ params: { id: communityId, uid: 'friend' }, data: { after: plan } });
  assert.equal(await plannedSessionReminderAllowed('friend', communityId, '2'), true);
  // Session reminders go out 2 hours before the start (clamped to now when that has passed).
  const intent = (await db.doc(`notification_intents/session-${communityId}-friend-2`).get()).data();
  assert.equal(intent.payload.reminder_offset_minutes, '120');
  const expectedSendAfter = updated.startsAt - 120 * 60000;
  const sendAfter = intent.send_after.toMillis();
  assert.ok(sendAfter === expectedSendAfter || (expectedSendAfter < sendAfter && sendAfter <= Date.now()));
});
test('non-owner cannot update/cancel/invite and audience is immutable', async () => {
  await assert.rejects(call('friend', { action: 'cancel', id: communityId }), { code: 'permission-denied' });
  await assert.rejects(call('adult', { action: 'update', id: communityId, session: details }), { code: 'failed-precondition' });
});
test('cancelled sessions stop reminders and reject new plans', async () => {
  await call('adult', { action: 'cancel', id: communityId });
  assert.equal(await plannedSessionReminderAllowed('friend', communityId, '2'), false);
  await assert.rejects(call('friend', { action: 'save', id: communityId, plan: { saved: true, reminder: true, attendance: 'private' } }), { code: 'permission-denied' });
  await call('friend', { action: 'save', id: communityId, plan: { saved: false, reminder: false, attendance: 'private' } });
});
test('direct unauthenticated Firestore reads are denied even for community sessions', async () => {
  const response = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/demo-pkspot/databases/(default)/documents/planned_sessions/${communityId}`);
  assert.equal(response.status, 403);
});
test('with self-declaration switched off, a self-declared host loses community sessions at once', async () => {
  // A flag without verified evidence: an age declared while the switch was on.
  // Switching off runs the revocation (onAgeSelfDeclarationSwitchWritten),
  // which only Firestore emulation cannot trigger, so the test runs it.
  await db.doc('users/declared').set({ display_name: 'declared', age_policy: {}, adult_features: true });
  await db.doc('user_age/declared').set({
    age_declaration: { band: '18_plus', source: 'pkspot_self_declaration', declared_at_raw_ms: 0, version: 1 },
    age_eligibility: { adult_features: 'allowed', basis: 'self_declared', reason: 'self_declared_adult', self_declaration_established: true,
      signals: { ip: 'clear', store: 'clear', platform_requirement: false }, policy_version: 1, evaluated_at_raw_ms: 0 },
  });
  const { signGeoRegionToken } = require('../functions/lib/src/db/utils/geo-region-token.js');
  process.env.PKSPOT_GEO_TOKEN_SECRET = 'emulator-geo-token-secret-with-entropy';
  await setSwitch(true);
  let declaredId;
  try {
    const ipToken = await signGeoRegionToken({ country: 'CH' }, process.env.PKSPOT_GEO_TOKEN_SECRET, Date.now());
    declaredId = (await call('declared', { action: 'create', session: { ...details, audience: 'community' }, ipToken })).id;
    assert.deepEqual((await call('adult', { action: 'list', scope: 'community' })).map(view => view.session.id), [declaredId]);
  } finally { await setSwitch(false); await revokeSelfDeclaredAdultFeatures(); }
  assert.deepEqual(await call('adult', { action: 'list', scope: 'community' }), []);
  assert.equal((await call(undefined, { action: 'get', id: declaredId })).session.ownerUid, '');
  await assert.rejects(call('declared', { action: 'list', scope: 'community' }), { code: 'permission-denied' });
  await assert.rejects(call('declared', { action: 'create', session: { ...details, audience: 'community' } }), { code: 'permission-denied' });
  await deletePlannedSessionData('declared');
});
test('a paused traveller keeps visible attendance but cannot newly show it or publish', async () => {
  // Paused: a restricted IP or GPS region while the store country is allowed.
  // Existing attendance stays visible; new 18+ actions wait.
  const { signGeoRegionToken } = require('../functions/lib/src/db/utils/geo-region-token.js');
  process.env.PKSPOT_GEO_TOKEN_SECRET = 'emulator-geo-token-secret-with-entropy';
  await setSwitch(true);
  const tokenFor = country => signGeoRegionToken({ country }, process.env.PKSPOT_GEO_TOKEN_SECRET, Date.now());
  const eligibility = adult_features => ({
    adult_features, basis: 'self_declared', reason: adult_features === 'paused' ? 'region_requires_verification' : 'self_declared_adult',
    self_declaration_established: true, signals: { ip: 'clear', store: 'clear', platform_requirement: false }, policy_version: 1, evaluated_at_raw_ms: Date.now(),
  });
  const pausedReason = { code: 'permission-denied', details: { reason: 'region_requires_verification' } };
  try {
    await db.doc('users/traveller').set({ display_name: 'traveller', age_policy: {}, adult_features: true });
    await db.doc('user_age/traveller').set({
      age_declaration: { band: '18_plus', source: 'pkspot_self_declaration', declared_at_raw_ms: 0, version: 1 },
      age_eligibility: eligibility('allowed'),
    });
    const sessionId = (await call('adult', { action: 'create', session: { ...details, audience: 'community' } })).id;
    const ownId = (await call('traveller', { action: 'create', session: { ...details, audience: 'community' }, ipToken: await tokenFor('CH') })).id;
    await call('traveller', { action: 'save', id: sessionId, plan: { saved: true, reminder: false, attendance: 'visible' } });

    await db.doc('user_age/traveller').update({ age_eligibility: eligibility('paused') });
    // Already visible: it stays, and other plan changes keep working.
    await call('traveller', { action: 'save', id: sessionId, plan: { saved: true, reminder: true, attendance: 'visible' } });
    assert.equal((await call('traveller', { action: 'get', id: sessionId })).canAttendVisibly, true);
    assert.deepEqual((await call('adult', { action: 'attendees', id: sessionId })).map(a => a.uid), ['traveller']);
    // Hiding is always allowed; showing it again is a new 18+ action.
    await call('traveller', { action: 'save', id: sessionId, plan: { saved: true, reminder: true, attendance: 'private' } });
    assert.equal((await call('traveller', { action: 'get', id: sessionId })).canAttendVisibly, false);
    await assert.rejects(call('traveller', { action: 'save', id: sessionId, plan: { saved: true, reminder: true, attendance: 'visible' } }), pausedReason);
    // Editing their own community session publishes new content; cancelling reduces exposure.
    await assert.rejects(call('traveller', { action: 'update', id: ownId, session: { ...details, audience: 'community', title: 'New' } }), pausedReason);
    await call('traveller', { action: 'cancel', id: ownId });
    // Publishing from the restricted region is refused.
    await db.doc('age_regions/GB').set({ code: 'GB', status: 'verification_required', reason: 'test', sources: [], reviewed_by: 'test', reviewed_at_raw_ms: 0, policy_version: 1 });
    await assert.rejects(call('traveller', { action: 'create', session: { ...details, audience: 'community' }, ipToken: await tokenFor('GB') }), pausedReason);
    assert.equal((await db.doc('user_age/traveller').get()).data().age_eligibility.adult_features, 'paused');
    assert.equal((await db.doc('users/traveller').get()).data().adult_features, true);
    await call('adult', { action: 'cancel', id: sessionId });
  } finally {
    await setSwitch(false);
    await db.doc('age_regions/GB').delete();
    await deletePlannedSessionData('traveller');
  }
});
test('authenticated clients cannot read or forge private plan documents', async () => {
  const { initializeApp, deleteApp } = require('firebase/app');
  const { connectAuthEmulator, getAuth, signInWithCustomToken } = require('firebase/auth');
  const { doc, getDoc, setDoc, getFirestore, connectFirestoreEmulator } = require('firebase/firestore');
  const clientApp = initializeApp({ projectId: 'demo-pkspot', apiKey: 'demo-key' }, 'planned-session-test');
  try {
    const auth = getAuth(clientApp);
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
    await signInWithCustomToken(auth, await admin.auth().createCustomToken('friend'));
    const client = getFirestore(clientApp);
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    connectFirestoreEmulator(client, host, Number(port));
    await assert.rejects(getDoc(doc(client, `users/friend/session_plans/${communityId}`)), { code: 'permission-denied' });
    await assert.rejects(getDoc(doc(client, `planned_sessions/${communityId}`)), { code: 'permission-denied' });
    await assert.rejects(setDoc(doc(client, `planned_sessions/${communityId}/attendees/friend`), { uid: 'friend' }), { code: 'permission-denied' });
  } finally { await deleteApp(clientApp); }
});
test('account cleanup removes private plans and owned meeting data', async () => {
  await deletePlannedSessionData('friend');
  assert.equal((await db.collection('users/friend/session_plans').get()).size, 0);
  await deletePlannedSessionData('host');
  assert.equal((await db.doc(`planned_sessions/${id}`).get()).exists, false);
  assert.equal((await db.collection('users/host/session_plans').get()).size, 0);
});
test('invalid payload and disabled rollout fail closed', async () => {
  await assert.rejects(call('host', { action: 'create', session: { ...details, endsAt: details.startsAt - 1 } }), { code: 'invalid-argument' });
  process.env.PLANNED_SESSIONS_ENABLED = 'false';
  await assert.rejects(call('host', { action: 'get', id }), { code: 'failed-precondition' });
});
