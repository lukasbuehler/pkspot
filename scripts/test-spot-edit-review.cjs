const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
const admin = load('firebase-admin');
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
admin.initializeApp({ projectId: 'demo-pkspot' });
const { listOrganizationSpotEdits } = require('../functions/lib/functions/src/spotEditReviewFunctions.js');
const { reviewVerifiedSpotEdit } = require('../functions/lib/functions/src/spotEditFunctions.js');

const db = admin.firestore();
const SPOT = 'spots/review-spot';
const run = (fn, uid, data) => fn.run({ data, auth: uid ? { uid, token: {} } : undefined });
const list = (uid, data) => run(listOrganizationSpotEdits, uid, data);
const review = (uid, editId, decision) =>
  run(reviewVerifiedSpotEdit, uid, { spotId: 'review-spot', editId, decision });
const ids = ({ edits }) => edits.map(({ editId }) => editId).sort();
const stored = async (id) => (await db.doc(`${SPOT}/edits/${id}`).get()).data();
const spot = async () => (await db.doc(SPOT).get()).data();

let clock = 1;
const pending = (data, extra = {}) => ({
  type: 'UPDATE',
  target_type: 'spot',
  target_id: 'review-spot',
  timestamp: admin.firestore.Timestamp.now(),
  timestamp_raw_ms: clock++,
  user: { uid: 'author' },
  approved: false,
  visibility: 'private',
  review_status: 'pending',
  review_kind: 'stewarded',
  processing_status: 'PENDING_STEWARD_REVIEW',
  review_organization_id: 'first-club',
  review_organization_ids: ['first-club', 'second-club'],
  data,
  ...extra,
});
const applied = (data, extra = {}) => pending(data, {
  user: { uid: 'someone-else' },
  approved: true,
  visibility: 'public',
  review_status: 'approved',
  processing_status: 'APPROVED_IMMEDIATE',
  decision_at: admin.firestore.Timestamp.now(),
  ...extra,
});
const write = (id, edit) => db.doc(`${SPOT}/edits/${id}`).set(edit);

before(async () => {
  for (const [uid, data] of Object.entries({
    author: {}, stranger: {}, 'first-reviewer': {}, 'second-reviewer': {}, member: {},
    'other-reviewer': {}, boss: { is_admin: true },
  })) await db.doc(`users/${uid}`).set({ display_name: uid, ...data });
  await db.doc('organizations/first-club/members/first-reviewer').set({ role: 'owner' });
  await db.doc('organizations/second-club/members/second-reviewer').set({ role: 'reviewer' });
  await db.doc('organizations/second-club/members/member').set({ role: 'member' });
  await db.doc('organizations/other-club/members/other-reviewer').set({ role: 'owner' });
});

beforeEach(async () => {
  await db.recursiveDelete(db.doc(SPOT));
  await db.doc(SPOT).set({
    name: { en: 'Old name' },
    description: { en: 'Old text' },
    amenities: { covered: false, lighting: false },
    media: [],
    location: new admin.firestore.GeoPoint(47, 8),
    location_raw: { lat: 47, lng: 8 },
  });
});
after(async () => { await admin.app().delete(); });

test('every verifying organization lists the edits it may review', async () => {
  await write('open', pending({ name: { en: 'New name' } }));
  await write('rejected', pending({}, { review_status: 'rejected' }));
  await write('public', applied({}));
  for (const [uid, organizationId] of [
    ['first-reviewer', 'first-club'], ['second-reviewer', 'second-club'], ['boss', 'second-club'],
  ]) {
    assert.deepEqual(ids(await list(uid, { organizationId })), ['open']);
    assert.deepEqual(ids(await list(uid, { spotId: 'review-spot' })), ['open', 'rejected']);
  }
  const [{ edit, spotId }] = (await list('second-reviewer', { organizationId: 'second-club' })).edits;
  assert.equal(spotId, 'review-spot');
  assert.equal(typeof edit.timestamp.seconds, 'number');
});

test('nobody else gets an edit from the list', async () => {
  await write('open', pending({ name: { en: 'New name' } }));
  await assert.rejects(list(undefined, { spotId: 'review-spot' }), { code: 'unauthenticated' });
  for (const uid of ['stranger', 'author', 'member', 'other-reviewer']) {
    assert.deepEqual(ids(await list(uid, { spotId: 'review-spot' })), []);
    await assert.rejects(list(uid, { organizationId: 'second-club' }), { code: 'permission-denied' });
  }
  for (const data of [undefined, {}, { spotId: 'a/b' }, { organizationId: '..' },
    { spotId: 'review-spot', organizationId: 'second-club' }]) {
    await assert.rejects(list('boss', data), { code: 'invalid-argument' });
  }
});

test('the second verifying organization can approve an edit', async () => {
  await write('open', pending({ name: { en: 'New name' } }));
  await assert.rejects(review('stranger', 'open', 'approve'), { code: 'permission-denied' });
  await review('second-reviewer', 'open', 'approve');
  assert.deepEqual((await spot()).name, { en: 'New name' });
  const edit = await stored('open');
  assert.equal(edit.visibility, 'public');
  assert.equal(edit.reviewed_by_organization_id, 'second-club');
});

