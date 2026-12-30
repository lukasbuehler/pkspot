import { ErrorStateMatcher } from "@angular/material/core";
import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  OnDestroy,
  OnInit,
  PLATFORM_ID,
  afterNextRender,
  computed,
  inject,
  signal,
} from "@angular/core";
import { DOCUMENT, isPlatformBrowser } from "@angular/common";
import { MetaTagService } from "../../services/meta-tag.service";
import {
  AbstractControl,
  UntypedFormBuilder,
  UntypedFormGroup,
  Validators,
  FormsModule,
  ReactiveFormsModule,
} from "@angular/forms";
import { Router, RouterLink, ActivatedRoute } from "@angular/router";
import {
  AccountCreationError,
  AuthenticationService,
} from "../../services/firebase/authentication.service";
import { NgOptimizedImage } from "@angular/common";
import { MatCheckbox } from "@angular/material/checkbox";
import { MatInput } from "@angular/material/input";
import { MatFormField, MatLabel, MatHint, MatError, MatSuffix } from "@angular/material/form-field";
import { MatButton, MatIconButton } from "@angular/material/button";
import { MatIconModule } from "@angular/material/icon";
import { MatDividerModule } from "@angular/material/divider";
import { Subscription } from "rxjs";
import { AutoScrollOnFocusDirective } from "../../directives/auto-scroll-on-focus.directive";
import { AnalyticsService } from "../../services/analytics.service";
import { hasGlobalPrivacyControl } from "../../startup/analytics-choice";
import { MatRadioButton, MatRadioGroup } from "@angular/material/radio";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import {
  AgeBandChoice,
  ageBandOptions,
  regionName,
} from "../age-band-dialog/age-band-copy";
import { readDeviceAppleAgeRange } from "../../services/device-age-range";
import type { MinimumAccountAge } from "../../services/age-eligibility.service";

/**
 * Device-local marker after an "under 13" answer, or a range below the
 * minimum account age where the person is; no account is created. The
 * value is the time, then for a minimum age `:<country>:<age>`.
 */
export const SIGN_UP_AGE_BLOCK_STORAGE_KEY = "pkspot.signUpAgeBlock.v1";
const SIGN_UP_AGE_BLOCK_MS = 24 * 60 * 60 * 1000;

const BAND_RANK: Readonly<Record<AgeBandChoice, number>> = {
  under_13: -1,
  "13_to_15": 0,
  "16_to_17": 1,
  "18_plus": 2,
};

/** A recent block on this device, read from the marker. */
interface SignUpAgeBlock {
  /** Set for a minimum account age; absent for under 13. */
  region?: { label: string; age: number };
}

@Component({
  selector: "app-sign-up-page",
  templateUrl: "./sign-up-page.component.html",
  styleUrls: ["./sign-up-page.component.scss"],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatButton,
    MatIconButton,
    MatSuffix,
    RouterLink,
    FormsModule,
    ReactiveFormsModule,
    MatFormField,
    MatLabel,
    MatInput,
    MatHint,
    MatError,
    MatCheckbox,
    MatIconModule,
    NgOptimizedImage,
    MatDividerModule,
    AutoScrollOnFocusDirective,
    MatRadioGroup,
    MatRadioButton,
  ],
})
export class SignUpPageComponent implements OnInit, OnDestroy {
  /** Both password fields reveal together, so typos are easy to compare. */
  readonly showPasswords = signal(false);
  readonly showPasswordLabel = $localize`:@@auth.password.show:Show password`;
  readonly hidePasswordLabel = $localize`:@@auth.password.hide:Hide password`;
  createAccountForm: UntypedFormGroup | undefined;
  readonly repeatPasswordMatcher: ErrorStateMatcher = {
    isErrorState: (control, form) => !!(
      (control?.touched || form?.submitted) &&
      (control?.invalid || control?.parent?.hasError("repeatedPasswordDoesNotMatchPassword"))
    ),
  };
  readonly signUpError = signal("");
  readonly ageBandOptions = ageBandOptions();
  /** The chosen band, for hiding the analytics opt-in for 13–15. */
  readonly ageBand = signal<AgeBandChoice | null>(null);
  /**
   * An "under 13" answer, or a range below the minimum account age where
   * the person is, replaces the form with an explanation.
   */
  readonly ageBlocked = signal(false);
  /** For a minimum account age: the country and the age, for the text. */
  readonly ageBlockRegion = signal<{ label: string; age: number } | null>(null);
  /** The account exists but its age range is not saved yet. */
  readonly unsavedAgeBand = signal<Exclude<AgeBandChoice, "under_13"> | null>(
    null,
  );
  readonly isSubmitting = signal(false);
  private _returnUrl: string = "/profile";
  private readonly _subscriptions = new Subscription();

