import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgeAssuranceService } from "./age-assurance.service";
import { AgeDeclarationPromptService } from "./age-declaration-prompt.service";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import {
  DEVICE_APPLE_AGE_RANGE_STORAGE_KEY,
  writeDeviceAppleAgeRange,
} from "./device-age-range";
import { AuthenticationService } from "./firebase/authentication.service";

describe("AgeDeclarationPromptService signed out", () => {
  let open: ReturnType<typeof vi.fn>;
  let rulesApply: ReturnType<typeof vi.fn>;
  let resolved: ReturnType<typeof signal<boolean>>;
  let significantChange: ReturnType<typeof vi.fn>;
  let closed: Subject<void>;

  const start = async () => {
    TestBed.inject(AgeDeclarationPromptService);
    resolved.set(true);
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
  };

  beforeEach(() => {
    localStorage.removeItem(DEVICE_APPLE_AGE_RANGE_STORAGE_KEY);
    closed = new Subject<void>();
    open = vi.fn(() => ({ afterClosed: () => closed }));
    significantChange = vi.fn(async () => "not_required");
    rulesApply = vi.fn(async () => true);
    resolved = signal(false);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AgeEligibilityService,
          useValue: {
            signedIn: signal(false),
            recordLoaded: signal(false),
            declarationPromptPaused: signal(false),
            hold: signal(undefined),
            deletionDueMs: signal(undefined),
            holdNoticeShownFor: signal(null),
          },
        },
        {
          provide: AgeAssuranceService,
          useValue: { requestSignificantChangeApproval: significantChange },
        },
        {
          provide: AgeRegionSignalsService,
          useValue: { appleAgeRulesApply: rulesApply },
        },
        {
          provide: AuthenticationService,
          useValue: { user: {}, initialAuthStateResolved: resolved },
        },
        {
          provide: MatDialog,
          useValue: { open, openDialogs: [], afterAllClosed: new Subject() },
        },
      ],
    });
  });

  afterEach(() => {
    localStorage.removeItem(DEVICE_APPLE_AGE_RANGE_STORAGE_KEY);
    TestBed.resetTestingModule();
  });

  it("explains and asks Apple once where age rules apply", async () => {
    await start();
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][1].data).toEqual({
      askApple: true,
      signedOut: true,
    });
  });

  it("asks for Apple's significant-change approval only after the dialog closed", async () => {
    await start();
    expect(significantChange).not.toHaveBeenCalled();
    closed.next();
    await new Promise((resolve) => setTimeout(resolve));
    expect(significantChange).toHaveBeenCalledOnce();
  });

  it("does not ask again once this device has Apple's answer", async () => {
    writeDeviceAppleAgeRange({ declined: true, checked_at_ms: 1 });
    await start();
    expect(rulesApply).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    // The significant-change request still runs once per launch.
    expect(significantChange).toHaveBeenCalledOnce();
  });

  it("does nothing where Apple's age rules do not apply", async () => {
    rulesApply.mockResolvedValue(false);
    await start();
    expect(open).not.toHaveBeenCalled();
  });
});

describe("AgeDeclarationPromptService for a held account", () => {
  let open: ReturnType<typeof vi.fn>;
  let hold: ReturnType<typeof signal<unknown>>;
  let deletionDueMs: ReturnType<typeof signal<number | undefined>>;
  let recordLoaded: ReturnType<typeof signal<boolean>>;

  const settle = async () => {
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));
    TestBed.tick();
  };

  beforeEach(() => {
    open = vi.fn(() => ({ afterClosed: () => new Subject<void>() }));
    hold = signal<unknown>(undefined);
    deletionDueMs = signal<number | undefined>(undefined);
    recordLoaded = signal(false);
    TestBed.configureTestingModule({
      providers: [
        {
          provide: AgeEligibilityService,
          useValue: {
            signedIn: signal(true),
            recordLoaded,
            declarationPromptPaused: signal(false),
            declaration: signal({ band: "18_plus" }),
            hasAppleAgeResult: signal(true),
            suggestedBand: signal(undefined),
            hold,
            deletionDueMs,
            holdNoticeShownFor: signal(null),
          },
        },
        {
          provide: AgeAssuranceService,
          useValue: { requestSignificantChangeApproval: vi.fn(async () => "not_required") },
        },
        {
          provide: AgeRegionSignalsService,
          useValue: { appleAgeRulesApply: vi.fn(async () => false) },
        },
        {
          provide: AuthenticationService,
          useValue: { user: { uid: "kid" }, initialAuthStateResolved: signal(true) },
        },
        {
          provide: MatDialog,
          useValue: { open, openDialogs: [], afterAllClosed: new Subject() },
        },
      ],
    });
  });

  afterEach(() => TestBed.resetTestingModule());

  it("shows the hold notice at sign-in instead of asking for a range", async () => {
    hold.set({ kind: "declared" });
    deletionDueMs.set(1_800_000_000_000);
    TestBed.inject(AgeDeclarationPromptService);
    recordLoaded.set(true);
    await settle();
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][1].data).toEqual({
      held: { hold: { kind: "declared" }, deletionDueMs: 1_800_000_000_000 },
    });
  });

  it("shows a hold Apple or Google places during the session once", async () => {
    TestBed.inject(AgeDeclarationPromptService);
    recordLoaded.set(true);
    await settle();
    expect(open).not.toHaveBeenCalled();

    hold.set({ kind: "platform", store: "google" });
    deletionDueMs.set(1_800_000_000_000);
    await settle();
    expect(open).toHaveBeenCalledOnce();
    expect(open.mock.calls[0][1].data.held.hold).toEqual({ kind: "platform", store: "google" });

    deletionDueMs.set(1_800_000_000_001);
    await settle();
    expect(open).toHaveBeenCalledOnce();
  });

  it("does not repeat the notice after declaring under 13 in the dialog", async () => {
    TestBed.inject(AgeDeclarationPromptService);
    recordLoaded.set(true);
    await settle();
    hold.set({ kind: "declared" });
    deletionDueMs.set(1_800_000_000_000);
    await settle();
    expect(open).not.toHaveBeenCalled();
  });
});
