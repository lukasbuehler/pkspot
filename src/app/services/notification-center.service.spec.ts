import { TestBed } from "@angular/core/testing";
import { BehaviorSubject } from "rxjs";
import { of } from "rxjs";
import type { AuthServiceUser } from "./firebase/authentication.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { FirestoreAdapterService } from "./firebase/firestore-adapter.service";
import {
  InAppNotificationDocument,
  NotificationCenterService,
} from "./notification-center.service";

describe("NotificationCenterService", () => {
  const authState = new BehaviorSubject<AuthServiceUser | null>({
    uid: "user-1",
  });
  const firestore = {
    items: [] as InAppNotificationDocument[],
    collectionSnapshots: vi.fn(() => of(firestore.items)),
    setDocument: vi.fn(),
  };

  beforeEach(() => {
    authState.next({ uid: "user-1" });
    firestore.items = [];
    firestore.collectionSnapshots.mockClear();
    firestore.setDocument.mockReset();
    firestore.setDocument.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AuthenticationService,
          useValue: { authState$: authState, user: { uid: "user-1" } },
        },
        { provide: FirestoreAdapterService, useValue: firestore },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it("uses screenshot notifications without opening a Firestore listener", () => {
    const now = Date.now();
    const screenshotGlobal = globalThis as typeof globalThis & {
      __PKSPOT_SCREENSHOT_NOTIFICATIONS__?: InAppNotificationDocument[];
    };
    screenshotGlobal.__PKSPOT_SCREENSHOT_NOTIFICATIONS__ = [
      notification("fixture", now - 1_000, now + 60_000),
    ];
    try {
      const service = TestBed.inject(NotificationCenterService);

      expect(service.items().map(({ id }) => id)).toEqual(["fixture"]);
      expect(firestore.collectionSnapshots).not.toHaveBeenCalled();
    } finally {
      delete screenshotGlobal.__PKSPOT_SCREENSHOT_NOTIFICATIONS__;
    }
  });

  it("shows only currently active notification items", async () => {
    const now = Date.now();
    firestore.items = [
      notification("visible", now - 1_000, now + 60_000),
      notification("expired", now - 60_000, now - 1),
      notification("future", now + 60_000, now + 120_000),
      { ...notification("inactive", now - 1_000, now + 60_000), active: false },
      {
        ...notification("dismissed", now - 1_000, now + 60_000),
        dismissed_at_raw_ms: now,
      },
    ];

    const service = TestBed.inject(NotificationCenterService);
    await service.refresh();

    expect(service.items().map(({ id }) => id)).toEqual(["visible"]);
    expect(service.unreadCount()).toBe(1);
  });

  it("orders by delivery time, so a reminder scheduled early shows first", async () => {
    const now = Date.now();
    firestore.items = [
      notification("event-announcement", now - 5 * 86_400_000, now + 60_000),
      {
        ...notification("event-reminder", now - 1_000, now + 60_000),
        // Scheduled when the event was saved, before the announcement.
        created_at_raw_ms: now - 10 * 86_400_000,
      },
    ];

    const service = TestBed.inject(NotificationCenterService);
    await service.refresh();

    expect(service.items().map(({ id }) => id)).toEqual([
      "event-reminder",
      "event-announcement",
    ]);
    expect(firestore.collectionSnapshots).toHaveBeenCalledWith(
      "users/user-1/notifications",
      undefined,
      expect.arrayContaining([
        { type: "orderBy", fieldPath: "available_at_raw_ms", direction: "desc" },
      ]),
    );
  });

  it("skips notification types this client does not know", async () => {
    const now = Date.now();
    firestore.items = [
      notification("known", now - 1_000, now + 60_000),
      {
        ...notification("from-a-later-release", now - 1_000, now + 60_000),
        type: "planned_session_invite" as InAppNotificationDocument["type"],
      },
    ];

    const service = TestBed.inject(NotificationCenterService);
    await service.refresh();

    expect(service.items().map(({ id }) => id)).toEqual(["known"]);
    expect(service.unreadCount()).toBe(1);
  });

  it("marks a notification read and persists only client state", async () => {
    const now = Date.now();
    firestore.items = [
      notification("notification-1", now - 1_000, now + 60_000),
    ];
    const service = TestBed.inject(NotificationCenterService);
    await service.refresh();

    await service.markRead("notification-1");

    expect(service.unreadCount()).toBe(0);
    expect(firestore.setDocument).toHaveBeenCalledWith(
      "users/user-1/notifications/notification-1",
      { read_at_raw_ms: expect.any(Number) },
      { merge: true },
    );
  });

  it("removes dismissed notifications from the visible feed", async () => {
    const now = Date.now();
    firestore.items = [
      notification("notification-1", now - 1_000, now + 60_000),
    ];
    const service = TestBed.inject(NotificationCenterService);
    await service.refresh();

    await service.dismiss("notification-1");

    expect(service.items()).toEqual([]);
  });
});

function notification(
  id: string,
  availableAt: number,
  expiresAt: number,
): InAppNotificationDocument {
  return {
    id,
    type: "follow_request",
    source_path: "users/user-1/follow_requests/user-2",
    dedupe_key: id,
    path: "/profile",
    payload: { requester_name: "User 2" },
    active: true,
    created_at: {} as InAppNotificationDocument["created_at"],
    created_at_raw_ms: availableAt,
    available_at: {} as InAppNotificationDocument["available_at"],
    available_at_raw_ms: availableAt,
    expires_at: {} as InAppNotificationDocument["expires_at"],
    expires_at_raw_ms: expiresAt,
    updated_at_raw_ms: availableAt,
  };
}
