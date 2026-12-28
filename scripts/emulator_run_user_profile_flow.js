const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const { deleteApp, initializeApp } = require("firebase/app");
const {
  connectAuthEmulator,
  getAuth,
  signInWithCustomToken,
} = require("firebase/auth");
const {
  connectFunctionsEmulator,
  getFunctions,
  httpsCallable,
} = require("firebase/functions");

if (
  !process.env.FIRESTORE_EMULATOR_HOST ||
  !process.env.FIREBASE_AUTH_EMULATOR_HOST
) {
  throw new Error(
    "Refusing to run user profile tests without Auth and Firestore emulators."
  );
}

process.env.GCLOUD_PROJECT =
  process.env.GCLOUD_PROJECT || "demo-pkspot";

const projectId = process.env.GCLOUD_PROJECT;
admin.initializeApp({ projectId });
const db = admin.firestore();
const authAdmin = admin.auth();
const clientApps = [];

const emulatorAddress = (value) => {
  const [host, portValue] = value.split(":");
  const port = Number(portValue);
  if (!host || !Number.isInteger(port)) {
    throw new Error(`Invalid emulator address: ${value}`);
  }
  return { host, port };
};

const authEmulator = emulatorAddress(
  process.env.FIREBASE_AUTH_EMULATOR_HOST
);
const functionsEmulator = emulatorAddress(
  process.env.FIREBASE_FUNCTIONS_EMULATOR_HOST || "127.0.0.1:5001"
);

async function createCallableClient(uid) {
  const app = initializeApp(
    {
      apiKey: "demo-api-key",
      authDomain: `${projectId}.firebaseapp.com`,
      projectId,
    },
    `user-profile-${uid || "anonymous"}-${Date.now()}-${Math.random()}`
  );
  clientApps.push(app);

  if (uid) {
    await authAdmin.createUser({ uid });
    const auth = getAuth(app);
    connectAuthEmulator(
      auth,
      `http://${authEmulator.host}:${authEmulator.port}`,
      { disableWarnings: true }
    );
    await signInWithCustomToken(
      auth,
      await authAdmin.createCustomToken(uid)
    );
  }

  const functions = getFunctions(app, "europe-west1");
  connectFunctionsEmulator(
    functions,
    functionsEmulator.host,
    functionsEmulator.port
  );
  return {
    getProfile: httpsCallable(functions, "getUserProfile"),
    backfill: httpsCallable(functions, "backfillPublicUserProfiles"),
    cutover: httpsCallable(
      functions,
      "activateUserProfilePrivacyCutover"
    ),
  };
}

async function waitForDocument(path, shouldExist = true, timeoutMs = 30_000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const snapshot = await db.doc(path).get();
    if (snapshot.exists === shouldExist) return snapshot;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `Timed out waiting for ${path} to ${
      shouldExist ? "exist" : "be deleted"
    }`
  );
}

async function assertCallableRejected(operation, expectedCode) {
  try {
    await operation();
  } catch (error) {
    assert.equal(error.code, expectedCode);
    return;
  }
  assert.fail(`Callable should have failed with ${expectedCode}`);
}

