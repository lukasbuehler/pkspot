import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatSnackBar } from "@angular/material/snack-bar";
import { provideRouter } from "@angular/router";
import { NoopAnimationsModule } from "@angular/platform-browser/animations";
import { Timestamp } from "firebase/firestore";
import { BehaviorSubject, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SpotEdit } from "../../../db/models/SpotEdit";
import { SpotEditSchema } from "../../../db/schemas/SpotEditSchema";
import { SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { OrganizationsService } from "../../services/firebase/firestore/organizations.service";
import { SpotEditsService } from "../../services/firebase/firestore/spot-edits.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { SpotEditDetailsComponent } from "./spot-edit-details.component";

describe("SpotEditDetailsComponent", () => {
  let spotEditsService: {
    getSpotEditVoteByUserId$: ReturnType<typeof vi.fn>;
    setSpotEditVote: ReturnType<typeof vi.fn>;
    reviewVerifiedSpotEdit: ReturnType<typeof vi.fn>;
  };
  let organizationsService: {
    getReviewerOrganizations: ReturnType<typeof vi.fn>;
  };
  let usersService: {
    getPublicUserProfileByIdOnce: ReturnType<typeof vi.fn>;
  };
  let snackBar: { open: ReturnType<typeof vi.fn> };
  let auth: {
    isSignedIn: boolean;
    user: { uid?: string; data?: { uid: string; display_name: string } };
    authState$: BehaviorSubject<{ uid: string } | null>;
    waitForAuthorizationState: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    spotEditsService = {
      getSpotEditVoteByUserId$: vi.fn(() => of(null)),
      setSpotEditVote: vi.fn().mockResolvedValue(undefined),
      reviewVerifiedSpotEdit: vi.fn().mockResolvedValue(undefined),
    };
    organizationsService = {
      getReviewerOrganizations: vi.fn().mockResolvedValue([]),
    };
    usersService = {
      getPublicUserProfileByIdOnce: vi.fn().mockResolvedValue(null),
    };
    snackBar = { open: vi.fn() };
    auth = {
      isSignedIn: true,
      user: {
        uid: "reviewer-user",
        data: {
          uid: "reviewer-user",
          display_name: "Reviewer",
        },
      },
      authState$: new BehaviorSubject<{ uid: string } | null>({ uid: "reviewer-user" }),
      waitForAuthorizationState: vi.fn().mockResolvedValue(undefined),
    };

    await TestBed.configureTestingModule({
      imports: [SpotEditDetailsComponent, NoopAnimationsModule],
      providers: [
        provideRouter([]),
        { provide: AuthenticationService, useValue: auth },
        { provide: SpotEditsService, useValue: spotEditsService },
        { provide: OrganizationsService, useValue: organizationsService },
        { provide: UsersService, useValue: usersService },
        { provide: MatSnackBar, useValue: snackBar },
      ],
    }).compileComponents();

  });

  it("shows organization review actions to reviewers", async () => {
    organizationsService.getReviewerOrganizations.mockResolvedValue([
      { id: "wpf", name: "World's Parkour Family" },
    ]);
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeOrganizationReviewEdit());

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const buttonText = getButtonText(fixture);
    expect(buttonText).toContain("Approve");
    expect(buttonText).toContain("Reject");
    expect(buttonText).not.toContain("Yes");
    expect(buttonText).not.toContain("No");

    clickButton(fixture, "Approve");
    await fixture.whenStable();

    expect(spotEditsService.reviewVerifiedSpotEdit).toHaveBeenCalledWith(
      "spot-1",
      "edit-1",
      "approve"
    );
  });

  it("shows review and vote actions once a reload has restored the session", async () => {
    let restore!: () => void;
    auth.isSignedIn = false;
    auth.user = {};
    auth.authState$.next(null);
    auth.waitForAuthorizationState.mockReturnValue(
      new Promise<void>((resolve) => (restore = resolve)),
    );
    organizationsService.getReviewerOrganizations.mockResolvedValue([
      { id: "wpf", name: "World's Parkour Family" },
    ]);
    const review = createFixture();
    review.componentRef.setInput("spotId", "spot-1");
    review.componentRef.setInput("spotEdit", makeOrganizationReviewEdit());
    const vote = createFixture();
    vote.componentRef.setInput("spotId", "spot-1");
    vote.componentRef.setInput("spotEdit", makeCommunityVoteEdit());
    review.detectChanges();
    vote.detectChanges();
    expect(getButtonText(vote)).not.toContain("Yes");

    auth.isSignedIn = true;
    auth.user = { uid: "reviewer-user", data: { uid: "reviewer-user", display_name: "Reviewer" } };
    auth.authState$.next({ uid: "reviewer-user" });
    restore();
    await review.whenStable();
    await vote.whenStable();
    review.detectChanges();
    vote.detectChanges();

    expect(getButtonText(review)).toContain("Approve");
    expect(getButtonText(vote)).toContain("Yes");
  });

  it("hides merge vote buttons for organization review edits when the user cannot review", async () => {
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeOrganizationReviewEdit());

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const buttonText = getButtonText(fixture);
    expect(buttonText).not.toContain("Approve");
    expect(buttonText).not.toContain("Reject");
    expect(buttonText).not.toContain("Yes");
    expect(buttonText).not.toContain("No");
    expect(fixture.nativeElement.textContent).toContain(
      "Waiting for an organization reviewer."
    );
  });

  it("names an editor without a public profile only as a PK Spot member", async () => {
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeCommunityVoteEdit());

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(usersService.getPublicUserProfileByIdOnce).toHaveBeenCalledWith(
      "submitter-user"
    );
    expect(element.textContent).toContain("PK Spot member");
    expect(element.textContent).not.toContain("Submitter");
    expect(element.querySelector('a[href*="submitter-user"]')).toBeNull();
  });

  it("still shows an edit whose author was removed server-side", async () => {
    const { user: _user, ...withoutAuthor } = makeCommunityVoteEdit();
    for (const spotEdit of [withoutAuthor, { ...withoutAuthor, user: { uid: "" } }]) {
      const fixture = createFixture();
      fixture.componentRef.setInput("spotId", "spot-1");
      fixture.componentRef.setInput("spotEdit", spotEdit);

      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const element = fixture.nativeElement as HTMLElement;
      expect(element.textContent).toContain("PK Spot member");
      expect(element.textContent).toContain("What changed");
      expect(element.querySelector('a[href^="/u/"]')).toBeNull();
    }
    expect(usersService.getPublicUserProfileByIdOnce).not.toHaveBeenCalled();
  });

  it("links an editor whose profile is public", async () => {
    usersService.getPublicUserProfileByIdOnce.mockResolvedValueOnce({
      displayName: "Public Name",
      profilePicture: undefined,
    });
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput(
      "spotEdit",
      makeOrganizationReviewEdit("person@example.test")
    );

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.textContent).toContain("Public Name");
    expect(element.textContent).not.toContain("person@example.test");
    expect(element.textContent).not.toContain("PK Spot member");
    expect(element.querySelector('a[href*="submitter-user"]')).not.toBeNull();
  });

  it("names the signed-in user on their own edits", async () => {
    auth.authState$.next({
      uid: "submitter-user",
      data: { uid: "submitter-user", displayName: "Me Myself" },
    } as never);
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeCommunityVoteEdit());

    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain("Me Myself");
    expect(fixture.nativeElement.textContent).not.toContain("PK Spot member");
  });

  it("lets signed-in people report someone else's edit, not their own", async () => {
    const other = createFixture();
    other.componentRef.setInput("spotId", "spot-1");
    other.componentRef.setInput("spotEdit", makeCommunityVoteEdit());
    other.detectChanges();
    await other.whenStable();
    other.detectChanges();
    expect(getButtonText(other)).toContain("Report edit");

    auth.authState$.next({
      uid: "submitter-user",
      data: { uid: "submitter-user", displayName: "Me Myself" },
    } as never);
    const own = createFixture();
    own.componentRef.setInput("spotId", "spot-1");
    own.componentRef.setInput("spotEdit", makeCommunityVoteEdit());
    own.detectChanges();
    await own.whenStable();
    own.detectChanges();
    expect(getButtonText(own)).not.toContain("Report edit");
  });

  it("offers no vote on an edit that an organization rejected", async () => {
    const edit = makeOrganizationReviewEdit();
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput(
      "spotEdit",
      new SpotEdit(edit.id, {
        ...edit,
        review_status: "rejected",
        processing_status: "REJECTED_ORG_REVIEW",
      } as SpotEditSchema),
    );
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent;
    expect(text).toContain("Rejected by organization");
    expect(text).not.toContain("Vote to merge");
    expect(getButtonText(fixture)).not.toMatch(/Yes|No|Approve|Reject/u);
  });

  it("explains why an outdated edit was not approved", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    organizationsService.getReviewerOrganizations.mockResolvedValue([{ id: "wpf", name: "WPF" }]);
    spotEditsService.reviewVerifiedSpotEdit.mockRejectedValue({ code: "functions/aborted" });
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeOrganizationReviewEdit());
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    clickButton(fixture, "Approve");
    await fixture.whenStable();

    expect(snackBar.open).toHaveBeenCalledWith(
      expect.stringContaining("The Spot changed after this edit was written"),
      "Dismiss",
      { duration: 10_000 },
    );
  });

  it("confirms a community vote immediately while the aggregate refreshes", async () => {
    const fixture = createFixture();
    fixture.componentRef.setInput("spotId", "spot-1");
    fixture.componentRef.setInput("spotEdit", makeCommunityVoteEdit());

    fixture.detectChanges();
    await fixture.whenStable();

    clickButton(fixture, "Yes");
    await fixture.whenStable();
    fixture.detectChanges();

    const yesButton = Array.from(
      fixture.nativeElement.querySelectorAll("button") as NodeListOf<HTMLButtonElement>
    ).find((button) => button.textContent?.includes("Yes"));
    expect(yesButton?.classList.contains("vote-selected")).toBe(true);
    expect(spotEditsService.setSpotEditVote).toHaveBeenCalledWith(
      "spot-1",
      "community-vote",
      1,
      expect.objectContaining({ uid: "reviewer-user" })
    );
    expect(snackBar.open).toHaveBeenCalledWith(
      "Vote recorded",
      undefined,
      { duration: 2200 }
    );
  });
});

