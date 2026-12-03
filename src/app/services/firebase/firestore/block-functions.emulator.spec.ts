import * as admin from "firebase-admin";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const firestoreHost = process.env["FIRESTORE_EMULATOR_HOST"];
const runWithEmulator = firestoreHost ? describe : describe.skip;
const projectId = process.env["GCLOUD_PROJECT"] || "demo-pkspot";
let app: admin.app.App;
let db: admin.firestore.Firestore;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  let value = await read();
  for (let attempt = 0; attempt < 120 && !done(value); attempt += 1) {
    await sleep(250);
    value = await read();
  }
  return value;
}

runWithEmulator("blocking", () => {
  beforeAll(() => {
    app = admin.initializeApp({ projectId }, `block-tests-${Date.now()}`);
    db = admin.firestore(app);
  });

  afterAll(async () => {
    await app.delete();
  });

  it("ends the follow relationship both ways and drops pending requests", async () => {
    const blocker = `blocker-${Date.now()}`;
    const blocked = `blocked-${Date.now()}`;
    const bystander = `bystander-${Date.now()}`;
    const edge = { display_name: "Someone", start_following_raw_ms: 1 };
    await Promise.all([
      db.doc(`users/${blocker}`).set({ display_name: "Blocker" }),
      db.doc(`users/${blocked}`).set({ display_name: "Blocked" }),
      db.doc(`users/${bystander}`).set({ display_name: "Bystander" }),
    ]);
    const paths = [
      `users/${blocker}/following/${blocked}`,
      `users/${blocked}/followers/${blocker}`,
      `users/${blocked}/following/${blocker}`,
      `users/${blocker}/followers/${blocked}`,
      `users/${blocker}/follow_requests/${blocked}`,
      `users/${blocked}/follow_requests/${blocker}`,
    ];
    const untouched = `users/${blocker}/followers/${bystander}`;
    await Promise.all([...paths, untouched].map((path) => db.doc(path).set(edge)));

    await db.doc(`users/${blocker}`).update({ blocked_users: [blocked] });

    const remaining = await waitFor(
      async () => (await Promise.all(paths.map((path) => db.doc(path).get())))
        .filter((snapshot) => snapshot.exists)
        .map((snapshot) => snapshot.ref.path),
      (left) => left.length === 0,
    );
    expect(remaining).toEqual([]);
    expect((await db.doc(untouched).get()).exists).toBe(true);
    const followerCount = await waitFor(
      async () => (await db.doc(`users/${blocker}`).get()).get("follower_count"),
      (count) => count === 1,
    );
    expect(followerCount).toBe(1);
  }, 60_000);
});
