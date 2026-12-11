import { signal } from "@angular/core";
import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DeclaredAgeBand } from "../../../db/schemas/UserSchema";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { EventsService } from "../../services/firebase/firestore/events.service";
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

  const create = async (
    data: AgeBandDialogData,
    communityEvents: Promise<boolean> = Promise.resolve(false),
  ) => {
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
        { provide: AgeEligibilityService, useValue: { declare, suggestedBand } },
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

  beforeEach(() => TestBed.resetTestingModule());

  it("preselects nothing and needs a confirmation step before saving", async () => {
    await create({});
    const component = fixture.componentInstance;
    expect(component.choice()).toBeNull();

    component.choice.set("18_plus");
    component.continue();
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
    fixture.componentInstance.continue();
    await fixture.whenStable();
    expect(text()).toContain("Change from 18 or older to 16 or 17?");
    expect(text()).toContain("turn off right away");
  });

  const lowerFromAdult = async (communityEvents: Promise<boolean>) => {
    await create({ current: "18_plus" }, communityEvents);
    await communityEvents.catch(() => undefined);
    fixture.componentInstance.choice.set("16_to_17");
    fixture.componentInstance.continue();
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
    fixture.componentInstance.continue();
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
    fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(fixture.componentInstance.step()).toBe("cooldown");
    expect(text()).toContain("2026");
    expect(close).not.toHaveBeenCalled();
  });

  it("warns before under 13 and then shows the deletion date", async () => {
    await create({ current: "18_plus" });
    declare.mockResolvedValue({
      ok: true,
      change: "down",
      deletion_due_raw_ms: Date.UTC(2026, 11, 24),
    });
    fixture.componentInstance.choice.set("under_13");
    fixture.componentInstance.continue();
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

  it("explains that only support can change an under-13 range", async () => {
    await create({ current: "under_13" });
    declare.mockResolvedValue({ ok: false, reason: "locked" });
    fixture.componentInstance.choice.set("18_plus");
    fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(fixture.componentInstance.step()).toBe("locked");
  });

  it("offers a platform range and saves it with one confirmation", async () => {
    await create({ suggested: "16_to_17" });
    expect(text()).toContain("Is this your age range?");
    expect(text()).toContain("16 or 17");
    fixture.componentInstance.acceptSuggestion();
    await fixture.whenStable();
    expect(declare).toHaveBeenCalledWith("16_to_17");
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
    fixture.componentInstance.continue();
    expect(close).toHaveBeenCalledWith(undefined);
    expect(declare).not.toHaveBeenCalled();
  });
});
