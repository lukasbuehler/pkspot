import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatSnackBar } from "@angular/material/snack-bar";
import { ActivatedRoute, Router, convertToParamMap } from "@angular/router";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { AnalyticsService } from "../../services/analytics.service";
import { EventAuthoringService } from "../../services/event-authoring.service";
import { EventPageDataService } from "../../services/event-page/event-page-data.service";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { MetaTagService } from "../../services/meta-tag.service";
import { CommunityEventCreatePageComponent } from "./community-activity-create-page.component";

describe("CommunityEventCreatePageComponent", () => {
  let fixture: ComponentFixture<CommunityEventCreatePageComponent>;
  let cancelCommunityEvent: ReturnType<typeof vi.fn>;
  let navigate: ReturnType<typeof vi.fn>;

  const event = (overrides: Record<string, unknown> = {}) => ({
    id: "event-1",
    slug: "community-event-event-1",
    listingTier: "community",
    lifecycleStatus: "planned",
    owner: { type: "user", user_id: "organizer" },
    name: "Jam",
    localityString: "Zurich",
    countryCode: "CH",
    start: new Date("2026-12-20T12:00:00Z"),
    end: new Date("2026-12-20T14:00:00Z"),
    ...overrides,
  });

  const create = async ({
    adult,
    paused = false,
    uid = "organizer",
    loaded = event(),
  }: {
    adult: boolean;
    paused?: boolean;
    uid?: string;
    loaded?: ReturnType<typeof event>;
  }) => {
    cancelCommunityEvent = vi.fn(async () => ({ ok: true }));
    navigate = vi.fn(async () => true);
    const user = {
      uid,
      data: { data: { public_profile_enabled: adult } },
    };
    await TestBed.configureTestingModule({
      imports: [CommunityEventCreatePageComponent],
      providers: [
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              data: { editCommunityEvent: true },
              paramMap: convertToParamMap({ slug: loaded.slug }),
            },
          },
        },
        { provide: Router, useValue: { navigate } },
        {
          provide: AuthenticationService,
          useValue: { user, authState$: new BehaviorSubject(user) },
        },
        {
          provide: AgeAssuranceService,
          useValue: { hasAdultFeatureEligibility: () => adult },
        },
        {
          provide: AgeEligibilityService,
          useValue: {
            gate: signal(adult ? (paused ? "paused" : "available") : "minor"),
            adultActionsPaused: signal(paused),
            upcomingVerificationMs: signal(undefined),
          },
        },
        { provide: EventAuthoringService, useValue: { cancelCommunityEvent } },
        {
          provide: EventPageDataService,
          useValue: { loadEventBySlugOrId: vi.fn(async () => loaded) },
        },
        { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
        {
          provide: MetaTagService,
          useValue: {
            setStaticPageMetaTags: vi.fn(),
            setRobotsContent: vi.fn(),
          },
        },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: FeatureTelemetryService, useValue: { failure: vi.fn() } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(CommunityEventCreatePageComponent);
    await fixture.whenStable();
  };

  const cancelButton = () =>
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
      "button.cancel-community-event",
    );

  beforeEach(() => TestBed.resetTestingModule());

  it("lets an organizer without 18+ access cancel their own event", async () => {
    await create({ adult: false });
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("18+ features required");
    expect(text).toContain("You can still cancel this community event.");
    expect(fixture.nativeElement.querySelector("form")).toBeNull();

    cancelButton()?.click();
    await fixture.whenStable();
    expect(cancelCommunityEvent).toHaveBeenCalledWith("event-1");
  });

  it("keeps a paused organizer's event but offers only cancelling, verifying or support", async () => {
    await create({ adult: true, paused: true });
    const element = fixture.nativeElement as HTMLElement;
    const text = element.textContent ?? "";
    expect(text).toContain("New 18+ actions are paused");
    expect(text).toContain("contact support");
    expect(element.querySelector("form")).toBeNull();
    const links = Array.from(element.querySelectorAll("a")).map((link) =>
      link.textContent?.trim(),
    );
    expect(links).toContain("Verify your age");
    expect(links).toContain("Contact support");

    cancelButton()?.click();
    await fixture.whenStable();
    expect(cancelCommunityEvent).toHaveBeenCalledWith("event-1");
  });

  it("offers no cancel to someone else or for a cancelled event", async () => {
    await create({ adult: false, uid: "someone-else" });
    expect(cancelButton()).toBeNull();

    TestBed.resetTestingModule();
    await create({
      adult: false,
      loaded: event({ lifecycleStatus: "cancelled" }),
    });
    expect(cancelButton()).toBeNull();
  });
});
