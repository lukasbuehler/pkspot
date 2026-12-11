import { ChangeDetectorRef, signal } from "@angular/core";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { TestBed } from "@angular/core/testing";
import { ActivatedRoute, convertToParamMap, Router } from "@angular/router";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { BehaviorSubject, of } from "rxjs";
import { vi } from "vitest";

import { AuthenticationService } from "../../services/firebase/authentication.service";
import { ConsentService } from "../../services/consent.service";
import { MetaTagService } from "../../services/meta-tag.service";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { FirebaseAppCheckService } from "../../services/firebase/app-check.service";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { MapPerformanceProfilerService } from "../../services/map-performance-profiler.service";
import { ExternalMediaPreferencesService } from "../../services/external-media-preferences.service";
import { AppSettingsService } from "../../services/app-settings.service";
import { AccountPreferencesService } from "../../services/account-preferences.service";
import { UiLanguageService } from "../../services/ui-language.service";
import { AnalyticsService } from "../../services/analytics.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { LocationAccessService } from "../../services/location-access.service";
import { SettingsPageComponent } from "./settings-page.component";

type StubUser = {
  uid?: string;
  email?: string;
  data?: { data: Record<string, unknown> };
};

/** Lets the promise chains in the component finish, then renders. */
async function settle(fixture: { whenStable(): Promise<unknown> }) {
  await new Promise((resolve) => setTimeout(resolve));
  await fixture.whenStable();
}

