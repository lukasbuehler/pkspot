import {
  inject,
  Injectable,
  PLATFORM_ID,
  signal,
} from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import {
  OAuthProvider,
  GoogleAuthProvider,
  Auth,
  browserPopupRedirectResolver,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithCredential,
  User as FirebaseUser,
  signOut,
  sendEmailVerification,
  createUserWithEmailAndPassword,
  updateProfile,
  updateEmail,
  updatePassword,
  reauthenticateWithCredential,
  EmailAuthCredential,
  deleteUser,
  getIdToken,
  sendPasswordResetEmail,
  indexedDBLocalPersistence,
  browserLocalPersistence,
  inMemoryPersistence,
  reauthenticateWithPopup,
  AuthProvider,
  type UserCredential,
  connectAuthEmulator,
} from "firebase/auth";
import { getFirebaseAuth, preloadPopupSignIn } from "./firebase-auth";
import {
  BehaviorSubject,
  filter,
  firstValueFrom,
  Subscription,
  take,
} from "rxjs";
import { User } from "../../../db/models/User";
import { UsersService } from "./firestore/users.service";
import { UserSchema } from "../../../db/schemas/UserSchema";
import { PrivateUserDataSchema } from "../../../db/schemas/PrivateUserDataSchema";
import { ConsentAwareService } from "../consent-aware.service";
import { Capacitor } from "@capacitor/core";
import {
  FirebaseAuthentication,
  type SignInResult,
  User as CapacitorFirebaseUser,
} from "@capacitor-firebase/authentication";
import { Browser } from "@capacitor/browser";
import { getFirebaseEmulatorSettings } from "./firebase-emulator.config";
import { FIREBASE_APP } from "./firebase-client.providers";
import { RestoreCredentialsService } from "../restore-credentials.service";
import { FunctionsAdapterService } from "./functions-adapter.service";

interface AuthServiceUser {
  uid?: string;
  email?: string;
  emailVerified?: boolean;
  data?: User;
  providerId?: string;
}

type ScreenshotGlobal = typeof globalThis & {
  __PKSPOT_SCREENSHOT_AUTH_USER__?: unknown;
};

interface ScreenshotAuthUser extends AuthServiceUser {
  uid: string;
}

export type AccountCreationStage =
  | "consent"
  | "firebase_auth"
  | "auth_profile"
  | "public_profile"
  | "private_settings"
  | "verification_email";

export class AccountCreationError extends Error {
  constructor(
    readonly stage: AccountCreationStage,
    readonly code: string | null,
  ) {
    super(`Account creation failed during ${stage}`);
    this.name = "AccountCreationError";
  }
}

let authEmulatorConnected = false;

@Injectable({
  providedIn: "root",
})
export class AuthenticationService extends ConsentAwareService {
  // Public properties
  public isSignedIn: boolean = false;
  /**
   * The user from the database corresponding to the currently authenticated user
   */
  public user: AuthServiceUser = {};

  public authState$: BehaviorSubject<AuthServiceUser | null> =
    new BehaviorSubject<AuthServiceUser | null>(null);

  /**
   * True once the first Firebase/native auth-state response has arrived.
   * This is separate from authState$ because its initial null value only means
   * "unknown", not "signed out".
   */
  public readonly initialAuthStateResolved = signal(false);
  /**
   * True once authorization-relevant profile data has resolved. Signed-in
   * users stay unresolved until their Firestore profile has loaded, because
   * roles such as `isAdmin` do not exist on the basic Firebase auth user.
   */
  public readonly authorizationStateResolved = signal(false);
  private readonly authorizationStateSubject = new BehaviorSubject(false);
  public readonly authorizationStateResolved$ =
    this.authorizationStateSubject.asObservable();
  /** Reactive admin state for UI gates. Always false while signed out. */
  public readonly isAdmin = signal(false);

  private _platformId = inject(PLATFORM_ID);
  private readonly _firebaseApp = inject(FIREBASE_APP);
  private readonly _restoreCredentials = inject(RestoreCredentialsService);
  private readonly _functions = inject(FunctionsAdapterService);
  private readonly _beforeSignOutHandlers = new Set<
    (userId: string) => Promise<void>
  >();

  private get _isBrowser(): boolean {
    return isPlatformBrowser(this._platformId);
  }

  private _auth: Auth | null = null;
  public get auth() {
    return this._ensureAuth();
  }
  private _authStateListenerInitialized = false;
  private _authInitializationPromise: Promise<void> | null = null;
  private _lastAnalyticsIdentifiedUid: string | null = null;
  private _analyticsHasIdentifiedUser = false;

  // Guard against concurrent account creation attempts
  private _isCreatingAccount = false;
  // Guard against concurrent Google sign-in attempts
  private _isSigningInWithGoogle = false;
  // Guard against concurrent Apple sign-in attempts
  private _isSigningInWithApple = false;
  // Guard against concurrent email sign-in attempts
  private _isSigningInWithEmail = false;

  // Local override for profile picture to prevent flickering/reversion during session
  public overrideProfilePicture: any | null = null;
  private _userDataSubscription: Subscription | null = null;

  // Google Web Client ID for OAuth fallback (Chrome Custom Tabs)
  private readonly GOOGLE_WEB_CLIENT_ID =
    "294969617102-fuif26sghnbtrpecffne0909a4ders0e.apps.googleusercontent.com";

  /**
   * Returns true if running on a native platform (iOS/Android)
   */
  private get _isNative(): boolean {
    return Capacitor.isNativePlatform();
  }

