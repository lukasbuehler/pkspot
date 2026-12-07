import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { provideRouter } from "@angular/router";
import { BehaviorSubject, Subject, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { BlockedUsersSettingsComponent } from "./blocked-users-settings.component";

describe("BlockedUsersSettingsComponent", () => {
  const userData = { blocked_users: ["blocked-a", "blocked-b"] };
  const authUser = { uid: "me", data: { data: userData } };
  const unblockUser = vi.fn();
  const getAccessibleUserProfile = vi.fn();
  const dialogOpen = vi.fn();

  beforeEach(async () => {
    userData.blocked_users = ["blocked-a", "blocked-b"];
    unblockUser.mockReset().mockResolvedValue(undefined);
    getAccessibleUserProfile.mockReset().mockImplementation(async (id: string) =>
      id === "blocked-a" ? { displayName: "Alex" } : null,
    );
    dialogOpen.mockReset().mockReturnValue({ afterClosed: () => of(true) });
    TestBed.configureTestingModule({
      imports: [BlockedUsersSettingsComponent],
      providers: [
        provideRouter([]),
        {
          provide: AuthenticationService,
          useValue: { user: authUser, authState$: new BehaviorSubject(authUser) },
        },
        { provide: UsersService, useValue: { unblockUser, getAccessibleUserProfile } },
        { provide: MatSnackBar, useValue: { open: vi.fn() } },
      ],
    });
    TestBed.overrideProvider(MatDialog, { useValue: { open: dialogOpen } });
  });

  async function render() {
    const fixture = TestBed.createComponent(BlockedUsersSettingsComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  }

  const names = (element: HTMLElement) =>
    Array.from(element.querySelectorAll("li a")).map((a) => a.textContent?.trim());

  it("lists blocked users by name with a fallback for unavailable profiles", async () => {
    const fixture = await render();
    expect(names(fixture.nativeElement)).toEqual(["Alex", "Unknown user"]);
  });

  it("unblocks a user after confirmation and removes them from the list", async () => {
    const fixture = await render();
    await fixture.componentInstance.unblock("blocked-a");
    fixture.detectChanges();

    expect(dialogOpen).toHaveBeenCalled();
    expect(unblockUser).toHaveBeenCalledWith("me", "blocked-a");
    expect(userData.blocked_users).toEqual(["blocked-b"]);
    expect(names(fixture.nativeElement)).toEqual(["Unknown user"]);
  });

  it("keeps the user blocked when the dialog is cancelled", async () => {
    dialogOpen.mockReturnValue({ afterClosed: () => of(undefined) });
    const fixture = await render();
    await fixture.componentInstance.unblock("blocked-a");

    expect(unblockUser).not.toHaveBeenCalled();
    expect(fixture.componentInstance.blockedIds()).toEqual(["blocked-a", "blocked-b"]);
  });

  it("ignores a second unblock while the first confirmation is open", async () => {
    const closed = new Subject<boolean>();
    dialogOpen.mockReturnValue({ afterClosed: () => closed });
    const fixture = await render();
    const first = fixture.componentInstance.unblock("blocked-a");
    await fixture.componentInstance.unblock("blocked-b");
    closed.next(true);
    closed.complete();
    await first;

    expect(dialogOpen).toHaveBeenCalledTimes(1);
    expect(unblockUser).toHaveBeenCalledTimes(1);
    expect(unblockUser).toHaveBeenCalledWith("me", "blocked-a");
  });

  it("shows an empty state without blocked users", async () => {
    userData.blocked_users = [];
    const fixture = await render();
    expect(fixture.nativeElement.textContent).toContain("You have not blocked anyone.");
  });
});
