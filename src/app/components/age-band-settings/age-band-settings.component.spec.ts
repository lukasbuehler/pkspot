import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { describe, expect, it, vi } from "vitest";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { AgeBandDialogComponent } from "../age-band-dialog/age-band-dialog.component";
import { AgeBandSettingsComponent } from "./age-band-settings.component";

function render(hold: { kind: "declared" } | { kind: "platform"; store: "apple" } | undefined) {
  const open = vi.fn();
  TestBed.configureTestingModule({
    imports: [AgeBandSettingsComponent],
    providers: [
      { provide: MatDialog, useValue: { open } },
      {
        provide: AgeEligibilityService,
        useValue: {
          declaration: signal(hold ? { band: "under_13" } : { band: "18_plus" }),
          gate: signal({ kind: "allowed" }),
          hold: signal(hold),
          deletionDueMs: signal(hold ? Date.UTC(2027, 0, 10) : undefined),
          suggestedBand: signal(undefined),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(AgeBandSettingsComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, open };
}

describe("AgeBandSettingsComponent", () => {
  it("opens the hold notice again from the held account's settings", () => {
    const { element, open } = render({ kind: "declared" });
    expect(element.textContent).toContain("will be deleted on");
    expect(element.textContent).not.toContain("Change age range");
    [...element.querySelectorAll("button")].find((b) => b.textContent?.includes("Details"))!.click();
    expect(open).toHaveBeenCalledWith(
      AgeBandDialogComponent,
      expect.objectContaining({
        data: { held: { hold: { kind: "declared" }, deletionDueMs: Date.UTC(2027, 0, 10) } },
      }),
    );
  });

  it("offers no hold notice when the account is not held", () => {
    const { element } = render(undefined);
    expect([...element.querySelectorAll("button")].some((b) => b.textContent?.includes("Details"))).toBe(false);
  });
});
