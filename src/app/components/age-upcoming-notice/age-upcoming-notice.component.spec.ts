import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { describe, expect, it } from "vitest";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { AgeUpcomingNoticeComponent } from "./age-upcoming-notice.component";

describe("AgeUpcomingNoticeComponent", () => {
  const setup = (fromMs: number | undefined, showVerifyLink = true) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: AgeEligibilityService,
          useValue: { upcomingVerificationMs: signal(fromMs) },
        },
      ],
    });
    const fixture = TestBed.createComponent(AgeUpcomingNoticeComponent);
    fixture.componentRef.setInput("showVerifyLink", showVerifyLink);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  it("renders nothing without an upcoming date", () => {
    expect(setup(undefined).textContent?.trim()).toBe("");
  });

  it("names the date and links to verification", () => {
    const element = setup(Date.UTC(2027, 0, 1, 12));
    expect(element.textContent).toContain("January 1, 2027");
    expect(element.textContent).toContain("need a verified age");
    expect(element.querySelector("a")?.getAttribute("href")).toBe(
      "/settings/account",
    );
  });

  it("can leave the verify link to the surrounding card", () => {
    expect(setup(Date.UTC(2027, 0, 1, 12), false).querySelector("a")).toBeNull();
  });
});
