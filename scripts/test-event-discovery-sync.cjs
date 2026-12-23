const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Firestore emulator required');
const admin = load('firebase-admin');
admin.initializeApp({ projectId: 'demo-pkspot' });
const db = admin.firestore();
const { syncEventDiscoveryOnEventWrite } = require('../functions/lib/functions/src/eventDiscoveryFunctions.js');
after(async () => { await admin.app().delete(); });

const start = admin.firestore.Timestamp.fromDate(new Date('2027-05-01T10:00:00Z'));
const end = admin.firestore.Timestamp.fromDate(new Date('2027-05-01T16:00:00Z'));
const created = { name: 'Test Jam', published: true, venue_string: 'Hall', locality_string: 'Zurich', start, end };
const derived = { start_seconds: start.seconds, end_seconds: end.seconds };
const refs = (name) => {
  const id = `discovery-${name}-${Date.now()}`;
  return { source: db.doc(`events/${id}`), entry: db.doc(`event_discovery/${id}`) };
};
/** Runs the trigger with the state one write left behind, however old it is. */
const trigger = (snapshot) => syncEventDiscoveryOnEventWrite.run({ params: { eventId: snapshot.id }, data: { after: snapshot } });

test('a late trigger of an older write keeps the newest event', async () => {
  const { source, entry } = refs('late');
  await source.set(created);
  const first = await source.get();
  await source.update({ ...derived, name: 'Moved Jam' });
  const second = await source.get();

  await trigger(second);
  await trigger(first);
  const data = (await entry.get()).data();
  assert.equal(data.name, 'Moved Jam');
  assert.equal(data.start_seconds, derived.start_seconds);
  assert.equal(data.end_seconds, derived.end_seconds);
});

test('triggers that run at the same time agree on the newest event', async () => {
  const { source, entry } = refs('parallel');
  const snapshots = [];
  for (const name of ['One', 'Two', 'Three']) {
    await source.set({ ...created, ...derived, name });
    snapshots.push(await source.get());
  }
  await Promise.all(snapshots.map(trigger));
  assert.equal((await entry.get()).data().name, 'Three');
});

test('a late trigger brings back neither a deleted nor an unpublished event', async () => {
  for (const [name, remove] of [
    ['deleted', (source) => source.delete()],
    ['unpublished', (source) => source.update({ published: false })],
  ]) {
    const { source, entry } = refs(name);
    await source.set({ ...created, ...derived });
    const listed = await source.get();
    await trigger(listed);
    assert.ok((await entry.get()).exists);
    await remove(source);
    await trigger(await source.get());
    await trigger(listed);
    assert.equal((await entry.get()).exists, false, name);
  }
});

test('a late trigger of a deletion keeps an event that exists again', async () => {
  const { source, entry } = refs('restored');
  const missing = await source.get();
  await source.set({ ...created, ...derived });
  await trigger(await source.get());
  await trigger(missing);
  assert.equal((await entry.get()).data()?.name, 'Test Jam');
});
