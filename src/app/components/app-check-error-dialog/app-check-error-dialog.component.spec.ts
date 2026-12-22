import { TestBed } from "@angular/core/testing";
import { MAT_DIALOG_DATA } from "@angular/material/dialog";
import { FirebaseAppCheckStatus } from "../../services/firebase/app-check.service";
import { AppCheckErrorDialogComponent } from "./app-check-error-dialog.component";

const render = (platform: FirebaseAppCheckStatus["platform"]) => {
  TestBed.configureTestingModule({
    providers: [
      { provide: MAT_DIALOG_DATA, useValue: { state: "failed", platform } },
    ],
  });
  const fixture = TestBed.createComponent(AppCheckErrorDialogComponent);
  fixture.detectChanges();
  return fixture.nativeElement.textContent as string;
};

describe("AppCheckErrorDialogComponent", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("speaks of the browser, not an app installation, on the web", () => {
    const text = render("web");
    expect(text).toContain("Browser verification failed");
    expect(text).toContain("could not verify your browser");
    expect(text).not.toMatch(/app installation|official app|app verification/iu);
  });

  it.each(["ios", "android"])("keeps the app wording on %s", (platform) => {
    const text = render(platform);
    expect(text).toContain("App verification failed");
    expect(text).toContain("this app installation");
    expect(text).not.toMatch(/your browser\. Some|Browser verification/u);
  });
});
