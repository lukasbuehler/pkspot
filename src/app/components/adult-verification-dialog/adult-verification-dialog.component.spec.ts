import {ComponentFixture, TestBed} from "@angular/core/testing";
import {MatDialogRef} from "@angular/material/dialog";
import {beforeEach, describe, expect, it, vi} from "vitest";
import {AgeAssuranceService} from "../../services/age-assurance.service";
import {PlatformService} from "../../services/platform.service";
import {AdultVerificationDialogComponent} from "./adult-verification-dialog.component";

const native = vi.hoisted(() => ({isNative: false}));
vi.mock("@capacitor/core", () => ({
  Capacitor: {isNativePlatform: () => native.isNative},
  registerPlugin: () => ({}),
}));
vi.mock("@capacitor/browser", () => ({Browser: {open: vi.fn()}}));

describe("AdultVerificationDialogComponent", () => {
  let fixture: ComponentFixture<AdultVerificationDialogComponent>;
  const ageAssurance = {
    isProviderEnabled: vi.fn(() => true),
    externalVerificationAvailability: vi.fn(),
    externalVerificationStatus: vi.fn(),
    beginOneIdAgeVerification: vi.fn(),
    openOneIdBrowser: vi.fn(),
    recheckNativeAgePolicyForCurrentUser: vi.fn(),
  };
  const platform = {isNative: vi.fn(), getPlatform: vi.fn()};
  const dialogRef = {close: vi.fn()};

  beforeEach(async () => {
    vi.clearAllMocks();
    ageAssurance.isProviderEnabled.mockReturnValue(true);
    native.isNative = false;
    ageAssurance.externalVerificationStatus.mockResolvedValue("idle");
    platform.isNative.mockReturnValue(false);
    platform.getPlatform.mockReturnValue("web");
    ageAssurance.externalVerificationAvailability.mockResolvedValue({providers: [{provider: "oneid", available: false, method: "age_check"}]});
    await TestBed.configureTestingModule({
      imports: [AdultVerificationDialogComponent],
      providers: [
        {provide: AgeAssuranceService, useValue: ageAssurance},
        {provide: PlatformService, useValue: platform},
        {provide: MatDialogRef, useValue: dialogRef},
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AdultVerificationDialogComponent);
    await fixture.whenStable();
  });

  async function recreateOn(platformName: "android" | "ios" | "web") {
    fixture.destroy();
    native.isNative = platformName !== "web";
    platform.isNative.mockReturnValue(platformName !== "web");
    platform.getPlatform.mockReturnValue(platformName);
    fixture = TestBed.createComponent(AdultVerificationDialogComponent);
    await fixture.whenStable();
    fixture.detectChanges();
  }
  const titles = () => Array.from((fixture.nativeElement as HTMLElement).querySelectorAll("h3")).map((element) => element.textContent?.trim());

  it("hides disabled providers and makes no OneID requests", async () => {
    ageAssurance.isProviderEnabled.mockImplementation((...args: unknown[]) => args[0] !== "oneid");
    await recreateOn("android");
    vi.clearAllMocks();
    expect(fixture.componentInstance.options().map(option => option.id)).toEqual(["google_play"]);
    await fixture.componentInstance.start("oneid");
    expect(ageAssurance.externalVerificationAvailability).not.toHaveBeenCalled();
    expect(ageAssurance.externalVerificationStatus).not.toHaveBeenCalled();
    expect(ageAssurance.beginOneIdAgeVerification).not.toHaveBeenCalled();
  });

  it("keeps verification optional and lists only the methods this device can use", async () => {
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("This is optional");
    expect(text).toContain("private check-ins stay available");
    fixture.detectChanges();
    expect(titles()).toEqual(["OneID"]);
    await recreateOn("android");
    expect(titles()).toEqual(["Google Play (recommended)", "OneID"]);
    await recreateOn("ios");
    expect(titles()).toEqual(["Apple age range (recommended)", "OneID"]);
  });

  it("points to the app when no method works on the web", async () => {
    ageAssurance.isProviderEnabled.mockImplementation((...args: unknown[]) => args[0] !== "oneid");
    await recreateOn("web");
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(titles()).toEqual([]);
    expect(text).toContain("available in the PK Spot app");
    expect(text).not.toContain("OneID");
  });

  it("closes after Google Play verifies", async () => {
    await recreateOn("android");
    ageAssurance.recheckNativeAgePolicyForCurrentUser.mockResolvedValue({status: "verified", platform: "android"});
    await fixture.componentInstance.start("google_play");
    expect(ageAssurance.recheckNativeAgePolicyForCurrentUser).toHaveBeenCalledOnce();
    expect(dialogRef.close).toHaveBeenCalledOnce();
  });

  it("stays open and explains a copy that Google Play does not recognise", async () => {
    await recreateOn("android");
    ageAssurance.recheckNativeAgePolicyForCurrentUser.mockResolvedValue({status: "error", platform: "android", errorCode: "PERMISSION_DENIED"});
    await fixture.componentInstance.start("google_play");
    fixture.detectChanges();
    expect(dialogRef.close).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain("installed from Google Play");
  });

  it("does not start unavailable OneID verification", async () => {
    await fixture.componentInstance.start("oneid");
    expect(ageAssurance.beginOneIdAgeVerification).not.toHaveBeenCalled();
  });
  it("recovers a completed result after reopening without trusting URL parameters", async () => {
    ageAssurance.externalVerificationStatus.mockResolvedValue("verified");
    await fixture.componentInstance.refreshStatus();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain("OneID confirmed your 18+ result");
  });
  it("shows a retryable connection error and clears the spinner", async () => {
    ageAssurance.externalVerificationStatus.mockRejectedValue({code: "unavailable"});
    await fixture.componentInstance.refreshStatus();
    expect(fixture.componentInstance.checking()).toBe(false);
    expect(fixture.componentInstance.error()).toContain("Reconnect");
    ageAssurance.externalVerificationStatus.mockResolvedValue("pending");
    await fixture.componentInstance.refreshStatus();
    expect(fixture.componentInstance.error()).toBeNull();
  });

});
