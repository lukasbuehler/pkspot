import { ComponentFixture, TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA } from "@angular/material/dialog";

import { AgeAssuranceInfoDialogComponent } from "./age-assurance-info-dialog.component";

describe("AgeAssuranceInfoDialogComponent", () => {
  let component: AgeAssuranceInfoDialogComponent;
  let fixture: ComponentFixture<AgeAssuranceInfoDialogComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [AgeAssuranceInfoDialogComponent],
    })
      .compileComponents();

    fixture = TestBed.createComponent(AgeAssuranceInfoDialogComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it("explains the public-profile boundary without claiming exact age data", () => {
    expect(component).toBeTruthy();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? "";
    expect(text).toContain("Public identity needs a higher bar");
    expect(text).toContain("Core features remain available");
    expect(text).toContain("Sharing is separate from verification");
    expect(text).toContain("asks only for an age range");
    expect(text).toContain("does not ask Apple for your exact age or birthday");
    expect(text).toContain("Self-declared age alone");
  });
});

describe("AgeAssuranceInfoDialogComponent before Apple's sheet", () => {
  it("shows one short paragraph and two buttons, not the full explanation", async () => {
    await TestBed.configureTestingModule({
      imports: [AgeAssuranceInfoDialogComponent],
      providers: [{ provide: MAT_DIALOG_DATA, useValue: { confirmAgeRangeRequest: true } }],
    }).compileComponents();
    const fixture = TestBed.createComponent(AgeAssuranceInfoDialogComponent);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const text = element.textContent ?? "";
    expect(text).toContain("Check your age range");
    expect(text).toContain("PK Spot gets only the range, never your birthday.");
    expect(text).not.toContain("Public identity needs a higher bar");
    expect([...element.querySelectorAll("button")].map((b) => b.textContent?.trim())).toEqual(["Not now", "Continue"]);
  });
});