  constructor(
    private _authService: AuthenticationService,
    private _formBuilder: UntypedFormBuilder,
    private _router: Router,
    private _route: ActivatedRoute,
  ) {
    // The marker lives in browser storage, so read it after hydration; the
    // server always renders the form.
    afterNextRender(() => {
      const block = this._recentAgeBlock();
      if (!block) return;
      this.ageBlockRegion.set(block.region ?? null);
      this.ageBlocked.set(true);
    });
  }

  private readonly _metaTagService = inject(MetaTagService);
  private readonly _analytics = inject(AnalyticsService);
  /** Only from 16, and not to someone who runs PK Spot without analytics. */
  readonly offersPersistentAnalytics = computed(() =>
    (this.ageBand() === "16_to_17" || this.ageBand() === "18_plus") &&
    !this._analytics.switchedOff() && !hasGlobalPrivacyControl());
  private readonly _document = inject(DOCUMENT);
  private readonly _ageEligibility = inject(AgeEligibilityService);
  private readonly _platformId = inject(PLATFORM_ID);
  private readonly _locale = inject(LOCALE_ID);

  /**
   * After an invalid submit, focus moves to the first field that needs
   * attention, so keyboard and screen-reader users land on the problem
   * instead of losing focus to the top of the page.
   */
  private _focusFirstInvalidField(): void {
    const field = this._document.querySelector<HTMLElement>(
      "app-sign-up-page input.ng-invalid, app-sign-up-page mat-radio-group.ng-invalid input, app-sign-up-page mat-checkbox.ng-invalid input",
    );
    field?.focus();
  }

  ngOnInit(): void {
    this._metaTagService.setStaticPageMetaTags(
      $localize`:@@signup.meta.title:Create account`,
      $localize`:@@signup.meta.description:Create a free PK Spot account to find spots, check in, and connect with your local parkour community.`,
      undefined,
      "/sign-up",
    );

    this.createAccountForm = this._formBuilder.group(
      {
        displayName: ["", [Validators.required]],
        email: ["", [Validators.required, Validators.email]],
        password: ["", [Validators.required, Validators.minLength(6)]],
        repeatPassword: ["", [Validators.required]],
        // Asked separately from the Terms, with no answer preselected.
        ageBand: [null, [Validators.required]],
        agreeCheck: [false, [Validators.requiredTrue]],
        // Persistent analytics needs a separate, freely given opt-in.
        analyticsCheck: [false],
      },
      {
        validators: [
          (c: AbstractControl) => {
            const password = c.get("password")?.value;
            const repeatedPassword = c.get("repeatPassword")?.value;

            // Only compare once both fields have a value; empty fields
            // report "required" on their own.
            if (!password || !repeatedPassword || password === repeatedPassword) {
              return null;
            }
            return { repeatedPasswordDoesNotMatchPassword: true };
          },
        ],
      },
    );

    this._subscriptions.add(
      this.createAccountForm.controls["ageBand"].valueChanges.subscribe(
        (band: AgeBandChoice | null) => {
          this.ageBand.set(band);
          // Consent-based processing is not offered to 13–15.
          if (band === "13_to_15") {
            this.createAccountForm?.controls["analyticsCheck"].setValue(false);
          }
        },
      ),
    );

    // Get the return URL from query params, default to profile page
    this._subscriptions.add(
      this._route.queryParams.subscribe((params) => {
        this._returnUrl = params["returnUrl"] || "/profile";
      }),
    );
  }

  ngOnDestroy() {
    this._subscriptions.unsubscribe();
  }

