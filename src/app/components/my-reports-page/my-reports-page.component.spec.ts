import {ComponentFixture, TestBed} from "@angular/core/testing";
import {provideRouter} from "@angular/router";
import type {OwnReportSummary} from "../../../db/schemas/ReportLifecycleSchema";
import {AuthenticationService} from "../../services/firebase/authentication.service";
import {ReporterReportsService} from "../../services/firebase/firestore/reporter-reports.service";
import {MyReportsPageComponent} from "./my-reports-page.component";
import {BehaviorSubject} from "rxjs";

describe("MyReportsPageComponent", () => {
  let fixture: ComponentFixture<MyReportsPageComponent>;
  let authState$: BehaviorSubject<{uid: string} | null>;
  let auth: {user: {uid?: string}; authState$: BehaviorSubject<{uid: string} | null>};
  const reports: OwnReportSummary[] = [
    {
      id: "open-spot-report",
      kind: "spot",
      status: "open",
      reasons: ["private", "other"],
      comment: "The gate is closed.",
      spot: {id: "spot-1", name: "Central Station"},
    },
    {
      id: "withdrawn-media-report",
      kind: "media",
      status: "withdrawn",
      reasons: ["bad quality"],
      comment: "",
      media: {type: "image", src: "https://example.test/report.jpg"},
    },
  ];
  const reporterReports = {listMine: vi.fn()};

  beforeEach(async () => {
    vi.clearAllMocks();
    authState$ = new BehaviorSubject<{uid: string} | null>({uid: "reporter"});
    auth = {user: {uid: "reporter"}, authState$};
    reporterReports.listMine.mockResolvedValue(reports);
    await TestBed.configureTestingModule({
      imports: [MyReportsPageComponent],
      providers: [
        provideRouter([]),
        {provide: AuthenticationService, useValue: auth},
        {provide: ReporterReportsService, useValue: reporterReports},
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(MyReportsPageComponent);
    await fixture.whenStable();
  });

  it("separates the caller's open reports from terminal history", () => {
    const component = fixture.componentInstance;

    expect(reporterReports.listMine).toHaveBeenCalledOnce();
    expect(component.openReports()).toEqual([expect.objectContaining({ ...reports[0], reasonLabel: "Private Spot, Other", statusLabel: "Open" })]);
    expect(component.historyReports()).toEqual([expect.objectContaining(reports[1])]);
  });

  it("ignores a late result for the account that signed out", async () => {
    let finishFirst: (value: OwnReportSummary[]) => void = () => undefined;
    reporterReports.listMine
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce([]);
    authState$.next({uid: "first"});
    authState$.next({uid: "second"});
    await fixture.whenStable();
    finishFirst(reports);
    await fixture.whenStable();

    expect(fixture.componentInstance.reports()).toEqual([]);
    expect(fixture.componentInstance.loading()).toBe(false);
  });

  it("loads once the session is restored after a reload", async () => {
    TestBed.resetTestingModule();
    vi.clearAllMocks();
    const restoring = new BehaviorSubject<{uid: string} | null>(null);
    await TestBed.configureTestingModule({
      imports: [MyReportsPageComponent],
      providers: [
        provideRouter([]),
        {provide: AuthenticationService, useValue: {user: {}, authState$: restoring}},
        {provide: ReporterReportsService, useValue: reporterReports},
      ],
    }).compileComponents();
    const restored = TestBed.createComponent(MyReportsPageComponent);
    await restored.whenStable();
    expect(reporterReports.listMine).not.toHaveBeenCalled();
    expect(restored.nativeElement.textContent).toContain("Sign in to see your reports");

    restoring.next({uid: "reporter"});
    await vi.waitFor(() => expect(restored.componentInstance.loading()).toBe(false));
    await restored.whenStable();

    expect(reporterReports.listMine).toHaveBeenCalledOnce();
    expect(restored.nativeElement.textContent).not.toContain("Sign in to see your reports");
  });
});
