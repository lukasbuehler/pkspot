import { LOCALE_ID, PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BehaviorSubject, of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { AccountLocaleService } from "./account-locale.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { UsersService } from "./firebase/firestore/users.service";

function setUp(stored: string | undefined, platform = "browser", locale = "de") {
  const authState$ = new BehaviorSubject<{ uid: string } | null>(null);
  const updatePrivateData = vi.fn(async () => undefined);
  TestBed.configureTestingModule({
    providers: [
      { provide: LOCALE_ID, useValue: locale },
      { provide: PLATFORM_ID, useValue: platform },
      { provide: AuthenticationService, useValue: { authState$ } },
      {
        provide: UsersService,
        useValue: {
          getPrivateData: () => of(stored === undefined ? null : { ui_locale: stored }),
          updatePrivateData,
        },
      },
    ],
  });
  TestBed.inject(AccountLocaleService);
  return { authState$, updatePrivateData };
}

describe("AccountLocaleService", () => {
  it("saves the app language when the account has none or another one", () => {
    const { authState$, updatePrivateData } = setUp("en");
    authState$.next({ uid: "user-1" });
    expect(updatePrivateData).toHaveBeenCalledWith("user-1", { ui_locale: "de" });
  });

  it("writes nothing when the language is already stored", () => {
    const { authState$, updatePrivateData } = setUp("de");
    authState$.next({ uid: "user-1" });
    expect(updatePrivateData).not.toHaveBeenCalled();
  });

  it("stores the base language for a regional build", () => {
    const { authState$, updatePrivateData } = setUp(undefined, "browser", "de-CH");
    authState$.next({ uid: "user-1" });
    expect(updatePrivateData).toHaveBeenCalledWith("user-1", { ui_locale: "de" });
  });

  it("does nothing signed out or during server rendering", () => {
    const signedOut = setUp(undefined);
    signedOut.authState$.next(null);
    expect(signedOut.updatePrivateData).not.toHaveBeenCalled();
    TestBed.resetTestingModule();
    const server = setUp(undefined, "server");
    server.authState$.next({ uid: "user-1" });
    expect(server.updatePrivateData).not.toHaveBeenCalled();
  });
});
