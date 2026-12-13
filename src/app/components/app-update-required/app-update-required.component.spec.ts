import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppUpdateService } from "../../services/app-update.service";
import { NativeTabBarService } from "../../services/native-tab-bar.service";
import { AppUpdateRequiredComponent } from "./app-update-required.component";

describe("AppUpdateRequiredComponent", () => {
  const update = vi.fn().mockResolvedValue(undefined);
  const showTabBar = vi.fn();
  const requestHidden = vi.fn(() => showTabBar);

  const create = () => {
    TestBed.configureTestingModule({
      imports: [AppUpdateRequiredComponent],
      providers: [
        { provide: AppUpdateService, useValue: { update } },
        { provide: NativeTabBarService, useValue: { requestHidden } },
      ],
    });
    const fixture = TestBed.createComponent(AppUpdateRequiredComponent);
    fixture.detectChanges();
    return fixture;
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
  });

  it("offers only the update and runs it", async () => {
    const fixture = create();
    const element: HTMLElement = fixture.nativeElement;
    const buttons = element.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(element.getAttribute("role")).toBe("alertdialog");
    buttons[0].click();
    await fixture.whenStable();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("hides the native tab bar while it is shown", () => {
    const fixture = create();
    expect(requestHidden).toHaveBeenCalledTimes(1);
    expect(showTabBar).not.toHaveBeenCalled();
    fixture.destroy();
    expect(showTabBar).toHaveBeenCalledTimes(1);
  });
});
