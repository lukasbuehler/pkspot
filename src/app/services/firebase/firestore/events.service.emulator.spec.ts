import { TestBed } from "@angular/core/testing";
import {
  FirebaseApp,
  deleteApp,
  initializeApp,
} from "firebase/app";
import {
  Auth,
  connectAuthEmulator,
  getAuth,
  signInAnonymously,
  signOut,
} from "firebase/auth";
import {
  Firestore,
  Timestamp,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getFirestore,
  initializeFirestore,
  memoryLocalCache,
  setDoc,
} from "firebase/firestore";
import * as admin from "firebase-admin";
import { BehaviorSubject, Observable } from "rxjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnalyticsService } from "../../analytics.service";
import { AssetUrlService } from "../../asset-url.service";
import { ConsentService } from "../../consent.service";
import { PlatformService } from "../../platform.service";
import { AuthenticationService } from "../authentication.service";
import { FirestoreAdapterService } from "../firestore-adapter.service";
import {
  FIREBASE_APP,
  FIREBASE_FIRESTORE,
} from "../firebase-client.providers";
import { EventId } from "../../../../db/schemas/EventSchema";
import { MediaSchema } from "../../../../db/schemas/Media";
import { MediaType } from "../../../../db/models/Interfaces";
import { EventsService } from "./events.service";

const firestoreHost = process.env["FIRESTORE_EMULATOR_HOST"];
const authHost = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
const runWithEmulator = firestoreHost && authHost ? describe : describe.skip;
/**
 * Trigger-driven fields can lag well behind the write on a busy emulator: in
 * CI the full suite queues over a thousand trigger runs before this file, and
 * the emulator runs them one by one. Poll for up to 30 s (120 × 250 ms).
 */
const TRIGGER_WAIT_ATTEMPTS = 120;
// Test budgets cover up to five sequential trigger waits on a busy emulator.
const rsvpIntegrationTimeoutMs = 180_000;
const eventTypesenseIntegrationTimeoutMs = 180_000;
let adminApp: admin.app.App | undefined;

function adminDb(): admin.firestore.Firestore {
  if (!adminApp) {
    adminApp = admin.initializeApp({
      projectId: process.env["GCLOUD_PROJECT"] || "demo-pkspot",
    });
  }
  return admin.firestore(adminApp);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function waitForRsvpCounts(
  eventId: string,
  expected: {
    going: number;
    interested: number;
    notgoing: number;
    total: number;
  },
): Promise<void> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const counts = snapshot.data()?.["rsvp_counts"];
    if (
      counts?.going === expected.going &&
      counts?.interested === expected.interested &&
      counts?.notgoing === expected.notgoing &&
      counts?.total === expected.total
    ) {
      return;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for RSVP counts on events/${eventId}`);
}

async function waitForSpotEventPreview(
  spotId: string,
  eventId: string,
  isReady: (preview: admin.firestore.DocumentData) => boolean,
): Promise<admin.firestore.DocumentData> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`spots/${spotId}`).get();
    const previews = snapshot.data()?.["upcoming_events"];
    const preview = Array.isArray(previews)
      ? previews.find((candidate) => candidate?.id === eventId)
      : undefined;
    if (preview && isReady(preview)) return preview;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for the copy of ${eventId} on spots/${spotId}`,
  );
}

async function waitForSpotEventRsvpCounts(
  spotId: string,
  eventId: string,
  expectedGoing: number,
): Promise<void> {
  await waitForSpotEventPreview(
    spotId,
    eventId,
    (preview) => preview["rsvp_counts"]?.going === expectedGoing,
  );
}

async function waitForNotificationIntent(
  intentId: string,
  status: "pending" | "cancelled",
): Promise<admin.firestore.DocumentData> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb()
      .doc(`notification_intents/${intentId}`)
      .get();
    if (snapshot.data()?.["status"] === status) {
      return snapshot.data()!;
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for notification_intents/${intentId} to become ${status}`,
  );
}

async function waitForInAppNotification(
  userId: string,
  notificationId: string,
  active: boolean,
): Promise<admin.firestore.DocumentData> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb()
      .doc(`users/${userId}/notifications/${notificationId}`)
      .get();
    if (snapshot.data()?.["active"] === active) return snapshot.data()!;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for users/${userId}/notifications/${notificationId} to become active=${active}`,
  );
}

async function waitForEventTypesenseFields(eventId: string): Promise<void> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const data = snapshot.data();
    if (
      data?.["start_seconds"] === 1_780_311_600 &&
      data?.["end_seconds"] === 1_780_318_800 &&
      data?.["promo_starts_at_seconds"] === 1_779_793_200 &&
      data?.["bounds_radius_m"] > 0 &&
      data?.["promo_region_radius_m"] === 150_000 &&
      data?.["location"] instanceof admin.firestore.GeoPoint &&
      data?.["bounds_center"] instanceof admin.firestore.GeoPoint &&
      data?.["promo_region_center"] instanceof admin.firestore.GeoPoint &&
      data?.["start"] instanceof admin.firestore.Timestamp &&
      data?.["end"] instanceof admin.firestore.Timestamp &&
      data?.["promo_starts_at"] instanceof admin.firestore.Timestamp &&
      data?.["has_organization"] === true &&
      data?.["has_venue_spot"] === true &&
      data?.["venue_spot_count"] === 2 &&
      data?.["time_zone"] === "Europe/Zurich"
    ) {
      return;
    }
    await sleep(250);
  }
  throw new Error(`Timed out waiting for event helper fields on events/${eventId}`);
}

