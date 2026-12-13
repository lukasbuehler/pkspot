// @vitest-environment node
import { deleteApp, initializeApp, type FirebaseApp } from "firebase/app";
import { CustomProvider, initializeAppCheck } from "firebase/app-check";
import { connectAuthEmulator, getAuth, signInAnonymously } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";
import * as admin from "firebase-admin";
import JSZip from "jszip";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type {
  ExportMyUserDataRequest,
  ExportMyUserDataResponse,
  UserDataExportReady,
} from "./db/schemas/UserDataExportSchema";

const firestoreHost = process.env["FIRESTORE_EMULATOR_HOST"];
const authHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
const storageHost = process.env["FIREBASE_STORAGE_EMULATOR_HOST"];
const functionsHost = process.env["FUNCTIONS_EMULATOR_HOST"] ?? "127.0.0.1:5001";
const runWithEmulator = firestoreHost && authHost && storageHost ? describe : describe.skip;
const projectId = process.env["GCLOUD_PROJECT"] ?? "demo-pkspot";
const bucketName = `${projectId}.appspot.com`;
const apps: FirebaseApp[] = [];
let adminApp: admin.app.App | undefined;

function parseHostPort(value: string): [string, number] {
  const [host, rawPort] = value.split(":");
  return [host, Number(rawPort)];
}

function adminSdk(): admin.app.App {
  adminApp ??= admin.initializeApp(
    { projectId, storageBucket: bucketName },
    `user-data-export-admin-${Date.now()}`,
  );
  return adminApp;
}
const db = () => admin.firestore(adminSdk());
const bucket = () => admin.storage(adminSdk()).bucket(bucketName);

function emulatorAppCheckToken(): string {
  const now = Math.floor(Date.now() / 1_000);
  const encode = (value: Record<string, unknown>): string =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    sub: "user-data-export-emulator-app",
    aud: [projectId],
    iat: now,
    exp: now + 3_600,
  })}.`;
}

async function signedInClient() {
  if (!projectId.startsWith("demo-")) throw new Error("Data export tests require a demo project");
  const app = initializeApp(
    { apiKey: "demo-api-key", authDomain: `${projectId}.firebaseapp.com`, projectId },
    `user-data-export-${Date.now()}-${Math.random()}`,
  );
  apps.push(app);
  const auth = getAuth(app);
  const [authEmulatorHost, authPort] = parseHostPort(authHost!);
  connectAuthEmulator(auth, `http://${authEmulatorHost}:${authPort}`, { disableWarnings: true });
  const credential = await signInAnonymously(auth);
  initializeAppCheck(app, {
    provider: new CustomProvider({
      getToken: async () => ({
        token: emulatorAppCheckToken(),
        expireTimeMillis: Date.now() + 3_600_000,
      }),
    }),
    isTokenAutoRefreshEnabled: false,
  });
  const functions = getFunctions(app, "europe-west1");
  const [functionsEmulatorHost, functionsPort] = parseHostPort(functionsHost);
  connectFunctionsEmulator(functions, functionsEmulatorHost, functionsPort);
  const call = httpsCallable<ExportMyUserDataRequest, ExportMyUserDataResponse>(
    functions,
    "exportMyUserData",
    { timeout: 300_000 },
  );
  return { uid: credential.user.uid, exportData: async () => (await call({})).data };
}

async function upload(path: string, contents: string): Promise<void> {
  await bucket().file(path).save(Buffer.from(contents), {
    resumable: false,
    contentType: "image/jpeg",
  });
}

/**
 * Seeds one person's data in every kind of source: their own document and
 * subcollections, collection groups, top-level queries, a safety case, and
 * uploaded media. `marker` appears in all of it.
 */