  constructor(private _userService: UsersService) {
    super();

    // Skip auth initialization on server (SSR)
    if (!this._isBrowser) {
      this.initialAuthStateResolved.set(true);
      this._setAuthorizationStateResolved(true);
      return;
    }

    const screenshotAuthUser = this._readScreenshotAuthUser();
    if (screenshotAuthUser) {
      this.user = screenshotAuthUser;
      this.isSignedIn = true;
      this.isAdmin.set(screenshotAuthUser.data?.isAdmin === true);
      this.initialAuthStateResolved.set(true);
      this._setAuthorizationStateResolved(true);
      this.authState$.next(screenshotAuthUser);
      return;
    }

    // Check for existing session without triggering Firebase API calls
    this._checkExistingSessionSafely();

    if (!this.hasConsent()) {
      this.initialAuthStateResolved.set(true);
      this._setAuthorizationStateResolved(true);
    }

    // Setup Firebase auth state listener only after consent
    this.executeWhenConsent(() => this._initializeAuthAfterConsent()).catch(() => {
      console.log("Firebase Auth state listener waiting for consent");
    });

    // Listen for consent changes to restore pending sessions
    this._consentService.consentGranted$.subscribe((hasConsent: boolean) => {
      if (hasConsent) {
        this.restorePendingSession();
      }
    });
  }

  private _readScreenshotAuthUser(): ScreenshotAuthUser | null {
    const candidate = (globalThis as ScreenshotGlobal)
      .__PKSPOT_SCREENSHOT_AUTH_USER__;

    if (!candidate || typeof candidate !== "object") {
      return null;
    }

    const record = candidate as Record<string, unknown>;
    const uid = record["uid"];
    if (typeof uid !== "string" || !uid.trim()) {
      return null;
    }

    const email = record["email"];
    const providerId = record["providerId"];
    const data = this._readScreenshotUserData(uid, record["data"]);

    return {
      uid,
      email: typeof email === "string" ? email : undefined,
      emailVerified: record["emailVerified"] === true,
      providerId:
        typeof providerId === "string" ? providerId : "store-screenshot",
      ...(data ? { data } : {}),
    };
  }

  private _readScreenshotUserData(uid: string, data: unknown): User | undefined {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return undefined;
    }

