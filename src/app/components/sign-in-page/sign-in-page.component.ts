import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  OnDestroy,
  inject,
  ViewChild,
  AfterViewInit,
  computed,
  signal,
} from "@angular/core";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import {
  UntypedFormBuilder,
  UntypedFormGroup,
  Validators,
  FormsModule,
  ReactiveFormsModule,
} from "@angular/forms";
import { Router, RouterLink, ActivatedRoute } from "@angular/router";
import { Subscription, filter } from "rxjs";
import { MatDivider } from "@angular/material/divider";
import { MatButton, MatIconButton } from "@angular/material/button";
import { MatInput } from "@angular/material/input";
import { MatFormField, MatLabel, MatError, MatSuffix } from "@angular/material/form-field";
import { MatIconModule } from "@angular/material/icon";
import { MatMenu, MatMenuItem, MatMenuTrigger } from "@angular/material/menu";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { MatTooltipModule } from "@angular/material/tooltip";
import { OAuthSignInButtonsComponent } from "../oauth-sign-in-buttons/oauth-sign-in-buttons.component";
import { AppSettingsService } from "../../services/app-settings.service";
import { UiLanguageService } from "../../services/ui-language.service";
import { THEME_PREFERENCES, type ThemePreference } from "../../shared/theme";
import { languageCodes } from "../../../scripts/Languages";
import { MetaTagService } from "../../services/meta-tag.service";
import { AutoScrollOnFocusDirective } from "../../directives/auto-scroll-on-focus.directive";
import { AnalyticsService } from "../../services/analytics.service";
import {
  FirebaseAppCheckService,
  FirebaseAppCheckStatus,
} from "../../services/firebase/app-check.service";

const APPEARANCE_ICONS: Readonly<Record<ThemePreference, string>> = {
  system: "brightness_auto",
  light: "light_mode",
  dark: "dark_mode",
};

@Component({
  selector: "app-sign-in-page",
  templateUrl: "./sign-in-page.component.html",
  styleUrls: ["./sign-in-page.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    ReactiveFormsModule,
    MatFormField,
    MatLabel,
    MatInput,
    MatError,
    MatButton,
    MatIconButton,
    MatSuffix,
    RouterLink,
    MatDivider,
    MatIconModule,
    MatMenu,
    MatMenuItem,
    MatMenuTrigger,
    MatProgressSpinner,
    MatTooltipModule,
    OAuthSignInButtonsComponent,
    AutoScrollOnFocusDirective,
  ],
})
export class SignInPageComponent implements OnInit, OnDestroy, AfterViewInit {
  readonly showPassword = signal(false);
  readonly showPasswordLabel = $localize`:@@auth.password.show:Show password`;
  readonly hidePasswordLabel = $localize`:@@auth.password.hide:Hide password`;
  readonly uiLanguage = inject(UiLanguageService);
  // Settings need an account, so signed-out visitors choose the look here.
  readonly appSettings = inject(AppSettingsService);
  readonly themePreferences = THEME_PREFERENCES;
  readonly APPEARANCE_ICONS = APPEARANCE_ICONS;
  readonly appearanceIcon = computed(() => APPEARANCE_ICONS[this.appSettings.theme()]);
  private readonly _metaTagService = inject(MetaTagService);
  private readonly _analytics = inject(AnalyticsService);
  private readonly _appCheckService = inject(FirebaseAppCheckService);
  readonly appCheckStatus = this._appCheckService.status;

  @ViewChild(OAuthSignInButtonsComponent)
  oauthButtons?: OAuthSignInButtonsComponent;

