const assert = require("node:assert/strict");
const admin = require("firebase-admin");
const {
  initializeApp,
  deleteApp,
} = require("firebase/app");
const {
  collection,
  collectionGroup,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  addDoc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} = require("firebase/firestore");
const {
  connectAuthEmulator,
  getAuth,
  signInAnonymously,
  signInWithCustomToken,
  signOut,
} = require("firebase/auth");

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error(
    "Refusing to run Firestore rules security tests without FIRESTORE_EMULATOR_HOST."
  );
}

process.env.GCLOUD_PROJECT = process.env.GCLOUD_PROJECT || "demo-pkspot";

admin.initializeApp({
  projectId: process.env.GCLOUD_PROJECT,
});

const adminDb = admin.firestore();
const adminAuth = admin.auth();

const FIRESTORE_HOST = process.env.FIRESTORE_EMULATOR_HOST;
const AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
const [firestoreHost, firestorePortValue] = FIRESTORE_HOST.split(":");
const [authHost, authPortValue] = AUTH_HOST.split(":");
const firestorePort = Number(firestorePortValue);
const authPort = Number(authPortValue);
const PROJECT_ID = process.env.GCLOUD_PROJECT;

if (!firestoreHost || !Number.isInteger(firestorePort)) {
  throw new Error(`Invalid FIRESTORE_EMULATOR_HOST: ${FIRESTORE_HOST}`);
}

if (!authHost || !Number.isInteger(authPort)) {
  throw new Error(`Invalid FIREBASE_AUTH_EMULATOR_HOST: ${AUTH_HOST}`);
}

const apps = [];

async function resetEmulatorFirestore() {
  const collections = await adminDb.listCollections();
  await Promise.all(collections.map((collectionRef) => adminDb.recursiveDelete(collectionRef)));
}