test('an older edit cannot undo a newer change, and stays open for a decision', async () => {
  await write('older', pending({ name: { en: 'Older name' }, type: 'park' }));
  await write('newer', applied({ name: { en: 'Newer name' } }));
  await db.doc(SPOT).update({ name: { en: 'Newer name' } });

  await assert.rejects(review('first-reviewer', 'older', 'approve'), (error) => {
    assert.equal(error.code, 'aborted');
    assert.deepEqual(error.details, { reason: 'newer-change', fields: ['name.en'] });
    return true;
  });
  assert.deepEqual((await spot()).name, { en: 'Newer name' });
  assert.equal((await spot()).type, undefined);
  const edit = await stored('older');
  assert.equal(edit.review_status, 'pending');
  assert.equal(edit.processing_status, 'PENDING_STEWARD_REVIEW');
  assert.equal(edit.reviewed_by, undefined);

  await review('first-reviewer', 'older', 'reject');
  assert.equal((await stored('older')).review_status, 'rejected');
  assert.equal((await stored('older')).visibility, 'private');
});

test('an older edit is applied while nobody touched its fields', async () => {
  await write('older', pending({ description: { en: 'Better text' }, amenities: { covered: true } }));
  await write('newer', applied({ name: { en: 'Newer name' }, amenities: { lighting: true } }));
  await db.doc(SPOT).update({ name: { en: 'Newer name' }, 'amenities.lighting': true });

  await review('first-reviewer', 'older', 'approve');
  const result = await spot();
  assert.deepEqual(result.name, { en: 'Newer name' });
  assert.deepEqual(result.description, { en: 'Better text' });
  assert.deepEqual(result.amenities, { covered: true, lighting: true });
});

test('a change approved after the edit was written counts, whoever wrote first', async () => {
  await write('first', pending({ name: { en: 'First name' } }, { user: { uid: 'someone-else' } }));
  await write('second', pending({ name: { en: 'Second name' } }));
  await review('first-reviewer', 'first', 'approve');
  await assert.rejects(review('second-reviewer', 'second', 'approve'), { code: 'aborted' });
  assert.deepEqual((await spot()).name, { en: 'First name' });
});

test('an author can correct their own pending edit', async () => {
  await write('first', pending({ name: { en: 'Tpyo' } }));
  await write('second', pending({ name: { en: 'Typo' } }));
  await review('first-reviewer', 'first', 'approve');
  await review('first-reviewer', 'second', 'approve');
  assert.deepEqual((await spot()).name, { en: 'Typo' });
});

test('a change that is on the Spot but not marked approved yet counts too', async () => {
  await write('older', pending({ name: { en: 'Older name' } }));
  await write('newer', applied({ name: { en: 'Newer name' } }, {
    approved: false, review_status: null, processing_status: null, decision_at: null,
    applied_at: admin.firestore.Timestamp.now(),
  }));
  await db.doc(SPOT).update({ name: { en: 'Newer name' } });
  await assert.rejects(review('first-reviewer', 'older', 'approve'), { code: 'aborted' });
});

test('an approval that was interrupted before it changed the Spot blocks nobody', async () => {
  await write('stuck', pending({ name: { en: 'Stuck' } }, {
    user: { uid: 'someone-else' }, processing_status: 'APPLYING_ORG_REVIEW',
  }));
  await write('open', pending({ name: { en: 'New name' } }));
  await review('first-reviewer', 'open', 'approve');
  assert.deepEqual((await spot()).name, { en: 'New name' });
  assert.ok((await stored('open')).applied_at);
});

test('an edit in one language keeps the others, even ones added since', async () => {
  await write('english', pending({ name: { en: 'New name' }, description: { en: null } }));
  await write('german', applied({ name: { de: 'Neuer Name' } }));
  await db.doc(SPOT).update({ 'name.de': 'Neuer Name', 'description.de': 'Alter Text' });
  await review('second-reviewer', 'english', 'approve');
  assert.deepEqual((await spot()).name, { en: 'New name', de: 'Neuer Name' });
  assert.deepEqual((await spot()).description, { de: 'Alter Text' });
});

test('an edit from before a report does not show the photo again', async () => {
  const photo = (src, isReported) => ({ src, type: 'image', uid: 'author', isInStorage: false, isReported });
  await db.doc(SPOT).update({ media: [photo('a', true), photo('b', false)] });
  await write('reorder', pending(
    { media: [photo('b', false), photo('a', false)] },
    { modification_type: 'OVERWRITE', prevData: { media: [photo('a', false), photo('b', false)] } },
  ));
  await review('first-reviewer', 'reorder', 'approve');
  assert.deepEqual((await spot()).media.map(({ src, isReported }) => [src, isReported]),
    [['b', false], ['a', true]]);
});

test('two approvals at the same moment cannot overwrite each other', async () => {
  await write('one', pending({ name: { en: 'One' } }, { user: { uid: 'someone-else' } }));
  await write('two', pending({ name: { en: 'Two' } }));
  const results = await Promise.allSettled([
    review('first-reviewer', 'one', 'approve'),
    review('second-reviewer', 'two', 'approve'),
  ]);
  assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
  const winner = results[0].status === 'fulfilled' ? 'One' : 'Two';
  assert.deepEqual((await spot()).name, { en: winner });
});
