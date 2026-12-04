import { TestBed } from "@angular/core/testing";
import { BehaviorSubject } from "rxjs";
import type { PrivateUserDataSchema } from "../../db/schemas/PrivateUserDataSchema";
import { AuthenticationService } from "./firebase/authentication.service";
import { UsersService } from "./firebase/firestore/users.service";
import { NotificationPreferencesService } from "./notification-preferences.service";

describe("NotificationPreferencesService", () => {
  const authState = new BehaviorSubject<{ uid?: string } | null>(null);
  const privateData = new BehaviorSubject<PrivateUserDataSchema | null>(null);
  const auth = {
    authState$ : authState,
    user: {} as { uid?: string },
  };
  const users = {
    getPrivateData: vi.fn(() => privateData),
    updatePrivateData: vi.fn(() => Promise.resolve()),
  };

  beforeEach(() => {
    authState.next(null);
    privateData.next(null);
    auth.user = {};
    users.getPrivateData.mockClear();
    users.updatePrivateData.mockReset();
    users.updatePrivateData.mockResolvedValue(undefined);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthenticationService, useValue: auth },
        { provide: UsersService, useValue: users },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it("keeps every notification type opt-in by default", () => {
    const service = TestBed.inject(NotificationPreferencesService);

    expect(service.preferences()).toEqual({
      follow_requests: false,
      event_reminders: false,
      event_updates: false,
      event_reminder_offsets_minutes: [1440, 120],
      spot_edit_updates: false,
      report_updates: false,
      community_info_updates: false,
      community_events: false,
      community_spot_digest: false,
    });
  });

  it("loads preferences only for the signed-in user", () => {
    const service = TestBed.inject(NotificationPreferencesService);
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    privateData.next({
      notification_preferences: { event_reminders: true },
    });

    expect(users.getPrivateData).toHaveBeenCalledWith("user-1");
    expect(service.preferences().event_reminders).toBe(true);

    auth.user = {};
    authState.next(null);
    expect(service.preferences().event_reminders).toBe(false);
  });

  it("reads the 30-minute reminder from older builds as 2 hours", () => {
    const service = TestBed.inject(NotificationPreferencesService);
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    privateData.next({
      notification_preferences: { event_reminder_offsets_minutes: [30] },
    });
    expect(service.preferences().event_reminder_offsets_minutes).toEqual([120]);

    // The old default stays as it was.
    privateData.next({
      notification_preferences: { event_reminder_offsets_minutes: [120] },
    });
    expect(service.preferences().event_reminder_offsets_minutes).toEqual([120]);

    privateData.next({
      notification_preferences: { event_reminder_offsets_minutes: [1440, 120, 30] },
    });
    expect(service.preferences().event_reminder_offsets_minutes).toEqual([
      1440, 120,
    ]);

    // An empty list is a choice to switch every reminder off.
    privateData.next({
      notification_preferences: { event_reminder_offsets_minutes: [] },
    });
    expect(service.preferences().event_reminder_offsets_minutes).toEqual([]);
  });

  it("stores only the current reminder times", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);

    await service.setDefaultEventReminderOffsets([120, 30, 1440, 15]);

    expect(users.updatePrivateData).toHaveBeenCalledWith("user-1", {
      notification_preferences: expect.objectContaining({
        event_reminder_offsets_minutes: [1440, 120],
      }),
    });
  });

  it("writes the complete additive preference map", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);

    await service.setPreference("spot_edit_updates", true);

    expect(users.updatePrivateData).toHaveBeenCalledWith("user-1", {
      notification_preferences: {
        follow_requests: false,
        event_reminders: false,
        event_updates: false,
        event_reminder_offsets_minutes: [1440, 120],
        spot_edit_updates: true,
        report_updates: false,
        community_info_updates: false,
        community_events: false,
        community_spot_digest: false,
      },
    });
  });

  it("rolls back an optimistic preference when Firestore rejects it", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);
    privateData.next({
      notification_preferences: { event_updates: true },
    });
    users.updatePrivateData.mockRejectedValueOnce(new Error("denied"));

    await expect(
      service.setPreference("event_updates", false),
    ).rejects.toThrow("denied");
    expect(service.preferences().event_updates).toBe(true);
  });

  it("stores a contextual prompt decision with its relevant preference", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);

    await service.applyPromptDecision("event_reminders", "accepted", false);

    expect(service.preferences().event_reminders).toBe(true);
    expect(service.preferences().event_updates).toBe(false);
    expect(service.hasHandledPrompt("event_reminders")).toBe(true);
    expect(users.updatePrivateData).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({
        notification_preferences: expect.objectContaining({
          event_reminders: true,
          event_updates: false,
        }),
        notification_prompt_state: expect.objectContaining({
          event_reminders: expect.objectContaining({
            status: "accepted",
            version: 1,
          }),
        }),
      }),
    );
  });

  it("enables every category from the all-notifications action", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);

    await service.applyPromptDecision("follow_activity", "accepted", true);

    expect(
      Object.entries(service.preferences())
        .filter(([key]) => key !== "event_reminder_offsets_minutes")
        .every(([, value]) => value === true),
    ).toBe(true);
  });

  it("enables reminders and important updates from the event migration", async () => {
    auth.user = { uid: "user-1" };
    authState.next(auth.user);
    const service = TestBed.inject(NotificationPreferencesService);

    await service.applyPromptDecision(
      "event_notifications_migration",
      "accepted",
      false,
    );

    expect(service.preferences().event_reminders).toBe(true);
    expect(service.preferences().event_updates).toBe(true);
    expect(service.hasHandledPrompt("event_notifications_migration")).toBe(true);
  });
});