async function createClient(uid, email) {
  const app = initializeApp(
    {
      apiKey: "demo-api-key",
      authDomain: `${PROJECT_ID}.firebaseapp.com`,
      projectId: PROJECT_ID,
    },
    `rules-test-${uid ?? "anon"}-${Date.now()}-${Math.random()}`
  );
  apps.push(app);

  const db = getFirestore(app);
  connectFirestoreEmulator(db, firestoreHost, firestorePort);

  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${authHost}:${authPort}`, {
    disableWarnings: true,
  });

  if (uid) {
    if (email) {
      await adminAuth.createUser({ uid, email });
    }
    const token = await adminAuth.createCustomToken(uid);
    await signInWithCustomToken(auth, token);
  } else {
    await signOut(auth);
  }

  return { app, auth, db, uid };
}

/**
 * A Firebase anonymous account. Reports must treat it like a guest, because
 * anyone holding the public API key could create one if the provider were on.
 */
async function createAnonymousAccountClient() {
  const client = await createClient();
  const credential = await signInAnonymously(client.auth);
  return { ...client, uid: credential.user.uid };
}

async function assertAllowed(label, operation) {
  try {
    return await operation();
  } catch (error) {
    throw new Error(`${label} should have been allowed, but failed: ${error.message}`);
  }
}

async function assertDenied(label, operation) {
  try {
    await operation();
  } catch (error) {
    if (error?.code === "permission-denied") {
      return;
    }
    throw new Error(`${label} failed with ${error?.code || "unknown"} instead of permission-denied: ${error.message}`);
  }

  throw new Error(`${label} should have been denied, but succeeded`);
}

async function seedSecurityFixture() {
  const batch = adminDb.batch();
  batch.set(adminDb.doc("spots/public-spot"), {
    name: { en: "Public Spot" },
    source: "pkspot",
  });
  batch.set(adminDb.doc("spots/public-spot/edits/public-edit"), {
    type: "UPDATE",
    user: { uid: "owner" },
    timestamp_raw_ms: 1,
    approved: false,
    visibility: "public",
    processing_status: "VOTING_OPEN",
  });
  batch.set(adminDb.doc("spots/public-spot/edits/closed-vote"), {
    type: "UPDATE",
    user: { uid: "owner" },
    timestamp_raw_ms: 1,
    approved: true,
    visibility: "public",
    processing_status: "APPROVED_VOTING",
  });
  batch.set(adminDb.doc("spots/public-spot/reviews/owner"), {
    rating: 4,
    user: { uid: "owner" },
  });
  batch.set(adminDb.doc("spots/public-spot/challenges/future-owner"), {
    release_date: admin.firestore.Timestamp.fromMillis(Date.now() + 86_400_000),
    user: { uid: "owner" },
  });
  batch.set(adminDb.doc("spot_clusters/z16_1_1"), { spots: [] });
  batch.set(adminDb.doc("spot_slugs/public-spot"), { spot_id: "public-spot" });
  batch.set(adminDb.doc("events/event-1"), {
    name: "Public Event",
    published: true,
    end: admin.firestore.Timestamp.fromMillis(Date.now() + 86_400_000),
    organizer: {
      type: "organization",
      organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
    },
  });
  batch.set(adminDb.doc("events/event-1/live_updates/update-1"), {
    event_id: "event-1",
    type: "schedule_change",
    title: "Schedule updated",
    status: "published",
    created_at: admin.firestore.Timestamp.now(),
    created_by: "admin",
    published_at: admin.firestore.Timestamp.now(),
  });
  batch.set(adminDb.doc("events/unpublished-event"), {
    name: "Draft Event",
    published: false,
  });
  batch.set(adminDb.doc("events/cancelled-event"), {
    name: "Cancelled Event",
    published: true,
    lifecycle_status: "cancelled",
  });
  batch.set(adminDb.doc("events/unlisted-event"), {
    name: "Unlisted Event",
    publication_state: "published",
    published: true,
    visibility: "unlisted",
  });
  batch.set(adminDb.doc("events/private-event"), {
    name: "Private Event",
    publication_state: "published",
    published: true,
    visibility: "private",
    discoverability: { audience: "none" },
    owner: { type: "user", user_id: "owner" },
    viewer_policy: { audience: "invited" },
  });
  batch.set(adminDb.doc("events/private-event/access/other"), {
    user_id: "other",
    role: "viewer",
    granted_by: "owner",
    time_created: admin.firestore.Timestamp.now(),
    time_updated: admin.firestore.Timestamp.now(),
  });
  batch.set(adminDb.doc("events/member-event"), {
    name: "Organization Member Event",
    publication_state: "published",
    published: true,
    visibility: "private",
    discoverability: {
      audience: "organization_members",
      organization_id: "pk-spot",
    },
    owner: { type: "organization", organization_id: "pk-spot" },
    viewer_policy: {
      audience: "organization_members",
      organization_id: "pk-spot",
    },
  });
  batch.set(adminDb.doc("event_discovery/event-1"), {
    name: "Public Event",
    publication_state: "published",
    published: true,
    visibility: "public",
  });
  batch.set(adminDb.doc("events/unpublished-event/live_updates/update-1"), {
    event_id: "unpublished-event",
    type: "general_update",
    title: "Hidden update",
    status: "published",
    created_at: admin.firestore.Timestamp.now(),
    created_by: "admin",
    published_at: admin.firestore.Timestamp.now(),
  });
  batch.set(adminDb.doc("event_slugs/public-event"), { event_id: "event-1" });
  batch.set(adminDb.doc("event_slugs/unlisted-event"), {
    event_id: "unlisted-event",
  });
  batch.set(adminDb.doc("event_slugs/private-event"), {
    event_id: "private-event",
  });
  batch.set(adminDb.doc("event_slugs/draft-event"), {
    event_id: "unpublished-event",
  });
  batch.set(adminDb.doc("series/series-1"), { name: "Public Series" });
  batch.set(adminDb.doc("community_pages/ch-zurich"), { title: "Zurich" });
  batch.set(adminDb.doc("community_pages/locality:ch:zh:zurich"), {
    published: true,
  });
  batch.set(adminDb.doc("community_pages/ch-zurich/private_info/link_cards"), {
    infoCards: [
      {
        id: "zurich-chat",
        title: { en: "Zurich chat" },
        category: "chat",
      },
    ],
  });
  batch.set(adminDb.doc("community_slugs/zurich"), { key: "ch-zurich" });
  batch.set(adminDb.doc("leaderboards/spots_edited"), { entries: [] });
  batch.set(adminDb.doc("organizations/pk-spot"), {
    name: "PK Spot",
    slug: "pk-spot",
    active: true,
  });
  batch.set(adminDb.doc("organizations/pk-spot/members/owner"), {
    role: "reviewer",
    user: { uid: "owner", display_name: "Owner" },
  });
  batch.set(adminDb.doc("organizations/pk-spot/members/org-manager"), {
    role: "owner",
    user: { uid: "org-manager", display_name: "Organization Manager" },
  });
  batch.set(adminDb.doc("organizations/pk-spot/members/org-member"), {
    role: "member",
    user: { uid: "org-member", display_name: "Organization Member" },
  });
  batch.set(adminDb.doc("organizations/wpf"), {
    name: "World's Parkour Family",
    slug: "wpf",
    active: true,
  });
  batch.set(adminDb.doc("spots/verified-spot"), {
    name: { en: "Verified Spot" },
    source: "pkspot",
    stewardship: {
      organization_ids: ["pk-spot", "wpf"],
      organizations: {
        "pk-spot": {
          status: "active",
          organization_id: "pk-spot",
          organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
          stewarded_by_user_id: "admin",
        },
        wpf: {
          status: "active",
          organization_id: "wpf",
          organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
          stewarded_by_user_id: "admin",
        },
      },
    },
  });
  batch.set(adminDb.doc("organizations/pk-spot/verified_spots/verified-spot"), {
    spot_id: "verified-spot",
    spot_name: { en: "Verified Spot" },
    status: "active",
    organization_id: "pk-spot",
    organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
    stewarded_by_user_id: "admin",
  });
  batch.set(adminDb.doc("organizations/wpf/verified_spots/verified-spot"), {
    spot_id: "verified-spot",
    spot_name: { en: "Verified Spot" },
    status: "active",
    organization_id: "wpf",
    organization: { id: "wpf", name: "World's Parkour Family", slug: "wpf" },
    stewarded_by_user_id: "admin",
  });
  batch.set(adminDb.doc("spots/managed-spot"), {
    name: { en: "Managed Gym" },
    source: "pkspot",
    management: {
      status: "managed",
      organization_id: "pk-spot",
      organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
      managed_by_user_id: "admin",
      lock_edits: true,
    },
  });
  batch.set(adminDb.doc("organizations/pk-spot/managed_spots/managed-spot"), {
    spot_id: "managed-spot",
    spot_name: { en: "Managed Gym" },
    status: "managed",
    organization_id: "pk-spot",
    organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
    managed_by_user_id: "admin",
    lock_edits: true,
  });
  batch.set(adminDb.doc("organizations/pk-spot/used_spots/public-spot"), {
    spot_id: "public-spot",
    spot_name: { en: "Public Spot" },
    status: "active",
    organization_id: "pk-spot",
    organization: { id: "pk-spot", name: "PK Spot", slug: "pk-spot" },
    added_by_user_id: "admin",
  });
  batch.set(adminDb.doc("spots/verified-spot/edits/private-pending"), {
    type: "UPDATE",
    user: { uid: "other" },
    timestamp_raw_ms: 2,
    visibility: "private",
    review_status: "pending",
    review_organization_id: "pk-spot",
    review_organization_ids: ["pk-spot", "wpf"],
  });
  batch.set(adminDb.doc("spots/verified-spot/edits/public-approved"), {
    type: "UPDATE",
    user: { uid: "owner" },
    timestamp_raw_ms: 1,
    approved: true,
    visibility: "public",
  });
  // Edits from before `visibility` existed.
  batch.set(adminDb.doc("spots/verified-spot/edits/unmarked"), {
    type: "UPDATE",
    user: { uid: "other" },
    timestamp_raw_ms: 1,
    approved: false,
  });
  batch.set(adminDb.doc("organizations/wpf/members/wpf-reviewer"), {
    role: "reviewer",
    user: { uid: "wpf-reviewer", display_name: "Second Reviewer" },
  });
  batch.set(adminDb.doc("users/owner"), {
    display_name: "Owner",
    home_spots: ["legacy-home"],
    is_admin: false,
    spot_edits_count: 4,
    socials: {
      other: [
        {
          name: "Manual link",
          url: "https://example.com/manual",
        },
      ],
    },
  });
  batch.set(adminDb.doc("users/other"), {
    display_name: "Other",
    is_admin: false,
    blocked_users: ["blocked-by-other"],
  });
  batch.set(adminDb.doc("users/blocked-by-other"), {
    display_name: "Blocked By Other",
    is_admin: false,
  });
  batch.set(adminDb.doc("users/blocker"), {
    display_name: "Blocker",
    is_admin: false,
    blocked_users: ["other"],
  });
  batch.set(adminDb.doc("users/private-blocker"), {
    display_name: "Private Blocker",
    is_admin: false,
    account_privacy: "private",
    blocked_users: ["other"],
  });
  batch.set(adminDb.doc("users/attacker"), {
    display_name: "Attacker",
    is_admin: false,
  });
  batch.set(adminDb.doc("users/admin"), {
    display_name: "Admin",
    is_admin: true,
  });
  batch.set(adminDb.doc("users/adult"), {
    display_name: "Adult",
    is_admin: false,
    account_privacy: "public",
    profile_visibility: "public",
    // Server-written once the declared range and the evidence allow it.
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
  });
  // Functions write the flag together with this decision.
  batch.set(adminDb.doc("user_age/adult"), {
    age_eligibility: {
      adult_features: "allowed",
      basis: "verified",
      reason: "verified_adult",
      self_declaration_established: false,
    },
  });
  batch.set(adminDb.doc("users/restricted"), {
    display_name: "Restricted",
    is_admin: false,
    age_policy: {
      participation_state: "read_only_age_restricted",
      source: "android_play_age_signals",
      platform: "android",
      signal_updated_at: admin.firestore.Timestamp.now(),
    },
  });
  batch.set(adminDb.doc("users/org-manager"), {
    display_name: "Organization Manager",
    is_admin: false,
  });
  batch.set(adminDb.doc("users/org-member"), {
    display_name: "Organization Member",
    is_admin: false,
  });
  batch.set(adminDb.doc("public_user_profiles/adult"), {
    display_name: "Adult",
    public_profile_enabled: true,
    public_search: true,
    profile_access: "full",
    profile_projection_version: 1,
  });
  batch.set(
    adminDb.doc(
      "users/adult/age_assurance_records/test-verification"
    ),
    {
      verification_id: "test-verification",
      outcome: "verified",
    }
  );
  batch.set(adminDb.doc("age_assurance_challenges/test-challenge"), {
    uid: "adult",
    nonce_hash: "private",
  });
  batch.set(adminDb.doc("age_store_links/ios_hash_adult"), {
    uid: "adult",
    platform: "ios",
    id_hash: "hash",
  });
  batch.set(adminDb.doc("age_consent_revocation_events/ios_test"), {
    platform: "ios",
    matched_users: 1,
  });
  batch.set(adminDb.doc("users/restricted/private_data/profile"), {
    bookmarks: ["public-spot"],
  });
  batch.set(adminDb.doc("users/owner/private_data/profile"), {
    bookmarks: ["public-spot"],
  });
  batch.set(adminDb.doc("users/owner/check_ins/check-in-1"), {
    spot_id: "public-spot",
  });
  batch.set(adminDb.doc("users/owner/session_records/server-check-in"), {
    owner_id: "owner",
    source: "check_in",
  });
  batch.set(adminDb.doc("spot_activity_public/public-spot"), {
    status: "recently_trained",
    bucket: "2–4",
    window_days: 30,
  });
  batch.set(
    adminDb.doc(
      "spots/public-spot/check_in_aggregate_contributions/private-check-in",
    ),
    { owner_id: "owner", eligibility: "accepted" }
  );
  const notificationNow = Date.now();
  batch.set(adminDb.doc("users/owner/notifications/notification-1"), {
    type: "follow_request",
    source_path: "users/owner/follow_requests/other",
    dedupe_key: "notification-1",
    path: "/profile",
    payload: { requester_name: "Other" },
    active: true,
    created_at: admin.firestore.Timestamp.fromMillis(notificationNow),
    created_at_raw_ms: notificationNow,
    available_at: admin.firestore.Timestamp.fromMillis(notificationNow),
    available_at_raw_ms: notificationNow,
    expires_at: admin.firestore.Timestamp.fromMillis(notificationNow + 86_400_000),
    expires_at_raw_ms: notificationNow + 86_400_000,
    updated_at_raw_ms: notificationNow,
  });
  batch.set(adminDb.doc("users/owner/following/other"), {
    created_at_raw_ms: 1,
  });
  batch.set(adminDb.doc("users/owner/followers/other"), {
    created_at_raw_ms: 1,
  });
  batch.set(adminDb.doc("users/other/following/owner"), {
    created_at_raw_ms: 1,
  });
  batch.set(adminDb.doc("users/other/followers/owner"), {
    created_at_raw_ms: 1,
  });
  batch.set(adminDb.doc("posts/post-1"), {
    user: { uid: "owner" },
    text: "hello",
  });
  batch.set(adminDb.doc("posts/post-1/likes/owner"), {
    user: { uid: "owner" },
  });
  batch.set(adminDb.doc("imports/import-owner"), {
    user: { uid: "owner" },
    status: "READY",
  });
  batch.set(adminDb.doc("imports/import-owner/chunks/chunk-1"), {
    rows: [{ name: "Spot" }],
  });
  await batch.commit();
}

async function testPublicReadSurface(
  anon,
  owner,
  other,
  attacker,
  orgMember,
  adminUser
) {
  await assertAllowed("anonymous spot read", () => getDoc(doc(anon.db, "spots/public-spot")));
  await assertAllowed("anonymous reads coarse Spot activity by id", () =>
    getDoc(doc(anon.db, "spot_activity_public/public-spot"))
  );
  await assertDenied("anonymous cannot list coarse Spot activity", () =>
    getDocs(collection(anon.db, "spot_activity_public"))
  );
  await assertDenied("anonymous cannot read activity contributions", () =>
    getDoc(
      doc(
        anon.db,
        "spots/public-spot/check_in_aggregate_contributions/private-check-in"
      )
    )
  );
  await assertAllowed("anonymous edit read", () =>
    getDoc(doc(anon.db, "spots/public-spot/edits/public-edit"))
  );
  await assertDenied("anonymous collection group edits read", () =>
    getDocs(collectionGroup(anon.db, "edits"))
  );
  await assertAllowed("admin collection group edits read", async () => {
    const snapshot = await getDocs(collectionGroup(adminUser.db, "edits"));
    assert.ok(snapshot.docs.some((item) => item.id === "public-edit"));
  });
  await assertAllowed("anonymous spot cluster read", () =>
    getDoc(doc(anon.db, "spot_clusters/z16_1_1"))
  );
  await assertAllowed("anonymous event read", () => getDoc(doc(anon.db, "events/event-1")));
  await assertAllowed("anonymous known unlisted event read", () =>
    getDoc(doc(anon.db, "events/unlisted-event"))
  );
  await assertDenied("anonymous private event read", () =>
    getDoc(doc(anon.db, "events/private-event"))
  );
  await assertAllowed("event owner reads their private event", () =>
    getDoc(doc(owner.db, "events/private-event"))
  );
  await assertAllowed("explicit viewer reads private event", () =>
    getDoc(doc(other.db, "events/private-event"))
  );
  await assertDenied("ungranted user cannot directly read private event", () =>
    getDoc(doc(attacker.db, "events/private-event"))
  );
  await assertAllowed("organization member reads member event", () =>
    getDoc(doc(orgMember.db, "events/member-event"))
  );
  await assertDenied("non-member cannot directly read member event", () =>
    getDoc(doc(attacker.db, "events/member-event"))
  );
  await assertDenied("anonymous draft event read", () =>
    getDoc(doc(anon.db, "events/unpublished-event"))
  );
  await assertDenied("ordinary clients cannot enumerate canonical events", () =>
    getDocs(collection(owner.db, "events"))
  );
  await assertDenied("anonymous clients cannot enumerate canonical events", () =>
    getDocs(collection(anon.db, "events"))
  );
  await assertAllowed("admins can list canonical events", () =>
    getDocs(collection(adminUser.db, "events"))
  );
  await assertAllowed("anonymous known public slug read", () =>
    getDoc(doc(anon.db, "event_slugs/public-event"))
  );
  await assertAllowed("anonymous known unlisted slug read", () =>
    getDoc(doc(anon.db, "event_slugs/unlisted-event"))
  );
  await assertDenied("anonymous private slug read", () =>
    getDoc(doc(anon.db, "event_slugs/private-event"))
  );
  await assertAllowed("event owner reads private slug", () =>
    getDoc(doc(owner.db, "event_slugs/private-event"))
  );
  await assertAllowed("explicit viewer reads private slug", () =>
    getDoc(doc(other.db, "event_slugs/private-event"))
  );
  await assertDenied("anonymous draft slug read", () =>
    getDoc(doc(anon.db, "event_slugs/draft-event"))
  );
  await assertDenied("regular users cannot enumerate event slugs", () =>
    getDocs(collection(owner.db, "event_slugs"))
  );
  await assertAllowed("anonymous event discovery list", async () => {
    const snapshot = await getDocs(collection(anon.db, "event_discovery"));
    assert.deepEqual(snapshot.docs.map((item) => item.id), ["event-1"]);
  });
  await assertAllowed("anonymous series read", () => getDoc(doc(anon.db, "series/series-1")));
  await assertAllowed("anonymous community page read", () =>
    getDoc(doc(anon.db, "community_pages/ch-zurich"))
  );
  await assertAllowed("anonymous community Spot list read", () =>
    getDoc(doc(anon.db, "community_pages/ch-zurich/spot_directory/1"))
  );
  await assertDenied("anonymous community Spot list query", () =>
    getDocs(collection(anon.db, "community_pages/ch-zurich/spot_directory"))
  );
  await assertDenied("admin write to a community Spot list", () =>
    setDoc(doc(adminUser.db, "community_pages/ch-zurich/spot_directory/1"), { spots: [] })
  );
  await assertDenied("anonymous community private info read", () =>
    getDoc(doc(anon.db, "community_pages/ch-zurich/private_info/link_cards"))
  );
  await assertAllowed("authenticated community private info read", () =>
    getDoc(doc(owner.db, "community_pages/ch-zurich/private_info/link_cards"))
  );
  await assertAllowed("admin community private info read", () =>
    getDoc(doc(adminUser.db, "community_pages/ch-zurich/private_info/link_cards"))
  );
  await assertAllowed("anonymous leaderboard read", () =>
    getDoc(doc(anon.db, "leaderboards/spots_edited"))
  );
  await assertAllowed("anonymous organization collection read", async () => {
    const snapshot = await getDocs(collection(anon.db, "organizations"));
    assert.ok(snapshot.docs.some((item) => item.id === "pk-spot"));
  });
  await assertAllowed("anonymous organization document read", () =>
    getDoc(doc(anon.db, "organizations/pk-spot"))
  );
  await assertAllowed("anonymous organization verified spots read", () =>
    getDoc(doc(anon.db, "organizations/pk-spot/verified_spots/verified-spot"))
  );
}

async function testSpotWriteGuards(anon, owner, other, adminUser) {
  await assertDenied("anonymous spot placeholder create", () =>
    setDoc(doc(anon.db, "spots/anon-created"), {})
  );
  await assertAllowed("authenticated empty spot placeholder create", () =>
    setDoc(doc(owner.db, "spots/owner-placeholder"), {})
  );
  await assertAllowed("authenticated generated spot placeholder create", () =>
    addDoc(collection(owner.db, "spots"), {})
  );
  await assertDenied("authenticated direct spot create with data", () =>
    setDoc(doc(owner.db, "spots/direct-data"), {
      name: { en: "Bypass" },
      rating: 5,
    })
  );
  await assertDenied("authenticated direct spot update", () =>
    updateDoc(doc(owner.db, "spots/public-spot"), { rating: 5 })
  );
  await assertDenied("non-admin spot delete", () =>
    deleteDoc(doc(owner.db, "spots/public-spot"))
  );
  await assertAllowed("admin spot delete", async () => {
    await setDoc(doc(adminUser.db, "spots/admin-delete-target"), {});
    await deleteDoc(doc(adminUser.db, "spots/admin-delete-target"));
  });

  await assertAllowed("owner review create", () =>
    setDoc(doc(owner.db, "spots/owner-placeholder/reviews/owner"), {
      rating: 5,
      user: { uid: "owner" },
    })
  );
  await assertDenied("review impersonation create", () =>
    setDoc(doc(other.db, "spots/public-spot/reviews/owner"), {
      rating: 5,
      user: { uid: "owner" },
    })
  );
  await assertDenied("invalid review rating create", () =>
    setDoc(doc(owner.db, "spots/public-spot/reviews/bad-rating"), {
      rating: 99,
      user: { uid: "owner" },
    })
  );
  await assertDenied("review text create", () =>
    setDoc(doc(owner.db, "spots/public-spot/reviews/review-with-text"), {
      rating: 5,
      user: { uid: "owner" },
      comment: { text: "Public prose", locale: "en" },
    })
  );

  // Reviews name their author, so only the author and admins read them.
  await assertAllowed("author reads own review", () =>
    getDoc(doc(owner.db, "spots/public-spot/reviews/owner"))
  );
  await assertAllowed("a person without a review reads their own empty slot", () =>
    getDoc(doc(other.db, "spots/public-spot/reviews/other"))
  );
  await assertAllowed("admin lists a Spot's reviews", () =>
    getDocs(collection(adminUser.db, "spots/public-spot/reviews"))
  );
  await assertDenied("another member cannot read a review", () =>
    getDoc(doc(other.db, "spots/public-spot/reviews/owner"))
  );
  await assertDenied("signed-out visitor cannot read a review", () =>
    getDoc(doc(anon.db, "spots/public-spot/reviews/owner"))
  );
  await assertDenied("a member cannot list a Spot's reviews", () =>
    getDocs(collection(other.db, "spots/public-spot/reviews"))
  );

  await assertAllowed("owner spot edit create", () =>
    setDoc(doc(owner.db, "spots/public-spot/edits/owner-edit"), {
      type: "UPDATE",
      user: { uid: "owner" },
      data: { name: { en: "Allowed via function path" } },
    })
  );
  await assertDenied("stewarded spot public edit create", () =>
    setDoc(doc(owner.db, "spots/verified-spot/edits/public-forbidden"), {
      type: "UPDATE",
      user: { uid: "owner" },
      visibility: "public",
      data: { name: { en: "Should be private" } },
    })
  );
  await assertDenied("nobody marks their own edit as applied", () =>
    setDoc(doc(owner.db, "spots/verified-spot/edits/forged-applied"), {
      type: "UPDATE",
      user: { uid: "owner" },
      visibility: "private",
      applied_at: Timestamp.now(),
      data: { name: { en: "Blocks others" } },
    })
  );
  await assertAllowed("stewarded spot private edit create", () =>
    setDoc(doc(owner.db, "spots/verified-spot/edits/private-allowed"), {
      type: "UPDATE",
      user: { uid: "owner" },
      visibility: "private",
      data: { name: { en: "Review me" } },
    })
  );
  await assertDenied("managed spot public edit create", () =>
    setDoc(doc(owner.db, "spots/managed-spot/edits/public-forbidden"), {
      type: "UPDATE",
      user: { uid: "owner" },
      visibility: "public",
      data: { name: { en: "Should be private" } },
    })
  );
  await assertAllowed("managed spot private edit create", () =>
    setDoc(doc(owner.db, "spots/managed-spot/edits/private-allowed"), {
      type: "UPDATE",
      user: { uid: "owner" },
      visibility: "private",
      data: { name: { en: "Review me" } },
    })
  );
  await assertDenied("spot edit impersonation create", () =>
    setDoc(doc(other.db, "spots/public-spot/edits/impersonated-edit"), {
      type: "UPDATE",
      user: { uid: "owner" },
      data: { name: { en: "Nope" } },
    })
  );
  await assertDenied("client spot edit update", () =>
    updateDoc(doc(owner.db, "spots/public-spot/edits/owner-edit"), {
      approved: true,
    })
  );
  await assertDenied("non-admin spot edit delete", () =>
    deleteDoc(doc(owner.db, "spots/public-spot/edits/owner-edit"))
  );

  await assertAllowed("owner production spot create flow", async () => {
    await setDoc(doc(owner.db, "spots/owner-production-create"), {});
    await addDoc(collection(owner.db, "spots/owner-production-create/edits"), {
      type: "CREATE",
      timestamp_raw_ms: Date.now(),
      user: { uid: "owner", display_name: "Owner" },
      data: {
        name: { en: "Production Create Shape" },
        location_raw: { lat: 47.3769, lng: 8.5417 },
        media: [],
        type: "outdoor",
        access: "public",
        amenities: { covered: false, lit: true },
      },
    });
  });
  await assertDenied("production spot create edit impersonation", async () => {
    await setDoc(doc(other.db, "spots/other-production-create"), {});
    await addDoc(collection(other.db, "spots/other-production-create/edits"), {
      type: "CREATE",
      timestamp_raw_ms: Date.now(),
      user: { uid: "owner", display_name: "Owner" },
      data: {
        name: { en: "Forged Create Shape" },
        location_raw: { lat: 47.3769, lng: 8.5417 },
      },
    });
  });

  await assertAllowed("owner vote create", () =>
    setDoc(doc(owner.db, "spots/public-spot/edits/public-edit/votes/owner"), {
      value: 1,
      vote: "yes",
      user: { uid: "owner" },
    })
  );
  await assertDenied("vote document id impersonation", () =>
    setDoc(doc(other.db, "spots/public-spot/edits/public-edit/votes/owner"), {
      value: 1,
      vote: "yes",
      user: { uid: "other" },
    })
  );
  await assertDenied("vote payload impersonation", () =>
    setDoc(doc(other.db, "spots/public-spot/edits/public-edit/votes/other"), {
      value: 1,
      vote: "yes",
      user: { uid: "owner" },
    })
  );
  await assertDenied("vote value and label must agree", () =>
    setDoc(doc(owner.db, "spots/public-spot/edits/public-edit/votes/owner"), {
      value: 1,
      vote: "no",
      user: { uid: "owner" },
    })
  );
  // Votes name the voter, so only the voter and admins read them.
  await assertAllowed("voter reads own vote", () =>
    getDoc(doc(owner.db, "spots/public-spot/edits/public-edit/votes/owner"))
  );
  await assertAllowed("admin lists an edit's votes", () =>
    getDocs(collection(adminUser.db, "spots/public-spot/edits/public-edit/votes"))
  );
  await assertDenied("another member cannot read a vote", () =>
    getDoc(doc(other.db, "spots/public-spot/edits/public-edit/votes/owner"))
  );
  await assertDenied("signed-out visitor cannot read a vote", () =>
    getDoc(doc(anon.db, "spots/public-spot/edits/public-edit/votes/owner"))
  );
  await assertDenied("a member cannot list an edit's votes", () =>
    getDocs(collection(other.db, "spots/public-spot/edits/public-edit/votes"))
  );

  await assertDenied("cannot vote on private organization review", () =>
    setDoc(doc(owner.db, "spots/verified-spot/edits/private-pending/votes/owner"), {
      value: 1,
      vote: "yes",
      user: { uid: "owner" },
    })
  );
  await assertDenied("cannot vote after an edit is approved", () =>
    setDoc(doc(owner.db, "spots/public-spot/edits/closed-vote/votes/owner"), {
      value: 1,
      vote: "yes",
      user: { uid: "owner" },
    })
  );
}

async function testOrganizationGuards(anon, owner, other, adminUser) {
  await assertDenied("anonymous organization membership read", () =>
    getDoc(doc(anon.db, "organizations/pk-spot/members/owner"))
  );
  await assertAllowed("reviewer reads own organization membership", () =>
    getDoc(doc(owner.db, "organizations/pk-spot/members/owner"))
  );
  await assertDenied("unrelated user reads organization membership", () =>
    getDoc(doc(other.db, "organizations/pk-spot/members/owner"))
  );
  await assertAllowed("organization member lists its organization roster", async () => {
    const snapshot = await getDocs(
      collection(owner.db, "organizations/pk-spot/members")
    );
    assert.ok(snapshot.docs.some((item) => item.id === "owner"));
  });
  await assertAllowed("admin reads organization membership", () =>
    getDoc(doc(adminUser.db, "organizations/pk-spot/members/owner"))
  );
  await assertDenied("regular user creates organization", () =>
    setDoc(doc(owner.db, "organizations/forged-org"), {
      name: "Forged",
      slug: "forged",
      active: true,
    })
  );
  await assertAllowed("admin creates organization", () =>
    setDoc(doc(adminUser.db, "organizations/admin-created-org"), {
      name: "Admin Created",
      slug: "admin-created",
      active: true,
    })
  );
  await assertDenied("regular user creates organization member", () =>
    setDoc(doc(owner.db, "organizations/pk-spot/members/other"), {
      role: "owner",
      user: { uid: "other" },
    })
  );
  await assertAllowed("admin creates organization member", () =>
    setDoc(doc(adminUser.db, "organizations/pk-spot/members/admin-added"), {
      role: "reviewer",
      user: { uid: "admin-added" },
    })
  );
  await assertDenied("admin cannot directly write organization verified spots index", () =>
    setDoc(doc(adminUser.db, "organizations/pk-spot/verified_spots/manual"), {
      spot_id: "manual",
    })
  );
  await assertAllowed("anonymous organization managed spots read", () =>
    getDoc(doc(anon.db, "organizations/pk-spot/managed_spots/managed-spot"))
  );
  await assertDenied("admin cannot directly write organization managed spots index", () =>
    setDoc(doc(adminUser.db, "organizations/pk-spot/managed_spots/manual"), {
      spot_id: "manual",
    })
  );
  await assertAllowed("anonymous organization used spots read", () =>
    getDoc(doc(anon.db, "organizations/pk-spot/used_spots/public-spot"))
  );
  await assertDenied("admin cannot directly write organization used spots index", () =>
    setDoc(doc(adminUser.db, "organizations/pk-spot/used_spots/manual"), {
      spot_id: "manual",
    })
  );
}

async function testPrivateOrganizationReviewEdits({
  anon,
  owner,
  other,
  adminUser,
  stranger,
  secondReviewer,
  orgMember,
}) {
  await assertDenied("anonymous cannot read private org review edit", () =>
    getDoc(doc(anon.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertAllowed("submitter can read own private org review edit", () =>
    getDoc(doc(other.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertAllowed("organization reviewer can read private org review edit", () =>
    getDoc(doc(owner.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertAllowed("admin can read private org review edit", () =>
    getDoc(doc(adminUser.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertDenied("a stranger cannot read a private org review edit", () =>
    getDoc(doc(stranger.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertAllowed("a reviewer of the second verifying organization can read the edit", () =>
    getDoc(doc(secondReviewer.db, "spots/verified-spot/edits/private-pending"))
  );
  await assertDenied("a plain organization member cannot read the edit", () =>
    getDoc(doc(orgMember.db, "spots/verified-spot/edits/private-pending"))
  );

  const edits = (client) => collection(client.db, "spots/verified-spot/edits");
  const publicOnly = where("visibility", "==", "public");
  // A list is judged by its query, so these would also fail with no private edit.
  for (const [label, client] of [
    ["anonymous visitor", anon],
    ["stranger", stranger],
    ["submitter", other],
    ["reviewer", owner],
  ]) {
    await assertDenied(`${label} cannot list every edit of a Spot`, () =>
      getDocs(edits(client))
    );
    await assertDenied(`${label} cannot list private edits`, () =>
      getDocs(query(edits(client), where("visibility", "==", "private")))
    );
    await assertDenied(`${label} cannot list edits by review status`, () =>
      getDocs(query(edits(client), where("review_status", "==", "pending")))
    );
    const listed = await assertAllowed(`${label} lists public edits`, () =>
      getDocs(query(edits(client), publicOnly))
    );
    assert.deepEqual(listed.docs.map((item) => item.id), ["public-approved"]);
  }
  await assertDenied("a stranger cannot list another person's edits", () =>
    getDocs(query(edits(stranger), where("user.uid", "==", "other")))
  );
  await assertDenied("a stranger cannot read an edit without a visibility mark", () =>
    getDoc(doc(stranger.db, "spots/verified-spot/edits/unmarked"))
  );
  const own = await assertAllowed("the submitter lists their own edits", () =>
    getDocs(query(edits(other), where("user.uid", "==", "other")))
  );
  assert.deepEqual(own.docs.map((item) => item.id).sort(), ["private-pending", "unmarked"]);
  const all = await assertAllowed("an admin lists every edit", () => getDocs(edits(adminUser)));
  assert.ok(all.docs.some((item) => item.id === "private-pending"));
}

async function testUserPrivacyAndPrivilegeEscalation(anon, owner, other, fresh, attacker) {
  await assertAllowed("anonymous public user profile read", () =>
    getDoc(doc(anon.db, "users/owner"))
  );
  await assertDenied("user creates a profile under another uid", () =>
    setDoc(doc(owner.db, "users/new-owner-profile"), {
      display_name: "Not actually own id should fail",
    })
  );
  await assertAllowed("owner updates own display name", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      display_name: "Owner Updated",
    })
  );
  await assertDenied("owner cannot change legacy Home Spots", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      home_spots: ["new-home"],
    })
  );
  await assertAllowed("owner updates allowed social handles", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      "socials.instagram_handle": "owner",
      "socials.youtube_handle": "@owner",
      "socials.tiktok_handle": "owner",
      "socials.discord_url": "https://discord.gg/example",
    })
  );
  await assertAllowed("owner updates profile access scaffold fields", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      account_privacy: "private",
      profile_visibility: "mutuals",
    })
  );
  await assertDenied("owner cannot write unknown profile access state", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      account_privacy: "friends-only",
    })
  );
  await assertDenied("private account cannot use public profile visibility", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      profile_visibility: "public",
    })
  );
  await assertDenied("owner cannot change manual custom profile links", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      "socials.other": [
        {
          name: "Injected",
          url: "https://attacker.example",
        },
      ],
    })
  );
  await assertDenied("new profile cannot include custom profile links", () =>
    setDoc(doc(fresh.db, "users/fresh"), {
      display_name: "Fresh",
      socials: {
        other: [
          {
            name: "Injected",
            url: "https://attacker.example",
          },
        ],
      },
    })
  );
  await assertDenied("owner escalates is_admin", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      is_admin: true,
    })
  );
  await assertDenied("owner edits protected contribution counters", () =>
    updateDoc(doc(owner.db, "users/owner"), {
      spot_edits_count: 9999,
    })
  );
  await assertDenied("user updates another user's profile", () =>
    updateDoc(doc(other.db, "users/owner"), {
      display_name: "Compromised",
    })
  );
  await assertAllowed("owner reads own private data", () =>
    getDoc(doc(owner.db, "users/owner/private_data/profile"))
  );
  await assertDenied("other user reads owner private data", () =>
    getDoc(doc(other.db, "users/owner/private_data/profile"))
  );
  await assertDenied("anonymous reads owner private data", () =>
    getDoc(doc(anon.db, "users/owner/private_data/profile"))
  );
  await assertAllowed("owner writes private temperature preference", () =>
    setDoc(
      doc(owner.db, "users/owner/private_data/main"),
      { settings: { temperature_unit: "fahrenheit" } },
      { merge: true }
    )
  );
  await assertDenied("other user writes owner temperature preference", () =>
    setDoc(
      doc(other.db, "users/owner/private_data/main"),
      { settings: { temperature_unit: "celsius" } },
      { merge: true }
    )
  );
  await assertAllowed("owner removes private temperature test data", () =>
    deleteDoc(doc(owner.db, "users/owner/private_data/main"))
  );
  await assertAllowed("owner reads own check-ins", () =>
    getDocs(collection(owner.db, "users/owner/check_ins"))
  );
  await assertDenied("other user reads owner check-ins", () =>
    getDocs(collection(other.db, "users/owner/check_ins"))
  );
  await assertAllowed("owner writes own community follow", () =>
    setDoc(doc(owner.db, "users/owner/community_follows/locality:ch:zh:zurich"), {
      community_key: "locality:ch:zh:zurich",
      scope: "locality",
      display_name: "Zurich",
      canonical_path: "/map/communities/zurich",
      time_created: Timestamp.now(),
      time_created_raw_ms: Date.now(),
      event_notifications: false,
      spot_digest_notifications: false,
    })
  );
  await assertAllowed("owner enables notifications for own community follow", () =>
    setDoc(
      doc(owner.db, "users/owner/community_follows/locality:ch:zh:zurich"),
      { event_notifications: true },
      { merge: true }
    )
  );
  await assertDenied("owner cannot forge a mismatched community follow key", () =>
    setDoc(doc(owner.db, "users/owner/community_follows/forged"), {
      community_key: "locality:ch:zh:zurich",
      scope: "locality",
      display_name: "Zurich",
      canonical_path: "/map/communities/zurich",
      time_created: Timestamp.now(),
      time_created_raw_ms: Date.now(),
    })
  );
  await assertAllowed("owner reads own community follows", () =>
    getDocs(collection(owner.db, "users/owner/community_follows"))
  );
  await assertDenied("other user reads owner community follows", () =>
    getDocs(collection(other.db, "users/owner/community_follows"))
  );
  await assertAllowed("owner writes own session record", () =>
    setDoc(doc(owner.db, "users/owner/session_records/session-1"), {
      owner_id: "owner",
      source: "manual",
    })
  );
  await assertAllowed("owner reads own session records", () =>
    getDocs(collection(owner.db, "users/owner/session_records"))
  );
  await assertDenied("other user reads owner session records", () =>
    getDocs(collection(other.db, "users/owner/session_records"))
  );
  await assertDenied("owner cannot forge a session record owner", () =>
    setDoc(doc(owner.db, "users/owner/session_records/forged"), {
      owner_id: "other",
      source: "manual",
    })
  );
  await assertDenied("owner cannot forge a check-in session", () =>
    setDoc(doc(owner.db, "users/owner/session_records/forged-check-in"), {
      owner_id: "owner",
      source: "check_in",
    })
  );
  await assertDenied("owner cannot alter a server check-in session", () =>
    updateDoc(doc(owner.db, "users/owner/session_records/server-check-in"), {
      source: "manual",
    })
  );
  await assertDenied("owner cannot delete a server check-in session", () =>
    deleteDoc(doc(owner.db, "users/owner/session_records/server-check-in"))
  );
  const recoveryPausePath = "users/owner/recovery_pauses/recovery-1";
  const recoveryNow = Timestamp.now();
  const recoveryPause = {
    owner_id: "owner",
    started_on: "2026-08-03",
    ended_on: "2026-08-07",
    reason: "injury",
    note: "Private context only.",
    time_created: recoveryNow,
    time_created_raw_ms: Date.now(),
    time_updated: recoveryNow,
    time_updated_raw_ms: Date.now(),
  };
  await assertAllowed("owner writes own recovery pause", () =>
    setDoc(doc(owner.db, recoveryPausePath), recoveryPause)
  );
  await assertAllowed("owner reads own recovery pauses", () =>
    getDocs(collection(owner.db, "users/owner/recovery_pauses"))
  );
  await assertDenied("other user reads owner recovery pause", () =>
    getDoc(doc(other.db, recoveryPausePath))
  );
  await assertDenied("other user lists owner recovery pauses", () =>
    getDocs(collection(other.db, "users/owner/recovery_pauses"))
  );
  await assertDenied("other user creates an owner recovery pause", () =>
    setDoc(doc(other.db, "users/owner/recovery_pauses/recovery-2"), recoveryPause)
  );
  await assertDenied("other user updates owner recovery pause", () =>
    updateDoc(doc(other.db, recoveryPausePath), { note: "Compromised" })
  );
  await assertDenied("owner adds location data to recovery pause", () =>
    setDoc(doc(owner.db, "users/owner/recovery_pauses/with-location"), {
      ...recoveryPause,
      spot_id: "public-spot",
    })
  );
  await assertAllowed("owner reads own following", () =>
    getDocs(collection(owner.db, "users/owner/following"))
  );
  await assertDenied("other user reads owner following", () =>
    getDocs(collection(other.db, "users/owner/following"))
  );
  await assertAllowed("other user writes public following edge for themself", () =>
    setDoc(doc(other.db, "users/other/following/admin"), {
      created_at_raw_ms: 2,
    })
  );
  await assertAllowed("other user writes public follower edge for themself", () =>
    setDoc(doc(other.db, "users/admin/followers/other"), {
      created_at_raw_ms: 2,
    })
  );
  for (const [label, path] of [
    ["other user cannot follow someone who blocked them", "users/other/following/blocker"],
    ["other user cannot write a follower edge on someone who blocked them", "users/blocker/followers/other"],
    ["other user cannot follow someone they blocked", "users/other/following/blocked-by-other"],
    ["other user cannot write a follower edge on someone they blocked", "users/blocked-by-other/followers/other"],
  ]) {
    await assertDenied(label, () =>
      setDoc(doc(other.db, path), {
        display_name: "Other",
        start_following: Timestamp.now(),
        start_following_raw_ms: Date.now(),
      })
    );
  }
  await assertDenied("other user cannot request to follow a private account that blocked them", () =>
    setDoc(doc(other.db, "users/private-blocker/follow_requests/other"), {
      display_name: "Other",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("other user cannot directly follow private account", () =>
    setDoc(doc(other.db, "users/other/following/owner"), {
      display_name: "Owner Updated",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("other user cannot directly write private account follower edge", () =>
    setDoc(doc(other.db, "users/owner/followers/other"), {
      display_name: "Other",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertAllowed("other user creates follow request for private account", () =>
    setDoc(doc(other.db, "users/owner/follow_requests/other"), {
      display_name: "Other",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("anonymous cannot create follow request", () =>
    setDoc(doc(anon.db, "users/owner/follow_requests/anonymous"), {
      display_name: "Anonymous",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("attacker cannot create follow request for another requester id", () =>
    setDoc(doc(attacker.db, "users/owner/follow_requests/other"), {
      display_name: "Other",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("user cannot request to follow themself", () =>
    setDoc(doc(owner.db, "users/owner/follow_requests/owner"), {
      display_name: "Owner",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("follow request cannot include extra fields", () =>
    setDoc(doc(attacker.db, "users/owner/follow_requests/attacker"), {
      display_name: "Attacker",
      role: "approved",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("follow request cannot include oversized profile picture", () =>
    setDoc(doc(attacker.db, "users/owner/follow_requests/attacker"), {
      display_name: "Attacker",
      profile_picture: "x".repeat(501),
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertAllowed("owner reads follow requests", () =>
    getDocs(collection(owner.db, "users/owner/follow_requests"))
  );
  await assertAllowed("requester reads own follow request", () =>
    getDoc(doc(other.db, "users/owner/follow_requests/other"))
  );
  await assertDenied("third party cannot read someone else's follow request", () =>
    getDoc(doc(attacker.db, "users/owner/follow_requests/other"))
  );
  await assertDenied("anonymous cannot read follow request", () =>
    getDoc(doc(anon.db, "users/owner/follow_requests/other"))
  );
  await assertDenied("other user cannot request to follow public account", () =>
    setDoc(doc(other.db, "users/admin/follow_requests/other"), {
      display_name: "Other",
      requested_at: Timestamp.now(),
      requested_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("requester cannot approve their own private follow request", () =>
    setDoc(doc(other.db, "users/other/following/owner"), {
      display_name: "Owner Updated",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("profile owner cannot approve requester with forged target display name", () =>
    setDoc(doc(owner.db, "users/other/following/owner"), {
      display_name: "Forged Owner",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("profile owner cannot approve requester with forged requester display name", () =>
    setDoc(doc(owner.db, "users/owner/followers/other"), {
      display_name: "Forged Requester",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("profile owner cannot approve user without a follow request", () =>
    setDoc(doc(owner.db, "users/attacker/following/owner"), {
      display_name: "Owner Updated",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("attacker cannot approve another user's follow request", () =>
    setDoc(doc(attacker.db, "users/other/following/owner"), {
      display_name: "Owner Updated",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertAllowed("owner approves requested following edge", () =>
    setDoc(doc(owner.db, "users/other/following/owner"), {
      display_name: "Owner Updated",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertAllowed("owner approves requested follower edge", () =>
    setDoc(doc(owner.db, "users/owner/followers/other"), {
      display_name: "Other",
      start_following: Timestamp.now(),
      start_following_raw_ms: Date.now(),
    })
  );
  await assertDenied("third party cannot delete someone else's follow request", () =>
    deleteDoc(doc(attacker.db, "users/owner/follow_requests/other"))
  );
  await assertAllowed("owner deletes approved follow request", () =>
    deleteDoc(doc(owner.db, "users/owner/follow_requests/other"))
  );
  await assertDenied("other user writes owner follower edge for third party", () =>
    setDoc(doc(other.db, "users/owner/followers/attacker-controlled"), {
      created_at_raw_ms: 2,
    })
  );
}

async function testPublicUserProfileGuards(
  anon,
  adult,
  restricted,
  adminUser
) {
  await assertAllowed("anonymous reads public user projection", () =>
    getDoc(doc(anon.db, "public_user_profiles/adult"))
  );
  await assertDenied("profile owner cannot forge public projection", () =>
    setDoc(doc(adult.db, "public_user_profiles/adult"), {
      display_name: "Forged",
    })
  );
  await assertDenied("admin client cannot forge public projection", () =>
    setDoc(doc(adminUser.db, "public_user_profiles/forged"), {
      display_name: "Forged",
    })
  );
  await assertDenied("profile owner cannot read age assurance audit records", () =>
    getDoc(
      doc(
        adult.db,
        "users/adult/age_assurance_records/test-verification"
      )
    )
  );
  await assertAllowed("admin reads age assurance audit records", () =>
    getDoc(
      doc(
        adminUser.db,
        "users/adult/age_assurance_records/test-verification"
      )
    )
  );
  await assertDenied("admin cannot read one-time age assurance challenges", () =>
    getDoc(
      doc(
        adminUser.db,
        "age_assurance_challenges/test-challenge"
      )
    )
  );
  // Server-only: the hashed store identifiers that match a parent's withdrawn
  // approval to an account, and the audit line per notice.
  for (const [who, client] of [["owner", adult], ["admin", adminUser]]) {
    await assertDenied(`${who} cannot read a store link`, () =>
      getDoc(doc(client.db, "age_store_links/ios_hash_adult"))
    );
    await assertDenied(`${who} cannot write a store link`, () =>
      setDoc(doc(client.db, "age_store_links/ios_hash_adult"), {uid: "adult"})
    );
    await assertDenied(`${who} cannot read a consent revocation event`, () =>
      getDoc(doc(client.db, "age_consent_revocation_events/ios_test"))
    );
  }
  await assertAllowed("verified adult enables public profile and search", () =>
    updateDoc(doc(adult.db, "users/adult"), {
      public_profile_enabled: true,
      public_search: true,
    })
  );
  // Evidence quality (request binding, reviewed OneID methods) is checked
  // by Functions before they write `adult_features`; see
  // src/db/utils/age-eligibility.spec.ts. The rules only read the flag.
  await adminDb.doc("users/adult").update({
    adult_features: admin.firestore.FieldValue.delete(),
    public_profile_enabled: false,
    public_search: false,
  });
  await assertDenied("verified evidence without the server flag cannot enable a public profile", () =>
    updateDoc(doc(adult.db, "users/adult"), { public_profile_enabled: true })
  );
  await adminDb.doc("users/adult").update({
    adult_features: true,
    public_profile_enabled: true,
    public_search: true,
  });
  await assertDenied("owner cannot inject an Apple attestation key", () =>
    setDoc(doc(adult.db, "users/adult/apple_age_keys/forged"), { public_key: "forged", counter: 0 })
  );
  await adminDb.doc("users/adult").update({
    "age_policy.assurance.client_integrity": "play_integrity_request_bound",
  });
  await assertDenied("user without verified adult eligibility cannot enable public profile", () =>
    updateDoc(doc(restricted.db, "users/restricted"), {
      public_profile_enabled: true,
    })
  );
  await assertDenied("public search requires public profile opt-in", () =>
    updateDoc(doc(adult.db, "users/adult"), {
      public_profile_enabled: false,
      public_search: true,
    })
  );
  await assertDenied("user without verified adult eligibility cannot join the leaderboard", () =>
    updateDoc(doc(restricted.db, "users/restricted"), { leaderboard_opt_in: true })
  );
  await assertDenied("leaderboard opt-in must be a boolean", () =>
    updateDoc(doc(adult.db, "users/adult"), { leaderboard_opt_in: "yes" })
  );
  await assertAllowed("verified adult joins and leaves the leaderboard", async () => {
    await updateDoc(doc(adult.db, "users/adult"), { leaderboard_opt_in: true });
    await updateDoc(doc(adult.db, "users/adult"), { leaderboard_opt_in: false });
  });
}

async function testAgeSelfDeclarationGuards(anon, owner, adminUser) {
  const declared = await createClient("declared");
  await adminDb.doc("users/declared").set({
    display_name: "Declared",
    account_privacy: "public",
    profile_visibility: "public",
    adult_features: true,
  });
  await adminDb.doc("user_age/declared").set({
    age_declaration: {
      band: "18_plus",
      source: "pkspot_self_declaration",
      declared_at_raw_ms: Date.now(),
      version: 1,
    },
    age_eligibility: {
      adult_features: "allowed",
      basis: "self_declared",
      reason: "self_declared_adult",
      self_declaration_established: true,
    },
  });
  await adminDb.doc("age_settings/self_declaration").set({ enabled: true });

  await assertAllowed("owner reads their own age record", () =>
    getDoc(doc(declared.db, "user_age/declared"))
  );
  await assertDenied("another user cannot read an age record", () =>
    getDoc(doc(owner.db, "user_age/declared"))
  );
  await assertDenied("anonymous clients cannot read an age record", () =>
    getDoc(doc(anon.db, "user_age/declared"))
  );
  await assertAllowed("admins read age records", () =>
    getDoc(doc(adminUser.db, "user_age/declared"))
  );
  await assertDenied("owner cannot write their age record", () =>
    setDoc(doc(declared.db, "user_age/declared"), {
      age_declaration: { band: "18_plus", declared_at_raw_ms: 0 },
    })
  );
  await assertDenied("owner cannot set the adult features flag", () =>
    updateDoc(doc(owner.db, "users/owner"), { adult_features: true })
  );
  const newcomer = await createClient("declared-newcomer");
  await assertDenied("a new profile cannot carry the adult features flag", () =>
    setDoc(doc(newcomer.db, "users/declared-newcomer"), {
      display_name: "New",
      adult_features: true,
    })
  );
  await assertAllowed("server-confirmed self-declared adult enables public profile", () =>
    updateDoc(doc(declared.db, "users/declared"), {
      public_profile_enabled: true,
      public_search: true,
    })
  );
  await adminDb.doc("users/declared").update({
    public_profile_enabled: false,
    public_search: false,
    adult_features: admin.firestore.FieldValue.delete(),
  });
  await assertDenied("without the server flag a profile cannot become public", () =>
    updateDoc(doc(declared.db, "users/declared"), { public_profile_enabled: true })
  );
  // The flag was cleared while the profile stayed public (for example an
  // age-law flag from Apple or Google): the owner can still edit it.
  await adminDb.doc("users/declared").update({ public_profile_enabled: true });
  await assertAllowed("an unchanged public profile without the flag still accepts bio edits", () =>
    updateDoc(doc(declared.db, "users/declared"), { biography: "Still me" })
  );

  // Paused: a restricted IP or GPS region while the store country is
  // allowed (travel). The flag stays, so existing content stays public;
  // only new exposure is refused, and going private always works.
  await adminDb.doc("users/declared").update({
    adult_features: true,
    public_profile_enabled: true,
    public_search: false,
  });
  await adminDb.doc("user_age/declared").update({
    age_eligibility: {
      adult_features: "paused",
      basis: "self_declared",
      reason: "region_requires_verification",
      self_declaration_established: true,
      signals: { ip: "restricted", store: "clear", platform_requirement: false },
      policy_version: 1,
      evaluated_at_raw_ms: Date.now(),
    },
  });
  await assertAllowed("a paused user edits their bio while the profile stays public", () =>
    updateDoc(doc(declared.db, "users/declared"), { biography: "Travelling" })
  );
  await assertDenied("a paused user cannot newly turn on search discovery", () =>
    updateDoc(doc(declared.db, "users/declared"), { public_search: true })
  );
  await assertAllowed("a paused user can set the profile private", () =>
    updateDoc(doc(declared.db, "users/declared"), {
      account_privacy: "private",
      profile_visibility: "followers",
      public_profile_enabled: false,
      public_search: false,
    })
  );
  await assertDenied("a paused user cannot set the profile public", () =>
    updateDoc(doc(declared.db, "users/declared"), {
      account_privacy: "public",
      profile_visibility: "public",
      public_profile_enabled: true,
    })
  );
  await adminDb.doc("user_age/declared").update({
    "age_eligibility.adult_features": "allowed",
    "age_eligibility.reason": "self_declared_adult",
  });
  await assertAllowed("back in an allowed region the profile can become public again", () =>
    updateDoc(doc(declared.db, "users/declared"), {
      account_privacy: "public",
      profile_visibility: "public",
      public_profile_enabled: true,
    })
  );

  // Switching self-declaration off refuses new exposure at once, while the
  // flag is still set (before the revocation in Functions clears it).
  await adminDb.doc("age_settings/self_declaration").set({ enabled: false });
  await assertDenied("with the switch off a self-declared adult cannot newly turn on search", () =>
    updateDoc(doc(declared.db, "users/declared"), { public_search: true })
  );
  await assertAllowed("with the switch off a self-declared adult can still edit their bio", () =>
    updateDoc(doc(declared.db, "users/declared"), { biography: "Switch off" })
  );
  const adult = await createClient("adult");
  await adminDb.doc("users/adult").update({ public_search: false });
  await assertAllowed("with the switch off a verified adult still turns on search", () =>
    updateDoc(doc(adult.db, "users/adult"), { public_search: true })
  );
  await adminDb.doc("age_settings/self_declaration").delete();
  await assertDenied("without a switch document a self-declared adult cannot newly turn on search", () =>
    updateDoc(doc(declared.db, "users/declared"), { public_search: true })
  );
  await assertDenied("users cannot flip the self-declaration switch", () =>
    setDoc(doc(declared.db, "age_settings/self_declaration"), { enabled: true })
  );
  await assertAllowed("anyone reads the self-declaration switch", () =>
    getDoc(doc(anon.db, "age_settings/self_declaration"))
  );
  await adminDb.doc("age_settings/self_declaration").set({ enabled: true });

  await adminDb.doc("age_regions/GB").set({ code: "GB", status: "verification_required" });
  await assertAllowed("anyone reads the age restrict list", () =>
    getDoc(doc(anon.db, "age_regions/GB"))
  );
  await assertDenied("users cannot edit the age restrict list", () =>
    setDoc(doc(owner.db, "age_regions/CH"), { status: "verification_required" })
  );
  await assertAllowed("staff edit the age restrict list", () =>
    setDoc(doc(adminUser.db, "age_regions/CH"), {
      code: "CH",
      status: "self_declaration_allowed",
    })
  );

  await adminDb.doc("app_versions/android").set({ latest_build: 22, minimum_build: 21 });
  await assertAllowed("anyone reads the app update policy", () =>
    getDoc(doc(anon.db, "app_versions/android"))
  );
  await assertDenied("users cannot change the app update policy", () =>
    setDoc(doc(owner.db, "app_versions/android"), { minimum_build: 999 })
  );
  await assertAllowed("staff set the app update policy", () =>
    setDoc(doc(adminUser.db, "app_versions/ios"), { latest_build: 22 })
  );
}

async function testUserProfilePrivacyCutover(
  anon,
  owner,
  other,
  adminUser
) {
  await adminDb.doc("maintenance/user-profile-privacy").set({
    completed: true,
    minimum_supported_client_version: "1.1.4",
  });

  await assertDenied("anonymous raw user profile read after cutover", () =>
    getDoc(doc(anon.db, "users/owner"))
  );
  await assertDenied("other user raw profile read after cutover", () =>
    getDoc(doc(other.db, "users/owner"))
  );
  await assertAllowed("owner raw profile read after cutover", () =>
    getDoc(doc(owner.db, "users/owner"))
  );
  await assertAllowed("admin raw profile read after cutover", () =>
    getDoc(doc(adminUser.db, "users/owner"))
  );
  await assertAllowed("public projection stays readable after cutover", () =>
    getDoc(doc(anon.db, "public_user_profiles/adult"))
  );
}

async function testUserReportGuards(anon, owner, other) {
  await assertAllowed("signed-in user creates profile report", () =>
    addDoc(collection(owner.db, "user_reports"), {
      reportedUser: {
        uid: "other",
        display_name: "Other",
      },
      reason: "spam_or_malicious_links",
      comment: "Suspicious profile link.",
      user: {
        uid: "owner",
        display_name: "Owner",
      },
      createdAt: Timestamp.now(),
      sourcePath: "/en/u/other",
    })
  );
  await assertDenied("anonymous cannot create profile report", () =>
    addDoc(collection(anon.db, "user_reports"), {
      reportedUser: {
        uid: "other",
      },
      reason: "other",
      user: {
        uid: "anonymous",
      },
      createdAt: Timestamp.now(),
    })
  );
  await assertDenied("reporter cannot spoof profile report user", () =>
    addDoc(collection(owner.db, "user_reports"), {
      reportedUser: {
        uid: "other",
      },
      reason: "other",
      user: {
        uid: "other",
      },
      createdAt: Timestamp.now(),
    })
  );
  await assertDenied("profile report reason must be known", () =>
    addDoc(collection(other.db, "user_reports"), {
      reportedUser: {
        uid: "owner",
      },
      reason: "whatever",
      user: {
        uid: "other",
      },
      createdAt: Timestamp.now(),
    })
  );
  await assertDenied("client cannot read profile reports", () =>
    getDocs(collection(owner.db, "user_reports"))
  );
}

async function testAgePolicyParticipationGuards(restricted) {
  await assertAllowed("restricted user reads public profile", () =>
    getDoc(doc(restricted.db, "users/owner"))
  );
  await assertAllowed("restricted user writes private saved spots", () =>
    setDoc(doc(restricted.db, "users/restricted/private_data/profile"), {
      bookmarks: ["public-spot", "verified-spot"],
      visited_spots: ["public-spot"],
    })
  );
  await assertDenied("restricted user edits public profile fields", () =>
    updateDoc(doc(restricted.db, "users/restricted"), {
      biography: "Public profile update should be blocked",
    })
  );
  await assertAllowed("restricted user can update block list", () =>
    updateDoc(doc(restricted.db, "users/restricted"), {
      blocked_users: ["other"],
    })
  );
  await assertDenied("restricted user cannot create spot placeholder", () =>
    setDoc(doc(restricted.db, "spots/restricted-new-spot"), {})
  );
  await assertDenied("restricted user cannot create public spot edit", () =>
    addDoc(collection(restricted.db, "spots/public-spot/edits"), {
      type: "UPDATE",
      user: { uid: "restricted" },
      data: { description: { en: "blocked" } },
    })
  );
  await assertDenied("restricted user cannot create spot review", () =>
    setDoc(doc(restricted.db, "spots/public-spot/reviews/restricted"), {
      rating: 5,
      user: { uid: "restricted" },
    })
  );
  await assertDenied("restricted user cannot follow another user", () =>
    setDoc(doc(restricted.db, "users/restricted/following/owner"), {
      created_at_raw_ms: 3,
    })
  );
  await assertDenied("restricted user cannot create public post", () =>
    setDoc(doc(restricted.db, "posts/restricted-post"), {
      user: { uid: "restricted" },
      text: "blocked",
    })
  );
  await assertDenied("restricted user cannot RSVP to event", () =>
    setDoc(doc(restricted.db, "events/event-1/rsvps/restricted"), {
      user_id: "restricted",
      event_id: "event-1",
      rsvp: "going",
      time_updated: Timestamp.now(),
    })
  );
}

async function testReadOnlyBackendCollections(owner, adminUser) {
  await adminDb.doc("spot_create_submissions/server-claim").set({
    uid: "owner",
    spot_id: "public-spot",
    submission_id: "private-token",
  });
  await adminDb.doc("spot_creation_metrics_hourly/2026-08-04T10").set({
    actual_creates: 1,
  });
  for (const [label, path] of [
    ["Spot creation claim", "spot_create_submissions/server-claim"],
    ["Spot creation aggregate", "spot_creation_metrics_hourly/2026-08-04T10"],
  ]) {
    await assertDenied(`regular user read of ${label}`, () =>
      getDoc(doc(owner.db, path))
    );
    await assertAllowed(`admin read of ${label}`, () =>
      getDoc(doc(adminUser.db, path))
    );
    await assertDenied(`regular user write to ${label}`, () =>
      setDoc(doc(owner.db, path), { attacker: true })
    );
    await assertDenied(`admin direct write to ${label}`, () =>
      setDoc(doc(adminUser.db, path), { bypass: true })
    );
  }

  await adminDb.doc("support_orders/server-order").set({
    kind: "physical_order",
    payment: { status: "paid" },
    customer: { email: "supporter@example.com" },
    shipping: { line1: "Private Street 1" },
  });
  await adminDb.doc("support_shop_webhook_events/server-event").set({
    order_id: "server-order",
    stripe_event_id: "evt_private",
  });
  for (const [label, path] of [
    ["support order", "support_orders/server-order"],
    ["support shop webhook receipt", "support_shop_webhook_events/server-event"],
  ]) {
    await assertDenied(`regular user read of ${label}`, () =>
      getDoc(doc(owner.db, path))
    );
    await assertDenied(`regular user write to ${label}`, () =>
      setDoc(doc(owner.db, path), { attacker: true })
    );
    await assertDenied(`admin direct read of ${label}`, () =>
      getDoc(doc(adminUser.db, path))
    );
    await assertDenied(`admin direct write to ${label}`, () =>
      setDoc(doc(adminUser.db, path), { bypass: true })
    );
  }

  const pendingUploadQuery = query(
    collection(owner.db, "media_upload_status"),
    where("uid", "==", "owner"),
    where("upload_id", "==", "pending-upload")
  );
  const emptyUploadStatuses = await assertAllowed(
    "owner waits for an upload status before the server creates it",
    () => getDocs(pendingUploadQuery)
  );
  assert.equal(emptyUploadStatuses.empty, true);
  await adminDb.doc("media_upload_status/pending-upload").set({
    uid: "owner",
    upload_id: "pending-upload",
    status: "processing",
  });
  const createdUploadStatuses = await assertAllowed(
    "owner receives their server-created upload status",
    () => getDocs(pendingUploadQuery)
  );
  assert.equal(createdUploadStatuses.size, 1);
  await assertDenied("owner cannot list upload statuses without an owner filter", () =>
    getDocs(collection(owner.db, "media_upload_status"))
  );
  await assertDenied("owner cannot write upload status", () =>
    setDoc(doc(owner.db, "media_upload_status/forged"), {
      uid: "owner",
      upload_id: "forged",
      status: "published",
    })
  );

  for (const [label, path] of [
    ["spot cluster", "spot_clusters/z16_1_2"],
    ["event", "events/client-event"],
    ["event slug", "event_slugs/client-event"],
    ["event discovery", "event_discovery/client-event"],
    ["series", "series/client-series"],
    ["community page", "community_pages/client-community"],
    [
      "community private info",
      "community_pages/client-community/private_info/link_cards",
    ],
    ["community Spot list", "community_pages/client-community/spot_directory/1"],
    ["community slug", "community_slugs/client-community"],
    ["leaderboard", "leaderboards/client-board"],
  ]) {
    await assertDenied(`client write to ${label}`, () =>
      setDoc(doc(owner.db, path), { attacker: true })
    );
  }

  for (const [label, path] of [
    ["safety case", "safety_cases/forged-case"],
    ["safety case event", "safety_cases/forged-case/events/forged-event"],
    ["safety case private intake", "safety_cases/forged-case/private/intake"],
    ["safety access token", "safety_case_access_tokens/forged-token"],
    ["safety session", "safety_case_sessions/forged-session"],
    ["safety rate limit", "safety_case_rate_limits/forged-limit"],
    ["safety email", "safety_case_email_outbox/forged-email"],
    ["safety hold", "safety_case_holds/forged-hold"],
    ["safety metric", "safety_case_metrics_daily/2026-07-29"],
  ]) {
    await assertDenied(`regular user read of ${label}`, () =>
      getDoc(doc(owner.db, path))
    );
    await assertDenied(`regular user write to ${label}`, () =>
      setDoc(doc(owner.db, path), { attacker: true })
    );
    await assertDenied(`admin direct read of ${label}`, () =>
      getDoc(doc(adminUser.db, path))
    );
    await assertDenied(`admin direct write to ${label}`, () =>
      setDoc(doc(adminUser.db, path), { bypass: true })
    );
  }

  await assertDenied("admin cannot bypass community knowledge edits", () =>
    updateDoc(doc(adminUser.db, "community_pages/ch-zurich"), {
      infoCards: [{ id: "bypass", title: { en: "Bypass" } }],
    })
  );
  await assertDenied("admin cannot bypass private community knowledge edits", () =>
    updateDoc(
      doc(adminUser.db, "community_pages/ch-zurich/private_info/link_cards"),
      { infoCards: [{ id: "bypass", title: { en: "Bypass" } }] }
    )
  );
  await assertAllowed("admin can still request a community merge", () =>
    updateDoc(doc(adminUser.db, "community_pages/ch-zurich"), {
      merge_into: {
        target_community_key: "ch-bern",
        info_cards: "skip",
        status: "pending",
      },
    })
  );
}

async function testCommunityEditGuards(
  anon,
  owner,
  other,
  restricted,
  adminUser
) {
  const communityKey = "ch-zurich";
  const suggestionRef = await assertAllowed("owner community knowledge edit create", () =>
    addDoc(collection(owner.db, `community_pages/${communityKey}/edits`), {
      target_type: "community",
      target_id: communityKey,
      schema_version: 1,
      type: "UPDATE",
      edit_kind: "knowledge",
      operation: "UPSERT_KNOWLEDGE_CARD",
      data: {
        card: {
          id: "zurich-chat",
          title: { en: "Zurich chat" },
          category: "chat",
        },
      },
      status: "pending",
      approved: false,
      visibility: "private",
      review_policy: "admin",
      user: { uid: "owner", display_name: "Owner" },
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
      community_display_name: "Zurich",
      community_path: "/map/communities/zurich",
    })
  );

  await assertDenied("anonymous cannot read pending community edits", () =>
    getDoc(doc(anon.db, suggestionRef.path))
  );
  await assertAllowed("submitter reads own pending community edit", () =>
    getDoc(doc(owner.db, suggestionRef.path))
  );
  await assertDenied("other user cannot read pending community edits", () =>
    getDoc(doc(other.db, suggestionRef.path))
  );
  await assertAllowed("admin reads pending community edits", () =>
    getDoc(doc(adminUser.db, suggestionRef.path))
  );
  await assertDenied("clients cannot update community edit review state", () =>
    updateDoc(doc(adminUser.db, suggestionRef.path), {
      status: "approved",
      reviewed_by: { uid: "admin", display_name: "Admin" },
      reviewed_at: Timestamp.now(),
    })
  );
  await assertDenied("clients cannot delete community edit history", () =>
    deleteDoc(doc(adminUser.db, suggestionRef.path))
  );
  await assertDenied("user cannot create approved community edit", () =>
    addDoc(collection(owner.db, `community_pages/${communityKey}/edits`), {
      target_type: "community",
      target_id: communityKey,
      schema_version: 1,
      type: "UPDATE",
      edit_kind: "knowledge",
      operation: "UPSERT_KNOWLEDGE_CARD",
      data: {
        card: {
          id: "bad-status",
          title: { en: "Bad status" },
        },
      },
      status: "approved",
      approved: true,
      visibility: "public",
      review_policy: "admin",
      user: { uid: "owner" },
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
    })
  );
  await assertDenied("community edit user spoofing", () =>
    addDoc(collection(other.db, `community_pages/${communityKey}/edits`), {
      target_type: "community",
      target_id: communityKey,
      schema_version: 1,
      type: "UPDATE",
      edit_kind: "knowledge",
      operation: "UPSERT_KNOWLEDGE_CARD",
      data: {
        card: {
          id: "spoof",
          title: { en: "Spoof" },
        },
      },
      status: "pending",
      approved: false,
      visibility: "private",
      review_policy: "admin",
      user: { uid: "owner" },
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
    })
  );
  await assertDenied("restricted user cannot create community edit", () =>
    addDoc(collection(restricted.db, `community_pages/${communityKey}/edits`), {
      target_type: "community",
      target_id: communityKey,
      schema_version: 1,
      type: "UPDATE",
      edit_kind: "knowledge",
      operation: "UPSERT_KNOWLEDGE_CARD",
      data: {
        card: {
          id: "restricted",
          title: { en: "Restricted" },
        },
      },
      status: "pending",
      approved: false,
      visibility: "private",
      review_policy: "admin",
      user: { uid: "restricted" },
      timestamp: Timestamp.now(),
      timestamp_raw_ms: Date.now(),
    })
  );

  await assertAllowed("legacy suggestion writes remain compatible", () =>
    addDoc(collection(owner.db, "community_card_suggestions"), {
      community_key: communityKey,
      status: "pending",
      created_by: { uid: "owner" },
      created_at: Timestamp.now(),
      card: {
        id: "legacy",
        title: { en: "Legacy" },
      },
    })
  );
}

async function testContactMessageGuards(anon, owner, other) {
  const anonymousMessageRef = await assertAllowed("anonymous contact message create", () =>
    addDoc(collection(anon.db, "contact_messages"), {
      message: "I have a spot map to share.",
      contact_info: "hello@example.com",
      topic: "spot-import",
      analytics: {
        posthog_distinct_id: "ph-test-distinct",
        posthog_session_id: "ph-test-session",
      },
      locale: "en",
      source_path: "/contact?topic=spot-import",
      user_agent: "rules-test",
      createdAt: Timestamp.now(),
    })
  );

  await assertDenied("anonymous contact message read", () =>
    getDoc(anonymousMessageRef)
  );
  await assertDenied("anonymous contact message update", () =>
    updateDoc(anonymousMessageRef, {
      message: "changed",
    })
  );
  await assertDenied("anonymous contact message delete", () =>
    deleteDoc(anonymousMessageRef)
  );

  await assertAllowed("authenticated contact message create", () =>
    addDoc(collection(owner.db, "contact_messages"), {
      message: "I want to help test.",
      contact_info: "owner@example.com",
      topic: "crew",
      auth_email: "owner@example.com",
      user: {
        uid: "owner",
        email: "owner@example.com",
        display_name: "Owner",
      },
      createdAt: Timestamp.now(),
    })
  );

  await assertDenied("contact message user spoofing", () =>
    addDoc(collection(other.db, "contact_messages"), {
      message: "I am someone else.",
      contact_info: "other@example.com",
      user: {
        uid: "owner",
      },
      createdAt: Timestamp.now(),
    })
  );

  await assertDenied("contact message oversized analytics", () =>
    addDoc(collection(anon.db, "contact_messages"), {
      message: "hello",
      contact_info: "hello@example.com",
      analytics: {
        posthog_distinct_id: "x".repeat(201),
      },
      createdAt: Timestamp.now(),
    })
  );

  await assertDenied("contact message missing contact info", () =>
    addDoc(collection(anon.db, "contact_messages"), {
      message: "hello",
      createdAt: Timestamp.now(),
    })
  );

  await assertDenied("contact message oversized body", () =>
    addDoc(collection(anon.db, "contact_messages"), {
      message: "x".repeat(4001),
      contact_info: "hello@example.com",
      createdAt: Timestamp.now(),
    })
  );
}

async function testEventWriteGuards(owner, other, orgManager, adminUser) {
  await assertDenied("regular user cannot update legacy ownerless event", () =>
    updateDoc(doc(owner.db, "events/event-1"), {
      name: "Unauthorized legacy event edit",
    })
  );
  await assertAllowed("admin can update legacy ownerless event", () =>
    updateDoc(doc(adminUser.db, "events/event-1"), {
      venue_string: "Admin-updated legacy venue",
    })
  );

  await assertDenied("regular user cannot create a canonical event", () =>
    setDoc(doc(owner.db, "events/owner-event"), {
      name: "Owner Event",
      owner: { type: "user", user_id: "owner" },
      created_by: { uid: "owner", username: "Owner" },
      visibility: "public",
      discoverability: { audience: "global" },
      priority: "normal",
    })
  );
  await adminDb.doc("events/owner-event").set({
    name: "Owner Event",
    owner: { type: "user", user_id: "owner" },
    created_by: { uid: "owner", username: "Owner" },
    visibility: "public",
    discoverability: { audience: "global" },
    priority: "normal",
  });
  await assertAllowed("owner edits their event", () =>
    updateDoc(doc(owner.db, "events/owner-event"), {
      venue_string: "Owner-updated venue",
    })
  );
  await assertDenied("owner cannot write a timestamp-shaped audit map", () =>
    updateDoc(doc(owner.db, "events/owner-event"), {
      time_updated: { seconds: 1_785_000_000, nanoseconds: 0 },
    })
  );
  await assertAllowed("owner can write a real event audit timestamp", () =>
    updateDoc(doc(owner.db, "events/owner-event"), {
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("admin cannot create an event with map audit timestamps", () =>
    setDoc(doc(adminUser.db, "events/admin-event-map-timestamp"), {
      name: "Admin Event With Map Timestamp",
      owner: { type: "user", user_id: "admin" },
      created_by: { uid: "admin" },
      visibility: "public",
      discoverability: { audience: "global" },
      time_updated: { seconds: 1_785_000_000, nanoseconds: 0 },
    })
  );
  await assertDenied("unrelated user cannot edit an owned event", () =>
    updateDoc(doc(other.db, "events/owner-event"), {
      venue_string: "Forged venue",
    })
  );
  await assertDenied("owner cannot edit platform priority", () =>
    updateDoc(doc(owner.db, "events/owner-event"), {
      priority: "featured",
    })
  );
  await assertDenied("owner cannot transfer ownership", () =>
    updateDoc(doc(owner.db, "events/owner-event"), {
      owner: { type: "user", user_id: "other" },
    })
  );
  await assertDenied("ordinary clients cannot directly create private canonical events", () =>
    setDoc(doc(owner.db, "events/owner-private-event"), {
      name: "Owner Private Event",
      owner: { type: "user", user_id: "owner" },
      created_by: { uid: "owner" },
      visibility: "private",
      discoverability: { audience: "none" },
      viewer_policy: { audience: "invited" },
    })
  );
  await assertDenied("ordinary clients cannot directly create unlisted canonical events", () =>
    setDoc(doc(owner.db, "events/owner-unlisted-event"), {
      name: "Owner Unlisted Event",
      owner: { type: "user", user_id: "owner" },
      created_by: { uid: "owner" },
      visibility: "unlisted",
      discoverability: { audience: "none" },
    })
  );
  await assertAllowed("owner grants collaborator access", () =>
    setDoc(doc(owner.db, "events/owner-event/access/other"), {
      user_id: "other",
      role: "collaborator",
      granted_by: "owner",
      time_created: Timestamp.now(),
      time_updated: Timestamp.now(),
    })
  );
  await assertAllowed("collaborator edits event content", () =>
    updateDoc(doc(other.db, "events/owner-event"), {
      venue_string: "Collaborator-updated venue",
    })
  );
  await assertDenied("collaborator cannot grant event access", () =>
    setDoc(doc(other.db, "events/owner-event/access/attacker"), {
      user_id: "attacker",
      role: "viewer",
      granted_by: "other",
      time_created: Timestamp.now(),
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("organization manager cannot create organization event", () =>
    setDoc(doc(orgManager.db, "events/org-event"), {
      name: "Organization Event",
      owner: { type: "organization", organization_id: "pk-spot" },
      created_by: { uid: "org-manager" },
      visibility: "public",
      discoverability: { audience: "global" },
    })
  );
  await assertAllowed("admin creates an organization-owned event", () =>
    setDoc(doc(adminUser.db, "events/org-event"), {
      name: "Organization Event",
      owner: { type: "organization", organization_id: "pk-spot" },
      created_by: { uid: "admin" },
      visibility: "public",
      discoverability: { audience: "global" },
    })
  );
  await assertAllowed("organization manager edits organization event", () =>
    updateDoc(doc(orgManager.db, "events/org-event"), {
      venue_string: "Managed venue",
    })
  );
  await assertDenied("organization reviewer cannot edit organization event", () =>
    updateDoc(doc(owner.db, "events/org-event"), {
      venue_string: "Reviewer venue",
    })
  );
  await assertAllowed("admin creates event with editable fields", () =>
    setDoc(doc(adminUser.db, "events/admin-event"), {
      name: "Admin Event",
      owner: { type: "user", user_id: "admin" },
      created_by: { uid: "admin", username: "Admin" },
      location_raw: { lat: 47.3769, lng: 8.5417 },
      organizer: {
        type: "organization",
        organization: {
          id: "pk-spot",
          name: "PK Spot",
          slug: "pk-spot",
        },
      },
    })
  );
  await assertDenied("admin cannot create an ownerless event", () =>
    setDoc(doc(adminUser.db, "events/admin-ownerless-event"), {
      name: "Ownerless Event",
      created_by: { uid: "admin" },
    })
  );
  await assertDenied("admin cannot create event with computed bounds center", () =>
    setDoc(doc(adminUser.db, "events/admin-computed-create"), {
      name: "Admin Computed Create",
      owner: { type: "user", user_id: "admin" },
      created_by: { uid: "admin" },
      bounds_center: [47.3769, 8.5417],
    })
  );
  await assertDenied("admin cannot forge event creator audit data", () =>
    setDoc(doc(adminUser.db, "events/admin-forged-creator"), {
      name: "Forged creator",
      owner: { type: "user", user_id: "admin" },
      created_by: { uid: "someone-else" },
    })
  );
  await assertDenied("admin cannot change event creator audit data", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      created_by: { uid: "someone-else" },
    })
  );
  await assertAllowed("admin can write event raw location fallback", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      location_raw: { lat: 47.37, lng: 8.55 },
    })
  );
  await assertDenied("admin cannot write event canonical location", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      location: { lat: 47.37, lng: 8.55 },
    })
  );
  await assertDenied("admin cannot update event computed radius", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      bounds_radius_m: 2500,
    })
  );
  await assertDenied("admin cannot update event RSVP aggregate", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      rsvp_counts: { going: 99, interested: 99, notgoing: 0, total: 198 },
    })
  );
  await assertDenied("admin cannot write derived event communities", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      resolved_community_keys: ["locality:ch:zh:zuerich"],
    })
  );
  await assertAllowed("admin can update event editable fields", () =>
    updateDoc(doc(adminUser.db, "events/admin-event"), {
      location_raw: { lat: 47.37, lng: 8.55 },
    })
  );
}

async function testEventRsvpPrivacy(anon, owner, other, adminUser) {
  await assertDenied("anonymous cannot RSVP to event", () =>
    setDoc(doc(anon.db, "events/event-1/rsvps/anon"), {
      user_id: "anon",
      event_id: "event-1",
      rsvp: "going",
      time_updated: Timestamp.now(),
    })
  );
  await assertAllowed("user writes own event RSVP", () =>
    setDoc(doc(owner.db, "events/event-1/rsvps/owner"), {
      user_id: "owner",
      event_id: "event-1",
      rsvp: "going",
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("user cannot write another user's event RSVP", () =>
    setDoc(doc(owner.db, "events/event-1/rsvps/other"), {
      user_id: "other",
      event_id: "event-1",
      rsvp: "interested",
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("user cannot forge event RSVP event id", () =>
    setDoc(doc(owner.db, "events/event-1/rsvps/owner"), {
      user_id: "owner",
      event_id: "other-event",
      rsvp: "going",
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("user cannot write invalid event RSVP value", () =>
    setDoc(doc(owner.db, "events/event-1/rsvps/owner"), {
      user_id: "owner",
      event_id: "event-1",
      rsvp: "maybe",
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("user cannot join a cancelled event", () =>
    setDoc(doc(owner.db, "events/cancelled-event/rsvps/owner"), {
      user_id: "owner",
      event_id: "cancelled-event",
      rsvp: "going",
      time_updated: Timestamp.now(),
    })
  );
  await assertAllowed("user can decline a cancelled event", () =>
    setDoc(doc(owner.db, "events/cancelled-event/rsvps/owner"), {
      user_id: "owner",
      event_id: "cancelled-event",
      rsvp: "notgoing",
      time_updated: Timestamp.now(),
    })
  );
  await assertDenied("anonymous cannot read event RSVP", () =>
    getDoc(doc(anon.db, "events/event-1/rsvps/owner"))
  );
  await assertAllowed("user reads own event RSVP", () =>
    getDoc(doc(owner.db, "events/event-1/rsvps/owner"))
  );
  await assertAllowed("mutual friend reads event RSVP", () =>
    getDoc(doc(other.db, "events/event-1/rsvps/owner"))
  );
  await assertAllowed("admin reads event RSVP", () =>
    getDoc(doc(adminUser.db, "events/event-1/rsvps/owner"))
  );
}

async function testEventLiveUpdateGuards(anon, owner, other, adminUser) {
  const subscriptionPath = "events/event-1/live_update_subscribers/owner";
  await assertDenied("anonymous cannot subscribe to event live updates", () =>
    setDoc(doc(anon.db, "events/event-1/live_update_subscribers/anon"), {
      user_id: "anon",
      active: true,
      subscribed_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    })
  );
  await assertAllowed("user subscribes to own event live updates", () =>
    setDoc(doc(owner.db, subscriptionPath), {
      user_id: "owner",
      active: true,
      subscribed_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    })
  );
  await assertAllowed("user disables own event live updates", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      active: false,
      updated_at: Timestamp.now(),
    })
  );
  await assertAllowed("user lists own subscriptions across events", () =>
    getDocs(query(collectionGroup(owner.db, "live_update_subscribers"), where("user_id", "==", "owner")))
  );
  await assertDenied("user cannot list another attendee's subscriptions", () =>
    getDocs(query(collectionGroup(other.db, "live_update_subscribers"), where("user_id", "==", "owner")))
  );
  await assertDenied("user cannot list subscriptions without an owner filter", () =>
    getDocs(collectionGroup(owner.db, "live_update_subscribers"))
  );
  await assertDenied("anonymous cannot list event subscriptions", () =>
    getDocs(query(collectionGroup(anon.db, "live_update_subscribers"), where("user_id", "==", "owner")))
  );
  await assertAllowed("user keeps only reminders for their event", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      event_reminders: true,
      updated_at: Timestamp.now(),
    })
  );
  await assertAllowed("user picks the 1 day and 2 hour reminders", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      reminder_offsets_minutes: [1440, 120],
      updated_at: Timestamp.now(),
    })
  );
  // Older store builds still offer 30 minutes; Functions read it as 2 hours,
  // so the rules must keep accepting it.
  await assertAllowed("older builds can still save the 30-minute reminder", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      reminder_offsets_minutes: [1440, 120, 30],
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("reminder offsets outside the known set are rejected", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      reminder_offsets_minutes: [60],
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("reminder offsets list is capped", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      reminder_offsets_minutes: [1440, 120, 30, 120],
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("event reminder preference must be boolean", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      event_reminders: "yes",
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("user cannot subscribe another attendee", () =>
    setDoc(doc(owner.db, "events/event-1/live_update_subscribers/other"), {
      user_id: "other",
      active: true,
      subscribed_at: Timestamp.now(),
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("user cannot transfer a live update subscription", () =>
    updateDoc(doc(owner.db, subscriptionPath), {
      user_id: "other",
      updated_at: Timestamp.now(),
    })
  );
  await assertDenied("other attendee cannot read a user's subscription", () =>
    getDoc(doc(other.db, subscriptionPath))
  );
  await assertAllowed("public can read published event live updates", () =>
    getDoc(doc(anon.db, "events/event-1/live_updates/update-1"))
  );
  await assertDenied("public cannot read unpublished event live updates", () =>
    getDoc(doc(anon.db, "events/unpublished-event/live_updates/update-1"))
  );
  const forgedUpdate = {
    event_id: "event-1",
    type: "general_update",
    title: "Forged",
    status: "published",
    created_at: Timestamp.now(),
    created_by: "owner",
    published_at: Timestamp.now(),
  };
  await assertDenied("attendee cannot publish a live update directly", () =>
    setDoc(doc(owner.db, "events/event-1/live_updates/forged-owner"), forgedUpdate)
  );
  await assertDenied("admin cannot bypass the trusted live update callable", () =>
    setDoc(doc(adminUser.db, "events/event-1/live_updates/forged-admin"), forgedUpdate)
  );
  await assertDenied("clients cannot read live update cooldown state", () =>
    getDoc(doc(owner.db, "events/event-1/live_update_state/publishing"))
  );
}

async function testPostAndImportGuards(anon, owner, other, adminUser) {
  await assertDenied("legacy feed post creation stays disabled", () =>
    setDoc(doc(owner.db, "posts/owner-post"), {
      user: { uid: "owner" },
      text: "ok",
    })
  );
  await assertDenied("post create with forged like_count", () =>
    setDoc(doc(owner.db, "posts/like-count-forgery"), {
      user: { uid: "owner" },
      text: "nope",
      like_count: 999,
    })
  );
  await assertDenied("post create impersonating another user", () =>
    setDoc(doc(other.db, "posts/impersonated-post"), {
      user: { uid: "owner" },
      text: "nope",
    })
  );
  await assertDenied("anonymous reads post likes", () =>
    getDocs(collection(anon.db, "posts/post-1/likes"))
  );
  await assertAllowed("authenticated reads post likes", () =>
    getDocs(collection(owner.db, "posts/post-1/likes"))
  );
  await assertDenied("legacy post likes stay disabled", () =>
    setDoc(doc(owner.db, "posts/post-1/likes/other-like"), {
      user: { uid: "owner" },
    })
  );
  await assertAllowed("post owner can delete historical post", () =>
    deleteDoc(doc(owner.db, "posts/post-1"))
  );

  await assertDenied("anonymous import metadata read", () =>
    getDoc(doc(anon.db, "imports/import-owner"))
  );
  await assertAllowed("admin import metadata read", () =>
    getDoc(doc(adminUser.db, "imports/import-owner"))
  );
  await assertDenied("regular user import create", () =>
    setDoc(doc(owner.db, "imports/new-import"), {
      user: { uid: "owner" },
      status: "CREATED",
    })
  );
  await assertAllowed("admin import create", () =>
    setDoc(doc(adminUser.db, "imports/admin-import"), {
      user: { uid: "admin" },
      status: "CREATED",
    })
  );
  await assertDenied("regular user import update", () =>
    updateDoc(doc(owner.db, "imports/import-owner"), {
      status: "COMPLETED",
    })
  );
  await assertAllowed("admin import update", () =>
    updateDoc(doc(adminUser.db, "imports/import-owner"), {
      status: "PROCESSING",
    })
  );
  await assertDenied("import create impersonating owner", () =>
    setDoc(doc(other.db, "imports/forged-import"), {
      user: { uid: "owner" },
      status: "CREATED",
    })
  );
  await assertDenied("owner reads own import chunks", () =>
    getDocs(collection(owner.db, "imports/import-owner/chunks"))
  );
  await assertDenied("other user reads owner import chunks", () =>
    getDocs(collection(other.db, "imports/import-owner/chunks"))
  );
  await assertAllowed("admin reads import chunks", () =>
    getDocs(collection(adminUser.db, "imports/import-owner/chunks"))
  );
  await assertDenied("owner creates own import chunk", () =>
    setDoc(doc(owner.db, "imports/import-owner/chunks/new-chunk"), {
      rows: [],
    })
  );
  await assertAllowed("admin creates import chunk", () =>
    setDoc(doc(adminUser.db, "imports/import-owner/chunks/admin-chunk"), {
      rows: [],
    })
  );
  await assertDenied("other user creates owner import chunk", () =>
    setDoc(doc(other.db, "imports/import-owner/chunks/evil-chunk"), {
      rows: [],
    })
  );
}

async function testChallengeVisibility(anon, owner, other) {
  await assertAllowed("challenge owner reads unreleased challenge", () =>
    getDoc(doc(owner.db, "spots/public-spot/challenges/future-owner"))
  );
  await assertDenied("other user reads unreleased challenge", () =>
    getDoc(doc(other.db, "spots/public-spot/challenges/future-owner"))
  );
  await assertDenied("anonymous reads unreleased challenge", () =>
    getDoc(doc(anon.db, "spots/public-spot/challenges/future-owner"))
  );
  await assertDenied("owner challenge write while submissions are closed", () =>
    setDoc(doc(owner.db, "spots/public-spot/challenges/owner-challenge"), {
      user: { uid: "owner" },
      title: "Precision",
    })
  );
  await assertDenied("challenge impersonation write", () =>
    setDoc(doc(other.db, "spots/public-spot/challenges/forged-challenge"), {
      user: { uid: "owner" },
      title: "Nope",
    })
  );
}

async function testAnonymousAccountReports() {
  const anonymousAccount = await createAnonymousAccountClient();
  // The same payloads from a full account must succeed, so each denial below
  // comes from the anonymous provider and not from an invalid payload.
  const fullAccount = await createClient("report-control-user");
  const payloads = (uid) => ({
    media: {
      kind: "media",
      media: { type: "image", src: "https://example.com/photo.jpg" },
      context: "spot",
      spotId: "public-spot",
      targetId: "public-spot",
      reason: "person did not consent",
      comment: "",
      user: { uid },
      createdAt: new Date(),
    },
    spot: {
      spot: { id: "public-spot", name: "Public Spot" },
      reason: "torn down",
      user: { uid },
      createdAt: new Date(),
    },
    profile: {
      reportedUser: { uid: "other", display_name: "Other" },
      reason: "other",
      comment: "Suspicious profile.",
      user: { uid },
      createdAt: Timestamp.now(),
    },
  });
  const writes = (client, suffix) => {
    const data = payloads(client.uid);
    return [
      ["root media report", () => setDoc(doc(client.db, `reports/media-${suffix}`), data.media)],
      ["legacy media report", () => setDoc(doc(client.db, `media_reports/legacy-${suffix}`), data.media)],
      ["Spot report", () => setDoc(doc(client.db, `spots/public-spot/reports/spot-${suffix}`), data.spot)],
      ["profile report", () => addDoc(collection(client.db, "user_reports"), data.profile)],
    ];
  };
  for (const [label, write] of writes(fullAccount, "full-account")) {
    await assertAllowed(`full account writes a ${label}`, write);
  }
  for (const [label, write] of writes(anonymousAccount, "anonymous-account")) {
    await assertDenied(`anonymous account cannot write a ${label}`, write);
  }
}

async function testReportPrivacy(anon, owner, other, adminUser) {
  const spotReport = {
    spot: { id: "public-spot", name: "Public Spot" },
    reason: "torn down",
    user: { uid: "owner", display_name: "Owner" },
    createdAt: new Date(),
  };
  const spotReportRef = doc(
    owner.db,
    "spots/public-spot/reports/private-report"
  );
  await assertAllowed("owner creates spot report before privacy migration", () =>
    setDoc(spotReportRef, spotReport)
  );
  await assertAllowed("spot report remains readable before warning migration", () =>
    getDoc(doc(other.db, "spots/public-spot/reports/private-report"))
  );
  await adminDb.doc("maintenance/spot-report-privacy").set({
    completed: true,
  });
  await assertDenied("reporter cannot read raw report after migration", () =>
    getDoc(spotReportRef)
  );
  await assertDenied("other user cannot read spot report", () =>
    getDoc(doc(other.db, "spots/public-spot/reports/private-report"))
  );
  await assertDenied("anonymous cannot read spot report", () =>
    getDoc(doc(anon.db, "spots/public-spot/reports/private-report"))
  );
  await assertAllowed("admin reads spot report", () =>
    getDoc(doc(adminUser.db, "spots/public-spot/reports/private-report"))
  );

  const mediaReport = {
    kind: "media",
    media: { type: "image", src: "https://example.com/image.jpg" },
    reason: "unsafe",
    comment: "",
    user: { uid: "owner", display_name: "Owner" },
    createdAt: new Date(),
  };
  await assertAllowed("owner creates root media report", () =>
    setDoc(doc(owner.db, "reports/media-report"), mediaReport)
  );
  await assertAllowed("legacy client includes its authenticated account email", () =>
    setDoc(doc(owner.db, "media_reports/legacy-authenticated-report"), {
      ...mediaReport,
      user: {
        uid: "owner",
        email: "owner@example.com",
      },
    })
  );
  await assertDenied("authenticated reporter cannot spoof report email", () =>
    setDoc(doc(owner.db, "reports/spoofed-email"), {
      ...mediaReport,
      user: {
        uid: "owner",
        email: "victim@example.com",
      },
    })
  );
  // Guests must use the submitMediaReport callable and its App Check gate.
  await assertDenied("guest cannot write a serious media report directly", () =>
    setDoc(doc(anon.db, "reports/anonymous-media-report"), {
      ...mediaReport,
      reason: "person did not consent",
      user: {
        email: "reporter@example.com",
      },
    })
  );
  await assertDenied("guest cannot write a legacy media report directly", () =>
    setDoc(doc(anon.db, "media_reports/anonymous-legacy-report"), {
      ...mediaReport,
      reason: "person did not consent",
      user: {
        email: "reporter@example.com",
      },
    })
  );
  await assertDenied("guest cannot create a media quality report", () =>
    setDoc(doc(anon.db, "reports/anonymous-quality-report"), {
      ...mediaReport,
      reason: "duplicate",
      user: {
        email: "reporter@example.com",
      },
    })
  );
  await assertDenied("non-admin cannot read root media report", () =>
    getDoc(doc(owner.db, "reports/media-report"))
  );
  await assertAllowed("admin reads root media report", () =>
    getDoc(doc(adminUser.db, "reports/media-report"))
  );
  await assertAllowed("admin collection group includes root and nested reports", async () => {
    const reports = await getDocs(collectionGroup(adminUser.db, "reports"));
    const paths = reports.docs.map((item) => item.ref.path);
    assert.ok(paths.includes("reports/media-report"));
    assert.ok(paths.includes("spots/public-spot/reports/private-report"));
  });
}

async function testQueriesDoNotBypassRules(owner, other) {
  await assertAllowed("owner private data query", async () => {
    const snapshot = await getDocs(collection(owner.db, "users/owner/private_data"));
    assert.equal(snapshot.size, 1);
  });
  await assertDenied("other user private data query", () =>
    getDocs(collection(other.db, "users/owner/private_data"))
  );
}

async function testNotificationRegistrationGuards(anon, owner, other, adminUser) {
  const registration = {
    token: "valid-fcm-registration-token-for-rules-test",
    platform: "android",
    app_version: "1.2.0",
    locale: "en",
    permission_state: "granted",
    enabled: true,
    created_at_raw_ms: Date.now(),
    last_seen_at_raw_ms: Date.now(),
  };
  const ownerPath = "users/owner/notification_registrations/device-1";

  await assertAllowed("owner creates notification registration", () =>
    setDoc(doc(owner.db, ownerPath), registration)
  );
  await assertAllowed("owner reads notification registration", () =>
    getDoc(doc(owner.db, ownerPath))
  );
  await assertDenied("other user reads notification registration", () =>
    getDoc(doc(other.db, ownerPath))
  );
  await assertDenied("admin reads user notification registration", () =>
    getDoc(doc(adminUser.db, ownerPath))
  );
  await assertDenied("anonymous creates notification registration", () =>
    setDoc(doc(anon.db, "users/owner/notification_registrations/anon"), registration)
  );
  await assertDenied("owner creates malformed notification registration", () =>
    setDoc(doc(owner.db, "users/owner/notification_registrations/bad"), {
      ...registration,
      platform: "desktop",
    })
  );
  await assertDenied("clients read notification intents", () =>
    getDoc(doc(owner.db, "notification_intents/private-intent"))
  );
  await assertDenied("clients create notification intents", () =>
    setDoc(doc(owner.db, "notification_intents/forged-intent"), {
      recipient_uid: "owner",
    })
  );

  const notificationPath = "users/owner/notifications/notification-1";
  await assertAllowed("owner reads in-app notification", () =>
    getDoc(doc(owner.db, notificationPath))
  );
  await assertAllowed("owner lists in-app notifications", () =>
    getDocs(collection(owner.db, "users/owner/notifications"))
  );
  await assertAllowed("owner marks in-app notification read", () =>
    updateDoc(doc(owner.db, notificationPath), { read_at_raw_ms: Date.now() })
  );
  await assertAllowed("owner dismisses in-app notification", () =>
    updateDoc(doc(owner.db, notificationPath), {
      dismissed_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("other user reads in-app notification", () =>
    getDoc(doc(other.db, notificationPath))
  );
  await assertDenied("admin reads user in-app notification", () =>
    getDoc(doc(adminUser.db, notificationPath))
  );
  await assertDenied("anonymous reads in-app notification", () =>
    getDoc(doc(anon.db, notificationPath))
  );
  await assertDenied("owner changes server-owned notification fields", () =>
    updateDoc(doc(owner.db, notificationPath), { active: false })
  );
  await assertDenied("owner creates in-app notification", () =>
    setDoc(doc(owner.db, "users/owner/notifications/forged"), {
      active: true,
      read_at_raw_ms: Date.now(),
    })
  );
  await assertDenied("owner deletes in-app notification", () =>
    deleteDoc(doc(owner.db, notificationPath))
  );
}

async function cleanupApps() {
  await Promise.all(apps.map((app) => deleteApp(app)));
}

/**
 * A suspended account (moderation, or an under-13 hold) adds no data: it can
 * read and delete its data but adds none, private data included. It may
 * still record its app language and switch a device's notifications off.
 */
async function testSuspendedAccount() {
  const suspended = await createClient("suspended");
  const active = await createClient("active-user");
  await adminDb.doc("users/suspended").set({
    display_name: "Suspended",
    moderation_state: { status: "suspended", applied_at: admin.firestore.Timestamp.now() },
  });
  await adminDb.doc("users/active-user").set({ display_name: "Active" });
  await adminDb.doc("users/suspended/private_data/main").set({ bookmarks: ["a"] });
  await adminDb.doc("users/suspended/check_ins/old").set({ spot_id: "a" });

  const session = (uid) => ({ owner_id: uid, source: "manual", duration_minutes: 60 });
  await assertAllowed("active account logs a manual session", () =>
    setDoc(doc(active.db, "users/active-user/session_records/s1"), session("active-user"))
  );
  await assertDenied("suspended account logs a manual session", () =>
    setDoc(doc(suspended.db, "users/suspended/session_records/s1"), session("suspended"))
  );
  await assertAllowed("active account saves a private check-in", () =>
    setDoc(doc(active.db, "users/active-user/check_ins/c1"), { spot_id: "a" })
  );
  await assertDenied("suspended account saves a private check-in", () =>
    setDoc(doc(suspended.db, "users/suspended/check_ins/c1"), { spot_id: "a" })
  );
  await assertDenied("suspended account writes a log entry", () =>
    setDoc(doc(suspended.db, "users/suspended/log_entries/l1"), { owner_id: "suspended" })
  );
  await assertDenied("suspended account follows a community", () =>
    setDoc(doc(suspended.db, "users/suspended/community_follows/ch"), {
      community_key: "ch",
      scope: "country",
      display_name: "Switzerland",
      canonical_path: "/map/communities/ch",
      time_created: Timestamp.now(),
      time_created_raw_ms: Date.now(),
    })
  );
  await assertAllowed("active account saves a bookmark", () =>
    setDoc(doc(active.db, "users/active-user/private_data/main"), { bookmarks: ["a"] }, { merge: true })
  );
  await assertDenied("suspended account saves a bookmark", () =>
    setDoc(doc(suspended.db, "users/suspended/private_data/main"), { bookmarks: ["a", "b"] }, { merge: true })
  );
  await assertAllowed("suspended account records its app language", () =>
    setDoc(doc(suspended.db, "users/suspended/private_data/main"), { ui_locale: "de" }, { merge: true })
  );
  await assertAllowed("suspended account reads its own data", () =>
    getDoc(doc(suspended.db, "users/suspended/private_data/main"))
  );
  await assertAllowed("suspended account deletes its own check-in", () =>
    deleteDoc(doc(suspended.db, "users/suspended/check_ins/old"))
  );

  const registration = {
    token: "valid-fcm-registration-token-for-suspended-test",
    platform: "ios",
    app_version: "1.3.0",
    locale: "de",
    permission_state: "granted",
    enabled: true,
    created_at_raw_ms: Date.now(),
    last_seen_at_raw_ms: Date.now(),
  };
  await assertDenied("suspended account registers a device for notifications", () =>
    setDoc(doc(suspended.db, "users/suspended/notification_registrations/d1"), registration)
  );
  await assertAllowed("suspended account switches a device off", () =>
    setDoc(doc(suspended.db, "users/suspended/notification_registrations/d1"), {
      ...registration,
      enabled: false,
      disabled_reason: "signed_out",
    })
  );
}

/**
 * Following and being followed are for people aged 16 and over. A known age
 * under 16 (declared, or from Apple or Google) blocks follows and follow
 * requests in both directions; an account without a known range keeps them.
 */
async function testFollowsNeedSixteen() {
  const teen = await createClient("teen-15");
  const storeTeen = await createClient("store-teen");
  const older = await createClient("teen-16");
  const undeclared = await createClient("undeclared");
  const adultPrivate = await createClient("adult-private");

  const declared = (band) => ({
    age_declaration: { band, source: "pkspot_self_declaration", declared_at_raw_ms: 1, version: 1 },
  });
  await Promise.all([
    adminDb.doc("users/teen-15").set({ display_name: "Teen", account_privacy: "private" }),
    adminDb.doc("user_age/teen-15").set(declared("13_to_15")),
    // A profile from before the private default: only the age stops a follow.
    adminDb.doc("users/teen-open").set({ display_name: "Teen open" }),
    adminDb.doc("user_age/teen-open").set(declared("13_to_15")),
    adminDb.doc("users/store-teen").set({
      display_name: "Store teen",
      age_policy: { source: "android_play_age_signals", age_band: "13_to_15" },
    }),
    adminDb.doc("user_age/store-teen").set(declared("18_plus")),
    adminDb.doc("users/teen-16").set({ display_name: "Sixteen" }),
    adminDb.doc("user_age/teen-16").set(declared("16_to_17")),
    adminDb.doc("users/undeclared").set({ display_name: "Undeclared" }),
    adminDb.doc("users/adult-public").set({ display_name: "Adult public" }),
    adminDb.doc("user_age/adult-public").set(declared("18_plus")),
    adminDb.doc("users/adult-private").set({ display_name: "Adult private", account_privacy: "private" }),
    adminDb.doc("user_age/adult-private").set(declared("18_plus")),
    // Follows and requests from before the range was declared.
    adminDb.doc("users/teen-15/following/adult-public").set({ display_name: "Adult public" }),
    adminDb.doc("users/adult-public/followers/teen-15").set({ display_name: "Teen" }),
    adminDb.doc("users/adult-private/follow_requests/teen-15").set({ display_name: "Teen" }),
    adminDb.doc("users/teen-15/follow_requests/teen-16").set({ display_name: "Sixteen" }),
    adminDb.doc("users/adult-private/follow_requests/teen-16").set({ display_name: "Sixteen" }),
  ]);

  const edge = (display_name) => ({
    display_name,
    start_following: Timestamp.now(),
    start_following_raw_ms: Date.now(),
  });
  const request = (display_name) => ({
    display_name,
    requested_at: Timestamp.now(),
    requested_at_raw_ms: Date.now(),
  });

  await assertAllowed("a 16 to 17 account follows a public account", () =>
    setDoc(doc(older.db, "users/teen-16/following/adult-public"), edge("Adult public"))
  );
  await assertAllowed("a 16 to 17 account writes its follower edge", () =>
    setDoc(doc(older.db, "users/adult-public/followers/teen-16"), edge("Sixteen"))
  );
  await assertAllowed("an account without a range still follows (older apps)", () =>
    setDoc(doc(undeclared.db, "users/undeclared/following/adult-public"), edge("Adult public"))
  );
  await assertAllowed("an account without a range writes its follower edge", () =>
    setDoc(doc(undeclared.db, "users/adult-public/followers/undeclared"), edge("Undeclared"))
  );

  for (const [client, uid, label] of [
    [teen, "teen-15", "a declared 13 to 15 account"],
    [storeTeen, "store-teen", "an account a store reports as 13 to 15"],
  ]) {
    await assertDenied(`${label} cannot follow a public account`, () =>
      setDoc(doc(client.db, `users/${uid}/following/adult-public`), edge("Adult public"))
    );
    await assertDenied(`${label} cannot write a follower edge`, () =>
      setDoc(doc(client.db, `users/adult-public/followers/${uid}`), edge("Teen"))
    );
    await assertDenied(`${label} cannot request to follow a private account`, () =>
      setDoc(doc(client.db, `users/adult-private/follow_requests/${uid}`), request("Teen"))
    );
  }

  await assertDenied("nobody can request to follow an under-16 account", () =>
    setDoc(doc(older.db, "users/teen-15/follow_requests/teen-16"), request("Sixteen"))
  );
  await assertDenied("nobody can follow an under-16 account whose profile is not private", () =>
    setDoc(doc(older.db, "users/teen-16/following/teen-open"), edge("Teen open"))
  );
  await assertDenied("nobody can write a follower edge on an under-16 account", () =>
    setDoc(doc(older.db, "users/teen-open/followers/teen-16"), edge("Sixteen"))
  );

  // Requests from before the range was declared cannot be approved.
  await assertDenied("an under-16 account cannot approve a follow request (following edge)", () =>
    setDoc(doc(teen.db, "users/teen-16/following/teen-15"), edge("Teen"))
  );
  await assertDenied("an under-16 account cannot approve a follow request (follower edge)", () =>
    setDoc(doc(teen.db, "users/teen-15/followers/teen-16"), edge("Sixteen"))
  );
  await assertDenied("a request an under-16 account sent cannot be approved (following edge)", () =>
    setDoc(doc(adultPrivate.db, "users/teen-15/following/adult-private"), edge("Adult private"))
  );
  await assertDenied("a request an under-16 account sent cannot be approved (follower edge)", () =>
    setDoc(doc(adultPrivate.db, "users/adult-private/followers/teen-15"), edge("Teen"))
  );
  await assertAllowed("a request from a 16 to 17 account is approved (following edge)", () =>
    setDoc(doc(adultPrivate.db, "users/teen-16/following/adult-private"), edge("Adult private"))
  );
  await assertAllowed("a request from a 16 to 17 account is approved (follower edge)", () =>
    setDoc(doc(adultPrivate.db, "users/adult-private/followers/teen-16"), edge("Sixteen"))
  );

  // Removing is always allowed.
  await assertAllowed("an under-16 account unfollows", () =>
    deleteDoc(doc(teen.db, "users/teen-15/following/adult-public"))
  );
  await assertAllowed("an under-16 account removes its follower edge", () =>
    deleteDoc(doc(teen.db, "users/adult-public/followers/teen-15"))
  );
  await assertAllowed("an under-16 account withdraws its follow request", () =>
    deleteDoc(doc(teen.db, "users/adult-private/follow_requests/teen-15"))
  );
  await assertAllowed("an under-16 account rejects a follow request", () =>
    deleteDoc(doc(teen.db, "users/teen-15/follow_requests/teen-16"))
  );
}

async function main() {
  console.log("Resetting Firestore emulator for rules security tests...");
  await resetEmulatorFirestore();
  await seedSecurityFixture();

  const anon = await createClient(null);
  const owner = await createClient("owner", "owner@example.com");
  const other = await createClient("other");
  const attacker = await createClient("attacker");
  const fresh = await createClient("fresh");
  const restricted = await createClient("restricted");
  const adult = await createClient("adult");
  const orgManager = await createClient("org-manager");
  const orgMember = await createClient("org-member");
  const adminUser = await createClient("admin");

  console.log("Running Firestore rules security tests...");
  await testPublicReadSurface(
    anon,
    owner,
    other,
    attacker,
    orgMember,
    adminUser
  );
  await testSpotWriteGuards(anon, owner, other, adminUser);
  await testOrganizationGuards(anon, owner, other, adminUser);
  await testPrivateOrganizationReviewEdits({
    anon,
    owner,
    other,
    adminUser,
    stranger: attacker,
    secondReviewer: await createClient("wpf-reviewer"),
    orgMember,
  });
  await testUserPrivacyAndPrivilegeEscalation(anon, owner, other, fresh, attacker);
  await testPublicUserProfileGuards(anon, adult, restricted, adminUser);
  await testAgeSelfDeclarationGuards(anon, owner, adminUser);
  await testUserReportGuards(anon, owner, other);
  await testAgePolicyParticipationGuards(restricted);
  await testReadOnlyBackendCollections(owner, adminUser);
  await testCommunityEditGuards(anon, owner, other, restricted, adminUser);
  await testContactMessageGuards(anon, owner, other);
  await testEventWriteGuards(owner, other, orgManager, adminUser);
  await testEventRsvpPrivacy(anon, owner, other, adminUser);
  await testEventLiveUpdateGuards(anon, owner, other, adminUser);
  await testPostAndImportGuards(anon, owner, other, adminUser);
  await testChallengeVisibility(anon, owner, other);
  await testReportPrivacy(anon, owner, other, adminUser);
  await testAnonymousAccountReports();
  await testQueriesDoNotBypassRules(owner, other);
  await testNotificationRegistrationGuards(anon, owner, other, adminUser);
  await testUserProfilePrivacyCutover(anon, owner, other, adminUser);
  await testSuspendedAccount();
  await testFollowsNeedSixteen();

  console.log("Firestore rules security tests passed.");
}

main()
  .then(async () => {
    await cleanupApps();
    await admin.app().delete();
  })
  .catch(async (error) => {
    console.error(error);
    await cleanupApps();
    await admin.app().delete();
    process.exit(1);
  });
