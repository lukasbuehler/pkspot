import { LOCALE_ID, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import {
  ActivatedRoute,
  convertToParamMap,
  Router,
} from "@angular/router";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BehaviorSubject, NEVER, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { AnalyticsService } from "../../services/analytics.service";
import { BadgeService } from "../../services/badge.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { FollowingService } from "../../services/firebase/firestore/following.service";
import { PostsService } from "../../services/firebase/firestore/posts.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { StorageService } from "../../services/firebase/storage.service";
import { MetaTagService } from "../../services/meta-tag.service";
import { NotificationOptInService } from "../../services/notification-opt-in.service";
import { NotificationCenterService } from "../../services/notification-center.service";
import { StructuredDataService } from "../../services/structured-data.service";
import { ProfilePageComponent } from "./profile-page.component";

interface FollowRequestLoader {
  _loadFollowRequests(force?: boolean): void;
}

describe("ProfilePageComponent", () => {
  it("offers the private training log only on the owner's profile", () => {
    const template = readFileSync(join(process.cwd(), "src/app/components/profile-page/profile-page.component.html"), "utf8");
    expect(template).toMatch(/@if \(trainingFeatureEnabled && isMyProfile\)[\s\S]*?routerLink="\/train\/log"/);
    expect(template).not.toContain("['/u', userId, 'logs']");
  });

  it("shows the private Spot lists on the owner's profile whether or not follow requests are pending", () => {
    const template = readFileSync(join(process.cwd(), "src/app/components/profile-page/profile-page.component.html"), "utf8");
    const beforeLists = template.slice(0, template.indexOf("Your Private Spot Lists"));
    const conditions = [...beforeLists.matchAll(/@if \(([^{]*)\) \{/g)].map((match) => match[1].trim());
    expect(conditions.at(-1)).toBe("isMyProfile");
  });
  it("hides the follow button and the owner's follow counts when follows are not allowed (under 16)", () => {
    const template = readFileSync(join(process.cwd(), "src/app/components/profile-page/profile-page.component.html"), "utf8");
    const conditionsBefore = (marker: string) =>
      [...template.slice(0, template.indexOf(marker)).matchAll(/@if \(([^{]*)\) \{/g)].map((match) => match[1].trim());
    expect(conditionsBefore('data-testid="follow-action"').at(-1))
      .toBe("ageAssurance.canParticipatePublicly() && ageEligibility.followsAllowed()");
    expect(conditionsBefore('(click)="viewFollowers()"').at(-1))
      .toBe("!isMyProfile || ageEligibility.followsAllowed()");
  });
  it("shows the visited Spot count only on the owner's profile", () => {
    const template = readFileSync(join(process.cwd(), "src/app/components/profile-page/profile-page.component.html"), "utf8");
    const beforeCount = template.slice(0, template.indexOf("user.visitedSpotsCount"));
    const conditions = [...beforeCount.matchAll(/@if \(([^{]*)\) \{/g)].map((match) => match[1].trim());
    expect(conditions.at(-1)).toBe("isMyProfile");
  });
  const authState = new BehaviorSubject<{ uid: string } | null>({
    uid: "profile-user",
  });
  const getFollowRequestsForUser = vi.fn();
  const unfollowUser = vi.fn();
  const approveFollowRequest = vi.fn();
  const blockUser = vi.fn();
  const dialogOpen = vi.fn();

  beforeEach(() => {
    blockUser.mockReset().mockResolvedValue(undefined);
    dialogOpen.mockReset();
    getFollowRequestsForUser.mockReset();
    unfollowUser.mockReset().mockResolvedValue(undefined);
    approveFollowRequest.mockReset().mockResolvedValue(undefined);

    TestBed.configureTestingModule({
      imports: [ProfilePageComponent],
      providers: [
        {
          provide: AuthenticationService,
          useValue: {
            user: {
              uid: "profile-user",
              data: { data: { display_name: "Profile User" } },
            },
            authState$: authState,
            isAdmin: () => false,
          },
        },
        {
          provide: FollowingService,
          useValue: {
            getFollowRequestsForUser,
            unfollowUser,
            approveFollowRequest,
          },
        },
        {
          provide: UsersService,
          useValue: { getPrivateData: () => NEVER, blockUser },
        },
        {
          provide: PostsService,
          useValue: { getPostsFromUser: () => of({}) },
        },
        {
          provide: BadgeService,
          useValue: { getDisplayBadges: () => [] },
        },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({ userID: "profile-user" }),
            },
            paramMap: of(convertToParamMap({ userID: "profile-user" })),
          },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: MatDialog, useValue: { open: vi.fn() } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
        { provide: StorageService, useValue: {} },
        { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
        {
          provide: NotificationOptInService,
          useValue: { maybePrompt: vi.fn() },
        },
        {
          provide: NotificationCenterService,
          useValue: { unreadCount: signal(0) },
        },
        { provide: AgeAssuranceService, useValue: {} },
        {
          provide: AgeEligibilityService,
          useValue: { followsAllowed: signal(true) },
        },
        {
          provide: StructuredDataService,
          useValue: { removeStructuredData: vi.fn() },
        },
        {
          provide: MetaTagService,
          useValue: { setUserMetaTags: vi.fn() },
        },
        { provide: LOCALE_ID, useValue: "en" },
      ],
    }).overrideComponent(ProfilePageComponent, {
      set: { template: "" },
    });
  });

  function otherProfile() {
    const fixture = TestBed.createComponent(ProfilePageComponent);
    const component = fixture.componentInstance;
    component.userId = "other-user";
    component.isMyProfile = false;
    component.user = {
      uid: "other-user",
      data: { display_name: "Other User" },
    } as ProfilePageComponent["user"];
    vi.spyOn(component, "init").mockImplementation(() => undefined);
    return { fixture, component };
  }

  it("unfollows when the button says Unfollow, even with their request pending", async () => {
    const { fixture, component } = otherProfile();
    component.isFollowing = true;
    component.isIncomingFollowRequest = true;

    component.followButtonClick();
    await fixture.whenStable();

    expect(unfollowUser).toHaveBeenCalledWith("profile-user", "other-user");
    expect(approveFollowRequest).not.toHaveBeenCalled();
  });

  it("does not mark me as following them after I accept their request", async () => {
    const { fixture, component } = otherProfile();
    component.isFollowing = false;
    component.isIncomingFollowRequest = true;

    component.followButtonClick();
    await fixture.whenStable();

    expect(approveFollowRequest).toHaveBeenCalled();
    expect(component.isIncomingFollowRequest).toBe(false);
    expect(component.isFollowing).toBe(false);
  });

  it("shows the blocked state right after blocking, without a reload", async () => {
    const { fixture, component } = otherProfile();
    const auth = TestBed.inject(AuthenticationService);
    const ownBlockedList = ["someone-else"];
    auth.user.data!.data!.blocked_users = ownBlockedList;
    component.blockedUsers = ownBlockedList;
    const markForCheck = vi.spyOn(
      (component as unknown as { _cdr: { markForCheck(): void } })._cdr,
      "markForCheck",
    );
    dialogOpen.mockReturnValue({ afterClosed: () => of(true) });
    // The page's own imports provide a real MatDialog; confirm the dialog here.
    component.followListDialog = { open: dialogOpen } as unknown as MatDialog;

    component.toggleBlockUser();
    // Let the block write settle without a change detection pass, which
    // would run ngOnInit and reload this page from the route.
    await blockUser.mock.results[0].value;
    await Promise.resolve();

    expect(blockUser).toHaveBeenCalledWith("profile-user", "other-user");
    expect(component.isBlocked).toBe(true);
    expect(markForCheck).toHaveBeenCalled();
    // The list shared with the signed-in user holds the ID once.
    expect(auth.user.data!.data!.blocked_users).toEqual(["someone-else", "other-user"]);
  });

  it("restarts an interrupted follow-request load when the profile is reinitialized", async () => {
    getFollowRequestsForUser
      .mockReturnValueOnce(NEVER)
      .mockReturnValueOnce(of([]));
    const fixture = TestBed.createComponent(ProfilePageComponent);
    const component = fixture.componentInstance;
    const loader = component as unknown as FollowRequestLoader;
    component.userId = "profile-user";
    component.isMyProfile = true;

    loader._loadFollowRequests();
    expect(component.followRequestsLoading).toBe(true);

    vi.spyOn(component, "loadProfile").mockImplementation(() => undefined);
    component.init();
    loader._loadFollowRequests();
    await fixture.whenStable();

    expect(getFollowRequestsForUser).toHaveBeenCalledTimes(2);
    expect(component.followRequestsLoading).toBe(false);
    expect(component.followRequests).toEqual([]);
  });

  it("keeps the mobile profile and wrapping metadata within the viewport", () => {
    const styles = readFileSync(
      join(
        process.cwd(),
        "src/app/components/profile-page/profile-page.component.scss",
      ),
      "utf8",
    );

    expect(styles).toMatch(/\.profile-page\s*{[^}]*width:\s*100%/s);
    expect(styles).toMatch(
      /\.profile-primary,\s*\.profile-secondary\s*{[^}]*min-width:\s*0/s,
    );
    expect(styles).toMatch(
      /\.profile-overview__metadata\s*{[^}]*flex-wrap:\s*wrap[^}]*width:\s*100%/s,
    );
    expect(styles).toMatch(
      /\.profile-overview__metadata-item\s*{[^}]*max-width:\s*100%[^}]*white-space:\s*normal/s,
    );
  });

  it("translates its snackbars and the block and unblock dialogs", () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
    // A plain string literal shows English in every locale.
    expect(read("src/app/components/profile-page/profile-page.component.ts"))
      .not.toMatch(/_snackbar\.open\(\s*["']/);
    for (const dialog of ["block-user-dialog", "unblock-user-dialog"]) {
      const template = read(`src/app/components/${dialog}/${dialog}.component.ts`);
      const textElements = [...template.matchAll(/<(h2|p|li|button)\b([^>]*)>\s*[A-Z]/g)];
      expect(textElements.length, dialog).toBeGreaterThan(0);
      for (const [element, , attributes] of textElements) {
        expect(attributes, `${dialog}: ${element}`).toContain('i18n="@@');
      }
    }
  });

  it("keeps the Contributions heading in a custom split header", () => {
    const template = readFileSync(
      join(
        process.cwd(),
        "src/app/components/profile-page/profile-page.component.html",
      ),
      "utf8",
    );

    expect(template).toMatch(
      /<div\s+class="profile-section__header profile-section__header--split"/u,
    );
    expect(template).not.toMatch(
      /<mat-card-header\s+class="profile-section__header profile-section__header--split"/u,
    );
  });
});
