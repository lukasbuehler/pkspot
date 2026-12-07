import { PLATFORM_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VisitorInteractionService } from "./visitor-interaction.service";

describe("VisitorInteractionService", () => {
  /** The window listeners the service registered, by event name. */
  let listeners: Map<string, (event: Event) => void>;
  let stopSignal: AbortSignal | undefined;

  /** Delivers an event as the browser would; scripts cannot make trusted events. */
  function deliver(name: string, isTrusted = true): void {
    if (stopSignal?.aborted) return;
    listeners.get(name)?.({ type: name, isTrusted } as Event);
  }

  beforeEach(() => {
    listeners = new Map();
    stopSignal = undefined;
    vi.spyOn(window, "addEventListener").mockImplementation((name, listener, options) => {
      listeners.set(name, listener as (event: Event) => void);
      stopSignal = (options as AddEventListenerOptions).signal;
    });
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    vi.restoreAllMocks();
  });

  it("waits for a person to use the page", () => {
    const service = TestBed.inject(VisitorInteractionService);
    expect(service.hasInteracted()).toBe(false);
    deliver("touchstart");
    expect(service.hasInteracted()).toBe(true);
  });

  it("ignores events a script made up", () => {
    const service = TestBed.inject(VisitorInteractionService);
    deliver("pointerdown", false);
    expect(service.hasInteracted()).toBe(false);
  });

  it("does not listen for scrolling, which scripts cause too", () => {
    TestBed.inject(VisitorInteractionService);
    expect([...listeners.keys()].sort()).toEqual(
      ["click", "keydown", "pointerdown", "pointermove", "touchstart", "wheel"],
    );
  });

  it("counts a click that came without a pointer or key event, as from a screen reader", () => {
    const service = TestBed.inject(VisitorInteractionService);
    deliver("click");
    expect(service.hasInteracted()).toBe(true);
  });

  it("stops listening after the first interaction", () => {
    TestBed.inject(VisitorInteractionService);
    expect(stopSignal?.aborted).toBe(false);
    deliver("keydown");
    expect(stopSignal?.aborted).toBe(true);
  });

  it("never listens on the server", () => {
    TestBed.configureTestingModule({
      providers: [{ provide: PLATFORM_ID, useValue: "server" }],
    });
    const service = TestBed.inject(VisitorInteractionService);
    expect(listeners.size).toBe(0);
    expect(service.hasInteracted()).toBe(false);
  });
});
