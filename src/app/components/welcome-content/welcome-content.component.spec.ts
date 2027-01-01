import { TestBed } from "@angular/core/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WelcomeChoice, WelcomeEvent } from "../../startup/welcome-events";
import { ANALYTICS_OFF_STORAGE_KEY } from "../../startup/analytics-choice";
import { WelcomeContentComponent } from "./welcome-content.component";

describe("WelcomeContentComponent", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem(ANALYTICS_OFF_STORAGE_KEY);
  });

  /** jsdom has no layout: `cutOff` decides which element has hidden content. */
  async function render(cutOff: (element: Element) => boolean = () => false) {
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
      return cutOff(this) ? 300 : 100;
    });
    let seen: IntersectionObserverCallback | undefined;
    vi.stubGlobal("IntersectionObserver", class {
      constructor(callback: IntersectionObserverCallback) { seen = callback; }
      observe(): void {}
      disconnect(): void {}
    });
    Element.prototype.scrollIntoView = vi.fn();
    const fixture = TestBed.createComponent(WelcomeContentComponent);
    const events: WelcomeEvent[] = [];
    fixture.componentInstance.tracked.subscribe((event) => events.push(event));
    const choices: WelcomeChoice[] = [];
    fixture.componentInstance.accepted.subscribe((choice) => choices.push(choice));
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    document.body.append(element);
    return {
      fixture, element, events, choices,
      buttons: () => [...element.querySelectorAll<HTMLButtonElement>("mat-dialog-actions button")],
      button: () => [...element.querySelectorAll<HTMLButtonElement>("mat-dialog-actions button")].at(-1)!,
      see: async () => {
        seen?.([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
        await fixture.whenStable();
      },
    };
  }

  const isBody = (element: Element) => element.classList.contains("welcome-dialog__body");
  const isPoints = (element: Element) => element.classList.contains("welcome-dialog__content");

  it("offers to agree at once while the terms note is on screen", async () => {
    const { button, events } = await render();
    expect(button().textContent).toContain("Agree with analytics");
    expect(events.map(({ name, properties }) => [name, properties.overflowed]))
      .toEqual([["welcome_dialog_shown", false]]);
  });

  it("does not ask to read on when only the points scroll", async () => {
    const { button, events } = await render(isPoints);
    expect(button().textContent).toContain("Agree with analytics");
    expect(events[0].properties.overflowed).toBe(true);
  });

  it("asks to read on while the terms note itself is cut off", async () => {
    const { button, events, see } = await render(isBody);
    expect(button().textContent).toContain("Read on");
    button().click();
    expect(document.activeElement?.classList.contains("welcome-dialog__legal")).toBe(true);
    expect(events.map((event) => event.name)).toEqual(["welcome_dialog_shown", "welcome_dialog_read_on"]);
    await see();
    expect(button().textContent).toContain("Agree with analytics");
  });

  it("counts which page was opened, without the address", async () => {
    const { element, events } = await render();
    for (const link of element.querySelectorAll("a")) {
      link.addEventListener("click", (event) => event.preventDefault());
      link.click();
    }
    expect(events.slice(1).map((event) => event.properties.link)).toEqual(["about", "terms", "privacy"]);
    expect(Object.keys(events[1].properties).sort())
      .toEqual(["dialog_version", "link", "overflowed", "size_class"]);
  });

  it("keeps a space before the About link", async () => {
    const { element } = await render();
    expect(element.querySelector("p")?.textContent).toContain("events. About us");
  });

  it("offers both ways to agree and reports the chosen one", async () => {
    const { element, buttons, choices } = await render();
    expect(buttons().map((button) => button.textContent?.trim()))
      .toEqual(["Agree without analytics", "Agree with analytics"]);
    expect(element.textContent).toContain("By choosing either button");
    buttons()[0].click();
    buttons()[1].click();
    expect(choices.map((choice) => choice.analytics)).toEqual([false, true]);
    expect(Object.keys(choices[0].properties).sort()).toEqual(["dialog_version", "size_class"]);
  });

  it.each([
    ["the browser sends Global Privacy Control", () => vi.stubGlobal("navigator", { globalPrivacyControl: true })],
    ["analytics are already off", () => localStorage.setItem(ANALYTICS_OFF_STORAGE_KEY, "off")],
  ])("offers one button when %s", async (_reason, prepare) => {
    prepare();
    const { element, buttons } = await render();
    expect(buttons().map((button) => button.textContent?.trim())).toEqual(["Agree and continue"]);
    expect(element.textContent).toContain('By choosing "Agree and continue"');
    expect(element.textContent).not.toContain("switch them off below");
  });
});