    return new User(uid, data as UserSchema);
  }

  private _checkExistingSessionSafely() {
    // Check localStorage for basic session info without triggering Firebase API calls
    if (typeof window !== "undefined") {
      try {
        // Check if there are Firebase Auth persistence keys in localStorage
        const firebaseKeys = Object.keys(localStorage).filter(
          (key) =>
            key.startsWith("firebase:authUser:") ||
            key.includes("firebaseLocalStorageDb")
        );

        if (firebaseKeys.length > 0) {
          console.log(
            "Detected existing Firebase session, will restore after consent"
          );
          // Set a flag that we have a potential session to restore
          this._hasPendingSession = true;
        }
      } catch (error) {
        console.warn("Could not check for existing session:", error);
      }
    }
  }

  private _hasPendingSession = false;

  private _persistenceConfigured = false;
  private async _configurePersistence(auth: Auth) {
    if (this._persistenceConfigured) return;
    this._persistenceConfigured = true;

    if (typeof window === "undefined") return; // SSR: skip

    // Prefer IndexedDB first for best durability and multi-tab behavior.
    // Fall back to localStorage for environments where IndexedDB is blocked,
    // then in-memory as a last resort.
    // SKIP IndexedDB on Native (Capacitor) as it is unreliable in WebViews
    const isNative = Capacitor.isNativePlatform();

    try {
      if (!isNative) {
        await auth.setPersistence(indexedDBLocalPersistence);
        console.log(
          "Firebase Auth persistence set: indexedDBLocalPersistence"
        );
        return;
      }
    } catch (e1) {
      console.warn(
        "IndexedDB persistence unavailable, trying localStorage",
        e1
      );
    }

    try {
      await auth.setPersistence(browserLocalPersistence);
      console.log("Firebase Auth persistence set: browserLocalPersistence");
      return;
    } catch (e2) {
      console.warn(
        "localStorage persistence unavailable, falling back to in-memory",
        e2
      );
    }

    // Last resort to keep app functional (not persistent across reloads)
    await auth.setPersistence(inMemoryPersistence);
    console.warn(
      "Firebase Auth persistence set: inMemoryPersistence (non-persistent)"
    );
  }

  /**
   * Call this method when consent is granted to restore any pending authentication session
   */
  public restorePendingSession() {
    if (this._authStateListenerInitialized) return;
    if (this._hasPendingSession) {
      console.log("Restoring pending authentication session after consent");
    }
    // Start even when no session was detected: IndexedDB and native sessions
    // leave no localStorage keys. Starting synchronously resets
    // initialAuthStateResolved before consent-gated readers react, so a stored
    // session is never mistaken for a sign-out.
    void this._initializeAuthAfterConsent();
    this._hasPendingSession = false;
  }

  private _initializeAuthAfterConsent(): Promise<void> {
    if (this._authInitializationPromise) {
      return this._authInitializationPromise;
    }

    this._initializeAuthStateListener();
    // iOS uses the native Capacitor Firebase Authentication SDK exclusively;
    // avoid eagerly initializing the web Firebase Auth SDK at cold launch.
    if (this._isNative && Capacitor.getPlatform() === "ios") {
      this._authInitializationPromise = Promise.resolve();
      return this._authInitializationPromise;
    }

    const auth = this._ensureAuth();
    this._authInitializationPromise = this._configurePersistence(auth).catch(
      (err) => {
        console.warn("Auth persistence configuration failed:", err);
      },
    );

    return this._authInitializationPromise;
  }

  private _ensureAuth(): Auth {
    if (this._auth) {
      return this._auth;
    }

    if (!this._isBrowser) {
      return null as unknown as Auth;
    }

    this._auth = getFirebaseAuth(this._firebaseApp);
    const emulatorSettings = getFirebaseEmulatorSettings();
    if (emulatorSettings && !authEmulatorConnected) {
      connectAuthEmulator(this._auth, emulatorSettings.auth.url, {
        disableWarnings: true,
      });
      authEmulatorConnected = true;
    }

    return this._auth;
  }

  private _initializeAuthStateListener() {
    if (!this._authStateListenerInitialized) {
      this._authStateListenerInitialized = true;
      this.initialAuthStateResolved.set(false);
      this._setAuthorizationStateResolved(false);

      if (this._isNative) {
        // Use Capacitor Firebase Authentication listener for native platforms
        FirebaseAuthentication.addListener(
          "authStateChange",
          (change: { user: CapacitorFirebaseUser | null }) => {
            this._handleAuthStateChange(change.user);
          }
        );
        // Also check current user immediately. When Android has no session,
        // Restore Credentials gets one silent chance before signed-out UI is
        // rendered.
        this._resolveInitialNativeAuthState().catch((error) => {
          console.error("Failed to read native auth state:", error);
          this.initialAuthStateResolved.set(true);
          this._setAuthorizationStateResolved(true);
        });

        // On Android, ALSO listen to web auth state changes
        // This is needed for Chrome Custom Tabs OAuth fallback which uses
        // signInWithCredential from the JS SDK (not the Capacitor plugin)
        if (Capacitor.getPlatform() === "android") {
          this.auth.onAuthStateChanged((user) => {
            if (user) {
              console.log(
                "Web auth state detected user (OAuth fallback):",
                user.uid
              );
              this._handleAuthStateChange(user);
            }
          });
        }
      } else {
        // Use web Firebase Auth listener
        this.auth.onAuthStateChanged(
          this.firebaseAuthChangeListener,
          this.firebaseAuthChangeError
        );
      }
    }
  }

  private _currentFirebaseUser: FirebaseUser | null = null;

  private async _resolveInitialNativeAuthState(): Promise<void> {
    const current = await FirebaseAuthentication.getCurrentUser();
    if (current.user) {
      this._handleAuthStateChange(current.user);
      return;
    }

    await this._restoreCredentials.restoreSignedOutSession();
    const restored = await FirebaseAuthentication.getCurrentUser();
    this._handleAuthStateChange(restored.user);
  }

  private _defaultUserSettings: PrivateUserDataSchema["settings"] = {
    maps: "googlemaps",
  };

  /**
   * Handles auth state changes from both web and native platforms
   */
  private _handleAuthStateChange(
    user: FirebaseUser | CapacitorFirebaseUser | null
  ) {
    if (user) {
      this._setAuthorizationStateResolved(false);
      // If we have a firebase user, we are signed in.
      if (!this._isNative) {
        this._currentFirebaseUser = user as FirebaseUser;
      }
      this.isSignedIn = true;

      this.user.uid = user.uid;
      this.user.email = user.email ?? undefined;
      this.user.emailVerified = user.emailVerified;
      this.user.data = undefined;
      this.isAdmin.set(false);
      // detailed provider info is in providerData, but the top-level providerId explains how they signed in *this session*
      // or we check the first provider in providerData
      if (this._isNative) {
        // Capacitor user might have providerId directly or in providerId
        this.user.providerId = (user as any).providerId;

        // Fallback: if providerId is 'Firebase', check providerData to get the real provider
        if (
          this.user.providerId === "Firebase" &&
          (user as any).providerData?.length > 0
        ) {
          const firstProvider = (user as any).providerData[0];
          if (firstProvider && firstProvider.providerId) {
            this.user.providerId = firstProvider.providerId;
          }
        }
      } else {
        // Firebase web user
        const fbUser = user as FirebaseUser;
        this.user.providerId = fbUser.providerData[0]?.providerId;
      }

      if (this.hasConsent() && this._lastAnalyticsIdentifiedUid !== user.uid) {
        const identifyProps: Record<string, unknown> = {};
        if (user.email) {
          identifyProps["email"] = user.email;
        }
        const displayName = (user as FirebaseUser).displayName;
        if (displayName) {
          identifyProps["display_name"] = displayName;
        }

        this._analyticsService.identifyUser(
          user.uid,
          Object.keys(identifyProps).length > 0 ? identifyProps : undefined
        );
        this._lastAnalyticsIdentifiedUid = user.uid;
      }
      if (this.hasConsent()) {
        this._analyticsHasIdentifiedUser = true;
      }

      // Send basic auth state immediately (with Firebase user data)
      this.authState$.next(this.user);

      // Fetch user data from Firestore immediately (already consent-gated by executeWhenConsent wrapper)
      this._fetchUserData(user.uid, true);
    } else {
      // We don't have a firebase user, we are not signed in
      this._currentFirebaseUser = null;
      this.isSignedIn = false;
      this.user = { uid: "" };
      this.isAdmin.set(false);
      this._userDataSubscription?.unsubscribe();
      this._userDataSubscription = null;

      if (this._analyticsHasIdentifiedUser) {
        this._analyticsService.resetUser();
      }
      this._analyticsHasIdentifiedUser = false;
      this._lastAnalyticsIdentifiedUid = null;

      this._setAuthorizationStateResolved(true);
      this.authState$.next(null);
    }

    this.initialAuthStateResolved.set(true);
  }

  private firebaseAuthChangeListener = (firebaseUser: FirebaseUser | null) => {
    this._handleAuthStateChange(firebaseUser);
  };

  private firebaseAuthChangeError = (error: any) => {
    console.error(error);
    this.initialAuthStateResolved.set(true);
    this._setAuthorizationStateResolved(true);
    this.authState$.next(null);
  };

  private _fetchUserData(uid: string, sendUpdate = true) {
    // Only fetch user data if consent is granted
    this.executeWithConsent(() => {
      this._userDataSubscription?.unsubscribe();
      this._userDataSubscription = this._userService.getUserById(uid).subscribe(
        (_user) => {
          if (_user) {
            // Apply local override for profile picture if set (prevents flicker/reversion to remote URL)
            if (this.overrideProfilePicture) {
              _user.profilePicture = this.overrideProfilePicture;
            }

            this.user.data = _user;
            this.isAdmin.set(_user.isAdmin === true);
          } else {
            this.user.data = undefined;
            this.isAdmin.set(false);
            console.error("User data not found for uid", uid);
          }
          this._setAuthorizationStateResolved(true);
          if (sendUpdate) {
            this.authState$.next(this.user);
          }
        },
        (err) => {
          console.error(err);
          this._setAuthorizationStateResolved(true);
          if (sendUpdate) {
            this.authState$.next(this.user);
          }
        }
      );
    }).catch((err) => {
      console.warn("User data fetch blocked due to missing consent:", err);
      this._setAuthorizationStateResolved(true);
      if (sendUpdate) {
        this.authState$.next(this.user);
      }
    });
  }

  /** Wait until role-bearing profile data is safe to use for access checks. */
  public async waitForAuthorizationState(): Promise<void> {
    if (this.authorizationStateResolved()) return;
    await firstValueFrom(
      this.authorizationStateSubject.pipe(filter(Boolean), take(1)),
    );
  }

  private _setAuthorizationStateResolved(resolved: boolean): void {
    this.authorizationStateResolved.set(resolved);
    this.authorizationStateSubject.next(resolved);
  }

  /**
   * Refetches the user data from the database. This only updates the data of the currently authenticated user.
   *
   * Meaning if, for example the display name changed in the background and this function is called on your own profile page, the name only changes in the navbar in the top right but not in the profile. Since the profile information is fetched seperately from the data belonging to the corresponding user
   *
   * Also: Following and Followers are not updated with this function call. Only things like display name, profile picture and so on.
   */
  public refetchUserData() {
    if (!this.user.uid) {
      console.error("No user uid found when refetching User Data");
      return;
    }

    // Only refetch if consent is granted
    this.executeWithConsent(() => {
      this._fetchUserData(this.user.uid!, true);
    }).catch((err) => {
      console.warn("User data refetch blocked due to missing consent:", err);
    });
  }

  // ============================================
  // Sign In with Email and Password
  // ============================================

  public signInEmailPassword(email: string, password: string) {
    if (this._isNative) {
      return this._signInEmailPasswordNative(email, password);
    }
    return this._signInEmailPasswordWeb(email, password);
  }

  private _signInEmailPasswordWeb(email: string, password: string) {
    return signInWithEmailAndPassword(this.auth, email, password);
  }

  private async _signInEmailPasswordNative(email: string, password: string) {
    const result = await FirebaseAuthentication.signInWithEmailAndPassword({
      email,
      password,
    });
    if (result.user) {
      await this._restoreCredentials.provisionAfterUserAction(result.user.uid);
    }
    return result;
  }

  // ============================================
  // Sign In with Google
  // ============================================

  /** Call while Google or Apple sign-in controls are visible on the page. */
  public preparePopupSignIn(): void {
    if (!this._isBrowser || this._isNative) return;
    this.executeWhenConsent(() => preloadPopupSignIn(this.auth)).catch(
      (error) => console.warn("Could not prepare popup sign-in", error)
    );
  }

  public async signInGoogle(): Promise<void> {
    if (this._isNative) {
      return this._signInGoogleNative();
    }
    return this._signInGoogleWeb();
  }

  private async _signInGoogleWeb(): Promise<void> {
    // Guard against concurrent Google sign-in attempts
    if (this._isSigningInWithGoogle) {
      console.warn(
        "Google sign-in already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Google sign-in is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isSigningInWithGoogle = true;

    try {
      let googleAuthProvider = new GoogleAuthProvider();
      googleAuthProvider.addScope("email");
      googleAuthProvider.addScope("profile");

      const googleSignInResponse = await signInWithPopup(
        this.auth,
        googleAuthProvider,
        browserPopupRedirectResolver
      );

      // check if the user exists in the database
      await this._handleGoogleSignInResult(
        googleSignInResponse.user.uid,
        googleSignInResponse.user.displayName,
        googleSignInResponse.user.emailVerified
      );
    } finally {
      this._isSigningInWithGoogle = false;
    }
  }

  private async _signInGoogleNative(): Promise<void> {
    // Guard against concurrent Google sign-in attempts
    if (this._isSigningInWithGoogle) {
      console.warn(
        "Google sign-in already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Google sign-in is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isSigningInWithGoogle = true;

    try {
      const result = await FirebaseAuthentication.signInWithGoogle();

      if (result.user) {
        await this._handleGoogleSignInResult(
          result.user.uid,
          result.user.displayName,
          result.user.emailVerified
        );
      }
    } catch (error: any) {
      // Log detailed error information for debugging
      console.error("Google Sign-In Native Error:", {
        message: error?.message,
        code: error?.code,
        name: error?.name,
        fullError: JSON.stringify(error, null, 2),
      });

      const errorMessage = error?.message?.toLowerCase() || "";

      // Check if user cancelled
      const isCancellation =
        errorMessage.includes("cancel") ||
        errorMessage.includes("user denied") ||
        errorMessage.includes("popup-closed");

      // Check if this might be a MicroG or credential manager conflict
      // Common with YouTube ReVanced users who have duplicate Google accounts
      const isMicroGLikeError =
        errorMessage.includes("no credentials") ||
        errorMessage.includes("nocredentialexception") ||
        errorMessage.includes("credential") ||
        (errorMessage === "" && error?.code === undefined); // Silent failures often indicate MicroG

      if (
        !isCancellation &&
        isMicroGLikeError &&
        Capacitor.getPlatform() === "android"
      ) {
        // Fall back to Chrome Custom Tabs OAuth for MicroG users
        console.log(
          "Native Google sign-in failed (likely MicroG), falling back to Chrome Custom Tabs OAuth..."
        );
        this._isSigningInWithGoogle = false;
        return this._signInGoogleCustomTabs();
      }

      throw error;
    } finally {
      this._isSigningInWithGoogle = false;
    }
  }

  /**
   * Sign in with Google using Chrome Custom Tabs (fallback for MicroG users on Android).
   * Opens a real browser for OAuth, bypassing WebView limitations.
   */
  private async _signInGoogleCustomTabs(): Promise<void> {
    const redirectUri = "https://pkspot.app/oauth/callback";
    const scope = encodeURIComponent("openid email profile");
    const responseType = "id_token";
    const nonce = this._generateNonce();

    // Store nonce for validation (optional, for extra security)
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("google_oauth_nonce", nonce);
    }

    const authUrl =
      `https://accounts.google.com/o/oauth2/v2/auth?` +
      `client_id=${this.GOOGLE_WEB_CLIENT_ID}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=${responseType}` +
      `&scope=${scope}` +
      `&nonce=${nonce}`;

    console.log("Opening Chrome Custom Tabs for Google OAuth...");

    // Open in Chrome Custom Tabs (real browser, not WebView)
    await Browser.open({ url: authUrl });
  }

  /**
   * Generate a random nonce for OAuth security
   */
  private _generateNonce(): string {
    const array = new Uint8Array(16);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(array);
    } else {
      // Fallback for environments without crypto
      for (let i = 0; i < 16; i++) {
        array[i] = Math.floor(Math.random() * 256);
      }
    }
    return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join(
      ""
    );
  }

  /**
   * Handle OAuth callback from Chrome Custom Tabs.
   * Called by app.component.ts when a deep link to /oauth/callback is received.
   */
  public async handleOAuthCallback(idToken: string): Promise<void> {
    try {
      console.log("Handling OAuth callback with ID token...");

      const credential = GoogleAuthProvider.credential(idToken);
      const result = await signInWithCredential(this.auth, credential);

      if (result.user) {
        console.log("OAuth callback sign-in successful");
        await this._handleGoogleSignInResult(
          result.user.uid,
          result.user.displayName,
          result.user.emailVerified
        );
      }
    } catch (error: any) {
      console.error("OAuth callback error:", {
        message: error?.message,
        code: error?.code,
      });
      throw error;
    }
  }

  /**
   * Shared logic for handling Google sign-in result (both web and native)
   */
  private async _handleGoogleSignInResult(
    uid: string,
    displayName: string | null,
    emailVerified: boolean
  ): Promise<void> {
    try {
      let user: User | null = await firstValueFrom(
        this._userService.getUserById(uid)
      );
      if (!user) {
        // This is a new user!
        this.trackEventWithConsent("Create Account", {
          props: { accountType: "Google" },
        });

        if (!displayName) {
          console.error("Google Sign In: No display name found");
          return;
        }

        // create a database entry for the user
        await this._userService.addUser(uid, displayName, {
          verified_email: emailVerified,
        });
        // Initialize private data with default settings
        await this._userService.initializePrivateData(uid, {
          settings: this._defaultUserSettings,
        });
      }
    } catch (error) {
      // user does not exist
      console.error(error);
    }
    await this._restoreCredentials.provisionAfterUserAction(uid);
  }

  // ============================================
  // Apple Sign In
  // ============================================

  public signInApple(): Promise<void> {
    if (this._isNative) {
      return this._signInAppleNative();
    }
    return this._signInAppleWeb();
  }

  private async _signInAppleWeb(): Promise<void> {
    // Guard against concurrent Apple sign-in attempts
    if (this._isSigningInWithApple) {
      console.warn(
        "Apple sign-in already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Apple sign-in is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isSigningInWithApple = true;

    try {
      let appleAuthProvider = new OAuthProvider("apple.com");
      appleAuthProvider.addScope("email");
      appleAuthProvider.addScope("name");

      const appleSignInResponse = await signInWithPopup(
        this.auth,
        appleAuthProvider,
        browserPopupRedirectResolver
      );

      // check if the user exists in the database
      await this._handleAppleSignIn(
        appleSignInResponse.user.uid,
        appleSignInResponse.user.displayName,
        appleSignInResponse.user.emailVerified
      );
    } finally {
      this._isSigningInWithApple = false;
    }
  }

  private async _signInAppleNative(): Promise<void> {
    // Guard against concurrent Apple sign-in attempts
    if (this._isSigningInWithApple) {
      console.warn(
        "Apple sign-in already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Apple sign-in is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isSigningInWithApple = true;

    try {
      const result = await FirebaseAuthentication.signInWithApple();

      if (result.user) {
        await this._handleAppleSignIn(
          result.user.uid,
          result.user.displayName,
          result.user.emailVerified
        );
      }
    } catch (error: any) {
      // Log detailed error information for debugging
      console.error("Apple Sign-In Native Error:", {
        message: error?.message,
        code: error?.code,
        name: error?.name,
        fullError: JSON.stringify(error, null, 2),
      });
      throw error;
    } finally {
      this._isSigningInWithApple = false;
    }
  }

  private async _handleAppleSignIn(
    uid: string,
    displayName: string | null,
    emailVerified: boolean
  ): Promise<void> {
    try {
      let user: User | null = await firstValueFrom(
        this._userService.getUserById(uid)
      );
      if (!user) {
        // This is a new user!
        this.trackEventWithConsent("Create Account", {
          props: { accountType: "Apple" },
        });

        if (!displayName) {
          console.error("Apple Sign In: No display name found");
          return;
        }

        // create a database entry for the user
        await this._userService.addUser(uid, displayName, {
          verified_email: emailVerified,
        });
        // Initialize private data with default settings
        await this._userService.initializePrivateData(uid, {
          settings: this._defaultUserSettings,
        });
      }
    } catch (error) {
      // user does not exist
      console.error(error);
    }
    await this._restoreCredentials.provisionAfterUserAction(uid);
  }

  // ============================================
  // Sign Out
  // ============================================

  public registerBeforeSignOutHandler(
    handler: (userId: string) => Promise<void>,
  ): () => void {
    this._beforeSignOutHandlers.add(handler);
    return () => this._beforeSignOutHandlers.delete(handler);
  }

  public async logUserOut(): Promise<void> {
    const userId = this.user.uid;
    if (userId) {
      const results = await Promise.allSettled(
        [...this._beforeSignOutHandlers].map((handler) => handler(userId)),
      );
      for (const result of results) {
        if (result.status === "rejected") {
          console.warn("A pre-sign-out cleanup failed", result.reason);
        }
      }
    }

    if (this._isNative) {
      return this._logUserOutNative(userId ?? "");
    }
    return this._logUserOutWeb();
  }

  private _logUserOutWeb(): Promise<void> {
    return signOut(this.auth);
  }

  private async _logUserOutNative(userId: string): Promise<void> {
    if (userId) {
      await this._restoreCredentials.clearForSignedOutUser(userId);
    }
    await FirebaseAuthentication.signOut();
  }

  // ============================================
  // Resend Verification Email
  // ============================================

  public resendVerificationEmail(): Promise<void> {
    if (this._isNative) {
      return this._resendVerificationEmailNative();
    }
    return this._resendVerificationEmailWeb();
  }

  private _resendVerificationEmailWeb(): Promise<void> {
    if (!this._currentFirebaseUser) {
      return Promise.reject("No current firebase user found");
    }
    return sendEmailVerification(this._currentFirebaseUser);
  }

  private async _resendVerificationEmailNative(): Promise<void> {
    const { user } = await FirebaseAuthentication.getCurrentUser();
    if (!user) {
      return Promise.reject("No current firebase user found");
    }
    await FirebaseAuthentication.sendEmailVerification();
  }

  // ============================================
  // Get Current User UID (Direct SDK Call)
  // ============================================

  public async getCurrentUserUid(): Promise<string | undefined> {
    if (this._isNative) {
      const { user } = await FirebaseAuthentication.getCurrentUser();
      return user?.uid;
    } else {
      return this.auth.currentUser?.uid;
    }
  }

  // ============================================
  // Create Account
  // ============================================

  public async createAccount(
    email: string,
    confirmedPassword: string,
    displayName: string
  ): Promise<void> {
    if (this._isNative) {
      return this._createAccountNative(email, confirmedPassword, displayName);
    }
    return this._createAccountWeb(email, confirmedPassword, displayName);
  }

  private async _createAccountWeb(
    email: string,
    confirmedPassword: string,
    displayName: string
  ): Promise<void> {
    if (!this.auth) {
      return Promise.reject("Auth service not initialized");
    }

    // Guard against concurrent account creation attempts
    if (this._isCreatingAccount) {
      console.warn(
        "Account creation already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Account creation is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isCreatingAccount = true;

    let stage: AccountCreationStage = "consent";
    let firebaseUserExists = false;
    let firebaseUserCreated = false;
    try {
      // Account creation is consent-gated. App Check is initialized centrally
      // and Firebase Auth applies any configured reCAPTCHA policy itself.
      await this.executeWithConsent(async () => {
        stage = "firebase_auth";
        let firebaseAuthResponse: UserCredential;
        let newlyCreated = true;
        try {
          firebaseAuthResponse = await createUserWithEmailAndPassword(
            this.auth!,
            email,
            confirmedPassword,
          );
          firebaseUserCreated = true;
          this.trackEventWithConsent("Create Account", {
            props: { accountType: "Email and Password" },
          });
        } catch (error) {
          if (!this._isEmailAlreadyInUse(error)) throw error;
          newlyCreated = false;
          firebaseAuthResponse = await signInWithEmailAndPassword(
            this.auth!,
            email,
            confirmedPassword,
          );
        }

        const createdUser = firebaseAuthResponse.user;
        if (!createdUser) throw new Error("Firebase returned no user");
        firebaseUserExists = true;

        await this._completeEmailAccountSetup(
          createdUser,
          displayName,
          newlyCreated,
          (nextStage) => (stage = nextStage),
          () => updateProfile(createdUser, { displayName }),
          () => sendEmailVerification(createdUser),
        );
      });
    } catch (error) {
      throw this._accountCreationError(
        stage,
        error,
        "web",
        firebaseUserCreated,
        firebaseUserExists,
      );
    } finally {
      this._isCreatingAccount = false;
    }
  }

  private async _createAccountNative(
    email: string,
    confirmedPassword: string,
    displayName: string
  ): Promise<void> {
    // Guard against concurrent account creation attempts
    if (this._isCreatingAccount) {
      console.warn(
        "Account creation already in progress, rejecting duplicate request"
      );
      return Promise.reject(
        new Error(
          "Account creation is already in progress. Please wait for the first attempt to complete."
        )
      );
    }

    this._isCreatingAccount = true;

    let stage: AccountCreationStage = "consent";
    let firebaseUserExists = false;
    let firebaseUserCreated = false;
    try {
      // Ensure consent before creating account
      await this.executeWithConsent(async () => {
        stage = "firebase_auth";
        let result: SignInResult;
        let newlyCreated = true;
        try {
          result = await FirebaseAuthentication.createUserWithEmailAndPassword({
            email,
            password: confirmedPassword,
          });
          firebaseUserCreated = true;
          this.trackEventWithConsent("Create Account", {
            props: { accountType: "Email and Password" },
          });
        } catch (error) {
          if (!this._isEmailAlreadyInUse(error)) throw error;
          newlyCreated = false;
          result = await FirebaseAuthentication.signInWithEmailAndPassword({
            email,
            password: confirmedPassword,
          });
        }

        if (!result.user) throw new Error("Firebase returned no user");
        firebaseUserExists = true;

        await this._completeEmailAccountSetup(
          result.user,
          displayName,
          newlyCreated,
          (nextStage) => (stage = nextStage),
          () => FirebaseAuthentication.updateProfile({ displayName }),
          () => FirebaseAuthentication.sendEmailVerification(),
        );
        await this._restoreCredentials.provisionAfterUserAction(result.user.uid);
      });
    } catch (error) {
      throw this._accountCreationError(
        stage,
        error,
        Capacitor.getPlatform(),
        firebaseUserCreated,
        firebaseUserExists,
      );
    } finally {
      this._isCreatingAccount = false;
    }
  }

  private async _completeEmailAccountSetup(
    user: { uid: string; displayName?: string | null; emailVerified?: boolean },
    displayName: string,
    newlyCreated: boolean,
    setStage: (stage: AccountCreationStage) => void,
    updateAuthProfile: () => Promise<unknown>,
    sendVerification: () => Promise<unknown>,
  ): Promise<void> {
    const setupState = await this._userService.getAccountSetupState(user.uid);

    if (newlyCreated || !user.displayName) {
      setStage("auth_profile");
      await updateAuthProfile();
    }

    if (!setupState.publicProfileExists) {
      setStage("public_profile");
      await this._userService.addUser(user.uid, displayName, {
        verified_email: user.emailVerified ?? false,
      });
    }

    if (!setupState.privateDataExists) {
      setStage("private_settings");
      await this._userService.initializePrivateData(user.uid, {
        settings: this._defaultUserSettings,
      });
    }

    if (!user.emailVerified) {
      setStage("verification_email");
      await sendVerification();
    }
  }

  private _isEmailAlreadyInUse(error: unknown): boolean {
    return this._errorCode(error)?.endsWith("email-already-in-use") ?? false;
  }

  private _accountCreationError(
    stage: AccountCreationStage,
    error: unknown,
    platform: string,
    firebaseUserCreated: boolean,
    firebaseUserExists: boolean,
  ): AccountCreationError {
    const code = this._errorCode(error);
    const accountCreationError = new AccountCreationError(stage, code);
    const diagnostics = {
      stage,
      code,
      platform,
      firebase_user_created: firebaseUserCreated,
      firebase_user_exists: firebaseUserExists,
    };

    console.error("[Auth] Email account creation failed", diagnostics);
    this._analyticsService.reportError(accountCreationError, {
      context: "email_account_creation",
      feature: "authentication",
      action: "create_account",
      severity: "error",
      handled: true,
      userFacing: false,
      properties: {
        failure_stage: stage,
        error_code: code,
        platform,
        firebase_user_created: diagnostics.firebase_user_created,
        firebase_user_exists: diagnostics.firebase_user_exists,
        $exception_fingerprint: `email_account_creation:${stage}:${code ?? "unknown"}`,
      },
    });

    return accountCreationError;
  }

  private _errorCode(error: unknown): string | null {
    if (!error || typeof error !== "object" || !("code" in error)) return null;
    const code = (error as { code: unknown }).code;
    return typeof code === "string" ? code : null;
  }

  // ============================================
  // Reauthentication (required for sensitive ops)
  // ============================================

  /**
   * Reauthenticate the current user with their password.
   * Required before sensitive operations like email/password change or account deletion.
   */
  public async reauthenticateWithProvider(providerId: string): Promise<void> {
    if (this._isNative) {
      return this._reauthenticateWithProviderNative(providerId);
    }
    return this._reauthenticateWithProviderWeb(providerId);
  }

  private async _reauthenticateWithProviderWeb(
    providerId: string
  ): Promise<void> {
    if (!this.auth.currentUser) {
      return Promise.reject(new Error("No user signed in"));
    }

    let provider: AuthProvider;
    if (providerId === "google.com" || providerId === "google") {
      provider = new GoogleAuthProvider();
    } else if (providerId === "apple.com" || providerId === "apple") {
      provider = new OAuthProvider("apple.com");
    } else {
      return Promise.reject(new Error("Unsupported provider: " + providerId));
    }

    await reauthenticateWithPopup(
      this.auth.currentUser,
      provider,
      browserPopupRedirectResolver
    );
  }

  private async _reauthenticateWithProviderNative(
    providerId: string
  ): Promise<void> {
    console.log("Re-authenticating with provider (native):", providerId);

    // For native, "reauthentication" is effectively just signing in again
    // The native SDKs handle the session merge/refresh

    // Check for google (google.com or just google)
    if (providerId === "google.com" || providerId === "google") {
      try {
        await this.signInGoogle();
      } catch (err) {
        console.error("Native Google re-auth failed:", err);
        throw err;
      }
    }
    // Check for apple (apple.com or just apple)
    else if (providerId === "apple.com" || providerId === "apple") {
      try {
        await this.signInApple();
      } catch (err) {
        console.error("Native Apple re-auth failed:", err);
        throw err;
      }
    } else {
      console.error("Unsupported provider for re-auth:", providerId);
      throw new Error("Unsupported provider: " + providerId);
    }
  }

  public async reauthenticate(password: string): Promise<void> {
    if (this._isNative) {
      return this._reauthenticateNative(password);
    }
    return this._reauthenticateWeb(password);
  }

  private async _reauthenticateWeb(password: string): Promise<void> {
    if (!this._currentFirebaseUser || !this._currentFirebaseUser.email) {
      throw new Error("No authenticated user found");
    }

    const { EmailAuthProvider } = await import("firebase/auth");
    const credential = EmailAuthProvider.credential(
      this._currentFirebaseUser.email,
      password
    );
    await reauthenticateWithCredential(this._currentFirebaseUser, credential);
  }

  private async _reauthenticateNative(password: string): Promise<void> {
    const { user } = await FirebaseAuthentication.getCurrentUser();
    if (!user || !user.email) {
      throw new Error("No authenticated user found");
    }
    // For native, we sign in again with email/password to reauthenticate
    await FirebaseAuthentication.signInWithEmailAndPassword({
      email: user.email,
      password,
    });
  }

  // ============================================
  // Update Email
  // ============================================

  /**
   * Update the user's email address.
   * Requires reauthentication first.
   */
  public async changeEmail(newEmail: string, password: string): Promise<void> {
    // Reauthenticate first
    await this.reauthenticate(password);

    if (this._isNative) {
      return this._changeEmailNative(newEmail);
    }
    return this._changeEmailWeb(newEmail);
  }

  private async _changeEmailWeb(newEmail: string): Promise<void> {
    if (!this._currentFirebaseUser) {
      throw new Error("No authenticated user found");
    }
    await updateEmail(this._currentFirebaseUser, newEmail);
    // Send verification email to new address
    await sendEmailVerification(this._currentFirebaseUser);
    // Update local state
    this.user.email = newEmail;
    this.user.emailVerified = false;
    this.authState$.next(this.user);
  }

  private async _changeEmailNative(newEmail: string): Promise<void> {
    await FirebaseAuthentication.updateEmail({ newEmail });
    await FirebaseAuthentication.sendEmailVerification();
    // Update local state
    this.user.email = newEmail;
    this.user.emailVerified = false;
    this.authState$.next(this.user);
  }

  // ============================================
  // Update Password
  // ============================================

  /**
   * Update the user's password.
   * Requires reauthentication first.
   */
  public async changePassword(
    currentPassword: string,
    newPassword: string
  ): Promise<void> {
    // Reauthenticate first
    await this.reauthenticate(currentPassword);

    if (this._isNative) {
      return this._changePasswordNative(newPassword);
    }
    return this._changePasswordWeb(newPassword);
  }

  private async _changePasswordWeb(newPassword: string): Promise<void> {
    if (!this._currentFirebaseUser) {
      throw new Error("No authenticated user found");
    }
    await updatePassword(this._currentFirebaseUser, newPassword);
  }

  private async _changePasswordNative(newPassword: string): Promise<void> {
    await FirebaseAuthentication.updatePassword({ newPassword });
  }

  // ============================================
  // Send Password Reset Email
  // ============================================

  /**
   * Send a password reset email to the specified address.
   */
  public async sendPasswordReset(email: string): Promise<void> {
    await sendPasswordResetEmail(this._ensureAuth(), email);
  }

  // ============================================
  // Delete Account
  // ============================================

  /**
   * Delete the user's account.
   * This deletes both the Firebase Auth account and the Firestore user document.
   * Requires reauthentication first.
   */
  public async deleteAccount(password?: string): Promise<void> {
    // Reauthenticate first if password is provided
    if (password) {
      await this.reauthenticate(password);
    }

    const userId = this.user.uid;
    if (!userId) {
      throw new Error("No user ID found");
    }

    this.trackEventWithConsent("Delete Account", {
      provider: this.user.providerId ?? "unknown",
      platform: this._isNative ? Capacitor.getPlatform() : "web",
    });

    if (this._isNative) {
      await this._restoreCredentials.clearForSignedOutUser(userId);
    }

    // The deleteAccount Function deletes the Auth user and the account's data
    // on the server. If it is unavailable, fall back to deleting the Auth user
    // on the client; the server's daily sweep then removes the data.
    let deletedOnServer = false;
    try {
      await this._refreshIdToken();
      await this._functions.call<Record<string, never>, { deleted: boolean }>(
        "deleteAccount",
        {},
      );
      deletedOnServer = true;
    } catch (err) {
      if (String((err as Error)?.message ?? "").includes("requires-recent-login")) {
        throw Object.assign(new Error("Sign in again to delete your account."), {
          code: "auth/requires-recent-login",
        });
      }
      console.warn("deleteAccount Function failed, deleting on the client:", err);
    }

    if (deletedOnServer) {
      // The Auth user no longer exists; only the local session is left.
      try {
        if (this._isNative) {
          await FirebaseAuthentication.signOut();
        } else {
          await signOut(this.auth);
        }
      } catch (err) {
        console.warn("Local sign-out after account deletion failed:", err);
      }
    } else {
      if (this._isNative) {
        await this._deleteAccountNative();
      } else {
        await this._deleteAccountWeb();
      }

      try {
        await this._userService.deleteUser(userId);
      } catch (err) {
        // Log but don't throw - auth user is already deleted
        console.warn("Failed to delete user document:", err);
      }
    }

    // Clear local state
    this.isSignedIn = false;
    this.user = {};
    this.isAdmin.set(false);
    this.authState$.next(null);
  }

  /**
   * Gets a fresh ID token after reauthentication, so the deleteAccount
   * Function sees the new sign-in time.
   */
  private async _refreshIdToken(): Promise<void> {
    if (this._isNative) {
      await FirebaseAuthentication.getIdToken({ forceRefresh: true });
      return;
    }
    if (this._currentFirebaseUser) {
      await getIdToken(this._currentFirebaseUser, true);
    }
  }

  private async _deleteAccountWeb(): Promise<void> {
    if (!this._currentFirebaseUser) {
      throw new Error("No authenticated user found");
    }
    await deleteUser(this._currentFirebaseUser);
  }

  private async _deleteAccountNative(): Promise<void> {
    await FirebaseAuthentication.deleteUser();
  }
}
