const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
const admin = load('firebase-admin');
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
// Member publishing is off in production for 1.3.0; these tests cover it on,
// and the test below switches it off.
process.env.MEMBER_EVENT_PUBLISHING_ENABLED = 'true';
admin.initializeApp({ projectId: 'demo-pkspot' });
const api = require('../functions/lib/functions/src/eventAuthoringFunctions.js');
const db = admin.firestore();
const input = { name: 'Test Jam', startsAt: '2026-11-01T12:00:00Z', endsAt: '2026-11-01T14:00:00Z', timeZone: 'Europe/Zurich', location: { lat: 47.37, lng: 8.54 } };
const call = (fn, uid, data) => api[fn].run({auth: uid ? {uid} : undefined, data});
test('editing a community event preserves RSVP aggregates and legacy missing totals', async () => {
  const uid = 'community-organizer';
  await db.doc(`users/${uid}`).set({
    public_profile_enabled: true,
    adult_features: true,
    age_policy: { adult_eligibility: 'verified', age_band: '18_plus',
      assurance: { status: 'active', approval_basis: 'tested', client_integrity: 'apple_app_attest_request_bound' } },
  });
  const details = {...input, locality: 'Zurich', countryCode: 'CH', visibility: 'public'};
  const {eventId} = await call('createCommunityEvent', uid, details);
  const ref = db.doc(`events/${eventId}`);
  const counts = {going: 3, interested: 2, notgoing: 1, total: 6};
  await ref.update({rsvp_counts: counts});
  await call('updateCommunityEvent', uid, {eventId, event: {...details, name: 'Updated Jam'}});
  assert.deepEqual((await ref.get()).data().rsvp_counts, counts);
  assert.equal((await ref.get()).data().name, 'Updated Jam');
  await ref.update({rsvp_counts: admin.firestore.FieldValue.delete()});
  await call('updateCommunityEvent', uid, {eventId, event: details});
  assert.equal((await ref.get()).data().rsvp_counts, undefined);
});
after(async () => { await admin.app().delete(); });
test('with member publishing off, only admins publish events and owners can still cancel', async () => {
  const uid = 'member-organizer-off';
  await db.doc(`users/${uid}`).set({
    public_profile_enabled: true,
    adult_features: true,
    age_policy: { adult_eligibility: 'verified', age_band: '18_plus',
      assurance: { status: 'active', approval_basis: 'tested', client_integrity: 'apple_app_attest_request_bound' } },
  });
  await db.doc('users/admin-off').set({is_admin: true});
  const details = {...input, locality: 'Zurich', countryCode: 'CH', visibility: 'public'};
  const {eventId} = await call('createCommunityEvent', uid, details);
  process.env.MEMBER_EVENT_PUBLISHING_ENABLED = 'false';
  try {
    const off = (error) => {
      assert.equal(error.code, 'permission-denied');
      assert.equal(error.details?.reason, 'member_publishing_off');
      return true;
    };
    await assert.rejects(call('createCommunityEvent', uid, details), off);
    await assert.rejects(call('updateCommunityEvent', uid, {eventId, event: {...details, name: 'Renamed'}}), off);
    await assert.rejects(call('createFormalEvent', uid, input), off);
    await call('cancelCommunityEvent', uid, {eventId});
    const result = await call('createFormalEvent', 'admin-off', input);
    assert.equal((await db.doc(`events/${result.eventId}`).get()).data().listing_tier, 'formal');
  } finally {
    process.env.MEMBER_EVENT_PUBLISHING_ENABLED = 'true';
  }
});
test('with self-declaration switched off, a self-declared organizer cannot publish', async () => {
  // A flag without verified evidence: an age declared while the switch was on.
  const uid = 'self-declared-organizer';
  await db.doc(`users/${uid}`).set({public_profile_enabled: true, adult_features: true, age_policy: {}});
  const details = {...input, locality: 'Zurich', countryCode: 'CH', visibility: 'public'};
  await assert.rejects(call('createCommunityEvent', uid, details), (error) => {
    assert.equal(error.code, 'permission-denied');
    assert.equal(error.details?.reason, 'age_eligibility');
    return true;
  });
});
test('unverified admin creates formal event; ordinary unverified user cannot', async () => {
  await db.doc('users/author-admin').set({is_admin:true});
  await db.doc('users/author-user').set({is_admin:false});
  const result = await call('createFormalEvent', 'author-admin', input);
  const event = (await db.doc(`events/${result.eventId}`).get()).data();
  assert.equal(event.listing_tier, 'formal');
  assert.match(result.slug, /^[a-z0-9-]+$/);
  assert.equal(event.slug, result.slug);
  assert.equal((await db.doc(`event_slugs/${result.slug}`).get()).data().event_id, result.eventId);
  await assert.rejects(call('createFormalEvent', 'author-user', input), {code:'permission-denied'});
});
test('formal events without a map point are drafts and a bad one is rejected', async () => {
  await db.doc('users/place-admin').set({is_admin:true});
  const {location, ...placeless} = input;
  const before = (await db.collection('events').get()).size;
  for (const bad of [null, {}, {lat: 91, lng: 0}, {lat: 0, lng: 181}, {lat: '47', lng: 8}]) {
    await assert.rejects(call('createFormalEvent', 'place-admin', {...placeless, location: bad}), {code:'invalid-argument'});
  }
  assert.equal((await db.collection('events').get()).size, before);
  const live = await call('createFormalEvent', 'place-admin', input);
  const event = (await db.doc(`events/${live.eventId}`).get()).data();
  assert.deepEqual(event.location_raw, location);
  assert.equal(event.published, true);
  // Older clients send neither a location nor `draft`.
  for (const data of [placeless, {...placeless, draft: true}, {...input, draft: true}]) {
    const draft = await call('createFormalEvent', 'place-admin', data);
    const saved = (await db.doc(`events/${draft.eventId}`).get()).data();
    assert.equal(saved.published, false);
    assert.equal(saved.publication_state, 'draft');
  }
});
test('a date-only formal event keeps its dates and gets no times', async () => {
  await db.doc('users/date-admin').set({is_admin:true});
  const created = await call('createFormalEvent', 'date-admin', {name:'Weekend Jam', startsAt:'2026-11-07T00:00:00.000Z', endsAt:'2026-11-08T23:59:59.999Z', location:{lat:33.75,lng:-118}, dateOnly:true});
  assert.deepEqual((await db.doc(`events/${created.eventId}`).get()).data().timing, {start_date:'2026-11-07', end_date:'2026-11-08', mode:'date_only'});
});
test('unverified user submits a private suggestion and staff can review it', async () => {
  const result = await call('submitEventSuggestion', 'author-user', input);
  assert.equal((await db.doc(`event_suggestions/${result.suggestionId}`).get()).data().status, 'submitted');
  await call('reviewEventSuggestion', 'author-admin', {suggestionId:result.suggestionId, outcome:'rejected'});
  assert.equal((await db.doc(`event_suggestions/${result.suggestionId}`).get()).data().status, 'rejected');
  await assert.rejects(call('submitEventSuggestion', undefined, input), {code:'unauthenticated'});
});

