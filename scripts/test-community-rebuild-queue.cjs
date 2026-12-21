const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
const admin = load('firebase-admin');
admin.initializeApp({ projectId: 'demo-pkspot' });
const db = admin.firestore();
const { runCommunityRebuildRequest } = require('../functions/lib/functions/src/communityFunctions.js');

const stateRef = db.doc('maintenance/community-rebuild-state');
const deliver = async (id, ageMs = 0) => {
  const ref = db.doc(`community_rebuild_requests/${id}`);
  await ref.set({ reason: 'test' });
  return runCommunityRebuildRequest.run({
    id, time: new Date(Date.now() - ageMs).toISOString(), data: await ref.get(),
  });
};
const state = async () => (await stateRef.get()).data();
after(() => admin.app().delete());

test('a request blocked by a crashed run succeeds when it is retried after the lease', async () => {
  await stateRef.set({ status: 'running', requested_seq: 2, completed_seq: 0,
    lease_owner: 'crashed', lease_until_raw_ms: Date.now() + 60_000 });
  // The rejection makes Eventarc deliver the same request again.
  await assert.rejects(deliver('blocked'), /retrying later/);
  assert.equal((await state()).lease_owner, 'crashed');
  await stateRef.update({ lease_until_raw_ms: Date.now() - 1 });
  await deliver('blocked');
  const done = await state();
  assert.equal(done.status, 'done');
  assert.equal(done.completed_seq, 2);
  assert.equal(done.lease_owner, undefined);
});

test('a retried request that another run covered ends without a rebuild', async () => {
  const before = (await stateRef.get()).updateTime;
  await deliver('covered');
  assert.ok((await stateRef.get()).updateTime.isEqual(before));
});

test('a request stops retrying after an hour', async () => {
  await stateRef.set({ status: 'failed', requested_seq: 3, completed_seq: 2 });
  await deliver('old', 61 * 60 * 1000);
  assert.equal((await state()).status, 'failed');
  assert.equal((await db.doc('community_rebuild_requests/old').get()).exists, false);
});