  tryCreateAccount(createAccountFormValue: {
    displayName: string;
    email: string;
    password: string;
    repeatPassword: string;
    agreeCheck: boolean;
    analyticsCheck?: boolean;
    ageBand?: AgeBandChoice | null;
  }) {
    // Guard against double submissions
    if (this.isSubmitting()) {
      console.warn(
        "Account creation already in progress, ignoring duplicate submission",
      );
      return;
    }

    this._analytics.trackEvent("auth_sign_up_attempted", {
      agreed_terms: !!createAccountFormValue.agreeCheck,
    });

    if (createAccountFormValue.ageBand === "under_13") {
      this._blockUnder13();
      return;
    }

    const email = String(createAccountFormValue.email).toLowerCase().trim();
    if (this.createAccountForm?.controls["email"].value !== email) {
      this.createAccountForm?.controls["email"].setValue(email, {
        emitEvent: false,
      });
    }

    if (this.createAccountForm?.invalid) {
      this.createAccountForm.markAllAsTouched();
      this.signUpError.set(this._getCreateAccountValidationError());
      this._analytics.trackEvent("auth_sign_up_invalid", {
        display_name_invalid:
          this.createAccountForm.controls["displayName"].invalid,
        email_invalid: this.createAccountForm.controls["email"].invalid,
        password_invalid: this.createAccountForm.controls["password"].invalid,
        repeat_password_invalid:
          this.createAccountForm.controls["repeatPassword"].invalid,
        terms_invalid: this.createAccountForm.controls["agreeCheck"].invalid,
        age_band_invalid: this.createAccountForm.controls["ageBand"].invalid,
      });
      this._focusFirstInvalidField();
      return;
    }

    const displayName = createAccountFormValue.displayName;
    const password = createAccountFormValue.password;
    const repeatedPassword = createAccountFormValue.repeatPassword;
    const agreeCheck = !!createAccountFormValue.agreeCheck;

    // check that the repeated password matches the password
    if (!password || !repeatedPassword || password !== repeatedPassword) {
      console.error("Password and repeated password don't match");
      this.signUpError.set($localize`Password and repeated password don't match`);
      this._analytics.trackEvent("auth_sign_up_invalid", {
        reason: "password_mismatch",
      });
      return;
    }

    // check if the terms of service and legal shebang was accepted
    if (!agreeCheck) {
      console.error("User did not agree!");
      this.signUpError.set($localize`You need to agree to the terms and conditions!`);
      this._analytics.trackEvent("auth_sign_up_invalid", {
        reason: "terms_not_accepted",
      });
      return;
    }

    // only then create a new account
    const ageBand = createAccountFormValue.ageBand as Exclude<
      AgeBandChoice,
      "under_13"
    >;
    this._createAccount(
      email,
      password,
      displayName,
      ageBand !== "13_to_15" && !!createAccountFormValue.analyticsCheck,
      ageBand,
    );
  }

  /**
   * PK Spot is 13+. Nothing is sent or created; a device-local marker keeps
   * the explanation in place for a day instead of inviting a quick retry.
   */
  private _blockUnder13(): void {
    this.ageBlocked.set(true);
    // No analytics event: this may be a child, and even an anonymous event
    // carries an IP address (a persistent identifier under COPPA).
    if (!isPlatformBrowser(this._platformId)) return;
    try {
      localStorage.setItem(SIGN_UP_AGE_BLOCK_STORAGE_KEY, String(Date.now()));
    } catch {
      // Storage may be unavailable; the block still applies to this visit.
    }
  }

  /**
   * The range is below the minimum account age where the person is (the
   * law there sets one): nothing is created or sent, and the same marker
   * keeps the explanation for a day. Like under 13, no analytics event: the
   * person is probably 13 to 15.
   */
  private _blockBelowMinimum(minimum: MinimumAccountAge): void {
    this.ageBlockRegion.set({
      label: regionName(minimum.region, this._locale),
      age: minimum.age,
    });
    this.ageBlocked.set(true);
    if (!isPlatformBrowser(this._platformId)) return;
    try {
      localStorage.setItem(
        SIGN_UP_AGE_BLOCK_STORAGE_KEY,
        `${Date.now()}:${minimum.region}:${minimum.age}`,
      );
    } catch {
      // Storage may be unavailable; the block still applies to this visit.
    }
  }

  /** A recent block here, or Apple's under-13 range kept on this device. */
  private _recentAgeBlock(): SignUpAgeBlock | null {
    if (!isPlatformBrowser(this._platformId)) return null;
    if (readDeviceAppleAgeRange()?.band === "under_13") return {};
    try {
      const [time, region, age] = (
        localStorage.getItem(SIGN_UP_AGE_BLOCK_STORAGE_KEY) ?? ""
      ).split(":");
      const at = Number(time);
      if (!Number.isFinite(at) || at <= 0 || Date.now() - at >= SIGN_UP_AGE_BLOCK_MS) {
        return null;
      }
      const minimumAge = Number(age);
      return region && Number.isFinite(minimumAge)
        ? { region: { label: regionName(region, this._locale), age: minimumAge } }
        : {};
    } catch {
      return null;
    }
  }