test('staff approval preserves source links and records one review atomically', async () => {
  const result=await call('submitEventSuggestion','author-user',{...input,name:'Source-backed jam',sourceUrl:'https://example.test/jam',countryCode:'CH'});
  await assert.rejects(call('reviewEventSuggestion','author-user',{suggestionId:result.suggestionId,outcome:'approved'}),{code:'permission-denied'});
  const approved=await call('reviewEventSuggestion','author-admin',{suggestionId:result.suggestionId,outcome:'approved',note:'Source verified'});
  const event=(await db.doc(`events/${approved.eventId}`).get()).data();
  assert.equal(event.url,'https://example.test/jam');
  assert.deepEqual(event.event_links,[{label:'Event source',url:'https://example.test/jam',kind:'website'}]);
  assert.equal(event.country_code,'CH');
  // A suggestion has no map point, so staff add it before publishing.
  assert.equal(event.published,false);
  assert.equal(event.publication_state,'draft');
  const suggestion=(await db.doc(`event_suggestions/${result.suggestionId}`).get()).data();
  assert.equal(suggestion.review.event_id,approved.eventId);
  assert.equal(suggestion.review.note,'Source verified');
  await assert.rejects(call('reviewEventSuggestion','author-admin',{suggestionId:result.suggestionId,outcome:'approved'}),{code:'failed-precondition'});
});

