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
