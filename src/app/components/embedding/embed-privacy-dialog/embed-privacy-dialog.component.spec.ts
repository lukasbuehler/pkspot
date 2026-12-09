import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { ConsentService } from "../../../services/consent.service";
import {
  embeddingSiteOrigin,
  storeEmbedConsent,
} from "../../../shared/embed-consent";
import { EmbedPrivacyDialogComponent } from "./embed-privacy-dialog.component";

const render = () => {
  TestBed.configureTestingModule({
    providers: [
      {
        provide: ConsentService,
        useValue: {
          hasConsent: signal(true),
          termsAccepted: false,
          withdrawEmbedConsent: vi.fn(),
        },
      },
    ],
  });
  const fixture = TestBed.createComponent(EmbedPrivacyDialogComponent);
  fixture.detectChanges();
  return fixture.nativeElement.textContent as string;
};

describe("EmbedPrivacyDialogComponent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    TestBed.resetTestingModule();
  });

  it("says the choice is saved when it was stored for the site", () => {
    storeEmbedConsent(localStorage, embeddingSiteOrigin(window), Date.now());
    const text = render();
    expect(text).toContain("Your choice is saved in this browser");
    expect(text).not.toContain("this visit only");
  });

  it("does not claim a saved choice when storage is blocked", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const text = render();
    expect(text).toContain("This choice applies to this visit only.");
    expect(text).not.toContain("saved in this browser");
  });
});