test('the private suggestion queue is admin-only, paginated and returns ISO dates', async () => {
  await assert.rejects(call('listEventSuggestions',undefined,{}),{code:'unauthenticated'});
  await assert.rejects(call('listEventSuggestions','author-user',{}),{code:'permission-denied'});
  await assert.rejects(call('listEventSuggestions','author-admin',{status:'all'}),{code:'invalid-argument'});
  const timestamp=admin.firestore.Timestamp.fromDate(new Date('2030-01-01T12:00:00Z'));
  const batch=db.batch();
  for(let i=0;i<55;i++) batch.set(db.doc(`event_suggestions/page-${String(i).padStart(2,'0')}`),{
    name:`Queued jam ${i}`,submitter_id:'author-user',status:'submitted',start:timestamp,end:timestamp,time_created:timestamp,time_updated:timestamp,
  });
  await batch.commit();
  const first=await call('listEventSuggestions','author-admin',{status:'submitted'});
  assert.equal(first.items.length,50);assert.ok(first.nextCursor);
  assert.equal(typeof first.items[0].start,'string');assert.equal(typeof first.items[0].time_created,'string');
  // Reviewing the last visible row must not break the next-page cursor.
  await db.doc(`event_suggestions/${first.nextCursor}`).update({status:'rejected'});
  const second=await call('listEventSuggestions','author-admin',{status:'submitted',cursor:first.nextCursor});
  assert.ok(second.items.length>=5);
  const ids=new Set(first.items.map(item=>item.id));
  assert.ok(second.items.every(item=>!ids.has(item.id)));
  const history=await call('listEventSuggestions','author-admin',{status:'approved'});
  assert.ok(history.items.some(item=>item.review?.note==='Source verified'));
  assert.equal(typeof history.items[0].review.reviewed_at,'string');
});

test('custom event slug is reserved atomically and invalid or duplicate slugs do not create events', async () => {
  await db.doc('users/slug-admin').set({is_admin:true});
  const result = await call('createFormalEvent', 'slug-admin', {...input, slug:'chosen-jam-26'});
  assert.equal(result.slug, 'chosen-jam-26');
  assert.equal((await db.doc(`event_slugs/${result.slug}`).get()).data().event_id, result.eventId);
  const before = (await db.collection('events').get()).size;
  await assert.rejects(call('createFormalEvent', 'slug-admin', {...input, slug:result.slug}), {code:'already-exists'});
  for (const slug of ['new', 'sessions', 'UpperCase', 'invalid/path', 'x'.repeat(161)]) {
    await assert.rejects(call('createFormalEvent', 'slug-admin', {...input, slug}), {code:'invalid-argument'});
  }
  assert.equal((await db.collection('events').get()).size, before);
});