  private _createAccount(
    email: string,
    password: string,
    displayName: string,
    persistentAnalytics: boolean,
    ageBand: Exclude<AgeBandChoice, "under_13">,
  ) {
    this.isSubmitting.set(true);
    this.signUpError.set("");
    void this._createAccountWhereAllowed(
      email,
      password,
      displayName,
      persistentAnalytics,
      ageBand,
    );
  }

  /**
   * A range from 13 to 17 is checked against the minimum account age where
   * the person is before anything is created. A failed lookup does not
   * stop sign-up: the server checks again once the range is saved.
   */
  private async _createAccountWhereAllowed(
    email: string,
    password: string,
    displayName: string,
    persistentAnalytics: boolean,
    ageBand: Exclude<AgeBandChoice, "under_13">,
  ): Promise<void> {
    if (ageBand !== "18_plus") {
      const minimum = await this._ageEligibility
        .minimumAccountAgeHere()
        .catch(() => undefined);
      if (minimum && BAND_RANK[ageBand] < BAND_RANK[minimum.band]) {
        this.isSubmitting.set(false);
        this._blockBelowMinimum(minimum);
        return;
      }
    }
    // This page asks for the range itself; no second prompt on sign-in.
    this._ageEligibility.declarationPromptPaused.set(true);

    this._authService
      .createAccount(email, password, displayName)
      .then(async () => {
        console.log("Created account!");
        if (persistentAnalytics) this._analytics.setPersistentAnalytics(true);
        this._analytics.trackEvent("auth_sign_up_succeeded");
        await this.saveAgeBand(ageBand);
      })
      .catch((err) => {
        const errorCode = this._getAuthErrorCode(err);
        const failureStage =
          err instanceof AccountCreationError ? err.stage : "unknown";
        console.error("Account creation request failed", {
          error_code: errorCode,
          failure_stage: failureStage,
        });
        this._ageEligibility.declarationPromptPaused.set(false);
        this.signUpError.set(this._getAccountCreationErrorMessage(errorCode));
        this._analytics.trackEvent("auth_sign_up_failed", {
          error_code: errorCode,
          failure_stage: failureStage,
        });
        this.isSubmitting.set(false);
      });
  }

  /**
   * Saves the range for the new account before leaving the page. A failure
   * keeps the person here with a retry, so the range is not silently lost.
   */
  async saveAgeBand(
    band: Exclude<AgeBandChoice, "under_13"> | null = this.unsavedAgeBand(),
  ): Promise<void> {
    if (!band) return;
    this.isSubmitting.set(true);
    try {
      await this._ageEligibility.declare(band);
      this.unsavedAgeBand.set(null);
      void this._router.navigateByUrl(this._returnUrl);
    } catch (error) {
      console.warn("Could not record the age range", error);
      this.unsavedAgeBand.set(band);
    } finally {
      this.isSubmitting.set(false);
    }
  }

  /** Leaves without a saved range; Settings and 18+ features ask again. */
  skipAgeBand(): void {
    this.unsavedAgeBand.set(null);
    void this._router.navigateByUrl(this._returnUrl);
  }

  private _getCreateAccountValidationError(): string {
    const form = this.createAccountForm;
    if (!form) {
      return $localize`Could not create account!`;
    }

    // Every field, including the agreement, shows its own error in place.
    return "";
  }

  private _getAuthErrorCode(error: unknown): string | null {
    if (typeof error === "object" && error !== null && "code" in error) {
      const code = (error as { code: unknown }).code;
      return typeof code === "string" ? code : null;
    }

    return null;
  }

  private _getAccountCreationErrorMessage(code: string | null): string {
    switch (code) {
      case "auth/wrong-password":
        return $localize`An account already exists for this email. Sign in or reset your password.`;
      case "auth/invalid-credential":
        return $localize`Invalid email or password.`;
      case "auth/user-disabled":
        return $localize`This account has been disabled. Please contact support.`;
      default:
        return $localize`Could not create account!`;
    }
  }
}