async function seedPerson(uid: string, marker: string, options: { suspended?: boolean } = {}) {
  const firestore = db();
  await firestore.doc(`users/${uid}`).set({
    display_name: `Profile ${marker}`,
    ...(options.suspended ?
      {
        moderation_state: {
          status: "suspended",
          applied_at: admin.firestore.Timestamp.now(),
          applied_by: { uid: "staff-reviewer", display_name: "Staff Reviewer" },
        },
      } :
      {}),
  });
  await firestore.doc(`users/${uid}/private_data/main`).set({ bookmarks: [`spot-${marker}`] });
  // As written by the age self-declaration Functions; a suspended under-13
  // account also has a scheduled deletion.
  await firestore.doc(`user_age/${uid}`).set({
    age_declaration: {
      band: options.suspended ? "under_13" : "18_plus",
      source: "pkspot_self_declaration",
      declared_at_raw_ms: Date.now(),
      version: 1,
      note: `Age ${marker}`,
    },
    ...(options.suspended ? { deletion_due_raw_ms: Date.now() + 30 * 24 * 60 * 60 * 1_000 } : {}),
  });
  await firestore.doc(`users/${uid}/log_entries/log-1`).set({
    owner_id: uid,
    note: `Training log ${marker}`,
    time_created: admin.firestore.Timestamp.now(),
  });
  await firestore.doc(`users/${uid}/notification_registrations/device-1`).set({
    token: `push-token-${marker}-0123456789`,
    platform: "web",
    locale: "en",
  });
  await firestore.doc(`users/${uid}/check_in_integrity/main`).set({ marker: `integrity-${marker}` });
  await firestore.doc(`users/${uid}/followers/follower-of-${marker}`).set({ uid: `follower-of-${marker}` });
  // Inbox records as the notification Functions write them. The follow
  // request names the other person everywhere, including its ID.
  const requestId = `follow_request_${uid}_follower-of-${marker}_1`;
  await firestore.doc(`users/${uid}/notifications/${requestId}`).set({
    type: "follow_request",
    active: true,
    channel_id: "follow_incoming",
    path: `/u/follower-of-${marker}`,
    source_path: `users/${uid}/follow_requests/follower-of-${marker}`,
    dedupe_key: requestId,
    thread_key: `follow:follower-of-${marker}`,
    image_url: `https://example.test/follower-of-${marker}.jpg`,
    payload: { requester_id: `follower-of-${marker}`, requester_name: `Follower name ${marker}` },
    created_at: admin.firestore.Timestamp.now(),
  });
  await firestore.doc(`users/${uid}/notifications/event_update_${marker}`).set({
    type: "event_update",
    active: true,
    payload: { event_id: "export-test", title: `Event update ${marker}` },
    created_at: admin.firestore.Timestamp.now(),
  });
  await firestore.doc(`community_pages/export-test/edits/edit-${uid}`).set({
    user: { uid, display_name: `Editor ${marker}` },
    data: { text: `Edit ${marker}` },
    reviewed_by: { uid: "staff-reviewer" },
    review_note: `Internal review note ${marker}`,
  });
  await firestore.doc(`events/export-test/registrations/${uid}`).set({
    user_id: uid,
    event_id: "export-test",
    status: "registered",
  });
  await firestore.doc(`spot_legend_tallies/tally-${uid}`).set({ uid, days: 3, note: `Tally ${marker}` });
  await firestore.doc(`media_upload_reviews/approved-${uid}`).set({
    uid,
    status: "approved",
    approved_path: `spot_pictures/export-${uid}.jpg`,
    intake_path: `media_intake/${uid}/upload/intake-${marker}.jpg`,
    sha256: `fingerprint-${marker}`,
    scan_result: { provider: "test", decision: "allow", reason: `Scanner ${marker}` },
  });
  await firestore.doc(`media_upload_reviews/blocked-${uid}`).set({
    uid,
    status: "blocked",
    approved_path: `spot_pictures/blocked-${uid}.jpg`,
  });
  // Approved, then held by a moderation decision: the hold moved the
  // published size away, but the approval and archived original remain.
  await firestore.doc(`media_upload_reviews/held-${uid}`).set({
    uid,
    status: "approved",
    approved_path: `spot_pictures/held-${uid}.jpg`,
  });
  await firestore.doc(`safety_case_holds/hold-${uid}`).set({
    kind: "media",
    state: "held",
    decision_type: "restrict_media",
    subject: { type: "media", owner_uid: uid, media_src: `spot_pictures/held-${uid}_800x800.jpg` },
    media_item: { src: `spot_pictures/held-${uid}_800x800.jpg` },
  });
  await upload(`resized_originals/spot_pictures/held-${uid}.jpg`, `held bytes ${marker}`);
  // Already-archived original, as after image resizing.
  await upload(`resized_originals/spot_pictures/export-${uid}.jpg`, `photo bytes ${marker}`);
  await upload(`spot_pictures/blocked-${uid}.jpg`, `blocked bytes ${marker}`);
}

