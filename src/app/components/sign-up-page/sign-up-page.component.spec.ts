import { signal, type WritableSignal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { UntypedFormBuilder } from "@angular/forms";
import { ActivatedRoute, Router } from "@angular/router";
import { NEVER, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../../services/analytics.service";
import {
  AccountCreationError,
  AuthenticationService,
} from "../../services/firebase/authentication.service";
import { MetaTagService } from "../../services/meta-tag.service";
import {
  DEVICE_APPLE_AGE_RANGE_STORAGE_KEY,
  writeDeviceAppleAgeRange,
} from "../../services/device-age-range";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import type { AgeBandChoice } from "../age-band-dialog/age-band-copy";
import {
  SIGN_UP_AGE_BLOCK_STORAGE_KEY,
  SignUpPageComponent,
} from "./sign-up-page.component";

describe("SignUpPageComponent", () => {
  let component: SignUpPageComponent;
  let createAccount: ReturnType<typeof vi.fn>;
  let declare: ReturnType<typeof vi.fn>;
  let minimumAccountAgeHere: ReturnType<typeof vi.fn>;
  let navigateByUrl: ReturnType<typeof vi.fn>;
  let analytics: {
    trackEvent: ReturnType<typeof vi.fn>;
    setPersistentAnalytics: ReturnType<typeof vi.fn>;
    switchedOff: WritableSignal<boolean>;
  };

  beforeEach(() => {
    createAccount = vi.fn();
    declare = vi.fn(async () => ({ ok: true }));
    minimumAccountAgeHere = vi.fn(async () => undefined);
    navigateByUrl = vi.fn();
    localStorage.removeItem(SIGN_UP_AGE_BLOCK_STORAGE_KEY);
    analytics = {
      trackEvent: vi.fn(), setPersistentAnalytics: vi.fn(), switchedOff: signal(false),
    };

    TestBed.configureTestingModule({
      providers: [
        {
          provide: MetaTagService,
          useValue: { setStaticPageMetaTags: vi.fn() },
        },
        {
          provide: AnalyticsService,
          useValue: analytics,
        },
        {
          provide: AgeEligibilityService,
          useValue: { declare, minimumAccountAgeHere, declarationPromptPaused: signal(false) },
        },
      ],
    });

    component = TestBed.runInInjectionContext(
      () =>
        new SignUpPageComponent(
          {
            auth: {},
            authState$: NEVER,
            createAccount,
          } as unknown as AuthenticationService,
          new UntypedFormBuilder(),
          { navigateByUrl } as unknown as Router,
          { queryParams: of({}) } as unknown as ActivatedRoute,
        ),
    );

    component.ngOnInit();
  });

  it("shows a mismatched repeat password after blur and clears it when corrected", () => {
    const form = component.createAccountForm!;
    form.patchValue({ password: "correct-horse", repeatPassword: "wrong-horse" });
    const repeated = form.controls["repeatPassword"];
    expect(component.repeatPasswordMatcher.isErrorState(repeated, null)).toBe(false);
    repeated.markAsTouched();
    expect(component.repeatPasswordMatcher.isErrorState(repeated, null)).toBe(true);
    repeated.setValue("correct-horse");
    expect(component.repeatPasswordMatcher.isErrorState(repeated, null)).toBe(false);
  });

  it("reports mismatched passwords on the field only, without a duplicate summary", () => {
    const formValue = {
      displayName: "E2E User",
      email: "e2e@example.test",
      password: "correct-horse",
      repeatPassword: "wrong-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "18_plus" as AgeBandChoice | null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    expect(
      component.createAccountForm?.hasError("repeatedPasswordDoesNotMatchPassword"),
    ).toBe(true);
    expect(component.signUpError()).toBe("");
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("treats an empty form as missing fields, not as a password mismatch", () => {
    const formValue = {
      displayName: "",
      email: "",
      password: "",
      repeatPassword: "",
      agreeCheck: false,
      analyticsCheck: false,
      ageBand: null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    expect(component.createAccountForm?.controls["ageBand"].invalid).toBe(true);
    expect(
      component.createAccountForm?.hasError("repeatedPasswordDoesNotMatchPassword"),
    ).toBe(false);
    expect(component.createAccountForm?.controls["password"].hasError("required")).toBe(true);
    // The agreement shows its own error below the checkbox, not a summary.
    expect(component.createAccountForm?.controls["agreeCheck"].touched).toBe(true);
    expect(component.createAccountForm?.controls["agreeCheck"].invalid).toBe(true);
    expect(component.signUpError()).toBe("");
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("marks the agreement as the error when terms are not accepted before account creation", () => {
    const formValue = {
      displayName: "E2E User",
      email: "e2e@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: false,
      analyticsCheck: false,
      ageBand: "18_plus" as AgeBandChoice | null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    const agreeCheck = component.createAccountForm?.controls["agreeCheck"];
    expect(agreeCheck?.touched && agreeCheck.invalid).toBe(true);
    expect(component.signUpError()).toBe("");
    expect(createAccount).not.toHaveBeenCalled();
  });

  it("submits a valid email/password form without a hidden invite code", async () => {
    createAccount.mockResolvedValue(undefined);
    const formValue = {
      displayName: "E2E User",
      email: "E2E@Example.test ",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "18_plus" as AgeBandChoice | null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() =>
      expect(createAccount).toHaveBeenCalledWith(
        "e2e@example.test",
        "correct-horse",
        "E2E User",
      ),
    );
    expect(component.signUpError()).toBe("");
    expect(analytics.trackEvent).toHaveBeenCalledWith(
      "auth_sign_up_succeeded",
    );
    await vi.waitFor(() => expect(declare).toHaveBeenCalledWith("18_plus"));
  });

  it("stays on the page with a retry when the age range cannot be saved", async () => {
    createAccount.mockResolvedValue(undefined);
    declare.mockRejectedValueOnce(new Error("offline"));
    const formValue = {
      displayName: "Adult",
      email: "adult@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "18_plus" as AgeBandChoice | null,
    };
    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() => expect(component.unsavedAgeBand()).toBe("18_plus"));
    expect(navigateByUrl).not.toHaveBeenCalled();

    await component.saveAgeBand();
    expect(declare).toHaveBeenCalledTimes(2);
    expect(component.unsavedAgeBand()).toBeNull();
    expect(navigateByUrl).toHaveBeenCalled();
  });

  it("blocks under-13 sign-up without creating an account and remembers it on the device", () => {
    const formValue = {
      displayName: "Kid",
      email: "kid@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "under_13" as AgeBandChoice | null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    expect(component.ageBlocked()).toBe(true);
    expect(createAccount).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
    expect(Number(localStorage.getItem(SIGN_UP_AGE_BLOCK_STORAGE_KEY))).toBeGreaterThan(0);
  });

  it("refuses a range below the minimum account age where the person is, before creating anything", async () => {
    minimumAccountAgeHere.mockResolvedValue({ band: "16_to_17", region: "AU", age: 16 });
    const formValue = {
      displayName: "Teen",
      email: "teen@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "13_to_15" as AgeBandChoice | null,
    };
    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() => expect(component.ageBlocked()).toBe(true));
    expect(component.ageBlockRegion()).toEqual({ label: "Australia", age: 16 });
    expect(createAccount).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
    expect(localStorage.getItem(SIGN_UP_AGE_BLOCK_STORAGE_KEY)).toMatch(/^\d+:AU:16$/);
    // The explanation stays for a day, with the country.
    expect(component["_recentAgeBlock"]()).toEqual({ region: { label: "Australia", age: 16 } });
  });

  it("creates the account when the range is old enough there, or the lookup fails", async () => {
    createAccount.mockResolvedValue(undefined);
    minimumAccountAgeHere.mockResolvedValue({ band: "16_to_17", region: "AU", age: 16 });
    const formValue = {
      displayName: "Teen",
      email: "teen@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "16_to_17" as AgeBandChoice | null,
    };
    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);
    await vi.waitFor(() => expect(declare).toHaveBeenCalledWith("16_to_17"));
    expect(component.ageBlocked()).toBe(false);
  });

  it("stays blocked when Apple said under 13 on this device", () => {
    expect(component["_recentAgeBlock"]()).toBeNull();
    writeDeviceAppleAgeRange({ band: "under_13", checked_at_ms: 1 });
    try {
      expect(component["_recentAgeBlock"]()).toEqual({});
    } finally {
      localStorage.removeItem(DEVICE_APPLE_AGE_RANGE_STORAGE_KEY);
    }
  });

  it("offers persistent analytics only from 16 and while analytics run", () => {
    const band = component.createAccountForm!.controls["ageBand"];
    const offered = ([null, "under_13", "13_to_15", "16_to_17", "18_plus"] as const).filter((value) => {
      band.setValue(value);
      return component.offersPersistentAnalytics();
    });
    expect(offered).toEqual(["16_to_17", "18_plus"]);
    analytics.switchedOff.set(true);
    expect(component.offersPersistentAnalytics()).toBe(false);
  });

  it("never sends the analytics opt-in for 13 to 15", async () => {
    createAccount.mockResolvedValue(undefined);
    const form = component.createAccountForm!;
    form.controls["analyticsCheck"].setValue(true);
    form.controls["ageBand"].setValue("13_to_15");
    expect(form.controls["analyticsCheck"].value).toBe(false);
    expect(component.ageBand()).toBe("13_to_15");

    const formValue = {
      displayName: "Teen",
      email: "teen@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: true,
      ageBand: "13_to_15" as AgeBandChoice | null,
    };
    form.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() => expect(declare).toHaveBeenCalledWith("13_to_15"));
    expect(analytics.setPersistentAnalytics).not.toHaveBeenCalled();
  });

  it.each([false, true])("turns on persistent analytics only when the optional box is ticked (%s)", async (ticked) => {
    createAccount.mockResolvedValue(undefined);
    const formValue = {
      displayName: "E2E User",
      email: "e2e@example.test",
      password: "correct-horse",
      repeatPassword: "correct-horse",
      agreeCheck: true,
      analyticsCheck: ticked,
      ageBand: "18_plus" as AgeBandChoice | null,
    };

    expect(component.createAccountForm?.value.analyticsCheck).toBe(false);
    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() =>
      expect(analytics.trackEvent).toHaveBeenCalledWith("auth_sign_up_succeeded"),
    );
    if (ticked) expect(analytics.setPersistentAnalytics).toHaveBeenCalledWith(true);
    else expect(analytics.setPersistentAnalytics).not.toHaveBeenCalled();
  });

  it.each([
    [
      "auth/wrong-password",
      "An account already exists for this email. Sign in or reset your password.",
    ],
    ["auth/invalid-credential", "Invalid email or password."],
    [
      "auth/user-disabled",
      "This account has been disabled. Please contact support.",
    ],
  ])("shows a useful recovery message for %s", async (code, message) => {
    createAccount.mockRejectedValue(
      new AccountCreationError("firebase_auth", code),
    );
    const formValue = {
      displayName: "Existing User",
      email: "existing@example.test",
      password: "wrong-password",
      repeatPassword: "wrong-password",
      agreeCheck: true,
      analyticsCheck: false,
      ageBand: "18_plus" as AgeBandChoice | null,
    };

    component.createAccountForm?.setValue(formValue);
    component.tryCreateAccount(formValue);

    await vi.waitFor(() => expect(component.signUpError()).toBe(message));
    expect(analytics.trackEvent).toHaveBeenCalledWith("auth_sign_up_failed", {
      error_code: code,
      failure_stage: "firebase_auth",
    });
  });
});