test('after losing 18+ access the organizer can cancel their community event but not edit it', async () => {
  const uid = 'former-adult-organizer';
  const verified = { adult_eligibility: 'verified', age_band: '18_plus',
    assurance: { status: 'active', approval_basis: 'tested', client_integrity: 'apple_app_attest_request_bound' } };
  await db.doc(`users/${uid}`).set({ public_profile_enabled: true, adult_features: true, age_policy: verified });
  const details = {...input, locality: 'Zurich', countryCode: 'CH', visibility: 'public'};
  const {eventId} = await call('createCommunityEvent', uid, details);
  const ref = db.doc(`events/${eventId}`);

  // As after a lower age range or the switch-off cleanup: no flag, no
  // evidence, private profile, and the event unlisted.
  await db.doc(`users/${uid}`).set({ public_profile_enabled: false });
  const { unlistPublicCommunityEvents } =
    require('../functions/lib/functions/src/communityEventUnlisting.js');
  assert.equal(await unlistPublicCommunityEvents(uid), 1);
  assert.equal((await ref.get()).data().visibility, 'unlisted');

  await assert.rejects(
    call('updateCommunityEvent', uid, {eventId, event: {...details, name: 'Renamed'}}),
    { code: 'permission-denied' },
  );
  assert.equal((await ref.get()).data().name, input.name);
  await assert.rejects(call('createCommunityEvent', uid, details), { code: 'permission-denied' });
  // Someone else still cannot cancel it.
  await db.doc('users/not-the-organizer').set({});
  await assert.rejects(call('cancelCommunityEvent', 'not-the-organizer', {eventId}), { code: 'permission-denied' });
  await assert.rejects(call('cancelCommunityEvent', undefined, {eventId}), { code: 'unauthenticated' });

  await call('cancelCommunityEvent', uid, {eventId});
  const cancelled = (await ref.get()).data();
  assert.equal(cancelled.lifecycle_status, 'cancelled');
  assert.equal(cancelled.lifecycle_update.changed_by, uid);
  assert.equal(cancelled.visibility, 'unlisted');
  assert.equal((await db.doc(`event_slugs/${cancelled.slug}`).get()).data().event_id, eventId);
});
test('a paused traveller keeps a listed event and can cancel it, but cannot publish or edit', async () => {
  // Paused: a restricted IP or GPS region while the store country is
  // allowed (travel). The listed event stays; new 18+ actions wait.
  const uid = 'travelling-organizer';
  const { signGeoRegionToken } = require('../functions/lib/src/db/utils/geo-region-token.js');
  process.env.PKSPOT_GEO_TOKEN_SECRET = 'emulator-geo-token-secret-with-entropy';
  await db.doc('age_settings/self_declaration').set({ enabled: true });
  const ipToken = (country) => signGeoRegionToken({ country }, process.env.PKSPOT_GEO_TOKEN_SECRET, Date.now());
  const paused = { code: 'permission-denied', details: { reason: 'region_requires_verification' } };
  try {
    await db.doc('age_regions/GB').set({ code: 'GB', status: 'verification_required', reason: 'test', sources: [], reviewed_by: 'test', reviewed_at_raw_ms: 0, policy_version: 1 });
    await db.doc(`users/${uid}`).set({ public_profile_enabled: true, adult_features: true, age_policy: {} });
    await db.doc(`user_age/${uid}`).set({
      age_declaration: { band: '18_plus', source: 'pkspot_self_declaration', declared_at_raw_ms: 0, version: 1 },
      age_eligibility: { adult_features: 'allowed', basis: 'self_declared', reason: 'self_declared_adult', self_declaration_established: true,
        region: { country: 'CH' }, signals: { ip: 'clear', store: 'clear', platform_requirement: false }, policy_version: 1, evaluated_at_raw_ms: 0 },
    });
    const details = {...input, locality: 'Zurich', countryCode: 'CH', visibility: 'public'};
    const {eventId} = await call('createCommunityEvent', uid, {...details, ipToken: await ipToken('CH')});
    const ref = db.doc(`events/${eventId}`);

    // Landing in a restricted region pauses: nothing new is published.
    await assert.rejects(call('createCommunityEvent', uid, {...details, ipToken: await ipToken('GB')}), paused);
    assert.equal((await db.doc(`user_age/${uid}`).get()).data().age_eligibility.adult_features, 'paused');
    await assert.rejects(call('updateCommunityEvent', uid, {eventId, event: {...details, name: 'Renamed'}, ipToken: await ipToken('GB')}), paused);
    // What is already published stays.
    const event = (await ref.get()).data();
    assert.equal(event.visibility, 'public');
    assert.equal(event.name, input.name);
    const user = (await db.doc(`users/${uid}`).get()).data();
    assert.equal(user.adult_features, true);
    assert.equal(user.public_profile_enabled, true);

    // Reducing exposure needs no check.
    await call('cancelCommunityEvent', uid, {eventId});
    assert.equal((await ref.get()).data().lifecycle_status, 'cancelled');

    // Back in an allowed region, the pause lifts.
    await call('createCommunityEvent', uid, {...details, ipToken: await ipToken('CH')});
    assert.equal((await db.doc(`user_age/${uid}`).get()).data().age_eligibility.adult_features, 'allowed');
  } finally {
    await db.doc('age_settings/self_declaration').delete();
    await db.doc('age_regions/GB').delete();
  }
});
