import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { FirebaseApp } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  deleteUser,
  getIdToken,
  initializeAuth,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from "firebase/auth";
import { Capacitor } from "@capacitor/core";
import { BehaviorSubject, Observable, of, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { AnalyticsService } from "../analytics.service";
import { ConsentService } from "../consent.service";
import { UsersService } from "./firestore/users.service";
import {
  AccountCreationError,
  AuthenticationService,
} from "./authentication.service";
import { RestoreCredentialsService } from "../restore-credentials.service";
import { FIREBASE_APP } from "./firebase-client.providers";
import { FunctionsAdapterService } from "./functions-adapter.service";

const authMock = vi.hoisted(() => ({
  currentUser: null as unknown,
  onAuthStateChanged: vi.fn(),
  setPersistence: vi.fn().mockResolvedValue(undefined),
}));

const nativeAuthMock = vi.hoisted(() => ({
  addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
  getCurrentUser: vi.fn().mockResolvedValue({ user: null }),
  getIdToken: vi.fn().mockResolvedValue({ token: "native-token" }),
  signOut: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@capacitor-firebase/authentication", () => ({
  FirebaseAuthentication: nativeAuthMock,
}));

vi.mock("firebase/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("firebase/auth")>();
  return {
    ...actual,
    getAuth: vi.fn(() => authMock),
    initializeAuth: vi.fn(() => authMock),
    signInWithEmailAndPassword: vi.fn(),
    signInWithPopup: vi.fn(),
    signOut: vi.fn(),
    sendEmailVerification: vi.fn(),
    createUserWithEmailAndPassword: vi.fn(),
    updateProfile: vi.fn(),
    sendPasswordResetEmail: vi.fn(),
    deleteUser: vi.fn(),
    getIdToken: vi.fn(),
  };
});

type FirebaseAuthStateCallback = (user: {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  providerData?: Array<{ providerId: string }>;
  displayName?: string | null;
} | null) => void;

type ScreenshotGlobal = typeof globalThis & {
  __PKSPOT_SCREENSHOT_AUTH_USER__?: unknown;
};

const firebaseUser = {
  uid: "auth-user-1",
  email: "auth-user@example.test",
  emailVerified: true,
  displayName: "Auth User",
  providerData: [{ providerId: "password" }],
};

