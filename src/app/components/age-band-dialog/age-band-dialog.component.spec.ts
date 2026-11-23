import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { provideRouter } from "@angular/router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import {
  AgeBandDialogComponent,
  AgeBandDialogData,
} from "./age-band-dialog.component";

describe("AgeBandDialogComponent", () => {
  let fixture: ComponentFixture<AgeBandDialogComponent>;
  let declare: ReturnType<typeof vi.fn>;
  let close: ReturnType<typeof vi.fn>;

  const create = async (data: AgeBandDialogData) => {
    declare = vi.fn(async () => ({ ok: true, change: "down" }));
    close = vi.fn();
    await TestBed.configureTestingModule({
      imports: [AgeBandDialogComponent],
      providers: [
        provideRouter([]),
        { provide: AgeEligibilityService, useValue: { declare } },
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

  it("stores under 13 as 13 to 15 and offers account deletion", async () => {
    await create({ current: "18_plus" });
    fixture.componentInstance.choice.set("under_13");
    fixture.componentInstance.continue();
    await fixture.componentInstance.confirm();
    await fixture.whenStable();
    expect(declare).toHaveBeenCalledWith("13_to_15");
    expect(text()).toContain("PK Spot is for people aged 13 and over");
    expect(
      (fixture.nativeElement as HTMLElement).querySelector('a[href="/settings/account"]'),
    ).not.toBeNull();
  });

  it("closes without saving when the same range is chosen", async () => {
    await create({ current: "16_to_17" });
    fixture.componentInstance.choice.set("16_to_17");
    fixture.componentInstance.continue();
    expect(close).toHaveBeenCalledWith(undefined);
    expect(declare).not.toHaveBeenCalled();
  });
});