async function waitForNoAreaEventBounds(eventId: string): Promise<void> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const data = snapshot.data();
    if (
      data?.["bounds_radius_m"] > 0 &&
      data?.["bounds_center"] instanceof admin.firestore.GeoPoint &&
      data?.["bounds"]?.north === 47.2418983544606 &&
      data?.["bounds"]?.south === 47.2395741198416 &&
      data?.["bounds"]?.east === 8.73119948180532 &&
      data?.["bounds"]?.west === 8.729841149520867
    ) {
      return;
    }
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for no-area event bounds on events/${eventId}`,
  );
}

async function waitForEventField(
  eventId: string,
  field: string,
  expected: unknown,
): Promise<admin.firestore.DocumentData> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    if (snapshot.data()?.[field] === expected) return snapshot.data()!;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for events/${eventId}.${field} to equal ${String(expected)}`,
  );
}

async function waitForEventDiscovery(
  eventId: string,
  exists: boolean,
  matches: (data: admin.firestore.DocumentData | undefined) => boolean = () => true,
): Promise<admin.firestore.DocumentData | undefined> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`event_discovery/${eventId}`).get();
    const data = snapshot.data();
    if (snapshot.exists === exists && matches(data)) return data;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for event_discovery/${eventId} exists=${exists}`,
  );
}

async function waitForMaintenanceStatus(
  documentId: string,
  status: "DONE" | "DONE_WITH_ERRORS" | "ERROR",
): Promise<admin.firestore.DocumentData> {
  for (let attempt = 0; attempt < TRIGGER_WAIT_ATTEMPTS; attempt += 1) {
    const snapshot = await adminDb().doc(`maintenance/${documentId}`).get();
    if (snapshot.data()?.["status"] === status) return snapshot.data()!;
    await sleep(250);
  }
  throw new Error(
    `Timed out waiting for maintenance/${documentId} to become ${status}`,
  );
}

function parseHostPort(value: string): [string, number] {
  const [host, portValue] = value.split(":");
  const port = Number(portValue);
  if (!host || !Number.isInteger(port)) {
    throw new Error(`Invalid emulator host: ${value}`);
  }
  return [host, port];
}

runWithEmulator("EventsService emulator integration", () => {
  let app: FirebaseApp;
  let service: EventsService;
  let auth: Auth;
  let firestore: Firestore;
  const authState$ = new BehaviorSubject<{ uid: string } | null>(null);
  const authService = {
    waitForAuthorizationState: async () => undefined,
    user: { uid: null as string | null, data: { isAdmin: false } },
    authState$: authState$ as Observable<{ uid: string } | null>,
  };

  beforeEach(async () => {
    authService.user.data.isAdmin = false;
    const projectId = process.env["GCLOUD_PROJECT"] || "demo-pkspot";
    const appName = `events-service-emulator-${Date.now()}-${Math.random()}`;
    const [firestoreEmulatorHost, firestorePort] = parseHostPort(firestoreHost!);
    const [authEmulatorHost, authPort] = parseHostPort(authHost!);
    app = initializeApp(
      {
        apiKey: "demo-api-key",
        authDomain: `${projectId}.firebaseapp.com`,
        projectId,
      },
      appName,
    );
    auth = getAuth(app);
    connectAuthEmulator(auth, `http://${authEmulatorHost}:${authPort}`, {
      disableWarnings: true,
    });
    try {
      firestore = initializeFirestore(app, { localCache: memoryLocalCache() });
    } catch {
      firestore = getFirestore(app);
    }
    connectFirestoreEmulator(firestore, firestoreEmulatorHost, firestorePort);

    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      providers: [
        { provide: FIREBASE_APP, useValue: app },
        { provide: FIREBASE_FIRESTORE, useValue: firestore },
        EventsService,
        FirestoreAdapterService,
        {
          provide: AuthenticationService,
          useValue: authService,
        },
        {
          provide: AssetUrlService,
          useValue: { resolveEventAssetUrls: (event: unknown) => event },
        },
        {
          provide: ConsentService,
          useValue: {
            hasConsent: () => true,
            executeWithConsent: (fn: () => unknown) => Promise.resolve(fn()),
            executeWhenConsent: (fn: () => unknown) => Promise.resolve(fn()),
            consentGranted$: new BehaviorSubject(true).asObservable(),
            isSSR: () => false,
            isBrowser: () => true,
          },
        },
        { provide: AnalyticsService, useValue: { trackEvent: () => undefined } },
        {
          provide: PlatformService,
          useValue: {
            isNative: () => false,
            isWeb: () => true,
            getPlatform: () => "web",
            getAppType: () => "web",
          },
        },
      ],
    }).compileComponents();

    const credential = await TestBed.runInInjectionContext(() =>
      signInAnonymously(auth),
    );
    authService.user.uid = credential.user.uid;
    authState$.next({ uid: credential.user.uid });
    service = TestBed.inject(EventsService);
  });

  afterEach(async () => {
    authState$.next(null);
    authService.user.uid = null;
    if (auth) {
      await TestBed.runInInjectionContext(() => signOut(auth)).catch(
        () => undefined,
      );
    }
    if (app) {
      await TestBed.runInInjectionContext(() => deleteApp(app)).catch(
        () => undefined,
      );
    }
    TestBed.resetTestingModule();
  });

  it("allows only administrators to create canonical events", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    const eventId = `create-policy-${uid}`;
    const eventData = {
      name: "Create policy event",
      owner: { type: "user", user_id: uid },
      created_by: { uid },
      published: true,
      time_created: Timestamp.now(),
      time_updated: Timestamp.now(),
    };

    await expect(
      TestBed.runInInjectionContext(() =>
        setDoc(doc(firestore, `events/${eventId}`), eventData),
      ),
    ).rejects.toMatchObject({ code: "permission-denied" });

    await adminDb().doc(`users/${uid}`).set({ is_admin: true });
    authService.user.data.isAdmin = true;

    await expect(
      TestBed.runInInjectionContext(() =>
        setDoc(doc(firestore, `events/${eventId}`), eventData),
      ),
    ).resolves.toBeUndefined();
    expect((await adminDb().doc(`events/${eventId}`).get()).exists).toBe(true);
  });

  it("writes, updates, and aggregates my RSVP through the real web Firestore adapter", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    const eventId = `rsvp-emulator-${uid}`;
    const rsvpPath = `events/${eventId}/rsvps/${uid}`;
    await adminDb()
      .doc(`events/${eventId}`)
      .set({
        name: "RSVP emulator event",
        location_raw: { lat: 47.3769, lng: 8.5417 },
        start: admin.firestore.Timestamp.fromDate(
          new Date("2026-06-01T10:00:00.000Z"),
        ),
        end: admin.firestore.Timestamp.fromDate(
          new Date("2026-06-01T12:00:00.000Z"),
        ),
        created_by: { uid },
      });

    await service.setMyRsvp(eventId, "going");

    const created = await TestBed.runInInjectionContext(() =>
      getDoc(doc(firestore, rsvpPath)),
    );
    expect(created.exists()).toBe(true);
    expect(created.data()).toEqual(
      expect.objectContaining({
        user_id: uid,
        event_id: eventId,
        rsvp: "going",
      }),
    );
    expect(created.data()?.["time_created"]?.toDate()).toBeInstanceOf(Date);
    expect(created.data()?.["time_updated"]?.toDate()).toBeInstanceOf(Date);
    await waitForRsvpCounts(eventId, {
      going: 1,
      interested: 0,
      notgoing: 0,
      total: 1,
    });

    await service.setMyRsvp(eventId, "interested");

    const updated = await TestBed.runInInjectionContext(() =>
      getDoc(doc(firestore, rsvpPath)),
    );
    expect(updated.data()).toEqual(
      expect.objectContaining({
        user_id: uid,
        event_id: eventId,
        rsvp: "interested",
      }),
    );
    expect(updated.data()?.["time_created"]?.toDate()).toBeInstanceOf(Date);
    expect(updated.data()?.["time_updated"]?.toDate()).toBeInstanceOf(Date);
    await waitForRsvpCounts(eventId, {
      going: 0,
      interested: 1,
      notgoing: 0,
      total: 1,
    });
  }, rsvpIntegrationTimeoutMs);

  it("propagates RSVP aggregates into Spot upcoming-event previews", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    const suffix = `${Date.now()}-${uid}`;
    const eventId = `spot-rsvp-event-${suffix}`;
    const spotId = `spot-rsvp-preview-${suffix}`;
    await adminDb().doc(`spots/${spotId}`).set({
      name: { en: "RSVP preview Spot" },
      location_raw: { lat: 47.3769, lng: 8.5417 },
    });
    await adminDb().doc(`events/${eventId}`).set({
      name: "Spot RSVP preview event",
      spot_ids: [spotId],
      location_raw: { lat: 47.3769, lng: 8.5417 },
      start: admin.firestore.Timestamp.fromDate(
        new Date("2027-06-01T10:00:00.000Z"),
      ),
      end: admin.firestore.Timestamp.fromDate(
        new Date("2027-06-01T12:00:00.000Z"),
      ),
      visibility: "public",
      publication_state: "published",
      published: true,
    });

    await service.setMyRsvp(eventId, "going");
    await waitForRsvpCounts(eventId, {
      going: 1,
      interested: 0,
      notgoing: 0,
      total: 1,
    });
    await waitForSpotEventRsvpCounts(spotId, eventId, 1);

    const previews = (await adminDb().doc(`spots/${spotId}`).get()).data()?.[
      "upcoming_events"
    ];
    const preview = Array.isArray(previews)
      ? previews.find(
          (candidate: { id?: string }) => candidate.id === eventId,
        )
      : undefined;
    expect(preview?.rsvp_counts).toMatchObject({
      going: 1,
      interested: 0,
      notgoing: 0,
      total: 1,
    });
  }, rsvpIntegrationTimeoutMs);

  it("updates an RSVP written by a notification action from interested to going", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    const eventId = `notification-action-rsvp-${uid}`;
    const rsvpPath = `events/${eventId}/rsvps/${uid}`;
    const now = admin.firestore.Timestamp.now();
    await adminDb().doc(`events/${eventId}`).set({
      name: "Notification action RSVP event",
      published: true,
      start: admin.firestore.Timestamp.fromDate(
        new Date("2026-08-29T10:00:00.000Z"),
      ),
      end: admin.firestore.Timestamp.fromDate(
        new Date("2026-08-30T18:00:00.000Z"),
      ),
    });
    await adminDb().doc(rsvpPath).set({
      user_id: uid,
      event_id: eventId,
      rsvp: "interested",
      time_created: now,
      time_updated: now,
      time_updated_raw_ms: 1,
    });

    await service.setMyRsvp(eventId, "going");

    const updated = await TestBed.runInInjectionContext(() =>
      getDoc(doc(firestore, rsvpPath)),
    );
    expect(updated.data()).toEqual(
      expect.objectContaining({
        user_id: uid,
        event_id: eventId,
        rsvp: "going",
        time_updated_raw_ms: expect.any(Number),
      }),
    );
    const updatedData = updated.data() as {
      time_updated: { toMillis: () => number };
      time_updated_raw_ms: number;
    };
    expect(updatedData.time_updated_raw_ms).toBe(
      updatedData.time_updated.toMillis(),
    );
    expect(updatedData.time_updated_raw_ms).not.toBe(1);
  });

  it("creates and cancels a two-hour reminder intent from my RSVP", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    const eventId = `notification-rsvp-${uid}`;
    const intentId = `event_reminder_${eventId}_${uid}`;
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await adminDb().doc(`users/${uid}/private_data/main`).set({
      notification_preferences: { event_reminders: true },
    });
    await adminDb().doc(`events/${eventId}`).set({
      name: "Notification reminder event",
      slug: "notification-reminder-event",
      published: true,
      start: admin.firestore.Timestamp.fromDate(start),
      end: admin.firestore.Timestamp.fromDate(
        new Date(start.getTime() + 2 * 60 * 60 * 1000),
      ),
    });

    await service.setMyRsvp(eventId, "going");

    const pending = await waitForNotificationIntent(intentId, "pending");
    expect(pending).toEqual(
      expect.objectContaining({
        recipient_uid: uid,
        type: "event_reminder",
        path: "/events/notification-reminder-event",
        channel_id: "event_reminders",
        attempts: 0,
      }),
    );
    expect(pending["send_after"].toMillis()).toBe(
      start.getTime() - 2 * 60 * 60 * 1000,
    );
    const visibleReminder = await waitForInAppNotification(uid!, intentId, true);
    expect(visibleReminder).toEqual(
      expect.objectContaining({
        type: "event_reminder",
        available_at_raw_ms: start.getTime() - 2 * 60 * 60 * 1000,
        expires_at_raw_ms: start.getTime() + 24 * 60 * 60 * 1000,
      }),
    );

    await service.clearMyRsvp(eventId);
    const cancelled = await waitForNotificationIntent(intentId, "cancelled");
    expect(cancelled["failure_reason"]).toBe("rsvp_removed");
    await waitForInAppNotification(uid!, intentId, false);
  }, rsvpIntegrationTimeoutMs);

  it("toggles livestream status through the real client write and discovery projection", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    authService.user.data.isAdmin = true;
    await adminDb().doc(`users/${uid}`).set({ is_admin: true });
    const eventId = `livestream-toggle-${uid}`;
    const media = [{
      type: "video",
      src: "https://youtu.be/uG9SCwcHA7k",
      isInStorage: false,
    }];
    await adminDb().doc(`events/${eventId}`).set({
      name: "Broadcast integration",
      start: admin.firestore.Timestamp.now(),
      end: admin.firestore.Timestamp.fromMillis(Date.now() + 3600000),
      published: true,
      publication_state: "published",
      visibility: "public",
      notification_policy: "none",
      media,
    });
    for (const live of [true, false]) {
      await service.updateEvent(eventId, { livestream_live: live });
      const stored = (await adminDb().doc(`events/${eventId}`).get()).data();
      expect(stored?.livestream_live).toBe(live);
      expect(stored?.media).toEqual(media);
      const projection = await waitForEventDiscovery(
        eventId,
        true,
        data => data?.livestream_live === live,
      );
      expect(projection?.livestream_live).toBe(live);
    }
  }, eventTypesenseIntegrationTimeoutMs);

  it("marks an event as free through the real client write, in search and on its Spot", async () => {
    const uid = authService.user.uid;
    authService.user.data.isAdmin = true;
    await adminDb().doc(`users/${uid}`).set({ is_admin: true });
    const eventId = `free-event-${uid}`;
    const spotId = `free-event-spot-${uid}`;
    await adminDb().doc(`spots/${spotId}`).set({
      name: { en: "Free event Spot" },
      location_raw: { lat: 47.3769, lng: 8.5417 },
    });
    await adminDb().doc(`events/${eventId}`).set({
      name: "Free event",
      spot_ids: [spotId],
      location_raw: { lat: 47.3769, lng: 8.5417 },
      start: admin.firestore.Timestamp.fromMillis(Date.now() + 3600000),
      end: admin.firestore.Timestamp.fromMillis(Date.now() + 7200000),
      time_zone: "Europe/Zurich",
      published: true,
      publication_state: "published",
      visibility: "public",
      notification_policy: "none",
      ticket_options: [
        {
          id: "day",
          label: "Day",
          description: "Stays on the event",
          price: { currency: "CHF", amount: 0 },
        },
      ],
    });

    await service.updateEvent(eventId, { is_free: true });

    expect(
      (await adminDb().doc(`events/${eventId}`).get()).data()?.["is_free"],
    ).toBe(true);
    const projection = await waitForEventDiscovery(
      eventId,
      true,
      (data) => data?.["is_free"] === true,
    );
    expect(projection?.["is_free"]).toBe(true);
    const copy = await waitForSpotEventPreview(
      spotId,
      eventId,
      (preview) => preview["is_free"] === true,
    );
    expect(copy).toMatchObject({ time_zone: "Europe/Zurich" });
    expect(copy["ticket_options"]).toEqual([
      { id: "day", label: "Day", price: { currency: "CHF", amount: 0 } },
    ]);
  }, eventTypesenseIntegrationTimeoutMs);

  it("persists uploaded event gallery images through the real web Firestore adapter", async () => {
    const uid = authService.user.uid;
    authService.user.data.isAdmin = true;
    await adminDb().doc(`users/${uid}`).set({ is_admin: true });
    const eventId = `gallery-emulator-${uid}` as EventId;
    const linked: MediaSchema = { type: MediaType.Video, src: "https://youtu.be/uG9SCwcHA7k", isInStorage: false };
    const hosted: MediaSchema = {
      type: MediaType.Image,
      src: "https://firebasestorage.googleapis.com/v0/b/demo-pkspot.appspot.com/o/event_media%2Fgallery.jpg?alt=media",
      isInStorage: true,
      origin: "user",
    };
    await adminDb().doc(`events/${eventId}`).set({
      name: "Gallery event",
      kind: "other",
      start: admin.firestore.Timestamp.fromDate(new Date("2026-06-01T10:00:00Z")),
      end: admin.firestore.Timestamp.fromDate(new Date("2026-06-01T12:00:00Z")),
      created_by: { uid },
      banner_src: "https://example.com/cover.jpg",
      media: [linked],
    });
    await service.updateEvent(eventId, { media: [linked, hosted] });
    const stored = (await adminDb().doc(`events/${eventId}`).get()).data();
    expect(stored?.media).toEqual([linked, hosted]);
    expect(stored?.banner_src).toBe("https://example.com/cover.jpg");
    const loaded = await service.getEventById(eventId);
    expect(loaded?.media).toEqual([linked, hosted]);
    await service.updateEvent(eventId, { media: [linked] });
    expect((await adminDb().doc(`events/${eventId}`).get()).data()?.media).toEqual([linked]);
  });

  it("updates event edit fields through the real web Firestore adapter", async () => {
    const uid = authService.user.uid;
    expect(uid).toBeTruthy();
    authService.user.data.isAdmin = true;
    await adminDb().doc(`users/${uid}`).set({ is_admin: true });

    const eventId = `event-edit-emulator-${uid}`;
    await adminDb()
      .doc(`events/${eventId}`)
      .set({
        name: "Editable emulator event",
        kind: "other",
        event_categories: ["jam", "other"],
        venue_string: "Old venue",
        locality_string: "Zurich, Switzerland",
        location_raw: { lat: 47.3769, lng: 8.5417 },
        start: admin.firestore.Timestamp.fromDate(
          new Date("2026-06-01T10:00:00.000Z"),
        ),
        end: admin.firestore.Timestamp.fromDate(
          new Date("2026-06-01T12:00:00.000Z"),
        ),
        created_by: { uid },
      });

    await service.updateEvent(eventId, {
      name: "Updated emulator event",
      event_categories: ["jam"],
      is_outdoor: false,
      venue_string: "New venue",
      locality_string: "Zurich, Switzerland",
      location_raw: { lat: 47.4, lng: 8.5 },
      start: Timestamp.fromDate(new Date("2026-06-02T10:00:00.000Z")),
      end: Timestamp.fromDate(new Date("2026-06-02T12:00:00.000Z")),
      area_polygon: [
        {
          area_name: "Main area",
          points: [
            { lat: 47.45, lng: 8.5 },
            { lat: 47.45, lng: 8.6 },
            { lat: 47.35, lng: 8.6 },
            { lat: 47.35, lng: 8.5 },
          ],
        },
      ],
      custom_markers: [
        {
          name: "Camp",
          location: { lat: 47.4, lng: 8.5 },
          icons: ["camping"],
        },
      ],
      event_categories: ["camp", "workshop"],
      program: {
        active_plan_id: "main",
        plans: [
          {
            id: "main",
            label: "Main program",
            kind: "main",
            items: [
              {
                id: "training",
                title: "Training",
                category: "workshop",
                start: Timestamp.fromDate(
                  new Date("2026-06-02T10:00:00.000Z"),
                ),
                spot_refs: [
                  { kind: "spot", id: "spot-a" },
                  { kind: "inline_spot", id: "main-stage" },
                ],
                spot_ref: { kind: "spot", id: "spot-a" },
              },
            ],
          },
        ],
      },
    });

    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const data = snapshot.data();

    expect(data).toEqual(
      expect.objectContaining({
        name: "Updated emulator event",
        event_categories: ["jam"],
        is_outdoor: false,
        venue_string: "New venue",
        location_raw: { lat: 47.4, lng: 8.5 },
        publication_state: "published",
        published: true,
        visibility: "public",
        schedule_mode: "single",
        lifecycle_status: "planned",
        priority: "normal",
        attendance: {
          social: "rsvp",
          admission: "none",
          eligibility: { type: "everyone" },
        },
        notification_policy: "all",
        event_categories: ["camp", "workshop"],
      }),
    );
    expect(data?.["start"]).toBeInstanceOf(admin.firestore.Timestamp);
    expect(data?.["end"]).toBeInstanceOf(admin.firestore.Timestamp);
    expect(data?.["time_updated"]).toBeInstanceOf(admin.firestore.Timestamp);
    expect(data?.["area_polygon"]).toEqual([
      {
        area_name: "Main area",
        points: [
          { lat: 47.45, lng: 8.5 },
          { lat: 47.45, lng: 8.6 },
          { lat: 47.35, lng: 8.6 },
          { lat: 47.35, lng: 8.5 },
        ],
      },
    ]);
    expect(data?.["program"].plans[0].items[0]).toEqual(
      expect.objectContaining({
        spot_refs: [
          { kind: "spot", id: "spot-a" },
          { kind: "inline_spot", id: "main-stage" },
        ],
        spot_ref: { kind: "spot", id: "spot-a" },
      }),
    );
    expect(
      data?.["program"].plans[0].items[0].start,
    ).toBeInstanceOf(admin.firestore.Timestamp);
  });

  it("normalizes event Typesense helper fields to Firestore runtime types", async () => {
    const eventId = `typesense-contract-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;

    await adminDb()
      .doc(`events/${eventId}`)
      .set({
        name: "Typesense contract event",
        venue_string: "Contract venue",
        locality_string: "Zurich, Switzerland",
        location: { latitude: 47.39732893509323, longitude: 8.548509576285669 },
        location_raw: { lat: 47.39732893509323, lng: 8.548509576285669 },
        start: { seconds: 1_780_311_600, nanoseconds: 0 },
        end: { seconds: 1_780_318_800, nanoseconds: 0 },
        promo_starts_at: { seconds: 1_779_793_200, nanoseconds: 0 },
        area_polygon: [
          {
            points: [
              { lat: 0, lng: -90 },
              { lat: 0, lng: 90 },
              { lat: 90, lng: -90 },
              { lat: 90, lng: 90 },
            ],
          },
          {
            area_name: "Main area",
            points: [
              { lat: 47.45, lng: 8.5 },
              { lat: 47.45, lng: 8.6 },
              { lat: 47.35, lng: 8.6 },
              { lat: 47.35, lng: 8.5 },
            ],
          },
        ],
        promo_region: {
          center: { lat: 46.8, lng: 8.2 },
          radius_m: 150_000,
        },
        organizer: {
          type: "organization",
          organization: {
            id: "org-a",
            name: "Organization A",
            slug: "org-a",
          },
        },
        spot_ids: ["spot-a", "spot-a"],
        inline_spots: [
          {
            id: "inline-a",
            name: "Inline venue spot",
            location: { lat: 47.4, lng: 8.55 },
          },
        ],
      });

    await waitForEventTypesenseFields(eventId);

    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const data = snapshot.data();

    expect(data?.["location"]).toBeInstanceOf(admin.firestore.GeoPoint);
    expect(data?.["bounds_center"]).toBeInstanceOf(admin.firestore.GeoPoint);
    expect(data?.["bounds_center"].latitude).toBeCloseTo(47.4, 6);
    expect(data?.["bounds_center"].longitude).toBeCloseTo(8.55, 6);
    expect(data?.["bounds"]).toEqual({
      north: 47.45,
      south: 47.35,
      east: 8.6,
      west: 8.5,
    });
    expect(data?.["promo_region_center"]).toBeInstanceOf(
      admin.firestore.GeoPoint,
    );
    expect(data?.["promo_region_center"].latitude).toBeCloseTo(46.8, 6);
    expect(data?.["promo_region_center"].longitude).toBeCloseTo(8.2, 6);
    expect(data?.["start"]).toBeInstanceOf(admin.firestore.Timestamp);
    expect(data?.["end"]).toBeInstanceOf(admin.firestore.Timestamp);
    expect(data?.["promo_starts_at"]).toBeInstanceOf(
      admin.firestore.Timestamp,
    );
    expect(data).toEqual(
      expect.objectContaining({
        start_seconds: 1_780_311_600,
        end_seconds: 1_780_318_800,
        promo_starts_at_seconds: 1_779_793_200,
        bounds_radius_m: expect.any(Number),
        promo_region_radius_m: 150_000,
        has_organization: true,
        organizer_kind: "organization",
        organizer_display_name: "Organization A",
        organizer_organization_id: "org-a",
        organizer_organization_slug: "org-a",
        has_venue_spot: true,
        venue_spot_count: 2,
        time_zone: "Europe/Zurich",
        location_raw: {
          lat: 47.39732893509323,
          lng: 8.548509576285669,
        },
      }),
    );
    expect(data).not.toHaveProperty("organizer_user_id");

    // Replacing the organization with a plain name clears the stale
    // organization fields on the event and in the discovery projection.
    await adminDb().doc(`events/${eventId}`).update({
      organizer: admin.firestore.FieldValue.delete(),
      organizer_name: "Jam crew",
    });
    let replaced: admin.firestore.DocumentData | undefined;
    let projected: admin.firestore.DocumentData | undefined;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      replaced = (await adminDb().doc(`events/${eventId}`).get()).data();
      projected = (
        await adminDb().doc(`event_discovery/${eventId}`).get()
      ).data();
      if (
        replaced?.["organizer_kind"] === "name" &&
        projected?.["organizer_kind"] === "name"
      ) {
        break;
      }
      await sleep(250);
    }
    for (const document of [replaced, projected]) {
      expect(document).toEqual(
        expect.objectContaining({
          has_organization: false,
          organizer_kind: "name",
          organizer_display_name: "Jam crew",
        }),
      );
      expect(document).not.toHaveProperty("organizer_organization_id");
      expect(document).not.toHaveProperty("organizer_organization_slug");
    }
  }, eventTypesenseIntegrationTimeoutMs);

  it("refreshes the organizer snapshot from the organization", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const organizationId = `org-snapshot-${suffix}`;
    const eventId = `organizer-snapshot-${suffix}`;
    const organizationRef = adminDb().doc(`organizations/${organizationId}`);
    await organizationRef.set({
      name: "Snapshot Crew",
      slug: organizationId,
      logo_url: "https://example.test/crew.png",
      logo_background_color: "transparent",
      active: true,
    });

    // An editor saves an older snapshot without the logo.
    await adminDb().doc(`events/${eventId}`).set({
      name: "Organizer snapshot event",
      start: { seconds: 1_780_311_600, nanoseconds: 0 },
      end: { seconds: 1_780_318_800, nanoseconds: 0 },
      organizer: {
        type: "organization",
        organization: { id: organizationId, name: "Old name", slug: organizationId },
      },
    });

    const waitForOrganizer = async (logoUrl: string) => {
      let event: admin.firestore.DocumentData | undefined;
      let projected: admin.firestore.DocumentData | undefined;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        event = (await adminDb().doc(`events/${eventId}`).get()).data();
        projected = (
          await adminDb().doc(`event_discovery/${eventId}`).get()
        ).data();
        if (
          event?.["organizer_logo_url"] === logoUrl &&
          projected?.["organizer_logo_url"] === logoUrl
        ) {
          break;
        }
        await sleep(250);
      }
      return { event, projected };
    };

    const linked = await waitForOrganizer("https://example.test/crew.png");
    expect(linked.event?.["organizer"]).toEqual({
      type: "organization",
      organization: {
        id: organizationId,
        name: "Snapshot Crew",
        slug: organizationId,
        logo_url: "https://example.test/crew.png",
        logo_background_color: "transparent",
      },
    });
    expect(linked.projected).toEqual(
      expect.objectContaining({
        organizer_display_name: "Snapshot Crew",
        organizer_logo_url: "https://example.test/crew.png",
        organizer_logo_background_color: "transparent",
      }),
    );

    await organizationRef.update({ logo_url: "https://example.test/crew-2.png" });

    const updated = await waitForOrganizer("https://example.test/crew-2.png");
    expect(updated.event?.["organizer"]?.organization?.logo_url).toBe(
      "https://example.test/crew-2.png",
    );
    expect(updated.projected?.["organizer_logo_url"]).toBe(
      "https://example.test/crew-2.png",
    );
  }, eventTypesenseIntegrationTimeoutMs);

  it("materializes only public events into the disposable discovery projection", async () => {
    const eventId = `event-discovery-${Date.now()}`;
    const reference = adminDb().doc(`events/${eventId}`);
    await reference.set({
      name: "Projected public event",
      description: "Safe public summary",
      venue_string: "Projection venue",
      locality_string: "Zurich, Switzerland",
      location_raw: { lat: 47.3769, lng: 8.5417 },
      start: admin.firestore.Timestamp.fromDate(
        new Date("2027-06-01T10:00:00.000Z"),
      ),
      end: admin.firestore.Timestamp.fromDate(
        new Date("2027-06-01T12:00:00.000Z"),
      ),
      program: { active_plan_id: "main", plans: [] },
      owner: { type: "user", user_id: "owner-1" },
      created_by: { uid: "admin-1" },
      visibility: "public",
      publication_state: "published",
      published: true,
    });

    await waitForEventField(eventId, "start_seconds", 1_811_844_000);
    const publicProjection = await waitForEventDiscovery(
      eventId,
      true,
      (data) => data?.["time_zone"] === "Europe/Zurich",
    );
    expect(publicProjection).toEqual(
      expect.objectContaining({
        name: "Projected public event",
        description: "Safe public summary",
        publication_state: "published",
        visibility: "public",
        published: true,
        time_zone: "Europe/Zurich",
      }),
    );
    expect(publicProjection).not.toHaveProperty("program");
    expect(publicProjection).not.toHaveProperty("owner");
    expect(publicProjection).not.toHaveProperty("created_by");

    await reference.update({ visibility: "unlisted" });
    await waitForEventDiscovery(eventId, false);

    await reference.update({ visibility: "public" });
    await waitForEventDiscovery(eventId, true);

    await reference.update({
      publication_state: "draft",
      published: false,
    });
    await waitForEventDiscovery(eventId, false);
  }, eventTypesenseIntegrationTimeoutMs);

  it("publishes a locationless date-only event with a UTC compatibility window", async () => {
    const eventId = `locationless-date-only-${Date.now()}`;
    await adminDb()
      .doc(`events/${eventId}`)
      .set({
        name: "Venue TBA festival",
        timing: {
          mode: "date_only",
          start_date: "2027-08-09",
          end_date: "2027-08-11",
        },
        visibility: "public",
        publication_state: "published",
        published: true,
      });

    const event = await waitForEventField(eventId, "has_location", false);
    expect(event["time_zone"]).toBeUndefined();
    expect(event["location"]).toBeUndefined();
    expect(event["location_raw"]).toBeUndefined();
    expect(event["start"].toDate().toISOString()).toBe(
      "2027-08-09T00:00:00.000Z",
    );
    expect(event["end"].toDate().toISOString()).toBe(
      "2027-08-11T23:59:59.999Z",
    );

    const projection = await waitForEventDiscovery(eventId, true);
    expect(projection).toEqual(
      expect.objectContaining({
        name: "Venue TBA festival",
        has_location: false,
        timing: {
          mode: "date_only",
          start_date: "2027-08-09",
          end_date: "2027-08-11",
        },
      }),
    );
    expect(projection).not.toHaveProperty("time_zone");
    expect(projection).not.toHaveProperty("location");
  }, eventTypesenseIntegrationTimeoutMs);

  it("rebuilds event discovery through the Firestore maintenance document", async () => {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const publicEventId = `maintenance-public-${suffix}`;
    const draftEventId = `maintenance-draft-${suffix}`;
    const eventData = {
      venue_string: "Maintenance venue",
      locality_string: "Zurich, Switzerland",
      location_raw: { lat: 47.3769, lng: 8.5417 },
      start: admin.firestore.Timestamp.fromDate(
        new Date("2027-07-01T10:00:00.000Z"),
      ),
      end: admin.firestore.Timestamp.fromDate(
        new Date("2027-07-01T12:00:00.000Z"),
      ),
      time_updated: { seconds: 1_814_445_200, nanoseconds: 470_000_000 },
      visibility: "public",
    };

    await Promise.all([
      adminDb()
        .doc(`events/${publicEventId}`)
        .set({
          ...eventData,
          name: "Maintenance public event",
          publication_state: "published",
          published: true,
        }),
      adminDb()
        .doc(`events/${draftEventId}`)
        .set({
          ...eventData,
          name: "Maintenance draft event",
          publication_state: "draft",
          published: false,
        }),
    ]);

    const initialProjection = await waitForEventDiscovery(publicEventId, true);
    expect(initialProjection?.["time_updated"]).toBeInstanceOf(
      admin.firestore.Timestamp,
    );
    await adminDb().doc(`event_discovery/${publicEventId}`).delete();
    await adminDb().doc("maintenance/run-rebuild-event-discovery").set({
      dry_run: false,
      page_size: 2,
    });

    const maintenance = await waitForMaintenanceStatus(
      "run-rebuild-event-discovery",
      "DONE",
    );
    expect(maintenance["result"]).toEqual(
      expect.objectContaining({
        done: true,
        dryRun: false,
        failed: 0,
        scanned: expect.any(Number),
        projected: expect.any(Number),
      }),
    );
    expect(maintenance["result"].scanned).toBeGreaterThanOrEqual(2);
    expect(maintenance["result"].projected).toBeGreaterThanOrEqual(1);
    await waitForEventDiscovery(publicEventId, true);
    await waitForEventDiscovery(draftEventId, false);
  }, eventTypesenseIntegrationTimeoutMs);

  it("dual-writes legacy publication changes through the event trigger", async () => {
    const eventId = `publication-contract-${Date.now()}`;
    const reference = adminDb().doc(`events/${eventId}`);
    await reference.set({
      name: "Legacy publication contract",
      venue_string: "Venue",
      locality_string: "Zurich",
      location_raw: { lat: 47.37, lng: 8.54 },
      start: admin.firestore.Timestamp.fromDate(
        new Date("2026-08-01T10:00:00Z"),
      ),
      end: admin.firestore.Timestamp.fromDate(
        new Date("2026-08-01T12:00:00Z"),
      ),
      published: false,
      created_by: { uid: "legacy-admin" },
    });

    const draft = await waitForEventField(
      eventId,
      "publication_state",
      "draft",
    );
    expect(draft).toEqual(
      expect.objectContaining({
        visibility: "public",
        kind: "other",
        schedule_mode: "single",
      }),
    );

    await reference.update({ published: true });
    const published = await waitForEventField(
      eventId,
      "publication_state",
      "published",
    );
    expect(published["published"]).toBe(true);
  }, eventTypesenseIntegrationTimeoutMs);

  it("derives Typesense bounds from custom markers when an event has no area or spots", async () => {
    const eventId = `typesense-no-area-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}`;

    await adminDb()
      .doc(`events/${eventId}`)
      .set({
        name: "No area event",
        venue_string: "Pausenplatz Kirchbuhl",
        locality_string: "Stafa, Switzerland",
        location: { latitude: 47.23957411984155, longitude: 8.729841149520867 },
        location_raw: { lat: 47.23957411984155, lng: 8.729841149520867 },
        start: { seconds: 1_781_942_400, nanoseconds: 0 },
        end: { seconds: 1_782_054_000, nanoseconds: 0 },
        custom_markers: [
          {
            priority: "required",
            name: "Pausenplatz Kirchbuhl",
            location: {
              lat: 47.2395741198416,
              lng: 8.729841149520867,
            },
            color: "secondary",
            icons: ["trophy"],
          },
          {
            priority: "required",
            name: "Turnhalle Obstgarten",
            location: {
              lat: 47.2418983544606,
              lng: 8.73119948180532,
            },
            color: "tertiary",
            icons: ["home", "trophy"],
          },
        ],
      });

    await waitForNoAreaEventBounds(eventId);

    const snapshot = await adminDb().doc(`events/${eventId}`).get();
    const data = snapshot.data();

    expect(data?.["bounds_center"]).toBeInstanceOf(admin.firestore.GeoPoint);
    expect(data?.["bounds_center"].latitude).toBeCloseTo(
      (47.2418983544606 + 47.2395741198416) / 2,
      6,
    );
    expect(data?.["bounds_center"].longitude).toBeCloseTo(
      (8.73119948180532 + 8.729841149520867) / 2,
      6,
    );
    expect(data).toEqual(
      expect.objectContaining({
        bounds: {
          north: 47.2418983544606,
          south: 47.2395741198416,
          east: 8.73119948180532,
          west: 8.729841149520867,
        },
        bounds_radius_m: expect.any(Number),
      }),
    );
  }, eventTypesenseIntegrationTimeoutMs);
});
