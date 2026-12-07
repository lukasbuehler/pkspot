const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const load = createRequire(require('node:path').resolve('functions/package.json'));
const admin = load('firebase-admin');
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('Firestore and Auth emulators required');
}
admin.initializeApp({ projectId: 'demo-pkspot' });
const { deleteAccount, sweepDeletedAccounts } = require('../functions/lib/functions/src/accountDeletionFunctions.js');
const db = admin.firestore();
const auth = admin.auth();
const now = () => Math.floor(Date.now() / 1000);
const call = (uid, authTime) => deleteAccount.run({ data: {}, auth: uid ? { uid, token: { auth_time: authTime } } : undefined });
const exists = async (path) => (await db.doc(path).get()).exists;
const authExists = (uid) => auth.getUser(uid).then(() => true, () => false);

async function seedAccount(uid, { withAuth = true } = {}) {
  if (withAuth) await auth.createUser({ uid });
  await db.doc(`users/${uid}`).set({ display_name: uid });
  await db.doc(`users/${uid}/following/friend`).set({});
  await db.doc(`users/friend/followers/${uid}`).set({});
  await db.doc(`users/${uid}/followers/fan`).set({});
  await db.doc(`users/fan/following/${uid}`).set({});
  await db.doc(`age_assurance_external_limits/${uid}`).set({ limited: true });
  await db.doc(`users/${uid}/apple_age_keys/key-1`).set({ key: 'x' });
}

async function assertCleaned(uid) {
  assert.equal(await exists(`users/${uid}`), false);
  assert.equal(await exists(`users/friend/followers/${uid}`), false);
  assert.equal(await exists(`users/fan/following/${uid}`), false);
  assert.equal(await exists(`age_assurance_external_limits/${uid}`), false);
  assert.equal(await exists(`users/${uid}/apple_age_keys/key-1`), false);
}

before(async () => {
  for (const uid of ['friend', 'fan']) {
    await auth.createUser({ uid });
    await db.doc(`users/${uid}`).set({ display_name: uid });
  }
});
after(async () => { await admin.app().delete(); });

test('deleteAccount requires a signed-in caller', async () => {
  await assert.rejects(call(undefined, now()), { code: 'unauthenticated' });
});

test('deleteAccount requires a recent sign-in and keeps the account otherwise', async () => {
  await seedAccount('stale');
  await assert.rejects(call('stale', now() - 10 * 60), { code: 'failed-precondition', message: 'requires-recent-login' });
  await assert.rejects(call('stale', undefined), { code: 'failed-precondition' });
  assert.equal(await authExists('stale'), true);
  assert.equal(await exists('users/stale'), true);
});

test('deleteAccount deletes the Auth user and the account data', async () => {
  await seedAccount('leaver');
  assert.deepEqual(await call('leaver', now()), { deleted: true });
  assert.equal(await authExists('leaver'), false);
  await assertCleaned('leaver');
  assert.equal(await exists('users/friend'), true);
  assert.equal(await exists('users/fan'), true);
});

test('the app deletes its account through the deployed callable with a real ID token', async () => {
  // Goes through the Functions emulator, so the callable sees a real Auth
  // emulator ID token and its auth_time.
  const { initializeApp, deleteApp } = require('firebase/app');
  const { getAuth, connectAuthEmulator, signInWithEmailAndPassword } = require('firebase/auth');
  const { getFunctions, connectFunctionsEmulator, httpsCallable } = require('firebase/functions');
  const email = 'app-leaver@example.com';
  await auth.createUser({ uid: 'app-leaver', email, password: 'secret-pass-1' });
  await seedAccount('app-leaver', { withAuth: false });
  const app = initializeApp({ apiKey: 'demo-key', projectId: 'demo-pkspot', appId: 'demo-app' }, 'account-deletion');
  try {
    const clientAuth = getAuth(app);
    connectAuthEmulator(clientAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
    const functions = getFunctions(app, 'europe-west1');
    const [host, port] = (process.env.FUNCTIONS_EMULATOR_HOST ?? '127.0.0.1:5001').split(':');
    connectFunctionsEmulator(functions, host, Number(port));
    await signInWithEmailAndPassword(clientAuth, email, 'secret-pass-1');
    const result = await httpsCallable(functions, 'deleteAccount')({});
    assert.deepEqual(result.data, { deleted: true });
  } finally {
    await deleteApp(app);
  }
  assert.equal(await authExists('app-leaver'), false);
  await assertCleaned('app-leaver');
});

test('sweep cleans users whose Auth record is gone and leaves live accounts alone', async () => {
  // An older app deletes the Auth user on the client and cannot delete the
  // user document afterwards; the sweep finishes the job.
  await seedAccount('client-deleted');
  await auth.deleteUser('client-deleted');
  await seedAccount('orphan', { withAuth: false });

  const result = await sweepDeletedAccounts();
  // `stale` from the earlier test is still a live account.
  assert.equal(result.deleted, 2);
  assert.ok(result.scanned >= 5);
  await assertCleaned('client-deleted');
  await assertCleaned('orphan');
  for (const uid of ['stale', 'friend', 'fan']) assert.equal(await exists(`users/${uid}`), true);

  assert.deepEqual(await sweepDeletedAccounts(), { scanned: result.scanned - 2, deleted: 0 });
});

test('sweep stops at the per-run limit', async () => {
  for (const uid of ['gone-1', 'gone-2', 'gone-3']) await db.doc(`users/${uid}`).set({});
  assert.equal((await sweepDeletedAccounts(2)).deleted, 2);
  assert.equal((await sweepDeletedAccounts(2)).deleted, 1);
});

async function waitFor(check, timeoutMs = 30_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

test('deleting the user document after the Auth user cleans up the rest', async () => {
  // Older apps, and the current app without the callable, delete the Auth
  // user and then users/{uid}. The sweep can no longer find that account.
  await seedAccount('old-client');
  await auth.deleteUser('old-client');
  await db.doc('users/old-client').delete();
  assert.ok(
    await waitFor(async () => !(await exists('users/friend/followers/old-client'))),
    'the trigger did not clean up after the user document was deleted',
  );
  await assertCleaned('old-client');
});

test('deleting the user document of a live account cleans up nothing', async () => {
  await seedAccount('live-doc');
  await db.doc('users/live-doc').delete();
  // Give the trigger time to run; it must leave the account's data alone.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  assert.equal(await exists('users/friend/followers/live-doc'), true);
  assert.equal(await exists('users/live-doc/apple_age_keys/key-1'), true);
  assert.equal(await authExists('live-doc'), true);
});
