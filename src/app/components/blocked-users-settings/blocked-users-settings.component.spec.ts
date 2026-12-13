import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { BehaviorSubject, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { BlockedUsersDialogComponent } from "../blocked-users-dialog/blocked-users-dialog.component";
import { BlockedUsersSettingsComponent } from "./blocked-users-settings.component";

describe("BlockedUsersSettingsComponent", () => {
  const userData = { blocked_users: ["blocked-a", "blocked-b"] };
  const authUser = { uid: "me", data: { data: userData } };
  const dialogOpen = vi.fn();

  beforeEach(() => {
    userData.blocked_users = ["blocked-a", "blocked-b"];
    dialogOpen.mockReset().mockReturnValue({ afterClosed: () => of(undefined) });
    TestBed.configureTestingModule({
      imports: [BlockedUsersSettingsComponent],
      providers: [
        { provide: AuthenticationService, useValue: { user: authUser, authState$: new BehaviorSubject(authUser) } },
      ],
    });
    TestBed.overrideProvider(MatDialog, { useValue: { open: dialogOpen } });
  });

  it("shows how many users are blocked and lists them only in the dialog", async () => {
    const fixture = TestBed.createComponent(BlockedUsersSettingsComponent);
    await fixture.whenStable();
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector("li")).toBeNull();

    const button = element.querySelector("button")!;
    expect(button.textContent).toContain("(2)");
    button.click();
    expect(dialogOpen).toHaveBeenCalledWith(BlockedUsersDialogComponent, expect.any(Object));
  });

  it("updates the count after unblocking in the dialog", async () => {
    dialogOpen.mockImplementation(() => {
      userData.blocked_users = ["blocked-b"];
      return { afterClosed: () => of(undefined) };
    });
    const fixture = TestBed.createComponent(BlockedUsersSettingsComponent);
    fixture.detectChanges();
    fixture.componentInstance.open();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector("button").textContent).toContain("(1)");
  });
});
