import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MatDialog } from "@angular/material/dialog";
import { describe, expect, it, vi } from "vitest";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { AgeBandDialogComponent } from "../age-band-dialog/age-band-dialog.component";
import { AgeBandSettingsComponent } from "./age-band-settings.component";

function render(
  hold: { kind: "declared" } | { kind: "platform"; store: "apple" } | undefined,
  followsOff?: "declared" | "store",
  store?: {
    band: "16_to_17";
    source: "apple" | "google";
    waitsForParent: boolean;
    parentWithdrew?: "apple" | "google";
    leftLegend?: boolean;
  },
) {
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
          followsOff: signal(followsOff),
          storeBand: signal(store?.band),
          effectiveBand: signal(store?.band ?? (hold ? "under_13" : "18_plus")),
          waitsForParent: signal(store?.waitsForParent ?? false),
          storeSource: signal(store?.source),
          parentWithdrew: signal(store?.parentWithdrew),
          parentWithdrewLocalLegend: signal(store?.leftLegend ?? false),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(AgeBandSettingsComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, open };
}

describe("AgeBandSettingsComponent", () => {
  it("shows the lower store range and that a parent has to approve", () => {
    const { element } = render(undefined, undefined, { band: "16_to_17", source: "apple", waitsForParent: true });
    const text = element.textContent!.replace(/\s+/g, " ");
    expect(text).toMatch(/Age range: ?16 or 17/);
    expect(text).toContain("Apple reports this age range for your account.");
    expect(text).toContain("the one you chose (18 or older)");
    expect(text).toContain("Apple reports that a parent has not approved this PK Spot update yet.");
  });

  it("says that the store reported a withdrawn approval, not a waiting update", () => {
    for (const [source, name] of [["apple", "Apple"], ["google", "Google Play"]] as const) {
      TestBed.resetTestingModule();
      const { element } = render(undefined, undefined, {
        band: "16_to_17",
        source,
        waitsForParent: true,
        parentWithdrew: source,
      });
      const text = element.textContent!.replace(/\s+/g, " ");
      expect(text).toContain("Public features are paused for this account.");
      expect(text).toContain(`${name} told us that a parent or guardian withdrew their approval for PK Spot.`);
      expect(text).toContain(`They return when ${name} confirms your age range again in the app.`);
      expect(text).not.toContain("has not approved this PK Spot update yet");
      expect(element.querySelector('a[href="mailto:support@pkspot.app"]')).not.toBeNull();
      expect(text).not.toContain("Local Legend");
    }
  });

  it("says so when the withdrawn approval ended Local Legend", () => {
    const { element } = render(undefined, undefined, {
      band: "16_to_17",
      source: "apple",
      waitsForParent: true,
      parentWithdrew: "apple",
      leftLegend: true,
    });
    expect(element.textContent).toContain("You were taken out of Local Legend.");
  });

  it("names Google Play when the range came from Google", () => {
    const { element } = render(undefined, undefined, { band: "16_to_17", source: "google", waitsForParent: false });
    const text = element.textContent!.replace(/\s+/g, " ");
    expect(text).toContain("Google Play reports this age range for your account.");
    expect(text).not.toContain("has not approved");
  });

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

  it("says why following is off for a known age under 16", () => {
    expect(render(undefined).element.textContent).not.toContain("Following is for people");
    TestBed.resetTestingModule();
    expect(render(undefined, "declared").element.textContent).toContain(
      "cannot follow anyone or be followed",
    );
    TestBed.resetTestingModule();
    const store = render(undefined, "store").element.textContent;
    expect(store).toContain("Your app store reports an age range under 16");
    expect(store).toContain("were removed");
  });

  it("offers no hold notice when the account is not held", () => {
    const { element } = render(undefined);
    expect([...element.querySelectorAll("button")].some((b) => b.textContent?.includes("Details"))).toBe(false);
  });
});
