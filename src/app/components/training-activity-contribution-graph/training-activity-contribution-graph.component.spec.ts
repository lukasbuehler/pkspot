import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dateKey } from "../../features/training-log-activity";
import { TrainingActivityContributionGraphComponent } from "./training-activity-contribution-graph.component";

describe("TrainingActivityContributionGraphComponent", () => {
  function render(inputs: Record<string, unknown>): HTMLElement {
    TestBed.configureTestingModule({ providers: [{ provide: LOCALE_ID, useValue: "de" }] });
    const fixture = TestBed.createComponent(TrainingActivityContributionGraphComponent);
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it("renders a single week as one row of seven days including today", () => {
    const today = dateKey(Date.now());
    const element = render({
      days: [{ key: today, entryIds: [], sessionCount: 1, durationMinutes: 0, spotCount: 1 }],
      weeks: 1,
      showHeader: false,
    });

    expect(element.querySelectorAll(".week-strip__day")).toHaveLength(7);
    expect(element.querySelectorAll(".week")).toHaveLength(0);
    expect(element.querySelector("header")).toBeNull();
    const todayCell = element.querySelector(".week-strip .cell.is-today");
    expect(todayCell?.classList).toContain("day-active");
  });

  it("keeps the full scrollable history by default", () => {
    const element = render({ days: [] });

    expect(element.querySelector(".week-strip")).toBeNull();
    expect(element.querySelectorAll(".week").length).toBeGreaterThanOrEqual(27);
    expect(element.querySelector("header")).not.toBeNull();
  });

  it("names each week with its training days for screen readers", () => {
    const today = dateKey(Date.now());
    const element = render({
      days: [{ key: today, entryIds: [], sessionCount: 2, durationMinutes: 0, spotCount: 1 }],
      interactive: false,
    });

    const weeks = Array.from(element.querySelectorAll(".weeks > .week"));
    const lastWeek = weeks.at(-1);
    expect(lastWeek?.getAttribute("aria-label")).toMatch(/1 training day$/);
    expect(weeks[0]?.getAttribute("aria-label")).toMatch(/0 training days$/);
  });

  describe("fitting its width", () => {
    let resize: (() => void) | undefined;

    async function renderWide(width: number, inputs: Record<string, unknown>) {
      vi.stubGlobal("ResizeObserver", class {
        constructor(callback: () => void) { resize = callback; }
        observe(): void {}
        disconnect(): void {}
      });
      const clientWidth = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
      TestBed.configureTestingModule({ providers: [{ provide: LOCALE_ID, useValue: "de" }] });
      const fixture = TestBed.createComponent(TrainingActivityContributionGraphComponent);
      for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
      await fixture.whenStable();
      const weeks = () => (fixture.nativeElement as HTMLElement).querySelectorAll(".weeks > .week").length;
      return { fixture, clientWidth, weeks };
    }

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("shows as many recent weeks as fit, and follows a new width", async () => {
      // 41 weeks of 16 px with 3 px between them need 776 px.
      const { fixture, clientWidth, weeks } = await renderWide(785, { weeks: "fit", interactive: false });
      expect(weeks()).toBe(41);

      clientWidth.mockReturnValue(303);
      resize?.();
      await fixture.whenStable();
      expect(weeks()).toBe(16);

      // A closed panel reports no width.
      clientWidth.mockReturnValue(0);
      resize?.();
      await fixture.whenStable();
      expect(weeks()).toBe(16);
    });

    it("fills a wide graph even with a short history, and keeps a long one scrollable", async () => {
      const wide = await renderWide(785, {});
      expect(wide.weeks()).toBe(41);

      wide.clientWidth.mockReturnValue(303);
      resize?.();
      await wide.fixture.whenStable();
      expect(wide.weeks()).toBe(27);
    });
  });
});