async function download(result: ExportMyUserDataResponse): Promise<JSZip> {
  expect(result.status).toBe("ready");
  const response = await fetch((result as UserDataExportReady).download_url);
  expect(response.status).toBe(200);
  return JSZip.loadAsync(await response.arrayBuffer(), { checkCRC32: true });
}

async function readArchive(zip: JSZip) {
  const dataText = await zip.file("data.json")!.async("string");
  const files: Record<string, string> = {};
  for (const name of Object.keys(zip.files).filter((path) => path.startsWith("media/"))) {
    files[name] = await zip.file(name)!.async("string");
  }
  return { dataText, data: JSON.parse(dataText) as unknown, files };
}

runWithEmulator("exportMyUserData", () => {
  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => deleteApp(app)));
  });

  afterAll(async () => {
    await adminApp?.delete();
    adminApp = undefined;
  });

  it("exports only the caller's data, also for a suspended under-13 account, and rate-limits rebuilds", async () => {
    const alice = await signedInClient();
    const bob = await signedInClient();
    await seedPerson(alice.uid, "ALICE", { suspended: true });
    await seedPerson(bob.uid, "BOB");
    // Bob reported Alice. Alice sees that a case concerns her, not Bob's report.
    await db().doc("safety_cases/export-case").set({
      public_reference: "PKS-EXPORT1",
      case_type: "report",
      category: "harassment",
      priority: "normal",
      status: "under_review",
      // As the server writes a profile report when the profile has no
      // display name: the label carries the reported account's ID.
      subject: { type: "profile", owner_uid: alice.uid, path: `users/${alice.uid}`, label: `User ${alice.uid}` },
      summary: `Report about User ${alice.uid} by BOB`,
      description: "Private details written by BOB",
      source_paths: [],
      submitter_uid: bob.uid,
      subject_uid: alice.uid,
      contact_email_verified: false,
      locale: "en",
      created_at: admin.firestore.Timestamp.now(),
      updated_at: admin.firestore.Timestamp.now(),
    });
    await db().doc("safety_cases/export-case/events/staff").set({
      type: "message",
      visibility: "staff",
      message: "Staff-only note about ALICE",
      created_at: admin.firestore.Timestamp.now(),
    });
    await db().doc("safety_cases/export-case/events/subject").set({
      type: "message",
      visibility: "subject",
      message: "Moderator message to ALICE",
      created_at: admin.firestore.Timestamp.now(),
    });

    const first = await alice.exportData();
    const { dataText, data, files } = await readArchive(await download(first));

    expect(data).toMatchObject({
      uid: alice.uid,
      areas: {
        account: { documents: [{ uid: alice.uid }] },
        profile: {
          documents: [{ data: { display_name: "Profile ALICE", moderation_state: { status: "suspended" } } }],
        },
        private_data: { documents: [{ data: { bookmarks: ["spot-ALICE"] } }] },
        age_declaration: {
          documents: [
            {
              path: `user_age/${alice.uid}`,
              data: { age_declaration: { band: "under_13", note: "Age ALICE" }, deletion_due_raw_ms: expect.any(Number) },
            },
          ],
        },
        training_logs: { documents: [{ data: { note: "Training log ALICE" } }] },
        notification_devices: { documents: [{ data: { platform: "web" } }] },
        followers: { count: 1 },
        spot_edits: { documents: [{ data: { data: { text: "Edit ALICE" } } }] },
        event_registrations: { documents: [{ data: { user_id: alice.uid } }] },
        spot_rank_tallies: { documents: [{ data: { note: "Tally ALICE" } }] },
        safety_cases: {
          documents: [
            {
              role: "subject",
              public_reference: "PKS-EXPORT1",
              events: [{ message: "Moderator message to ALICE" }],
            },
          ],
        },
        uploaded_media: { documents: [{ data: { status: "approved" } }, { data: { status: "approved" } }] },
        notifications: {
          documents: expect.arrayContaining([
            {
              path: `users/${alice.uid}/notifications/redacted-2`,
              id: "redacted-2",
              data: expect.objectContaining({ type: "follow_request", redacted: true }),
            },
            expect.objectContaining({ data: expect.objectContaining({ type: "event_update" }) }),
          ]),
        },
      },
      media: [
        { storage_path: `spot_pictures/held-${alice.uid}.jpg`, included: false, reason: "restricted" },
        { storage_path: `spot_pictures/export-${alice.uid}.jpg`, included: true },
      ],
    });
    expect(files).toEqual({ [`media/spot_pictures/export-${alice.uid}.jpg`]: "photo bytes ALICE" });

    // Nothing of Bob's, and none of the withheld fields.
    for (const forbidden of [
      bob.uid,
      "BOB",
      "staff-reviewer",
      "Staff Reviewer",
      "Staff-only note",
      "Internal review note",
      "push-token-",
      "integrity-ALICE",
      "follower-of-ALICE",
      "Scanner ALICE",
      "intake-ALICE",
      "fingerprint-ALICE",
      "Follower name",
      "blocked bytes",
      "held bytes",
    ]) {
      expect(dataText).not.toContain(forbidden);
      expect(JSON.stringify(files)).not.toContain(forbidden);
    }

    const state = await db().doc(`user_data_exports/${alice.uid}`).get();
    expect(state.data()).toMatchObject({ status: "ready", export_id: (first as UserDataExportReady).export_id });

    // A repeat request inside 24 hours links to the same file.
    const second = await alice.exportData();
    expect(second).toMatchObject({
      status: "ready",
      reused: true,
      export_id: (first as UserDataExportReady).export_id,
    });
    expect((second as UserDataExportReady).download_url).not.toBe((first as UserDataExportReady).download_url);

    // Bob's own export holds his data and none of Alice's.
    const bobExport = await readArchive(await download(await bob.exportData()));
    expect(bobExport.data).toMatchObject({
      uid: bob.uid,
      areas: {
        training_logs: { documents: [{ data: { note: "Training log BOB" } }] },
        age_declaration: { documents: [{ data: { age_declaration: { note: "Age BOB" } } }] },
        safety_cases: {
          documents: [
            {
              role: "submitter",
              description: "Private details written by BOB",
              subject: { type: "profile", label: "Profile" },
              summary: "Report about Profile by BOB",
            },
          ],
        },
      },
    });
    expect(bobExport.dataText).not.toContain(alice.uid);
    expect(bobExport.dataText).not.toContain("ALICE");
    expect(Object.keys(bobExport.files)).toEqual([`media/spot_pictures/export-${bob.uid}.jpg`]);
  }, 90_000);

  it("deletes the export files and state with the account", async () => {
    const client = await signedInClient();
    await seedPerson(client.uid, "GONE");
    const result = await client.exportData();
    expect(result.status).toBe("ready");
    const prefix = `user_data_exports/${client.uid}/`;
    expect((await bucket().getFiles({ prefix }))[0]).toHaveLength(1);

    // Like an older app or the callable fallback: the Auth user goes first,
    // then `users/{uid}`, which starts the gen 2 cleanup.
    await admin.auth(adminSdk()).deleteUser(client.uid);
    await db().doc(`users/${client.uid}`).delete();
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      const [files] = await bucket().getFiles({ prefix });
      const state = await db().doc(`user_data_exports/${client.uid}`).get();
      if (files.length === 0 && !state.exists) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Export files or state outlived the deleted account.");
  }, 60_000);

  it("refuses a deleted account whose sign-in token is still valid", async () => {
    const client = await signedInClient();
    await seedPerson(client.uid, "DELETED");
    await admin.auth(adminSdk()).deleteUser(client.uid);
    await expect(client.exportData()).rejects.toMatchObject({ code: "functions/not-found" });
    expect((await bucket().getFiles({ prefix: `user_data_exports/${client.uid}/` }))[0]).toHaveLength(0);
  }, 60_000);

  it("never starts an export while account deletion is removing them", async () => {
    const client = await signedInClient();
    await db().doc(`user_data_exports/${client.uid}`).set({
      status: "deleting",
      export_id: "account-deletion",
      started_at_raw_ms: Date.now(),
    });
    await expect(client.exportData()).rejects.toMatchObject({ code: "functions/not-found" });
  });

  it("asks the caller to wait while an export is being built", async () => {
    const client = await signedInClient();
    await db().doc(`user_data_exports/${client.uid}`).set({
      status: "building",
      export_id: "running",
      started_at_raw_ms: Date.now(),
    });
    await expect(client.exportData()).resolves.toEqual({ status: "in_progress", retry_after_seconds: 60 });
  });
});