describe("SettingsPageComponent", () => {
  let user: StubUser;
  let authState$: BehaviorSubject<StubUser | null>;
  let paramMap$: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  let queryParamMap$: BehaviorSubject<ReturnType<typeof convertToParamMap>>;
  let changePassword: ReturnType<typeof vi.fn>;
  let deleteAccount: ReturnType<typeof vi.fn>;
  let snackbarOpen: ReturnType<typeof vi.fn>;
  let paused: ReturnType<typeof signal<boolean>>;

  beforeEach(() => {
    // The real service mutates and re-emits one user object, as it does when
    // Firestore returns the profile after the auth session is restored.
    user = { uid: "user-1", email: "rider@example.com" };
    paused = signal(false);
    authState$ = new BehaviorSubject<StubUser | null>(user);
    paramMap$ = new BehaviorSubject(convertToParamMap({}));
    queryParamMap$ = new BehaviorSubject(convertToParamMap({}));
    changePassword = vi.fn();
    deleteAccount = vi.fn();
    snackbarOpen = vi.fn();

    TestBed.configureTestingModule({
      imports: [SettingsPageComponent],
      providers: [
        {
          provide: AuthenticationService,
          useValue: {
            user,
            authState$,
            initialAuthStateResolved: signal(true),
            preparePopupSignIn: vi.fn(),
            changePassword,
            deleteAccount,
          },
        },
        { provide: ConsentService, useValue: { hasConsent: signal(true) } },
        {
          provide: ActivatedRoute,
          useValue: {
            snapshot: {
              paramMap: convertToParamMap({}),
              queryParamMap: convertToParamMap({}),
            },
            paramMap: paramMap$,
            queryParamMap: queryParamMap$,
          },
        },
        { provide: Router, useValue: { navigate: vi.fn() } },
        { provide: MetaTagService, useValue: { setStaticPageMetaTags: vi.fn(), setRobotsContent: vi.fn() } },
        {
          provide: AgeAssuranceService,
          useValue: { hasAdultFeatureEligibility: () => true },
        },
        {
          provide: AgeEligibilityService,
          useValue: {
            declaration: signal(undefined),
            upcomingVerificationMs: signal(undefined),
            selfDeclarationEnabled: signal(false),
            gate: signal("unavailable"),
            consentFeaturesAllowed: signal(true),
            deletionDueMs: signal(undefined),
            suggestedBand: signal(undefined),
            recordLoaded: signal(false),
            adultActionsPaused: paused,
          },
        },
        {
          provide: FirebaseAppCheckService,
          useValue: { status: signal({ state: "idle" }) },
        },
        {
          provide: MatDialog,
          useValue: { open: vi.fn(() => ({ afterClosed: () => of(true) })) },
        },
        { provide: FeatureTelemetryService, useValue: {} },
        { provide: MapPerformanceProfilerService, useValue: {} },
        { provide: ExternalMediaPreferencesService, useValue: {} },
        { provide: AppSettingsService, useValue: {} },
        { provide: AccountPreferencesService, useValue: {} },
        { provide: UiLanguageService, useValue: {} },
        { provide: AnalyticsService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: LocationAccessService, useValue: {} },
        { provide: MatSnackBar, useValue: { open: snackbarOpen } },
      ],
    });
    // Render only the profile access state so the tests isolate change detection.
    TestBed.overrideComponent(SettingsPageComponent, {
      set: { template: "{{ profilePrivacy }}", imports: [] },
    });
  });

  it("opens the account deletion confirmation from the under-13 notice link", async () => {
    queryParamMap$.next(convertToParamMap({ delete: "1" }));
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await fixture.whenStable();
    expect(fixture.componentInstance.selectedPoint).toBe("account");
    expect(fixture.componentInstance.showDeleteConfirmation).toBe(true);
  });

  it("shows the stored profile access once the profile loads after the first render", async () => {
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent.trim()).toBe("private");

    user.data = {
      data: {
        account_privacy: "public",
        profile_visibility: "public",
        public_profile_enabled: true,
      },
    };
    authState$.next(user);
    await fixture.whenStable();

    expect(fixture.nativeElement.textContent.trim()).toBe("public");
  });

  it("keeps a public profile public while paused but does not let a private one go public", async () => {
    paused.set(true);
    user.data = {
      data: {
        account_privacy: "public",
        profile_visibility: "public",
        public_profile_enabled: true,
        public_search: false,
      },
    };
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await fixture.whenStable();
    const component = fixture.componentInstance;
    expect(fixture.nativeElement.textContent.trim()).toBe("public");
    expect(component.canSelectPublicProfile).toBe(true);
    // Search discovery was off: turning it on is new exposure.
    expect(component.canEnablePublicSearch).toBe(false);
    component.setPublicSearch(true);
    expect(component.publicSearch).toBe(false);
    // Going private always works.
    component.setProfilePrivacy("private");
    expect(component.profilePrivacy).toBe("private");

    user.data.data["public_profile_enabled"] = false;
    expect(component.canSelectPublicProfile).toBe(false);
    component.setProfilePrivacy("public");
    expect(component.profilePrivacy).toBe("private");
  });

  it("stops following auth updates once settings is destroyed", async () => {
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await fixture.whenStable();
    expect(authState$.observed).toBe(true);

    fixture.destroy();

    expect(authState$.observed).toBe(false);
  });

  it("restores the saved profile in the hidden form when edits are discarded", async () => {
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await fixture.whenStable();
    const component = fixture.componentInstance;
    const discardChanges = vi.fn();
    component.editProfileComponent = {
      discardChanges,
    } as unknown as SettingsPageComponent["editProfileComponent"];
    component.menuPoints[0].hasChanges = true;

    await expect(component.confirmLeave()).resolves.toBe(true);

    expect(discardChanges).toHaveBeenCalledOnce();
    expect(component.menuPoints[0].hasChanges).toBe(false);
  });

  it("follows browser Back between settings sections", async () => {
    TestBed.overrideComponent(SettingsPageComponent, {
      set: { template: "{{ selectedPoint }}", imports: [] },
    });
    paramMap$.next(convertToParamMap({ tab: "about" }));
    const fixture = TestBed.createComponent(SettingsPageComponent);
    await settle(fixture);
    expect(fixture.nativeElement.textContent.trim()).toBe("about");

    // Back to /settings/general reuses the component and changes only the param.
    paramMap$.next(convertToParamMap({ tab: "general" }));
    await settle(fixture);

    expect(fixture.nativeElement.textContent.trim()).toBe("general");
  });

  it("enables the password form again after a failed change", async () => {
    TestBed.overrideComponent(SettingsPageComponent, {
      set: { template: "{{ isChangingPassword }}", imports: [] },
    });
    let rejectChange!: (error: unknown) => void;
    changePassword.mockReturnValue(
      new Promise((_resolve, reject) => (rejectChange = reject)),
    );
    const fixture = TestBed.createComponent(SettingsPageComponent);
    const component = fixture.componentInstance;
    await fixture.whenStable();

    component.currentPassword = "wrong-password";
    component.newPassword = "new-password";
    component.confirmNewPassword = "new-password";
    component.changePassword();
    // A click would mark the view; a direct call has to do it itself.
    fixture.debugElement.injector.get(ChangeDetectorRef).markForCheck();
    await fixture.whenStable();
    expect(fixture.nativeElement.textContent.trim()).toBe("true");

    rejectChange({ code: "auth/wrong-password" });
    await settle(fixture);

    expect(fixture.nativeElement.textContent.trim()).toBe("false");
    expect(snackbarOpen).toHaveBeenCalled();
  });

  it("keeps the delete confirmation open after a wrong password", async () => {
    TestBed.overrideComponent(SettingsPageComponent, {
      set: { template: "{{ showDeleteConfirmation }}", imports: [] },
    });
    deleteAccount.mockRejectedValue({ code: "auth/invalid-credential" });
    const fixture = TestBed.createComponent(SettingsPageComponent);
    const component = fixture.componentInstance;
    await fixture.whenStable();

    component.confirmDeleteAccount();
    component.deleteAccountPassword = "wrong-password";
    component.deleteAccount();
    await settle(fixture);

    expect(deleteAccount).toHaveBeenCalledWith("wrong-password");
    expect(fixture.nativeElement.textContent.trim()).toBe("true");
    expect(component.deleteAccountPassword).toBe("");
    expect(snackbarOpen.mock.calls[0][0]).toBe("Incorrect password. Please try again.");
  });
});