  readonly languageCodes = languageCodes;
  readonly accountBenefits = [
    {
      icon: "public",
      title: $localize`Create and improve spots`,
      description: $localize`Add new spots, fix details, and help keep local knowledge useful for everyone.`,
    },
    {
      icon: "photo_camera",
      title: $localize`Share media`,
      description: $localize`Upload photos and videos so people can quickly understand a spot before they go.`,
    },
    {
      icon: "groups",
      title: $localize`Join the community`,
      description: $localize`Follow what others discover, contribute updates, and help keep the map alive.`,
    },
    {
      icon: "bookmark",
      title: $localize`Keep your own list`,
      description: $localize`Save favorites and come back to the spots you want to session later.`,
    },
  ];

  signInForm?: UntypedFormGroup;
  readonly signInError = signal("");
  readonly isSubmitting = signal(false);
  private _returnUrl: string = "/profile";
  private _autoStartProvider: "google" | "apple" | null = null;
  private _authSubscription?: Subscription;
  private _returnNavigationStarted = false;

  constructor(
    private _authService: AuthenticationService,
    private _formBuilder: UntypedFormBuilder,
    private _router: Router,
    private _route: ActivatedRoute,
  ) {}

  ngOnInit() {
    // SEO: previous pages would leave their title behind on this route. Set
    // a sign-in-specific title + description so the tab and crawlers
    // both see something relevant.
    this._metaTagService.setStaticPageMetaTags(
      $localize`:@@signin.meta.title:Sign in`,
      $localize`:@@signin.meta.description:Sign in to PK Spot or create a free account to find spots, check in, and connect with your local parkour community.`,
      undefined,
      // /sign-in only redirects here; the page lives at /account.
      "/account",
    );

    this.signInForm = this._formBuilder.group({
      email: ["", [Validators.required, Validators.email]],
      password: ["", [Validators.required]],
    });

    // Get the return URL and auto-start provider from query params
    this._route.queryParams.subscribe((params) => {
      this._returnUrl = params["returnUrl"] || "/profile";
      this._autoStartProvider = params["startWith"] || null;
    });

    // Listen for successful authentication to redirect
    this._authSubscription = this._authService.authState$
      .pipe(filter((user) => user !== null && !!user.uid))
      .subscribe(() => {
        // User is now authenticated, redirect to return URL
        if (this.isSubmitting()) {
          this._returnToRequestedPage();
        }
      });
  }

  ngAfterViewInit() {
    // Auto-start OAuth flow if requested via query param
    if (this._autoStartProvider && this.oauthButtons) {
      setTimeout(() => {
        if (this._autoStartProvider === "google") {
          this.oauthButtons?.trySignInGoogle();
        } else if (this._autoStartProvider === "apple") {
          this.oauthButtons?.trySignInApple();
        }
      }, 100);
    }
  }

  ngOnDestroy() {
    this._authSubscription?.unsubscribe();
  }

  get emailFieldHasError(): boolean {
    return (
      (this.signInForm?.controls["email"].invalid &&
        (this.signInForm?.controls["email"].dirty ||
          this.signInForm?.controls["email"].touched)) ??
      false
    );
  }

  get passwordFieldHasError(): boolean {
    return this.signInForm?.controls["password"].invalid ?? false;
  }

  trySignIn(signInFormValue: { email: string; password: string }) {
    // Guard against double submissions
    if (this.isSubmitting()) {
      console.warn(
        "Sign-in already in progress, ignoring duplicate submission",
      );
      return;
    }

    if (this.signInForm?.invalid) {
      this.signInForm.markAllAsTouched();
      this._analytics.trackEvent("auth_email_sign_in_invalid", {
        email_invalid: this.signInForm.controls["email"].invalid,
        password_invalid: this.signInForm.controls["password"].invalid,
      });
      return;
    }

    let email = signInFormValue.email;
    let password = signInFormValue.password;

    email = String(email).toLowerCase().trim();

    this.isSubmitting.set(true);
    this.signInError.set("");
    this._analytics.trackEvent("auth_email_sign_in_attempted");

    this._authService.signInEmailPassword(email, password).then(
      () => {
        this._analytics.trackEvent("auth_email_sign_in_succeeded");
        // login and return the user to where they were
        this._returnToRequestedPage();
      },
      (err) => {
        // display the error on the login form
        console.error(err);
        const code = this._getAuthErrorCode(err);
        this.signInError.set(this._getSignInErrorMessage(code));
        this._analytics.trackEvent("auth_email_sign_in_failed", {
          error_code: code ?? null,
        });
        this.isSubmitting.set(false);
      },
    );
  }

