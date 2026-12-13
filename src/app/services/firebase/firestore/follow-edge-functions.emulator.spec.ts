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

runWithEmulator("follow edge maintenance", () => {
  beforeAll(() => {
    app = admin.initializeApp({ projectId }, `follow-edge-tests-${Date.now()}`);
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

  it("copies a new display name to the follow edges other users hold", async () => {
    const renamed = `renamed-${Date.now()}`;
    const fan = `fan-${Date.now()}`;
    const idol = `idol-${Date.now()}`;
    await Promise.all([
      db.doc(`users/${renamed}`).set({ display_name: "Old Name" }),
      db.doc(`users/${fan}`).set({ display_name: "Fan" }),
      db.doc(`users/${idol}`).set({ display_name: "Idol" }),
    ]);
    await Promise.all([
      // The fan follows the renamed user; the renamed user follows the idol.
      db.doc(`users/${fan}/following/${renamed}`).set({ display_name: "Old Name" }),
      db.doc(`users/${renamed}/followers/${fan}`).set({ display_name: "Fan" }),
      db.doc(`users/${renamed}/following/${idol}`).set({ display_name: "Idol" }),
      db.doc(`users/${idol}/followers/${renamed}`).set({ display_name: "Old Name" }),
    ]);

    const idolIntents = async () =>
      (await db.collection("notification_intents").where("recipient_uid", "==", idol).get()).size;
    // Following the public idol notifies them once.
    expect(await waitFor(idolIntents, (count) => count === 1)).toBe(1);

    await db.doc(`users/${renamed}`).update({ display_name: "New Name" });

    const names = await waitFor(
      async () => Promise.all([
        db.doc(`users/${fan}/following/${renamed}`).get(),
        db.doc(`users/${idol}/followers/${renamed}`).get(),
      ]).then((snapshots) => snapshots.map((snapshot) => snapshot.get("display_name"))),
      (values) => values.every((name) => name === "New Name"),
    );
    expect(names).toEqual(["New Name", "New Name"]);
    // Updating the name on an existing edge is not a new follow.
    await sleep(5000);
    expect(await idolIntents()).toBe(1);
    expect((await db.doc(`users/${renamed}/followers/${fan}`).get()).get("display_name")).toBe("Fan");
  }, 60_000);

  it("gives an approved follower edge the follower's current name", async () => {
    const owner = `private-owner-${Date.now()}`;
    const requester = `requester-${Date.now()}`;
    await Promise.all([
      db.doc(`users/${owner}`).set({ display_name: "Owner", account_privacy: "private" }),
      db.doc(`users/${requester}`).set({ display_name: "Renamed Since Asking" }),
    ]);

    // Approval copies the name stored on the request, as the rules require.
    await db.doc(`users/${owner}/followers/${requester}`).set({ display_name: "Name When Asking" });

    const name = await waitFor(
      async () => (await db.doc(`users/${owner}/followers/${requester}`).get()).get("display_name"),
      (value) => value === "Renamed Since Asking",
    );
    expect(name).toBe("Renamed Since Asking");
  }, 60_000);
});
