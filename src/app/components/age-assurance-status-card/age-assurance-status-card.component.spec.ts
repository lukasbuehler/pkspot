import { provideRouter } from "@angular/router";
import { signal, type WritableSignal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AgeAssuranceCheckState,
  AgeAssuranceService,
} from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { PlatformService } from "../../services/platform.service";
import { AgeAssuranceStatusCardComponent } from "./age-assurance-status-card.component";

describe("AgeAssuranceStatusCardComponent", () => {
  let fixture: ComponentFixture<AgeAssuranceStatusCardComponent>;
  let checkState: WritableSignal<AgeAssuranceCheckState>;
  let ageAssurance: {
    isProviderEnabled: ReturnType<typeof vi.fn>;
    checkState: typeof checkState;
    hasVerifiedAdultEligibility: ReturnType<typeof vi.fn>;
    adultEvidenceStrength: ReturnType<typeof vi.fn>;
    recheckNativeAgePolicyForCurrentUser: ReturnType<typeof vi.fn>;
    openPlayStoreListing: ReturnType<typeof vi.fn>;
    requestSignificantChangeApproval: ReturnType<typeof vi.fn>;
  };
  let platform: "android" | "ios";
  let native: boolean;
  let storeBand: WritableSignal<string | undefined>;
  let waitsForParent: WritableSignal<boolean>;
  let parentWithdrew: WritableSignal<"apple" | "google" | undefined>;
  let dialog: { open: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    checkState = signal<AgeAssuranceCheckState>({ status: "idle" });
    platform = "android";
    native = true;
    storeBand = signal<string | undefined>(undefined);
    waitsForParent = signal(false);
    parentWithdrew = signal<"apple" | "google" | undefined>(undefined);
    ageAssurance = {
      isProviderEnabled: vi.fn(() => true),
      checkState,
      hasVerifiedAdultEligibility: vi.fn(() => false),
      adultEvidenceStrength: vi.fn(() => "unknown"),
      recheckNativeAgePolicyForCurrentUser: vi.fn(async () => ({
        status: "not_shared" as const,
      })),
      openPlayStoreListing: vi.fn(async () => undefined),
      requestSignificantChangeApproval: vi.fn(async () => "pending"),
    };
    dialog = {
      open: vi.fn(() => ({ afterClosed: () => of(true) })),
    };

    await TestBed.configureTestingModule({
      imports: [AgeAssuranceStatusCardComponent],
      providers: [
        provideRouter([]),
        { provide: AgeAssuranceService, useValue: ageAssurance },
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
            followsOff: signal(undefined),
            recordLoaded: signal(false),
            storeBand,
            effectiveBand: signal(undefined),
            waitsForParent,
            parentWithdrew,
            parentWithdrewLocalLegend: signal(false),
            storeSource: signal(undefined),
          },
        },
        {
          provide: PlatformService,
          useValue: {
            isNative: () => native,
            getPlatform: () => platform,
          },
        },
        { provide: MatDialog, useValue: dialog },
      ],
    }).compileComponents();
  });

  async function createComponent(): Promise<void> {
    fixture = TestBed.createComponent(AgeAssuranceStatusCardComponent);
    await fixture.whenStable();
  }

  it("groups age status and the appeal link independently of profile settings", async () => {
    await createComponent();
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector("h4")?.textContent).toContain("Age verification");
    const report = element.querySelector('a[href="/contact"]');
    expect(report?.textContent).toContain("Report a wrong result");
    // Outlined and in the same left-aligned row as the other actions.
    expect(report?.classList).toContain("mat-mdc-outlined-button");
    expect(report?.parentElement?.classList).toContain("age-assurance-card__actions");
  });

  it("always offers the store check in the app, also after a range under 18", async () => {
    storeBand.set("13_to_15");
    checkState.set({ status: "not_verified", platform: "android" });
    await createComponent();
    const element = fixture.nativeElement as HTMLElement;
    const labels = [...element.querySelectorAll("button")].map((button) => button.textContent ?? "");
    expect(labels.some((label) => label.includes("Check again"))).toBe(true);
    // Checking with the store is the verification in the app: no second button.
    expect(labels.some((label) => label.includes("Verify my age"))).toBe(false);
    // The range line explains a store range under 18; no 18+ status sentence.
    expect(element.textContent).not.toContain("does not establish independently checked 18+");
  });

  it("offers Verify my age on the web", async () => {
    native = false;
    await createComponent();
    const labels = [...(fixture.nativeElement as HTMLElement).querySelectorAll("button")].map((b) => b.textContent ?? "");
    expect(labels.some((label) => label.includes("Verify my age"))).toBe(true);
    expect(labels.some((label) => label.includes("Check again"))).toBe(false);
  });

  it("lets an iPhone ask a parent again while the update waits for approval", async () => {
    platform = "ios";
    waitsForParent.set(true);
    await createComponent();
    const element = fixture.nativeElement as HTMLElement;
    const ask = [...element.querySelectorAll("button")].find((b) => b.textContent?.includes("Ask a parent again"));
    expect(ask).toBeDefined();
    ask!.click();
    await fixture.whenStable();
    expect(ageAssurance.requestSignificantChangeApproval).toHaveBeenCalledWith({ askAgain: true });
    expect(element.textContent).toContain("Apple sent the request to your parent.");

    // The parent approves: the note and the button go away.
    waitsForParent.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(element.textContent).not.toContain("Apple sent the request to your parent.");
    expect(element.textContent).not.toContain("Ask a parent again");
  });

  it("offers no parent request after a parent withdrew the approval", async () => {
    platform = "ios";
    waitsForParent.set(true);
    parentWithdrew.set("apple");
    await createComponent();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain("Ask a parent again");
  });

  it("offers no parent request on Android or without a pending approval", async () => {
    waitsForParent.set(true);
    await createComponent();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain("Ask a parent again");
  });

  it("explains how to recover when Google Play is not sharing", async () => {
    await createComponent();
    checkState.set({ status: "not_shared", platform: "android" });
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Google Play is not sharing an age range");
    expect(text).toContain("three-dot menu");
    expect(text).toContain("Age range sharing");
  });

  it("rechecks without requiring an app restart", async () => {
    await createComponent();
    const button = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll("button"),
    ).find((candidate) => candidate.textContent?.includes("Check again"));

    button?.click();
    await fixture.whenStable();

    expect(ageAssurance.recheckNativeAgePolicyForCurrentUser).toHaveBeenCalledOnce();
  });

  it("opens the PK Spot Google Play listing", async () => {
    await createComponent();
    checkState.set({ status: "not_shared", platform: "android" });
    await fixture.whenStable();
    const button = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll("button"),
    ).find((candidate) => candidate.textContent?.includes("Open Google Play"));

    button?.click();
    await fixture.whenStable();

    expect(ageAssurance.openPlayStoreListing).toHaveBeenCalledOnce();
  });

  it("does not imply that a self-declared age is verified", async () => {
    await createComponent();
    checkState.set({ status: "self_declared", platform: "android" });
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("not independently checked");
    expect(text).toContain("does not confirm adult eligibility");
    expect(text).not.toContain("Adult eligibility is active");
  });

  it.each([
    "verified",
    "self_declared",
    "guardian_managed",
    "not_shared",
    "verification_required",
  ] as const)("uses provider-neutral iOS text for %s", async (status) => {
    platform = "ios";
    await createComponent();
    checkState.set({ status, platform: "ios" });
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("mobile platform");
    expect(text).not.toContain("Google Play");
    expect(text).not.toContain("Google Account");
    expect(text).not.toContain("Family Link");
  });

  it("explains the iOS request before invoking the native age-range flow", async () => {
    platform = "ios";
    await createComponent();
    const button = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll("button"),
    ).find((candidate) => candidate.textContent?.includes("Check age range"));

    button?.click();
    await fixture.whenStable();

    expect(dialog.open).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        data: { confirmAgeRangeRequest: true },
      }),
    );
    expect(ageAssurance.recheckNativeAgePolicyForCurrentUser).toHaveBeenCalledOnce();
    expect(dialog.open.mock.invocationCallOrder[0]).toBeLessThan(
      ageAssurance.recheckNativeAgePolicyForCurrentUser.mock
        .invocationCallOrder[0],
    );
  });

  it("does not invoke the iOS request when the explanation is dismissed", async () => {
    platform = "ios";
    dialog.open.mockReturnValue({ afterClosed: () => of(false) });
    await createComponent();

    await fixture.componentInstance.recheck();

    expect(ageAssurance.recheckNativeAgePolicyForCurrentUser).not.toHaveBeenCalled();
  });
});
