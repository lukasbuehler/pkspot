import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { MAT_DIALOG_DATA, MatDialogRef } from "@angular/material/dialog";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalyticsService } from "../../services/analytics.service";
import { ConsentService } from "../../services/consent.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { PlatformService } from "../../services/platform.service";
import { WHATS_NEW_RELEASE, WHATS_NEW_STORAGE_KEY } from "../../services/whats-new";
import { RELEASE_NAMES } from "../../releases/release-highlights";
import { WhatsNewDialogComponent } from "./whats-new-dialog.component";

function render(
  consentVersion: string | null,
  platform: "ios" | "android" | "web",
  uid: string | null = "user-1",
) {
  const close = vi.fn();
  const grantConsent = vi.fn();
  const logUserOut = vi.fn(async () => undefined);
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: MAT_DIALOG_DATA, useValue: { consentVersion } },
      { provide: MatDialogRef, useValue: { close } },
      { provide: ConsentService, useValue: { grantConsent } },
      { provide: AnalyticsService, useValue: { trackEvent: vi.fn() } },
      { provide: PlatformService, useValue: { getPlatform: () => platform } },
      { provide: AuthenticationService, useValue: { user: { uid }, logUserOut } },
    ],
  });
  const fixture = TestBed.createComponent(WhatsNewDialogComponent);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, close, grantConsent, logUserOut };
}

describe("WhatsNewDialogComponent", () => {
  afterEach(() => localStorage.clear());

  it("asks returning users to agree to the updated terms and records the release", () => {
    const { element, close, grantConsent, fixture } = render("7", "web");
    // The update's name, not its number, is the headline.
    expect(element.textContent).toContain(`Welcome back! The ${RELEASE_NAMES[WHATS_NEW_RELEASE]} is here`);
    expect(element.textContent).toContain("Add Spots step by step");
    expect(element.textContent).toContain("We updated our Terms of Service and Privacy Policy");
    // No store review on the web.
    expect(element.querySelector(".whats-new__review")).toBeNull();

    fixture.componentInstance.continue();
    expect(localStorage.getItem("acceptedVersion")).toBe("7");
    expect(localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe(WHATS_NEW_RELEASE);
    expect(grantConsent).toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(true);
  });

  it("invites a review in the matching store and never treats feedback as agreeing", () => {
    const { element, fixture, grantConsent, close } = render("7", "android");
    expect(element.querySelector<HTMLAnchorElement>(".whats-new__review a")?.href).toContain("play.google.com");
    fixture.componentInstance.sendFeedback();
    expect(grantConsent).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(localStorage.getItem("acceptedVersion")).toBeNull();
  });

  it("links to the release notes without agreeing to pending terms", () => {
    const { element, fixture, close, grantConsent } = render("7", "web");
    expect(element.querySelector(".whats-new__all")?.getAttribute("href")).toBe(`/releases/${WHATS_NEW_RELEASE}`);
    expect(element.querySelector("app-release-hero")).not.toBeNull();
    fixture.componentInstance.openReleaseNotes();
    expect(grantConsent).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("finishes the screen when opening the release notes on current terms", () => {
    const { fixture, close } = render(null, "web");
    fixture.componentInstance.openReleaseNotes();
    expect(close).toHaveBeenCalledWith(true);
    expect(localStorage.getItem(WHATS_NEW_STORAGE_KEY)).toBe(WHATS_NEW_RELEASE);
  });

  it("shows only the highlights when the terms are current", () => {
    const { element } = render(null, "ios");
    expect(element.textContent).not.toContain("We updated our Terms of Service and Privacy Policy");
    expect(element.textContent).toContain("Let's go");
    expect(element.querySelector<HTMLAnchorElement>(".whats-new__review a")?.href).toContain("apps.apple.com");
  });

  it("asks to read on until the terms note has been on screen", async () => {
    let seen: IntersectionObserverCallback | undefined;
    let watched: Element | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          seen = callback;
        }
        observe(end: Element): void { watched = end; }
        disconnect(): void {}
      },
    );
    try {
      const { element, fixture } = render("7", "web");
      await fixture.whenStable();
      const button = () =>
        element.querySelector("mat-dialog-actions button:last-child")?.textContent?.trim();
      expect(button()).toContain("Read on");

      // "I don't agree" and "Back" render the note again.
      const first = watched;
      fixture.componentInstance.disagreeing.set(true);
      await fixture.whenStable();
      fixture.componentInstance.disagreeing.set(false);
      await fixture.whenStable();
      expect(watched).not.toBe(first);
      expect(watched?.isConnected).toBe(true);
      expect(button()).toContain("Read on");

      seen?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      fixture.detectChanges();
      expect(button()).toContain("Agree and continue");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  describe("I don't agree", () => {
    const disagree = (element: HTMLElement) =>
      [...element.querySelectorAll<HTMLButtonElement>("mat-dialog-actions button")]
        .find((button) => button.textContent?.includes("I don't agree"));
    const links = (element: HTMLElement) =>
      [...element.querySelectorAll<HTMLAnchorElement>("mat-dialog-content a")].map((a) => a.getAttribute("href"));

    it("explains the options without agreeing or closing", () => {
      const { element, fixture, close, grantConsent } = render("7", "web");
      disagree(element)!.click();
      fixture.detectChanges();

      expect(element.textContent).toContain("If you don't agree");
      expect(links(element)).toEqual([
        "/terms-of-service",
        "/contact",
        "/settings/account",
        "/settings/account?delete=1",
      ]);
      expect(element.textContent).toContain("Sign out");
      expect(close).not.toHaveBeenCalled();
      expect(grantConsent).not.toHaveBeenCalled();
      expect(localStorage.getItem("acceptedVersion")).toBeNull();

      [...element.querySelectorAll<HTMLButtonElement>("mat-dialog-actions button")]
        .find((button) => button.textContent?.includes("Back"))!.click();
      fixture.detectChanges();
      expect(element.textContent).toContain("We updated our Terms of Service and Privacy Policy");
    });

    it("signs out and keeps asking, with only the terms and contact left", async () => {
      const { element, fixture, close, logUserOut } = render("7", "web");
      disagree(element)!.click();
      fixture.detectChanges();
      await fixture.componentInstance.signOut();
      fixture.detectChanges();

      expect(logUserOut).toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
      expect(links(element)).toEqual(["/terms-of-service", "/contact"]);
      expect(element.textContent).not.toContain("Sign out");
    });

    it("offers only the terms and contact to signed-out visitors", () => {
      const { element, fixture } = render("7", "web", null);
      disagree(element)!.click();
      fixture.detectChanges();
      expect(links(element)).toEqual(["/terms-of-service", "/contact"]);
    });

    it("is not offered when nothing needs agreeing", () => {
      const { element } = render(null, "web");
      expect(disagree(element)).toBeUndefined();
    });
  });
});