  onOAuthError(event: { provider: "google" | "apple"; message: string }) {
    this.signInError.set(event.message);
    this.isSubmitting.set(false);
  }

  onOAuthSuccess() {
    this.isSubmitting.set(true);

    // Firebase can publish the signed-in user before the provider promise
    // resolves. In that ordering the auth-state subscription has already run,
    // so make the successful provider result a second, idempotent navigation
    // trigger. Native custom-tab flows still wait for their later auth event.
    const authenticatedUser =
      this._authService.authState$.getValue() ??
      this._authService.auth.currentUser;
    if (authenticatedUser?.uid) {
      this._returnToRequestedPage();
    }
  }

  startAuthAttempt() {
    this.signInError.set("");
    this.isSubmitting.set(true);
  }

  private _returnToRequestedPage(): void {
    if (this._returnNavigationStarted) {
      return;
    }

    this._returnNavigationStarted = true;
    void this._router.navigateByUrl(this._returnUrl).then(
      (navigated) => {
        if (!navigated) {
          this._resetReturnNavigation();
        }
      },
      (error: unknown) => {
        console.error("Could not return after sign-in", error);
        this._resetReturnNavigation();
      },
    );
  }

  private _resetReturnNavigation(): void {
    this._returnNavigationStarted = false;
    this.isSubmitting.set(false);
  }

  appCheckStatusLabel(status: FirebaseAppCheckStatus): string {
    switch (status.state) {
      case "ready":
        return $localize`:@@account.app_check.status.ready:Verified`;
      case "failed":
        return $localize`:@@account.app_check.status.failed:Failed`;
      case "initializing":
        return $localize`:@@account.app_check.status.initializing:Checking`;
      case "skipped":
        return $localize`:@@account.app_check.status.skipped:Skipped`;
      case "idle":
        return $localize`:@@account.app_check.status.idle:Not checked`;
    }
  }

  appCheckDetail(status: FirebaseAppCheckStatus): string {
    if (status.message) {
      return status.message;
    }

    switch (status.state) {
      case "ready":
        return $localize`:@@account.app_check.detail.ready:This browser can request Firebase App Check tokens.`;
      case "failed":
        return $localize`:@@account.app_check.detail.failed:Firebase App Check failed in this browser. Sign-in may still work while enforcement is off.`;
      case "initializing":
        return $localize`:@@account.app_check.detail.initializing:Checking Firebase App Check for this browser.`;
      case "skipped":
        return $localize`:@@account.app_check.detail.skipped:Firebase App Check was not run in this context.`;
      case "idle":
        return "";
    }
  }

  private _getAuthErrorCode(err: unknown): string | undefined {
    if (typeof err !== "object" || err === null || !("code" in err)) {
      return undefined;
    }

    const code = (err as { code: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }

  private _getSignInErrorMessage(code: string | undefined): string {
    switch (code) {
      case "auth/invalid-email":
        return $localize`The E-mail address is invalid!`;
      case "auth/invalid-password":
        return $localize`The password is invalid!`;
      case "auth/user-not-found":
      case "auth/wrong-password":
      case "auth/invalid-credential":
        return $localize`Invalid email or password.`;
      case "auth/network-request-failed":
        return $localize`:@@sign_in.error.network:Could not reach PK Spot. Check your connection and try again.`;
      default:
        console.error("Unhandled Sign-In Error Code:", code);
        return $localize`:@@sign_in.error.unknown:An unknown error occurred on sign in. Please try again.`;
    }
  }
}
