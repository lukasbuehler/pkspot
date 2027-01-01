import {deleteApp, initializeApp, type FirebaseApp} from "firebase/app";
import {connectAuthEmulator, getAuth, signInWithCustomToken, signOut, type Auth} from "firebase/auth";
import {connectFunctionsEmulator, getFunctions, httpsCallable, type Functions} from "firebase/functions";
import * as admin from "firebase-admin";
import type {
  SubmitSpotReportRequest,
  SubmitSpotReportResponse,
} from "../../../../db/schemas/ReportLifecycleSchema";

const firestoreHost = process.env["FIRESTORE_EMULATOR_HOST"];
const authHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
const functionsHost = process.env["FUNCTIONS_EMULATOR_HOST"] || "127.0.0.1:5001";
const runWithEmulator = firestoreHost && authHost && functionsHost ? describe : describe.skip;
const timeoutMs = 60_000;
let adminApp: admin.app.App | undefined;

function adminDb(): admin.firestore.Firestore {
  adminApp ??= admin.initializeApp(
    {projectId: process.env["GCLOUD_PROJECT"] || "demo-pkspot"},
    `spot-report-admin-${Date.now()}`,
  );
  return admin.firestore(adminApp);
}

function parseHostPort(value: string): [string, number] {
  const [host, rawPort] = value.split(":");
  const port = Number(rawPort);
  if (!host || !Number.isInteger(port)) throw new Error(`Invalid emulator host: ${value}`);
  return [host, port];
}

