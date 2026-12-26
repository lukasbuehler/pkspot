import { Component, signal, viewChild } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import {
  MatAutocompleteModule,
  MatAutocompleteTrigger,
} from "@angular/material/autocomplete";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyboardService } from "../services/keyboard.service";
import { AutocompleteOverlayRepositionDirective } from "./autocomplete-overlay-reposition.directive";

@Component({
  imports: [MatAutocompleteModule, AutocompleteOverlayRepositionDirective],
  template: `
    <input [matAutocomplete]="auto" appAutocompleteKeyboardPosition="preserve" />
    <mat-autocomplete #auto="matAutocomplete">
      <mat-option value="en">English</mat-option>
      <mat-option value="de">Deutsch</mat-option>
    </mat-autocomplete>
  `,
})
class HostComponent {
  readonly trigger = viewChild.required(MatAutocompleteTrigger);
}

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

describe("AutocompleteOverlayRepositionDirective", () => {
  const keyboardHeight = signal(0);

  beforeEach(() => {
    keyboardHeight.set(0);
    TestBed.configureTestingModule({
      providers: [{ provide: KeyboardService, useValue: { keyboardHeight } }],
    });
  });

  afterEach(() => {
    document.documentElement.style.removeProperty("--keyboard-offset");
    vi.restoreAllMocks();
  });

  async function openPanel() {
    const fixture = TestBed.createComponent(HostComponent);
    await fixture.whenStable();
    const trigger = fixture.componentInstance.trigger();
    fixture.nativeElement.querySelector("input").dispatchEvent(new Event("focus"));
    trigger.openPanel();
    await fixture.whenStable();
    await nextFrame();
    const panel = trigger.autocomplete.panel.nativeElement as HTMLElement;
    return { fixture, panel, update: vi.spyOn(trigger, "updatePosition") };
  }

  it("follows the field when the keyboard opens without a resize event", async () => {
    const { fixture, update } = await openPanel();

    keyboardHeight.set(300);
    await fixture.whenStable();
    await nextFrame();

    expect(update).toHaveBeenCalled();
  });

  it("ends the panel at the keyboard and frees it again afterwards", async () => {
    const { fixture, panel } = await openPanel();
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 200, 300, 256),
    );

    document.documentElement.style.setProperty("--keyboard-offset", "400px");
    keyboardHeight.set(400);
    await fixture.whenStable();
    await nextFrame();
    expect(panel.style.maxHeight).toBe(`${window.innerHeight - 400 - 8 - 200}px`);

    document.documentElement.style.setProperty("--keyboard-offset", "0px");
    keyboardHeight.set(0);
    await fixture.whenStable();
    await nextFrame();
    expect(panel.style.maxHeight).toBe("");
  });

  it("does not measure again while somebody scrolls the options", async () => {
    const { panel, update } = await openPanel();

    panel.dispatchEvent(new Event("scroll"));
    await nextFrame();

    expect(update).not.toHaveBeenCalled();
  });
});