describe("AuthenticationService", () => {
  let service: AuthenticationService;
  let usersServiceSpy: {
    getUserById: Mock;
    getAccountSetupState: Mock;
    addUser: Mock;
    initializePrivateData: Mock;
    deleteUser: Mock;
  };
  let consentServiceSpy: {
    hasConsent: Mock;
    executeWithConsent: Mock;
    executeWhenConsent: Mock;
    consentGranted$: Observable<boolean>;
  };
  let analyticsServiceSpy: {
    identifyUser: Mock;
    resetUser: Mock;
    trackEvent: Mock;
    reportError: Mock;
  };
  let restoreCredentialsSpy: {
    restoreSignedOutSession: Mock;
    provisionAfterUserAction: Mock;
    clearForSignedOutUser: Mock;
  };
  let functionsAdapterSpy: { call: Mock };

  beforeEach(() => {
    vi.clearAllMocks();
    delete (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_AUTH_USER__;
    authMock.currentUser = null;
    authMock.setPersistence.mockResolvedValue(undefined);

    usersServiceSpy = {
      getUserById: vi.fn().mockReturnValue(of(null)),
      getAccountSetupState: vi.fn().mockResolvedValue({
        publicProfileExists: false,
        privateDataExists: false,
      }),
      addUser: vi.fn().mockResolvedValue(undefined),
      initializePrivateData: vi.fn().mockResolvedValue(undefined),
      deleteUser: vi.fn().mockResolvedValue(undefined),
    };
    consentServiceSpy = {
      hasConsent: vi.fn(() => true),
      executeWithConsent: vi.fn((fn: () => unknown) => Promise.resolve(fn())),
      executeWhenConsent: vi.fn((fn: () => unknown) => Promise.resolve(fn())),
      consentGranted$: new BehaviorSubject<boolean>(true).asObservable(),
    };
    analyticsServiceSpy = {
      identifyUser: vi.fn(),
      resetUser: vi.fn(),
      trackEvent: vi.fn(),
      reportError: vi.fn(),
    };
    restoreCredentialsSpy = {
      restoreSignedOutSession: vi.fn().mockResolvedValue(undefined),
      provisionAfterUserAction: vi.fn().mockResolvedValue(undefined),
      clearForSignedOutUser: vi.fn().mockResolvedValue(undefined),
    };
    functionsAdapterSpy = {
      call: vi.fn().mockResolvedValue({ deleted: true }),
    };

    TestBed.configureTestingModule({
      providers: [
        AuthenticationService,
        { provide: UsersService, useValue: usersServiceSpy },
        {
          provide: FIREBASE_APP,
          useValue: {
            name: "test-app",
            options: {},
            automaticDataCollectionEnabled: false,
          } satisfies Partial<FirebaseApp>,
        },
        { provide: ConsentService, useValue: consentServiceSpy },
        { provide: AnalyticsService, useValue: analyticsServiceSpy },
        { provide: RestoreCredentialsService, useValue: restoreCredentialsSpy },
        { provide: FunctionsAdapterService, useValue: functionsAdapterSpy },
        { provide: PLATFORM_ID, useValue: "browser" },
      ],
    });

    service = TestBed.inject(AuthenticationService);
  });

  it("starts signed out until Firebase reports an auth state", () => {
    expect(service.isSignedIn).toBe(false);
    expect(service.isAdmin()).toBe(false);
    expect(service.user).toEqual({});
    expect(service.authState$.getValue()).toBeNull();
    expect(authMock.onAuthStateChanged).toHaveBeenCalled();
  });

  it("marks the auth state unresolved as soon as consent is granted, even without a detected session", () => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    localStorage.clear();
    const consentGranted$ = new BehaviorSubject<boolean>(false);
    let consent = false;

    TestBed.configureTestingModule({
      providers: [
        AuthenticationService,
        { provide: UsersService, useValue: usersServiceSpy },
        {
          provide: FIREBASE_APP,
          useValue: {
            name: "test-app",
            options: {},
            automaticDataCollectionEnabled: false,
          } satisfies Partial<FirebaseApp>,
        },
        {
          provide: ConsentService,
          useValue: {
            ...consentServiceSpy,
            hasConsent: vi.fn(() => consent),
            // Never settles, so only the synchronous consent path can start auth.
            executeWhenConsent: vi.fn(() => new Promise(() => undefined)),
            consentGranted$: consentGranted$.asObservable(),
          },
        },
        { provide: AnalyticsService, useValue: analyticsServiceSpy },
        { provide: RestoreCredentialsService, useValue: restoreCredentialsSpy },
        { provide: FunctionsAdapterService, useValue: functionsAdapterSpy },
        { provide: PLATFORM_ID, useValue: "browser" },
      ],
    });

    const pendingService = TestBed.inject(AuthenticationService);
    expect(pendingService.initialAuthStateResolved()).toBe(true);
    expect(authMock.onAuthStateChanged).not.toHaveBeenCalled();

    consent = true;
    consentGranted$.next(true);

    expect(pendingService.initialAuthStateResolved()).toBe(false);
    expect(authMock.onAuthStateChanged).toHaveBeenCalled();
  });

  it("registers the auth listener once when both consent paths complete", async () => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    localStorage.clear();
    const consentGranted$ = new BehaviorSubject<boolean>(false);
    let consent = false;
    let grantDeferredConsent = () => undefined as void;

    TestBed.configureTestingModule({
      providers: [
        AuthenticationService,
        { provide: UsersService, useValue: usersServiceSpy },
        {
          provide: FIREBASE_APP,
          useValue: {
            name: "test-app",
            options: {},
            automaticDataCollectionEnabled: false,
          } satisfies Partial<FirebaseApp>,
        },
        {
          provide: ConsentService,
          useValue: {
            ...consentServiceSpy,
            hasConsent: vi.fn(() => consent),
            // Mirrors waitForConsent(): the queued callback runs after the grant.
            executeWhenConsent: vi.fn(
              (fn: () => unknown) =>
                new Promise((resolve) => {
                  grantDeferredConsent = () => resolve(fn());
                }),
            ),
            consentGranted$: consentGranted$.asObservable(),
          },
        },
        { provide: AnalyticsService, useValue: analyticsServiceSpy },
        { provide: RestoreCredentialsService, useValue: restoreCredentialsSpy },
        { provide: FunctionsAdapterService, useValue: functionsAdapterSpy },
        { provide: PLATFORM_ID, useValue: "browser" },
      ],
    });

    TestBed.inject(AuthenticationService);
    consent = true;
    consentGranted$.next(true);
    grantDeferredConsent();
    await Promise.resolve();

    expect(authMock.onAuthStateChanged).toHaveBeenCalledTimes(1);
  });

  it("uses an injected store screenshot auth user without initializing Firebase auth", () => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    (globalThis as ScreenshotGlobal).__PKSPOT_SCREENSHOT_AUTH_USER__ = {
      uid: "store-screenshot-user",
      email: "screenshot@pkspot.app",
      emailVerified: true,
      providerId: "store-screenshot",
      data: {
        display_name: "Screenshot Admin",
        is_admin: true,
      },
    };

    TestBed.configureTestingModule({
      providers: [
        AuthenticationService,
        { provide: UsersService, useValue: usersServiceSpy },
        {
          provide: FIREBASE_APP,
          useValue: {
            name: "test-app",
            options: {},
            automaticDataCollectionEnabled: false,
          } satisfies Partial<FirebaseApp>,
        },
        { provide: ConsentService, useValue: consentServiceSpy },
        { provide: AnalyticsService, useValue: analyticsServiceSpy },
        { provide: RestoreCredentialsService, useValue: restoreCredentialsSpy },
        { provide: FunctionsAdapterService, useValue: functionsAdapterSpy },
        { provide: PLATFORM_ID, useValue: "browser" },
      ],
    });

    const screenshotService = TestBed.inject(AuthenticationService);

    expect(screenshotService.isSignedIn).toBe(true);
    expect(screenshotService.initialAuthStateResolved()).toBe(true);
    expect(screenshotService.authorizationStateResolved()).toBe(true);
    expect(screenshotService.isAdmin()).toBe(true);
    expect(screenshotService.authState$.getValue()).toEqual({
      uid: "store-screenshot-user",
      email: "screenshot@pkspot.app",
      emailVerified: true,
      providerId: "store-screenshot",
      data: expect.objectContaining({
        displayName: "Screenshot Admin",
        isAdmin: true,
      }),
    });
    expect(authMock.onAuthStateChanged).not.toHaveBeenCalled();
  });

  it("signs in with email and password through Firebase Auth", async () => {
    (signInWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: firebaseUser,
    });

    await service.signInEmailPassword("auth-user@example.test", "secret");

    expect(signInWithEmailAndPassword).toHaveBeenCalledWith(
      service.auth,
      "auth-user@example.test",
      "secret",
    );
  });

  it("signs out through Firebase Auth", async () => {
    (signOut as Mock).mockResolvedValueOnce(undefined);

    await service.logUserOut();

    expect(signOut).toHaveBeenCalledWith(service.auth);
  });

  describe("deleteAccount", () => {
    const signInFirebaseUser = () => {
      const callback = authMock.onAuthStateChanged.mock.calls.at(-1)?.[0] as
        | FirebaseAuthStateCallback
        | undefined;
      callback?.(firebaseUser);
      service.user = { uid: firebaseUser.uid };
    };

    it("deletes the account through the deleteAccount Function and signs out locally", async () => {
      signInFirebaseUser();
      (signOut as Mock).mockResolvedValueOnce(undefined);

      await service.deleteAccount();

      expect(getIdToken).toHaveBeenCalledWith(firebaseUser, true);
      expect(functionsAdapterSpy.call).toHaveBeenCalledWith("deleteAccount", {});
      expect(signOut).toHaveBeenCalledWith(service.auth);
      expect(deleteUser).not.toHaveBeenCalled();
      expect(usersServiceSpy.deleteUser).not.toHaveBeenCalled();
      expect(service.isSignedIn).toBe(false);
      expect(service.user).toEqual({});
    });

    it("asks for a fresh sign-in when the Function rejects an old one", async () => {
      signInFirebaseUser();
      functionsAdapterSpy.call.mockRejectedValueOnce(
        new Error("deleteAccount failed: FAILED_PRECONDITION - requires-recent-login"),
      );

      await expect(service.deleteAccount()).rejects.toMatchObject({
        code: "auth/requires-recent-login",
      });
      expect(deleteUser).not.toHaveBeenCalled();
    });

    it("falls back to client-side deletion when the Function is unavailable", async () => {
      signInFirebaseUser();
      functionsAdapterSpy.call.mockRejectedValueOnce(
        new Error("deleteAccount failed with HTTP 404"),
      );
      (deleteUser as Mock).mockResolvedValueOnce(undefined);

      await service.deleteAccount();

      expect(deleteUser).toHaveBeenCalledWith(firebaseUser);
      expect(usersServiceSpy.deleteUser).toHaveBeenCalledWith(firebaseUser.uid);
      expect(service.isSignedIn).toBe(false);
    });
  });

  it("runs registered cleanup before signing out", async () => {
    (signOut as Mock).mockResolvedValueOnce(undefined);
    service.user = { uid: "auth-user-1" };
    const cleanup = vi.fn(() => Promise.resolve());
    service.registerBeforeSignOutHandler(cleanup);

    await service.logUserOut();

    expect(cleanup).toHaveBeenCalledWith("auth-user-1");
    expect(cleanup.mock.invocationCallOrder[0]).toBeLessThan(
      (signOut as Mock).mock.invocationCallOrder[0],
    );
  });

  it("updates local auth state, analytics identity, profile data, and admin signal from auth listener", () => {
    const profile = { displayName: "Hydrated User", isAdmin: true };
    usersServiceSpy.getUserById.mockReturnValueOnce(of(profile));
    const authStateListener = authMock.onAuthStateChanged.mock
      .calls[0][0] as FirebaseAuthStateCallback;

    authStateListener(firebaseUser);

    expect(service.isSignedIn).toBe(true);
    expect(service.user.uid).toBe("auth-user-1");
    expect(service.user.email).toBe("auth-user@example.test");
    expect(service.user.emailVerified).toBe(true);
    expect(service.user.providerId).toBe("password");
    expect(service.user.data).toBe(profile);
    expect(service.isAdmin()).toBe(true);
    expect(service.authState$.getValue()).toBe(service.user);
    expect(usersServiceSpy.getUserById).toHaveBeenCalledWith("auth-user-1");
    expect(analyticsServiceSpy.identifyUser).toHaveBeenCalledWith(
      "auth-user-1",
      {
        email: "auth-user@example.test",
        display_name: "Auth User",
      },
    );
  });

  it("does not resolve authorization until the signed-in profile has loaded", async () => {
    const profile = new Subject<{ displayName: string; isAdmin: boolean }>();
    usersServiceSpy.getUserById.mockReturnValueOnce(profile);
    const authStateListener = authMock.onAuthStateChanged.mock
      .calls[0][0] as FirebaseAuthStateCallback;

    authStateListener(firebaseUser);

    expect(service.initialAuthStateResolved()).toBe(true);
    expect(service.authorizationStateResolved()).toBe(false);
    let authorizationResolved = false;
    const wait = service.waitForAuthorizationState().then(() => {
      authorizationResolved = true;
    });
    await Promise.resolve();
    expect(authorizationResolved).toBe(false);

    profile.next({ displayName: "Hydrated Admin", isAdmin: true });
    await wait;

    expect(service.authorizationStateResolved()).toBe(true);
    expect(service.isAdmin()).toBe(true);
  });

  it("resets local auth state and analytics identity when Firebase signs out", () => {
    const profile = { displayName: "Admin User", isAdmin: true };
    usersServiceSpy.getUserById.mockReturnValueOnce(of(profile));
    const authStateListener = authMock.onAuthStateChanged.mock
      .calls[0][0] as FirebaseAuthStateCallback;

    authStateListener(firebaseUser);
    expect(service.isAdmin()).toBe(true);
    authStateListener(null);

    expect(service.isSignedIn).toBe(false);
    expect(service.user.uid).toBe("");
    expect(service.user.data).toBeUndefined();
    expect(service.isAdmin()).toBe(false);
    expect(service.authState$.getValue()).toBeNull();
    expect(analyticsServiceSpy.resetUser).toHaveBeenCalled();
  });

  it("creates an email account, profile document, private data, and verification email", async () => {
    const createdUser = {
      ...firebaseUser,
      uid: "created-user",
      email: "created@example.test",
      emailVerified: false,
    };
    (createUserWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: createdUser,
    });
    (updateProfile as Mock).mockResolvedValueOnce(undefined);
    (sendEmailVerification as Mock).mockResolvedValueOnce(undefined);

    await service.createAccount("created@example.test", "secret", "Created User");

    expect(createUserWithEmailAndPassword).toHaveBeenCalledWith(
      service.auth,
      "created@example.test",
      "secret",
    );
    expect(updateProfile).toHaveBeenCalledWith(createdUser, {
      displayName: "Created User",
    });
    expect(usersServiceSpy.addUser).toHaveBeenCalledWith(
      "created-user",
      "Created User",
      { verified_email: false },
    );
    expect(usersServiceSpy.initializePrivateData).toHaveBeenCalledWith(
      "created-user",
      { settings: { maps: "googlemaps" } },
    );
    expect(sendEmailVerification).toHaveBeenCalledWith(createdUser);
  });

  it("rejects duplicate account creation attempts while one is in progress", async () => {
    (createUserWithEmailAndPassword as Mock).mockReturnValueOnce(
      new Promise(() => undefined),
    );

    void service.createAccount("created@example.test", "secret", "Created User");

    await expect(
      service.createAccount("created@example.test", "secret", "Created User"),
    ).rejects.toThrow("Account creation is already in progress");
    expect(createUserWithEmailAndPassword).toHaveBeenCalledTimes(1);
  });

  it("identifies the failed account setup stage without logging account data", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    (createUserWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: { ...firebaseUser, uid: "created-user" },
    });
    (updateProfile as Mock).mockRejectedValueOnce({
      code: "auth/internal-error",
      message:
        "Raw provider error for private@example.test, Private Name, secret",
    });

    await expect(
      service.createAccount("private@example.test", "secret", "Private Name"),
    ).rejects.toEqual(
      expect.objectContaining<AccountCreationError>({
        stage: "auth_profile",
        code: "auth/internal-error",
      }),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "[Auth] Email account creation failed",
      {
        stage: "auth_profile",
        code: "auth/internal-error",
        platform: "web",
        firebase_user_created: true,
        firebase_user_exists: true,
      },
    );
    expect(analyticsServiceSpy.reportError).toHaveBeenCalledWith(
      expect.objectContaining<AccountCreationError>({
        name: "AccountCreationError",
        stage: "auth_profile",
        code: "auth/internal-error",
      }),
      {
        context: "email_account_creation",
        feature: "authentication",
        action: "create_account",
        severity: "error",
        handled: true,
        userFacing: false,
        properties: {
          failure_stage: "auth_profile",
          error_code: "auth/internal-error",
          platform: "web",
          firebase_user_created: true,
          firebase_user_exists: true,
          $exception_fingerprint:
            "email_account_creation:auth_profile:auth/internal-error",
        },
      },
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "private@example.test",
    );
    expect(JSON.stringify(consoleError.mock.calls)).not.toContain(
      "Private Name",
    );
    expect(
      JSON.stringify(analyticsServiceSpy.reportError.mock.calls),
    ).not.toContain("private@example.test");
    expect(
      JSON.stringify(analyticsServiceSpy.reportError.mock.calls),
    ).not.toContain("Private Name");
    expect(
      JSON.stringify(analyticsServiceSpy.reportError.mock.calls),
    ).not.toContain("secret");
    expect(
      JSON.stringify(analyticsServiceSpy.reportError.mock.calls),
    ).not.toContain("Raw provider error");
  });

  it("attributes setup-state read failures to Firebase Auth while recording that the user exists", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    (createUserWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: { ...firebaseUser, uid: "created-user" },
    });
    usersServiceSpy.getAccountSetupState.mockRejectedValueOnce({
      code: "permission-denied",
    });

    await expect(
      service.createAccount("created@example.test", "secret", "Created User"),
    ).rejects.toEqual(
      expect.objectContaining<AccountCreationError>({
        stage: "firebase_auth",
        code: "permission-denied",
      }),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "[Auth] Email account creation failed",
      expect.objectContaining({
        stage: "firebase_auth",
        firebase_user_created: true,
        firebase_user_exists: true,
      }),
    );
    expect(analyticsServiceSpy.reportError).toHaveBeenCalledWith(
      expect.any(AccountCreationError),
      expect.objectContaining({
        properties: expect.objectContaining({
          failure_stage: "firebase_auth",
          firebase_user_created: true,
          firebase_user_exists: true,
        }),
      }),
    );
  });

  it("resumes incomplete setup when Firebase Auth already created the account", async () => {
    const createdUser = {
      ...firebaseUser,
      uid: "recoverable-user",
      displayName: null,
      emailVerified: false,
    };
    (createUserWithEmailAndPassword as Mock)
      .mockResolvedValueOnce({ user: createdUser })
      .mockRejectedValueOnce({ code: "auth/email-already-in-use" });
    (signInWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: createdUser,
    });
    (updateProfile as Mock)
      .mockRejectedValueOnce({ code: "auth/internal-error" })
      .mockResolvedValueOnce(undefined);
    (sendEmailVerification as Mock).mockResolvedValueOnce(undefined);

    await expect(
      service.createAccount("recover@example.test", "secret", "Recover Me"),
    ).rejects.toEqual(
      expect.objectContaining<AccountCreationError>({
        stage: "auth_profile",
      }),
    );

    await service.createAccount(
      "recover@example.test",
      "secret",
      "Recover Me",
    );

    expect(signInWithEmailAndPassword).toHaveBeenCalledWith(
      service.auth,
      "recover@example.test",
      "secret",
    );
    expect(usersServiceSpy.addUser).toHaveBeenCalledTimes(1);
    expect(usersServiceSpy.initializePrivateData).toHaveBeenCalledTimes(1);
    expect(sendEmailVerification).toHaveBeenCalledWith(createdUser);
  });

  it("distinguishes a failed recovery from creating a Firebase user", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const existingUser = {
      ...firebaseUser,
      uid: "recoverable-user",
      displayName: null,
      emailVerified: false,
    };
    (createUserWithEmailAndPassword as Mock).mockRejectedValueOnce({
      code: "auth/email-already-in-use",
    });
    (signInWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: existingUser,
    });
    (updateProfile as Mock).mockRejectedValueOnce({
      code: "auth/internal-error",
    });

    await expect(
      service.createAccount("recover@example.test", "secret", "Recover Me"),
    ).rejects.toEqual(
      expect.objectContaining<AccountCreationError>({
        stage: "auth_profile",
        code: "auth/internal-error",
      }),
    );

    expect(consoleError).toHaveBeenCalledWith(
      "[Auth] Email account creation failed",
      expect.objectContaining({
        firebase_user_created: false,
        firebase_user_exists: true,
      }),
    );
    expect(analyticsServiceSpy.reportError).toHaveBeenCalledWith(
      expect.any(AccountCreationError),
      expect.objectContaining({
        properties: expect.objectContaining({
          firebase_user_created: false,
          firebase_user_exists: true,
        }),
      }),
    );
  });

  it("does not overwrite completed setup while recovering an existing Auth account", async () => {
    const existingUser = {
      ...firebaseUser,
      uid: "existing-user",
      displayName: "Existing Name",
      emailVerified: true,
    };
    (createUserWithEmailAndPassword as Mock).mockRejectedValueOnce({
      code: "auth/email-already-in-use",
    });
    (signInWithEmailAndPassword as Mock).mockResolvedValueOnce({
      user: existingUser,
    });
    usersServiceSpy.getAccountSetupState.mockResolvedValueOnce({
      publicProfileExists: true,
      privateDataExists: true,
    });

    await service.createAccount(
      "existing@example.test",
      "secret",
      "Replacement Name",
    );

    expect(updateProfile).not.toHaveBeenCalled();
    expect(usersServiceSpy.addUser).not.toHaveBeenCalled();
    expect(usersServiceSpy.initializePrivateData).not.toHaveBeenCalled();
    expect(sendEmailVerification).not.toHaveBeenCalled();
  });

  it("creates a profile for a new Google sign-in user", async () => {
    const googleUser = {
      ...firebaseUser,
      uid: "google-user",
      displayName: "Google User",
      providerData: [{ providerId: "google.com" }],
    };
    (signInWithPopup as Mock).mockResolvedValueOnce({ user: googleUser });
    usersServiceSpy.getUserById.mockReturnValueOnce(of(null));

    await service.signInGoogle();

    expect(signInWithPopup).toHaveBeenCalled();
    expect(usersServiceSpy.addUser).toHaveBeenCalledWith(
      "google-user",
      "Google User",
      { verified_email: true },
    );
    expect(usersServiceSpy.initializePrivateData).toHaveBeenCalledWith(
      "google-user",
      { settings: { maps: "googlemaps" } },
    );
  });

  it("does not overwrite an existing Google sign-in profile", async () => {
    const googleUser = {
      ...firebaseUser,
      uid: "google-user",
      displayName: "Google User",
      providerData: [{ providerId: "google.com" }],
    };
    (signInWithPopup as Mock).mockResolvedValueOnce({ user: googleUser });
    usersServiceSpy.getUserById.mockReturnValueOnce(
      of({ displayName: "Existing User" }),
    );

    await service.signInGoogle();

    expect(usersServiceSpy.addUser).not.toHaveBeenCalled();
    expect(usersServiceSpy.initializePrivateData).not.toHaveBeenCalled();
  });

  it("rejects duplicate Google sign-in attempts while one is in progress", async () => {
    (signInWithPopup as Mock).mockReturnValueOnce(
      new Promise(() => undefined),
    );

    void service.signInGoogle();

    await expect(service.signInGoogle()).rejects.toThrow(
      "Google sign-in is already in progress",
    );
    expect(signInWithPopup).toHaveBeenCalledTimes(1);
  });

  it("sends verification email to the current Firebase user", async () => {
    (sendEmailVerification as Mock).mockResolvedValueOnce(undefined);
    const authStateListener = authMock.onAuthStateChanged.mock
      .calls[0][0] as FirebaseAuthStateCallback;
    authStateListener(firebaseUser);

    await service.resendVerificationEmail();

    expect(sendEmailVerification).toHaveBeenCalledWith(firebaseUser);
  });

  it("sends password reset emails through Firebase Auth", async () => {
    (sendPasswordResetEmail as Mock).mockResolvedValueOnce(undefined);

    await service.sendPasswordReset("reset@example.test");

    expect(sendPasswordResetEmail).toHaveBeenCalledWith(
      service.auth,
      "reset@example.test",
    );
  });

  it("skips eager web Firebase Auth setup on iOS startup while still supporting password reset", async () => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    const isNativeSpy = vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    const platformSpy = vi.spyOn(Capacitor, "getPlatform").mockReturnValue("ios");

    try {
      TestBed.configureTestingModule({
        providers: [
          AuthenticationService,
          { provide: UsersService, useValue: usersServiceSpy },
          {
            provide: FIREBASE_APP,
            useValue: {
              name: "test-app",
              options: {},
              automaticDataCollectionEnabled: false,
            } satisfies Partial<FirebaseApp>,
          },
          { provide: ConsentService, useValue: consentServiceSpy },
          { provide: AnalyticsService, useValue: analyticsServiceSpy },
          { provide: RestoreCredentialsService, useValue: restoreCredentialsSpy },
          { provide: FunctionsAdapterService, useValue: functionsAdapterSpy },
          { provide: PLATFORM_ID, useValue: "browser" },
        ],
      });

      const iosService = TestBed.inject(AuthenticationService);
      await Promise.resolve();
      await Promise.resolve();

      expect(nativeAuthMock.addListener).toHaveBeenCalledWith(
        "authStateChange",
        expect.any(Function),
      );
      expect(nativeAuthMock.getCurrentUser).toHaveBeenCalled();
      expect(initializeAuth).not.toHaveBeenCalled();
      expect(authMock.setPersistence).not.toHaveBeenCalled();

      (sendPasswordResetEmail as Mock).mockResolvedValueOnce(undefined);
      await iosService.sendPasswordReset("ios@example.test");
      expect(initializeAuth).toHaveBeenCalledTimes(1);
      expect(sendPasswordResetEmail).toHaveBeenCalledWith(
        authMock,
        "ios@example.test",
      );
    } finally {
      isNativeSpy.mockRestore();
      platformSpy.mockRestore();
    }
  });
});
