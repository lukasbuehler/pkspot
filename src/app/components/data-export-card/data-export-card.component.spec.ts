import { TestBed } from "@angular/core/testing";
import { BehaviorSubject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import type { ExportMyUserDataResponse } from "../../../db/schemas/UserDataExportSchema";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { UserDataExportService } from "../../services/user-data-export.service";
import { DataExportCardComponent } from "./data-export-card.component";

const ready: ExportMyUserDataResponse & { status: "ready" } = {
  status: "ready",
  export_id: "2026-11-24-abc",
  download_url: "https://storage.example/export.zip?signature=1",
  url_expires_at: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
  created_at: "2026-11-24T10:00:00.000Z",
  next_export_available_at: "2026-11-25T10:00:00.000Z",
  size_bytes: 3.4 * 1024 * 1024,
  reused: false,
};

function render(requestExport: () => Promise<ExportMyUserDataResponse>) {
  const failure = vi.fn();
  const authState$ = new BehaviorSubject<{ uid?: string } | null>({ uid: "UID_A" });
  TestBed.configureTestingModule({
    providers: [
      { provide: AuthenticationService, useValue: { authState$ } },
      { provide: UserDataExportService, useValue: { requestExport: vi.fn(requestExport) } },
      { provide: FeatureTelemetryService, useValue: { failure } },
    ],
  });
  const fixture = TestBed.createComponent(DataExportCardComponent);
  fixture.detectChanges();
  const element = fixture.nativeElement as HTMLElement;
  const button = (label: string) =>
    Array.from(element.querySelectorAll("button")).find((item) => item.textContent?.includes(label));
  return { fixture, element, button, failure, authState$ };
}

describe("DataExportCardComponent", () => {
  it("prepares an export and offers the download link", async () => {
    const { fixture, element, button } = render(async () => ready);
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const link = element.querySelector<HTMLAnchorElement>("a[href]")!;
    expect(link.href).toBe(ready.download_url);
    expect(link.textContent).toContain("Download ZIP");
    expect(element.textContent).toContain("3.4 MB");
    expect(element.textContent).toContain("works for 1 hour");
    expect(button("Get a new link")).toBeDefined();
  });

  it("offers a new link instead of the download once the link expires", async () => {
    const { fixture, element, button } = render(async () => ({
      ...ready,
      url_expires_at: new Date(Date.now() + 50).toISOString(),
    }));
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("a[href]")).not.toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 100));
    fixture.detectChanges();
    expect(element.querySelector("a[href]")).toBeNull();
    expect(element.textContent).toContain("download link has expired");
    expect(button("Get a new link")).toBeDefined();
  });

  it("does not open an expired link after the device slept past the timer", async () => {
    const { fixture, element, button } = render(async () => ready);
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();

    const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(ready.url_expires_at) + 1_000);
    try {
      const click = new MouseEvent("click", { cancelable: true });
      element.querySelector<HTMLAnchorElement>("a[href]")!.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      fixture.detectChanges();
      expect(element.textContent).toContain("download link has expired");
    } finally {
      now.mockRestore();
    }
  });

  it("asks the person to check again while the export is being built", async () => {
    const { fixture, element, button } = render(async () => ({ status: "in_progress", retry_after_seconds: 60 }));
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.textContent).toContain("still being prepared");
    expect(button("Check again")).toBeDefined();
  });

  it("reports a failure and lets the person retry", async () => {
    const { fixture, element, button, failure } = render(async () => {
      throw new Error("exportMyUserData failed: INTERNAL");
    });
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("[role=alert]")?.textContent).toContain("couldn't prepare your export");
    expect(failure).toHaveBeenCalledWith("data-export-card", "requestExport", expect.any(Error));
    expect(button("Prepare export")?.disabled).toBe(false);
  });

  it("forgets the download link when another account signs in", async () => {
    const { fixture, element, button, authState$ } = render(async () => ready);
    button("Prepare export")!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("a[href]")).not.toBeNull();

    authState$.next({ uid: "UID_B" });
    fixture.detectChanges();
    expect(element.querySelector("a[href]")).toBeNull();
    expect(button("Prepare export")).toBeDefined();
  });

  it("drops a late answer that belongs to the previous account", async () => {
    let answer!: (value: ExportMyUserDataResponse) => void;
    const { fixture, element, button, authState$ } = render(
      () => new Promise<ExportMyUserDataResponse>((resolve) => (answer = resolve)),
    );
    button("Prepare export")!.click();
    fixture.detectChanges();
    authState$.next({ uid: "UID_B" });
    fixture.detectChanges();
    answer(ready);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(element.querySelector("a[href]")).toBeNull();
  });
});