runWithEmulator("Spot report lifecycle", () => {
  let app: FirebaseApp;
  let auth: Auth;
  let functions: Functions;

  beforeEach(async () => {
    const projectId = process.env["GCLOUD_PROJECT"] || "demo-pkspot";
    const [authEmulatorHost, authPort] = parseHostPort(authHost!);
    const [functionsEmulatorHost, functionsPort] = parseHostPort(functionsHost);
    app = initializeApp({apiKey: "demo-api-key", authDomain: `${projectId}.firebaseapp.com`, projectId}, `spot-report-client-${Date.now()}-${Math.random()}`);
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${authEmulatorHost}:${authPort}`, {disableWarnings: true});
    functions = getFunctions(app, "europe-west1");
    connectFunctionsEmulator(functions, functionsEmulatorHost, functionsPort);
  });

  afterEach(async () => {
    await signOut(auth).catch(() => undefined);
    await deleteApp(app);
  });

  afterAll(async () => {
    await adminApp?.delete();
    adminApp = undefined;
  });

  it("serializes retries, preserves one open report, and permits a new report after withdrawal", async () => {
    const uid = `spot-reporter-${Date.now()}`;
    const spotId = `spot-${Date.now()}`;
    const db = adminDb();
    const adminAuth = admin.auth(adminApp);
    await adminAuth.createUser({uid, email: `${uid}@example.test`, displayName: "Reporter Name"});
    await db.doc(`users/${uid}`).set({display_name: "Reporter Name", profile_picture: "https://example.test/reporter.jpg"});
    await db.doc(`spots/${spotId}`).set({name: {en: "Reported bench"}, media: []});
    await signInWithCustomToken(auth, await adminAuth.createCustomToken(uid));
    const submit = httpsCallable<SubmitSpotReportRequest, SubmitSpotReportResponse>(functions, "submitSpotReport");

    const [first, retry] = await Promise.all([
      submit({spotId, reasons: ["private"], comment: "", comment_locale: "de"}),
      submit({spotId, reasons: ["torn down"], comment: "", comment_locale: "de"}),
    ]);
    const reports = await db.collection(`spots/${spotId}/reports`).get();
    const reportId = first.data.reportId;

    expect(retry.data.reportId).toBe(reportId);
    expect(reports.docs).toHaveLength(1);
    // Every client can read a raw Spot report, so it names nobody: no e-mail
    // address, name or picture, only the uid.
    expect(reports.docs[0].data()["user"]).toEqual({uid});
    expect([first.data.created, retry.data.created].filter(Boolean)).toHaveLength(1);

    const listMine = httpsCallable<Record<string, never>, {reports: Array<{id: string; reasons: string[]; status: string}>}>(
      functions,
      "listMyReports",
    );
    await expect(listMine({})).resolves.toEqual({
      data: {reports: [expect.objectContaining({id: reportId, reasons: expect.any(Array), status: "open", comment_locale: "de"})]},
    });

    await expect(submit({spotId, reasons: ["other"], comment: ""})).rejects.toThrow(/comment is required/i);
    await expect(submit({spotId, reasons: ["duplicate"], comment: ""})).rejects.toThrow(/duplicateOf.id is required/i);

    const withdraw = httpsCallable<{kind: "spot"; spotId: string; reportId: string}, {withdrawn: boolean}>(
      functions,
      "withdrawOwnSpotReport",
    );
    await expect(withdraw({kind: "spot", spotId, reportId})).resolves.toEqual({data: {withdrawn: true}});
    expect((await db.doc(`spots/${spotId}/reports/${reportId}`).get()).data()?.["status"]).toBe("withdrawn");

    const later = await submit({spotId, reasons: ["does not exist"], comment: ""});
    expect(later.data.created).toBe(true);
    expect(later.data.reportId).not.toBe(reportId);
  }, timeoutMs);
  it("strips the reporter's e-mail address, name and picture from reports an older client wrote", async () => {
    const uid = `legacy-reporter-${Date.now()}`;
    const spotId = `legacy-spot-${Date.now()}`;
    const db = adminDb();
    const adminAuth = admin.auth(adminApp);
    await adminAuth.createUser({uid, email: `${uid}@example.test`, displayName: "Legacy Reporter"});
    await db.doc(`users/${uid}`).set({display_name: "Legacy Reporter", profile_picture: "https://example.test/legacy.jpg"});
    await db.doc(`spots/${spotId}`).set({name: {en: "Legacy bench"}, media: []});
    // Older clients wrote the document themselves, with these identity fields.
    const submitted = {
      uid,
      email: `${uid}@example.test`,
      display_name: "Legacy Reporter",
      profile_picture: "https://example.test/legacy.jpg",
    };
    const legacy = (reason: string) => ({
      spot: {id: spotId, name: "Legacy bench"},
      reason,
      user: submitted,
      createdAt: admin.firestore.Timestamp.now(),
    });
    const first = db.collection(`spots/${spotId}/reports`).doc();
    await first.set(legacy("private"));
    const settled = async (
      ref: admin.firestore.DocumentReference,
      status: string,
      waitMs = 45_000,
    ) => {
      const deadline = Date.now() + waitMs;
      for (;;) {
        const data = (await ref.get()).data();
        if (data?.["status"] === status && Object.keys(data["user"] ?? {}).length === 1) return data;
        if (Date.now() >= deadline) return data;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };

    expect((await settled(first, "open"))?.["user"]).toEqual({uid});

    // A second report by the same person is folded into the first; the
    // superseded copy stays readable and must be stripped too.
    const duplicate = db.collection(`spots/${spotId}/reports`).doc();
    await duplicate.set(legacy("torn down"));
    expect((await settled(duplicate, "superseded"))?.["user"]).toEqual({uid});
    expect((await first.get()).data()?.["user"]).toEqual({uid});
  }, timeoutMs);

  it("reports a bad edit with its real author for moderators only", async () => {
    const uid = `edit-reporter-${Date.now()}`;
    const spotId = `spot-edit-${Date.now()}`;
    const db = adminDb();
    const adminAuth = admin.auth(adminApp);
    await adminAuth.createUser({uid, email: `${uid}@example.test`});
    await db.doc(`spots/${spotId}`).set({name: {en: "Edited wall"}, media: []});
    await db.doc(`spots/${spotId}/edits/edit-1`).set({
      type: "UPDATE",
      data: {},
      user: {uid: "private-editor", display_name: "Private Editor"},
    });
    await signInWithCustomToken(auth, await adminAuth.createCustomToken(uid));
    const submit = httpsCallable<SubmitSpotReportRequest, SubmitSpotReportResponse>(functions, "submitSpotReport");

    await expect(submit({spotId, reasons: ["bad edit"], comment: ""})).rejects.toThrow(/from the edit itself/i);
    await expect(submit({spotId, reasons: ["private"], editId: "edit-1"})).rejects.toThrow(/only allowed with the bad edit/i);
    await expect(submit({spotId, reasons: ["bad edit"], editId: "missing"})).rejects.toThrow(/edit no longer exists/i);

    const result = await submit({spotId, reasons: ["bad edit"], comment: "Wrong type", editId: "edit-1"});
    const report = (await db.doc(`spots/${spotId}/reports/${result.data.reportId}`).get()).data();
    expect(report?.["edit"]).toEqual({
      id: "edit-1",
      type: "UPDATE",
      author_uid: "private-editor",
      author_name: "Private Editor",
    });

    // Re-saving from the Spot dialog keeps the edit; dropping the reason removes it.
    await submit({spotId, reasons: ["bad edit", "private"], comment: ""});
    expect((await db.doc(`spots/${spotId}/reports/${result.data.reportId}`).get()).data()?.["edit"]?.["id"]).toBe("edit-1");
    await submit({spotId, reasons: ["private"], comment: ""});
    expect((await db.doc(`spots/${spotId}/reports/${result.data.reportId}`).get()).data()?.["edit"]).toBeUndefined();
  }, timeoutMs);

  it("warns publicly that a venue reported as closed may be closed", async () => {
    const uid = `closed-reporter-${Date.now()}`;
    const spotId = `spot-closed-${Date.now()}`;
    const db = adminDb();
    const adminAuth = admin.auth(adminApp);
    await adminAuth.createUser({uid, email: `${uid}@example.test`});
    await db.doc(`spots/${spotId}`).set({name: {en: "Old gym"}, type: "parkour gym", media: []});
    await signInWithCustomToken(auth, await adminAuth.createCustomToken(uid));
    const submit = httpsCallable<SubmitSpotReportRequest, SubmitSpotReportResponse>(functions, "submitSpotReport");

    await submit({spotId, reasons: ["permanently closed"], comment: "Shut in November"});

    const spot = (await db.doc(`spots/${spotId}`).get()).data();
    expect(spot?.["is_reported"]).toBe(true);
    expect(spot?.["public_notice"]).toMatchObject({
      type: "temporarily_closed",
      message: "This Spot may currently be closed.",
    });
    expect(JSON.stringify(spot)).not.toContain("Shut in November");
  }, timeoutMs);
});
