import { signal, type WritableSignal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatSnackBar } from "@angular/material/snack-bar";
import { Title } from "@angular/platform-browser";
import { provideRouter, Router } from "@angular/router";
import { BehaviorSubject } from "rxjs";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import {
  NotificationCenterService,
  type InAppNotificationDocument,
} from "../../services/notification-center.service";
import { NotificationCenterPageComponent } from "./notification-center-page.component";
import { NotificationActionsService } from "../../services/notification-actions.service";
import { NOTIFICATION_ACTION_IDS } from "../../../db/schemas/NotificationSchema";

describe("NotificationCenterPageComponent", () => {
  let component: NotificationCenterPageComponent;
  let fixture: ComponentFixture<NotificationCenterPageComponent>;
  let items: WritableSignal<InAppNotificationDocument[]>;

  beforeEach(async () => {
    items = signal([]);
    await TestBed.configureTestingModule({
      imports: [NotificationCenterPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: AuthenticationService,
          useValue: {
            authState$: new BehaviorSubject({ uid: "user-1" }),
            initialAuthStateResolved: signal(true),
          },
        },
        {
          provide: NotificationCenterService,
          useValue: {
            items,
            unreadCount: signal(0),
            loading: signal(false),
            failed: signal(false),
            refresh: vi.fn(),
            markRead: vi.fn().mockResolvedValue(undefined),
            markAllRead: vi.fn().mockResolvedValue(undefined),
            dismiss: vi.fn().mockResolvedValue(undefined),
          },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        {
          provide: NotificationActionsService,
          useValue: { perform: vi.fn(() => Promise.resolve()) },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(NotificationCenterPageComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it("creates the notification center", () => {
    expect(component).toBeTruthy();
    expect(TestBed.inject(NotificationCenterService).refresh).toHaveBeenCalled();
  });

  it("renders a new follower notification", () => {
    items.set([
      {
        id: "new-follower-1",
        type: "new_follower",
        source_path: "users/user-1/followers/user-2",
        dedupe_key: "new-follower-1",
        path: "/u/user-2",
        payload: { follower_name: "Maya" },
        active: true,
        created_at_raw_ms: Date.now(),
        available_at_raw_ms: Date.now(),
        expires_at_raw_ms: Date.now() + 86_400_000,
        updated_at_raw_ms: Date.now(),
      },
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Maya is following you");
    expect(fixture.nativeElement.textContent).toContain(
      "Take a look at Maya's profile or follow them back.",
    );
  });

  it("renders accepted requests and mutual followers distinctly", () => {
    const now = Date.now();
    items.set([
      {
        id: "accepted-1",
        type: "follow_accepted",
        source_path: "users/user-1/following/user-2",
        dedupe_key: "accepted-1",
        path: "/u/user-2",
        payload: { followed_user_name: "Maya" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
      {
        id: "mutual-1",
        type: "new_follower",
        source_path: "users/user-1/followers/user-3",
        dedupe_key: "mutual-1",
        path: "/u/user-3",
        payload: { follower_name: "Noah", relationship: "mutual" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Maya accepted your follow request",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "You and Noah follow each other",
    );
  });

  it("asks interested attendees to confirm their plans in reminders", () => {
    const now = Date.now();
    items.set([
      {
        id: "event-reminder-1",
        type: "event_reminder",
        source_path: "events/event-1/rsvps/user-1",
        dedupe_key: "event-reminder-1",
        path: "/events/city-jam",
        payload: {
          event_name: "City Jam",
          event_id: "event-1",
          rsvp: "interested",
        },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Still interested? Let people know if you're going.",
    );
  });

  it("titles 1-day and 2-hour reminders and keeps the 30-minute wording of older ones", () => {
    const now = Date.now();
    const reminder = (id: string, offset: string) => ({
      id,
      type: "event_reminder",
      source_path: `events/${id}/rsvps/user-1`,
      dedupe_key: id,
      path: `/events/${id}`,
      payload: {
        event_name: id,
        event_id: id,
        rsvp: "going",
        reminder_offset_minutes: offset,
      },
      active: true,
      created_at_raw_ms: now,
      available_at_raw_ms: now,
      expires_at_raw_ms: now + 86_400_000,
      updated_at_raw_ms: now,
    });
    items.set([
      reminder("Day Jam", "1440"),
      reminder("Two Hour Jam", "120"),
      reminder("Old Thirty Jam", "30"),
    ]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Day Jam is tomorrow");
    expect(text).toContain("Two Hour Jam starts in 2 hours");
    expect(text).toContain("Old Thirty Jam starts in 30 minutes");
  });

  it("renders report and community review outcomes", () => {
    const now = Date.now();
    items.set([
      {
        id: "spot-report-1",
        type: "spot_report_update",
        source_path: "spots/spot-1/reports/report-1",
        dedupe_key: "spot-report-1",
        path: "/notifications",
        payload: { target_name: "Central Plaza", outcome: "action_taken" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
      {
        id: "community-info-1",
        type: "community_info_update",
        source_path: "community_pages/zurich/edits/edit-1",
        dedupe_key: "community-info-1",
        path: "/map/communities/zurich",
        payload: { community_name: "Zurich", outcome: "rejected" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain(
      "Thanks for reporting Central Plaza",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Your community update wasn't published",
    );
    expect(fixture.nativeElement.textContent).toContain(
      "Review the feedback for Zurich before trying again.",
    );
  });

  it("renders followed-community event and Spot digest updates", () => {
    const now = Date.now();
    items.set([
      {
        id: "community-event-1",
        type: "community_event",
        source_path: "event_discovery/event-1",
        dedupe_key: "community-event-1",
        path: "/events/city-jam",
        payload: { community_name: "Zurich", event_name: "City Jam" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
      {
        id: "community-spots-1",
        type: "community_spot_digest",
        source_path: "users/user-1/community_spot_digest_items",
        dedupe_key: "community-spots-1",
        path: "/train",
        payload: { spot_count: "3" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
    ]);
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("City Jam is coming to Zurich");
    expect(fixture.nativeElement.textContent).toContain(
      "City Jam is a new public event in a community you follow.",
    );
    expect(fixture.nativeElement.textContent).toContain("3 new Spots worth a look");
  });

  it("uses singular wording for a digest with one Spot", () => {
    const now = Date.now();
    items.set([
      {
        id: "community-spots-one",
        type: "community_spot_digest",
        source_path: "users/user-1/community_spot_digest_items",
        dedupe_key: "community-spots-one",
        path: "/train",
        payload: { spot_count: "1", top_spot_name: "Monkey bars" },
        active: true,
        created_at_raw_ms: now,
        available_at_raw_ms: now,
        expires_at_raw_ms: now + 86_400_000,
        updated_at_raw_ms: now,
      },
    ]);
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("1 new Spot worth a look");
    expect(text).toContain(
      "Monkey bars is a fresh recommendation from a community you follow.",
    );
    expect(text).not.toContain("new Spots");
  });

  it("opens an existing Spot digest at its first Spot instead of /train", () => {
    const router = TestBed.inject(Router);
    const navigate = vi.spyOn(router, "navigateByUrl");
    const now = Date.now();
    items.set([{
      id: "legacy-community-spots-1",
      type: "community_spot_digest",
      source_path: "users/user-1/community_spot_digest_items",
      dedupe_key: "legacy-community-spots-1",
      path: "/train",
      payload: { spot_count: "1", spot_ids: '["spot-1"]' },
      active: true,
      created_at_raw_ms: now,
      available_at_raw_ms: now,
      expires_at_raw_ms: now + 86_400_000,
      updated_at_raw_ms: now,
    }]);

    component.open(component.notifications()[0]);

    expect(navigate).toHaveBeenCalledWith("/map/spots/spot-1");
  });

  it.each(NOTIFICATION_ACTION_IDS)(
    "sends the %s notification action to the backend",
    async (actionId) => {
      const actions = TestBed.inject(NotificationActionsService);

      await component.performAction("notification-1", actionId);

      expect(actions.perform).toHaveBeenCalledWith("notification-1", actionId);
    },
  );

  it("sends signed-out people to sign in and back to the inbox", async () => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [NotificationCenterPageComponent],
      providers: [
        provideRouter([]),
        {
          provide: AuthenticationService,
          useValue: {
            authState$: new BehaviorSubject(null),
            initialAuthStateResolved: signal(true),
          },
        },
        {
          provide: NotificationCenterService,
          useValue: {
            items: signal([]),
            unreadCount: signal(0),
            loading: signal(false),
            failed: signal(false),
            refresh: vi.fn(),
          },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: NotificationActionsService, useValue: { perform: vi.fn() } },
      ],
    }).compileComponents();
    const navigate = vi
      .spyOn(TestBed.inject(Router), "navigate")
      .mockResolvedValue(true);
    vi.spyOn(TestBed.inject(Router), "url", "get").mockReturnValue(
      "/notifications",
    );

    const signedOut = TestBed.createComponent(NotificationCenterPageComponent);
    await signedOut.whenStable();

    expect(navigate).toHaveBeenCalledWith(["/account"], {
      queryParams: { returnUrl: "/notifications" },
    });
    expect(TestBed.inject(Title).getTitle()).toBe("Notifications | PK Spot");
  });
});