function createFixture(): ComponentFixture<SpotEditDetailsComponent> {
  return TestBed.createComponent(SpotEditDetailsComponent);
}

function makeOrganizationReviewEdit(displayName = "Submitter"): SpotEdit {
  const edit: SpotEditSchema = {
    type: "UPDATE",
    timestamp: Timestamp.fromMillis(1_718_800_000_000),
    timestamp_raw_ms: 1_718_800_000_000,
    approved: false,
    visibility: "private",
    review_status: "pending",
    review_organization_ids: ["wpf"],
    review_kind: "stewarded",
    user: {
      uid: "submitter-user",
      display_name: displayName,
    },
    data: {
      type: SpotTypes.PkPark,
    },
    prevData: {
      type: SpotTypes.School,
    },
    vote_summary: {
      yes_count: 0,
      no_count: 1,
      total_count: 1,
      ratio_yes_to_no: 0,
      submitter_vote: null,
      eligible_for_auto_approval: false,
    },
  };
  return new SpotEdit("edit-1", edit);
}

function makeCommunityVoteEdit(): SpotEdit {
  const edit: SpotEditSchema = {
    type: "UPDATE",
    timestamp: Timestamp.fromMillis(1_718_800_000_000),
    timestamp_raw_ms: 1_718_800_000_000,
    approved: false,
    visibility: "public",
    processing_status: "VOTING_OPEN",
    user: {
      uid: "submitter-user",
      display_name: "Submitter",
    },
    data: {
      type: SpotTypes.PkPark,
    },
    vote_summary: {
      yes_count: 0,
      no_count: 0,
      total_count: 0,
      ratio_yes_to_no: null,
      submitter_vote: null,
      eligible_for_auto_approval: false,
    },
  };
  return new SpotEdit("community-vote", edit);
}

function getButtonText(
  fixture: ComponentFixture<SpotEditDetailsComponent>
): string {
  return Array.from(
    fixture.nativeElement.querySelectorAll("button") as NodeListOf<HTMLElement>
  )
    .map((button) => button.textContent?.trim() ?? "")
    .join(" ");
}

function clickButton(
  fixture: ComponentFixture<SpotEditDetailsComponent>,
  label: string
): void {
  const button = Array.from(
    fixture.nativeElement.querySelectorAll("button") as NodeListOf<HTMLElement>
  ).find((element) => element.textContent?.includes(label));

  if (!button) {
    throw new Error(`Button not found: ${label}`);
  }

  button.click();
  fixture.detectChanges();
}