async function main() {
  const now = admin.firestore.Timestamp.now();
  // Written first: the profile trigger re-evaluates 18+ access from the
  // private declared range when age_policy changes.
  await db.doc("user_age/public-adult").set({
    age_declaration: {
      band: "18_plus",
      source: "pkspot_self_declaration",
      declared_at_raw_ms: Date.now(),
      version: 1,
    },
  });
  await Promise.all([
    db.doc("users/public-adult").set({
      display_name: "Public Adult",
      biography: "Visible biography",
      profile_picture: "profile_pictures/public.jpg",
      home_city: "London",
      verified_email: true,
      blocked_users: ["viewer"],
      account_privacy: "public",
      profile_visibility: "public",
      public_profile_enabled: true,
      public_search: true,
      adult_features: true,
      age_policy: {
        participation_state: "allowed",
        source: "android_play_age_signals",
        platform: "android",
        adult_eligibility: "verified",
        age_band: "18_plus",
        assurance: {
          signal_version: 3,
          evidence_strength: "independently_checked",
          client_integrity: "play_integrity_request_bound",
          app_id: "test-android-app",
          status: "active",
          approval_basis:
            "google_play:platform_age_signal:tier_c:request_bound:v1",
          limitation: "platform_account_or_device_may_be_shared",
        },
      },
      creationDate: now,
    }),
    db.doc("users/private-adult").set({
      display_name: "Private Adult",
      biography: "Follower biography",
      profile_picture: "profile_pictures/private.jpg",
      home_city: "Bristol",
      account_privacy: "private",
      profile_visibility: "followers",
      public_profile_enabled: false,
      public_search: false,
      age_policy: {
        participation_state: "allowed",
        source: "manual",
        platform: "web",
        age_band: "18_plus",
      },
    }),
    db.doc("users/minor").set({
      display_name: "Minor",
      biography: "Must remain hidden",
      profile_picture: "profile_pictures/minor.jpg",
      home_city: "Manchester",
      account_privacy: "public",
      profile_visibility: "public",
      public_profile_enabled: true,
      public_search: true,
      age_policy: {
        participation_state: "allowed",
        source: "manual",
        platform: "web",
        age_band: "under_18",
      },
    }),
    db.doc("users/viewer").set({
      display_name: "Viewer",
      is_admin: false,
    }),
    db.doc("users/admin").set({
      display_name: "Admin",
      is_admin: true,
    }),
    db.doc("users/private-adult/followers/viewer").set({
      display_name: "Viewer",
    }),
    // A known age under 16: no follows, and no profile card for others.
    db.doc("users/teen").set({
      display_name: "Teen",
      account_privacy: "private",
      profile_visibility: "followers",
    }),
    db.doc("user_age/teen").set({
      age_declaration: {
        band: "13_to_15",
        source: "pkspot_self_declaration",
        declared_at_raw_ms: Date.now(),
        version: 1,
      },
    }),
    db.doc("users/store-switch").set({ display_name: "Store switch" }),
    db.doc("users/store-switch/following/private-adult").set({
      display_name: "Private Adult",
    }),
    db.doc("users/private-adult/followers/store-switch").set({
      display_name: "Store switch",
    }),
  ]);

  const [anonymous, viewer, moderator, teen] = await Promise.all([
    createCallableClient(),
    createCallableClient("viewer"),
    createCallableClient("admin"),
    createCallableClient("teen"),
  ]);

  // An under-16 account answers like a profile that does not exist, to
  // everyone but its owner and moderators.
  await assertCallableRejected(
    () => anonymous.getProfile({ user_id: "teen" }),
    "functions/not-found"
  );
  await assertCallableRejected(
    () => viewer.getProfile({ user_id: "teen" }),
    "functions/not-found"
  );
  assert.equal(
    (await teen.getProfile({ user_id: "teen" })).data.profile_access,
    "full"
  );
  assert.equal(
    (await moderator.getProfile({ user_id: "teen" })).data.profile_access,
    "full"
  );

  // Apple or Google newly reporting an age under 16 ends the follows.
  await db.doc("users/store-switch").update({
    age_policy: {
      participation_state: "allowed",
      source: "ios_declared_age_range",
      platform: "ios",
      age_band: "13_to_15",
    },
  });
  await waitForDocument("users/store-switch/following/private-adult", false);
  await waitForDocument("users/private-adult/followers/store-switch", false);
  assert.equal(
    (await db.doc("users/private-adult/followers/viewer").get()).exists,
    true
  );

  const publicResult = await anonymous.getProfile({
    user_id: "public-adult",
  });
  assert.equal(publicResult.data.profile_access, "full");
  assert.equal(publicResult.data.home_city, "London");
  assert.equal(publicResult.data.verified_email, undefined);
  assert.equal(publicResult.data.blocked_users, undefined);

  const privateAnonymousResult = await anonymous.getProfile({
    user_id: "private-adult",
  });
  assert.deepEqual(privateAnonymousResult.data, {
    uid: "private-adult",
    display_name: "Private Adult",
    account_privacy: "private",
    profile_visibility: "followers",
    public_profile_enabled: false,
    public_search: false,
    profile_access: "limited",
  });

  const privateFollowerResult = await viewer.getProfile({
    user_id: "private-adult",
  });
  assert.equal(privateFollowerResult.data.profile_access, "full");
  assert.equal(privateFollowerResult.data.home_city, "Bristol");

  const minorResult = await anonymous.getProfile({ user_id: "minor" });
  assert.equal(minorResult.data.profile_access, "limited");
  assert.equal(minorResult.data.profile_picture, undefined);
  assert.equal(minorResult.data.home_city, undefined);

  const moderatorResult = await moderator.getProfile({ user_id: "minor" });
  assert.equal(moderatorResult.data.profile_access, "full");

  const publicProjection = await waitForDocument(
    "public_user_profiles/public-adult"
  );
  assert.equal(publicProjection.data().public_search, true);
  assert.equal(publicProjection.data().verified_email, undefined);
  await waitForDocument("public_user_profiles/minor", false);

  // A delayed older event may have recreated a stale projection. Any later
  // source event must reconcile from current state, even when both event
  // snapshots still describe a private user.
  await db.doc("public_user_profiles/private-adult").set({
    display_name: "Stale public projection",
    profile_access: "full",
  });
  // Do not wait to see it: a sync still running from the setup above may
  // already have removed it, which is just as correct.
  await db.doc("users/private-adult").update({spot_edits_count: 1});
  await waitForDocument("public_user_profiles/private-adult", false);

  await db.doc("users/public-adult").update({
    public_profile_enabled: false,
    public_search: false,
  });
  await waitForDocument("public_user_profiles/public-adult", false);

  await assertCallableRejected(
    () => viewer.backfill({ dry_run: false }),
    "functions/permission-denied"
  );
  const dryRun = await moderator.backfill({ dry_run: true });
  assert.equal(dryRun.data.dry_run, true);
  assert.equal(
    (await db.doc("maintenance/user-profile-projection").get()).exists,
    false
  );

  const backfill = await moderator.backfill({ dry_run: false });
  assert.equal(backfill.data.dry_run, false);
  assert.equal(
    (await db.doc("maintenance/user-profile-projection").get()).data()
      .completed,
    true
  );

  await assertCallableRejected(
    () =>
      moderator.cutover({
        confirmation: "wrong",
        minimum_supported_client_version: "1.1.4",
      }),
    "functions/failed-precondition"
  );
  const cutover = await moderator.cutover({
    confirmation: "restrict-legacy-user-profile-reads",
    minimum_supported_client_version: "1.1.4",
  });
  assert.equal(cutover.data.ok, true);

  // Leaderboards list only people who opted in and have 18+ eligibility.
  const boardEntry = async (uid, present) => {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const board = await db.doc("leaderboards/spots_edited").get();
      const entry = (board.data()?.entries ?? []).find((item) => item.uid === uid);
      if (Boolean(entry) === present) return entry;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.fail(`leaderboard entry for ${uid} should ${present ? "" : "not "}exist`);
  };
  await db.doc("users/board-adult").set({
    display_name: "Board Adult",
    adult_features: true,
    spot_edits_count: 7,
    spot_creates_count: 2,
  });
  await db.doc("users/board-minor").set({
    display_name: "Board Minor",
    leaderboard_opt_in: true,
    spot_edits_count: 9,
  });
  await db.doc("users/board-adult").update({ leaderboard_opt_in: true });
  const joined = await boardEntry("board-adult", true);
  assert.equal(joined.count, 7);
  assert.equal(joined.spot_creates_count, 2);
  await db.doc("users/board-adult").update({ spot_edits_count: 8 });
  const deadline = Date.now() + 30_000;
  while ((await boardEntry("board-adult", true)).count !== 8) {
    if (Date.now() > deadline) assert.fail("leaderboard count did not follow the user");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await boardEntry("board-minor", false);
  await db.doc("users/board-adult").update({ leaderboard_opt_in: false });
  await boardEntry("board-adult", false);

  console.log("User profile privacy emulator tests passed.");
}

main()
  .then(async () => {
    await Promise.all(clientApps.map((app) => deleteApp(app)));
    await admin.app().delete();
  })
  .catch(async (error) => {
    console.error(error);
    await Promise.all(clientApps.map((app) => deleteApp(app)));
    await admin.app().delete();
    process.exit(1);
  });
