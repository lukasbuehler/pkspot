import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeclaredAgeBand } from "../../../db/schemas/UserSchema";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import {
  AgeEligibilityService,
  AgeHold,
  MinimumAccountAge,
} from "../../services/age-eligibility.service";
import { EventsService } from "../../services/firebase/firestore/events.service";
import { PlatformService } from "../../services/platform.service";
import {
  AgeBandDialogComponent,
  AgeBandDialogData,
} from "./age-band-dialog.component";

describe("AgeBandDialogComponent", () => {
  let fixture: ComponentFixture<AgeBandDialogComponent>;
  let declare: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;
  let recheck: ReturnType<typeof vi.fn>;
  let deviceRequest: ReturnType<typeof vi.fn>;
  let suggestedBand: ReturnType<typeof signal<DeclaredAgeBand | undefined>>;
  let hasMyPublicCommunityEvents: ReturnType<typeof vi.fn>;
  let confirmAgeAfterHold: ReturnType<typeof vi.fn>;
  let deletionDueMs: ReturnType<typeof signal<number | undefined>>;
  let minimumAccountAgeHere: ReturnType<typeof vi.fn>;
  let hasFollows: ReturnType<typeof signal<boolean>>;
  const checkedBand = signal<DeclaredAgeBand | undefined>(undefined);
  const australia: MinimumAccountAge = { band: "16_to_17", region: "AU", age: 16 };

  const create = async (
    data: AgeBandDialogData,
    communityEvents: Promise<boolean> = Promise.resolve(false),
    platform: "ios" | "android" | "web" = "web",
    minimum?: MinimumAccountAge,
    store?: { band: DeclaredAgeBand; source: "apple" | "google" },
  ) => {
    minimumAccountAgeHere = vi.fn(async () => minimum);
    hasFollows = signal(false);
    confirmAgeAfterHold = vi.fn(async () => ({ ok: true, band: "16_to_17" }));
    deletionDueMs = signal<number | undefined>(undefined);
    hasMyPublicCommunityEvents = vi.fn(() => communityEvents);
    declare = vi.fn(async () => ({ ok: true, change: "down" }));
    close = vi.fn();
    suggestedBand = signal<DeclaredAgeBand | undefined>(undefined);
    deviceRequest = vi.fn(async () => ({ band: "16_to_17", checked_at_ms: 1 }));
    recheck = vi.fn(async () => {
      suggestedBand.set("16_to_17");
      return { status: "idle" };
    });
    await TestBed.configureTestingModule({
      imports: [AgeBandDialogComponent],
      providers: [
        provideRouter([]),
        {
          provide: AgeEligibilityService,
          useValue: {
            declare,
            suggestedBand,
            deletionDueMs,
            confirmAgeAfterHold,
            minimumAccountAgeHere,
            hasFollows,
            hold: signal<AgeHold | undefined>(undefined),
            noteHoldNoticeShown: vi.fn(),
            storeBand: signal(store?.band),
            storeSource: signal(store?.source),
            checkedBand,
          },
        },
        { provide: PlatformService, useValue: { getPlatform: () => platform } },
        {
          provide: AgeAssuranceService,
          useValue: {
            recheckNativeAgePolicyForCurrentUser: recheck,
            requestDeviceAppleAgeRange: deviceRequest,
          },
        },
        { provide: EventsService, useValue: { hasMyPublicCommunityEvents } },
        { provide: MatDialogRef, useValue: { close } },
        { provide: MAT_DIALOG_DATA, useValue: data },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(AgeBandDialogComponent);
    await fixture.whenStable();
  };

  const text = () => (fixture.nativeElement as HTMLElement).textContent ?? "";

  beforeEach(() => {
    TestBed.resetTestingModule();
    checkedBand.set(undefined);
  });

  describe("with an Apple or Google range", () => {
    const radios = () =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll("mat-radio-button")].map((radio) => ({
        label: radio.textContent?.trim(),
        disabled: radio.classList.contains("mat-mdc-radio-disabled") ||
          !!radio.querySelector("input")?.disabled,
      }));

    it("turns off ranges above the store's and says why", async () => {
      await create({ current: "18_plus" }, undefined, "ios", undefined, { band: "16_to_17", source: "apple" });
      fixture.detectChanges();
      expect(radios()).toEqual([
        { label: "Under 13", disabled: false },
        { label: "13 to 15", disabled: false },
        { label: "16 or 17", disabled: false },
        { label: "18 or older", disabled: true },
      ]);
      expect(text().replace(/\s+/g, " ")).toContain(
        "Apple reports 16 or 17 for your account. You can choose this range or a lower one.",
      );
      // A choice above the store's range never reaches the confirmation.
      fixture.componentInstance.choice.set("18_plus");
      await fixture.componentInstance.continue();
      expect(fixture.componentInstance.step()).toBe("choose");
      expect(declare).not.toHaveBeenCalled();
    });

    it("measures a lower choice from the assumed range, not the chosen one", async () => {
      await create({ current: "18_plus" }, Promise.resolve(true), "ios", undefined, { band: "16_to_17", source: "apple" });
      const component = fixture.componentInstance;
      component.choice.set("13_to_15");
      await component.continue();
      await fixture.whenStable();
      const shown = text().replace(/\s+/g, " ");
      expect(shown).toContain("Change from 16 or 17 to 13 to 15?");
      // 18+ features were never open, so nothing closes or gets unlisted.
      expect(shown).not.toContain("turn off right away");
      expect(shown).not.toContain("hidden from lists");
      expect(hasMyPublicCommunityEvents).not.toHaveBeenCalled();
    });

    it("saves nothing when the choice is the assumed range", async () => {
      await create({ current: "18_plus" }, undefined, "ios", undefined, { band: "16_to_17", source: "apple" });
      fixture.componentInstance.choice.set("16_to_17");
      await fixture.componentInstance.continue();
      expect(close).toHaveBeenCalledWith(undefined);
      expect(declare).not.toHaveBeenCalled();
    });

    it("allows raising up to a higher store range, with the raise warning", async () => {
      await create({ current: "16_to_17" }, undefined, "android", undefined, { band: "18_plus", source: "google" });
      fixture.detectChanges();
      expect(radios().every((radio) => !radio.disabled)).toBe(true);
      expect(text()).not.toContain("for your account. You can choose");
      fixture.componentInstance.choice.set("18_plus");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      const shown = text().replace(/\s+/g, " ");
      expect(shown).toContain("Change from 16 or 17 to 18 or older?");
      expect(shown).toContain("Choose a higher range only if it is correct.");
    });

    it("names Google Play when the range came from Google", async () => {
      await create({ current: "18_plus" }, undefined, "android", undefined, { band: "13_to_15", source: "google" });
      fixture.detectChanges();
      expect(text().replace(/\s+/g, " ")).toContain("Google Play reports 13 to 15 for your account.");
    });

    it("ignores the store range when signed out", async () => {
      await create({ signedOut: true }, undefined, "ios", undefined, { band: "13_to_15", source: "apple" });
      fixture.detectChanges();
      expect(radios().every((radio) => !radio.disabled)).toBe(true);
    });
  });

  it("preselects nothing and needs a confirmation step before saving", async () => {
    await create({});
    const component = fixture.componentInstance;
    expect(component.choice()).toBeNull();

    component.choice.set("18_plus");
    await component.continue();
    await fixture.whenStable();
    expect(text()).toContain("Set your age range to 18 or older?");
    expect(declare).not.toHaveBeenCalled();

    await component.confirm();
    expect(declare).toHaveBeenCalledWith("18_plus");
    expect(close).toHaveBeenCalled();
  });

  it("warns that moving down closes 18+ features", async () => {
    await create({ current: "18_plus" });
    fixture.componentInstance.choice.set("16_to_17");
    await fixture.componentInstance.continue();
    await fixture.whenStable();
    expect(text()).toContain("Change from 18 or older to 16 or 17?");
    expect(text()).toContain("turn off right away");
  });

  const lowerFromAdult = async (communityEvents: Promise<boolean>) => {
    await create({ current: "18_plus" }, communityEvents);
    await communityEvents.catch(() => undefined);
    fixture.componentInstance.choice.set("16_to_17");
    await fixture.componentInstance.continue();
    await fixture.whenStable();
  };

  it("warns that lowering the range hides published community events", async () => {
    await lowerFromAdult(Promise.resolve(true));
    expect(hasMyPublicCommunityEvents).toHaveBeenCalledTimes(1);
    expect(text()).toContain("community events will be hidden");
    expect(text()).toContain("you can still cancel");
  });

  it("leaves out the community events line when there are none", async () => {
    await lowerFromAdult(Promise.resolve(false));
    expect(text()).toContain("turn off right away");
    expect(text()).not.toContain("community events");
  });

  it("shows the community events line when the check fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await lowerFromAdult(Promise.reject(new Error("offline")));
    expect(text()).toContain("community events will be hidden");
  });

  it("does not check community events below 18", async () => {
    await create({ current: "16_to_17" });
    fixture.componentInstance.choice.set("13_to_15");
    await fixture.componentInstance.continue();
    await fixture.whenStable();
    expect(hasMyPublicCommunityEvents).not.toHaveBeenCalled();
    expect(text()).not.toContain("community events");
  });

  it("explains a hold Apple or Google placed and how it ends", async () => {
    await create({
      held: { hold: { kind: "platform", store: "apple" }, deletionDueMs: Date.UTC(2027, 0, 10) },
    });
    expect(fixture.componentInstance.step()).toBe("platform_under_13");
    expect(text()).toContain("Apple reports that this account belongs to someone under 13");
    expect(text()).toContain("2027");
    expect(text()).toContain("as soon as Apple reports a different age");
  });

  it("shows a declared hold as the under-13 notice", async () => {
    await create({ held: { hold: { kind: "declared" }, deletionDueMs: Date.UTC(2027, 0, 10) } });
    expect(fixture.componentInstance.step()).toBe("under_13");
    expect(text()).toContain("2027");
  });

  it("shows when a higher range can be chosen again", async () => {
    await create({ current: "16_to_17" });
    declare.mockResolvedValue({ ok: false, reason: "cooldown", retry_at_ms: Date.UTC(2026, 10, 30) });
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(fixture.componentInstance.step()).toBe("cooldown");
    expect(text()).toContain("2026");
    expect(close).not.toHaveBeenCalled();
  });

  it("reads the store age again when a checked age allows the higher range", async () => {
    checkedBand.set("18_plus");
    await create({ current: "16_to_17" }, undefined, "ios");
    declare
      .mockResolvedValueOnce({ ok: false, reason: "cooldown", retry_at_ms: Date.UTC(2026, 10, 30) })
      .mockResolvedValueOnce({ ok: true, change: "up" });
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(declare).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.step()).not.toBe("cooldown");
  });

  it("keeps the wait when the checked age is lower than the chosen range, or on the web", async () => {
    const wait = { ok: false, reason: "cooldown", retry_at_ms: Date.UTC(2026, 10, 30) };
    checkedBand.set("16_to_17");
    await create({ current: "13_to_15" }, undefined, "ios");
    declare.mockResolvedValue(wait);
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    expect(recheck).not.toHaveBeenCalled();
    expect(fixture.componentInstance.step()).toBe("cooldown");

    TestBed.resetTestingModule();
    checkedBand.set("18_plus");
    await create({ current: "16_to_17" }, undefined, "web");
    declare.mockResolvedValue(wait);
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    expect(recheck).not.toHaveBeenCalled();
    expect(declare).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.step()).toBe("cooldown");
  });

  it("warns before under 13 and then shows the deletion date", async () => {
    await create({ current: "18_plus" });
    declare.mockResolvedValue({
      ok: true,
      change: "down",
      deletion_due_raw_ms: Date.UTC(2026, 11, 24),
    });
    fixture.componentInstance.choice.set("under_13");
    await fixture.componentInstance.continue();
    await fixture.whenStable();
    expect(text()).toContain("deleted after 30 days");

    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(declare).toHaveBeenCalledWith("under_13");
    expect(text()).toContain("will be deleted on");
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('a[href="/contact"]'),
    ).not.toBeNull();
  });

  it("explains that an under-13 range cannot be changed by choosing", async () => {
    await create({ current: "under_13" });
    declare.mockResolvedValue({ ok: false, reason: "locked" });
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(fixture.componentInstance.step()).toBe("locked");
    expect(text()).toContain("can't be changed");
    expect(text()).toContain("support@pkspot.app");
  });

  it("shows the hold notice instead when a held range is changed", async () => {
    await create({ current: "under_13" });
    deletionDueMs.set(Date.UTC(2027, 0, 10));
    declare.mockResolvedValue({ ok: false, reason: "locked" });
    fixture.componentInstance.choice.set("18_plus");
    await fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(fixture.componentInstance.step()).toBe("under_13");
    expect(text()).toContain("2027");
  });

  describe("undoing a declared under 13", () => {
    const held = { held: { hold: { kind: "declared" as const }, deletionDueMs: Date.UTC(2027, 0, 10) } };
    const confirmButton = () =>
      [...(fixture.nativeElement as HTMLElement).querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Confirm with"));

    it("asks the store again, then the server, and reports the restored range", async () => {
      await create(held, undefined, "ios");
      expect(text()).toContain("you can confirm your age with Apple");
      expect(text()).toContain("A parent or guardian can contact us at support@pkspot.app");
      confirmButton()!.click();
      await fixture.whenStable();
      expect(recheck).toHaveBeenCalled();
      expect(confirmAgeAfterHold).toHaveBeenCalled();
      expect(recheck.mock.invocationCallOrder[0]).toBeLessThan(
        confirmAgeAfterHold.mock.invocationCallOrder[0],
      );
      expect(fixture.componentInstance.step()).toBe("corrected");
      expect(text()).toContain("Apple confirmed your age range: 16 or 17");
    });

    it("keeps the hold and says so when the store does not confirm", async () => {
      await create(held, undefined, "android");
      confirmAgeAfterHold.mockResolvedValue({ ok: false, reason: "not_confirmed" });
      confirmButton()!.click();
      await fixture.whenStable();
      expect(fixture.componentInstance.step()).toBe("under_13");
      expect(text()).toContain("Google Play did not confirm an age of 13 or older");
    });

    it("points to the app on the web, without a button", async () => {
      await create(held);
      expect(confirmButton()).toBeUndefined();
      expect(text()).toContain("in the PK Spot app");
    });
  });

  it("offers a platform range and saves it with one confirmation", async () => {
    await create({ suggested: "16_to_17" });
    expect(text()).toContain("Is this your age range?");
    expect(text()).toContain("16 or 17");
    await fixture.componentInstance.acceptSuggestion();
    await fixture.whenStable();
    expect(declare).toHaveBeenCalledWith("16_to_17");
  });

  describe("follows, which are for 16 and over", () => {
    const followsWarning = "Following is for people aged 16 and over";

    it("says that follows end before saving 13 to 15, only when there are some", async () => {
      await create({ current: "16_to_17" });
      hasFollows.set(true);
      fixture.componentInstance.choice.set("13_to_15");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(text()).toContain(followsWarning);
      expect(text()).toContain("your followers and follow requests are removed");

      TestBed.resetTestingModule();
      await create({ current: "16_to_17" });
      fixture.componentInstance.choice.set("13_to_15");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(text()).not.toContain(followsWarning);
    });

    it("says nothing for 16 or older", async () => {
      await create({ current: "18_plus" });
      hasFollows.set(true);
      fixture.componentInstance.choice.set("16_to_17");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(text()).not.toContain(followsWarning);
    });

    it("does not save a suggested 13 to 15 without that warning", async () => {
      await create({ suggested: "13_to_15" });
      hasFollows.set(true);
      await fixture.componentInstance.acceptSuggestion();
      await fixture.whenStable();
      expect(declare).not.toHaveBeenCalled();
      expect(fixture.componentInstance.step()).toBe("confirm");
      expect(text()).toContain(followsWarning);
    });
  });

  describe("a minimum account age where the person lives", () => {
    it("warns before saving a range below it, then shows the suspension", async () => {
      await create({}, undefined, "web", australia);
      declare.mockResolvedValue({
        ok: true,
        change: "initial",
        deletion_due_raw_ms: Date.UTC(2027, 0, 10),
        hold_reason: "regional_minimum_age",
      });
      fixture.componentInstance.choice.set("13_to_15");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(text()).toContain(
        "Where you live (Australia), PK Spot accounts are for people aged 16 and over",
      );
      expect(text()).toContain("deleted after 30 days");
      expect(text()).not.toContain("A higher range can be chosen");

      await fixture.componentInstance.confirm();
      await fixture.whenStable();
      expect(fixture.componentInstance.step()).toBe("regional_minimum");
      expect(text()).toContain("2027");
      expect(text()).toContain("welcome back once you are 16");
    });

    it("says nothing extra for a range that is old enough, or where there is no minimum", async () => {
      await create({}, undefined, "web", australia);
      fixture.componentInstance.choice.set("16_to_17");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(text()).not.toContain("Where you live");

      TestBed.resetTestingModule();
      await create({});
      fixture.componentInstance.choice.set("13_to_15");
      await fixture.componentInstance.continue();
      await fixture.whenStable();
      expect(minimumAccountAgeHere).toHaveBeenCalledTimes(1);
      expect(text()).not.toContain("Where you live");
    });

    it("does not save a suggested range below it without the warning", async () => {
      await create({ suggested: "13_to_15" }, undefined, "web", australia);
      await fixture.componentInstance.acceptSuggestion();
      await fixture.whenStable();
      expect(declare).not.toHaveBeenCalled();
      expect(fixture.componentInstance.step()).toBe("confirm");
      expect(text()).toContain("aged 16 and over");
    });

    it("explains the suspension, with the store check on a phone", async () => {
      await create(
        {
          held: {
            hold: { kind: "regional", region: "AU", minimumAge: 16 },
            deletionDueMs: Date.UTC(2027, 0, 10),
          },
        },
        undefined,
        "android",
      );
      expect(fixture.componentInstance.step()).toBe("regional_minimum");
      expect(text()).toContain("Where you live (Australia)");
      expect(text()).toContain("If you are 16 or older, you can confirm your age with Google Play");
      confirmAgeAfterHold.mockResolvedValue({ ok: false, reason: "not_confirmed" });
      const button = [...(fixture.nativeElement as HTMLElement).querySelectorAll("button")]
        .find((candidate) => candidate.textContent?.includes("Confirm with"));
      button!.click();
      await fixture.whenStable();
      expect(text()).toContain("Google Play did not confirm an age of 16 or older");
    });
  });

  it("explains before asking Apple, then offers Apple's range", async () => {
    await create({ askApple: true });
    expect(fixture.componentInstance.step()).toBe("apple");
    expect(recheck).not.toHaveBeenCalled();

    await fixture.componentInstance.askApple();
    await fixture.whenStable();
    expect(recheck).toHaveBeenCalled();
    expect(fixture.componentInstance.step()).toBe("suggest");
    expect(text()).toContain("16 or 17");
  });

  it("signed out, asks Apple for this device only and saves nothing", async () => {
    await create({ askApple: true, signedOut: true });
    expect(text()).toContain("stays on this device");
    expect(text()).toContain("Not now");

    await fixture.componentInstance.askApple();
    expect(deviceRequest).toHaveBeenCalled();
    expect(recheck).not.toHaveBeenCalled();
    expect(declare).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(undefined);
  });

  it("closes without saving when the same range is chosen", async () => {
    await create({ current: "16_to_17" });
    fixture.componentInstance.choice.set("16_to_17");
    await fixture.componentInstance.continue();
    expect(close).toHaveBeenCalledWith(undefined);
    expect(declare).not.toHaveBeenCalled();
  });
});
