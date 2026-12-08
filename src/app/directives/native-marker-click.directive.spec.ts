import { EventEmitter } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { MapAdvancedMarker } from "@angular/google-maps";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isMarkerHitTargetEvent,
  NativeMarkerClickDirective,
} from "./native-marker-click.directive";

type FakeMarker = HTMLElement & { gmpClickable: boolean; title: string };

function fakeMarker(gmpClickable: boolean): { marker: FakeMarker; hitTarget: HTMLElement } {
  const marker = document.createElement("div") as unknown as FakeMarker;
  marker.gmpClickable = gmpClickable;
  marker.title = "ETH Lee";
  const hitTarget = document.createElement("div");
  hitTarget.className = "map-marker-hit-target";
  const label = document.createElement("span");
  hitTarget.append(label);
  marker.append(hitTarget);
  document.body.append(marker);
  return { marker, hitTarget };
}

function createDirective(first: FakeMarker) {
  const markerInitialized = new EventEmitter<google.maps.marker.AdvancedMarkerElement>();
  TestBed.configureTestingModule({
    providers: [
      {
        provide: MapAdvancedMarker,
        useValue: { advancedMarker: first, markerInitialized },
      },
    ],
  });
  const directive = TestBed.runInInjectionContext(() => new NativeMarkerClickDirective());
  const listener = vi.fn();
  directive.appNativeMarkerClick.subscribe(listener);
  return { listener, markerInitialized };
}

describe("NativeMarkerClickDirective", () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    document.body.replaceChildren();
  });

  it("forwards Google's clicks and releases listeners on replacement and destruction", () => {
    const { marker: first } = fakeMarker(true);
    const { marker: second } = fakeMarker(true);
    const { listener, markerInitialized } = createDirective(first);

    first.dispatchEvent(new Event("gmp-click"));
    expect(listener).toHaveBeenCalledTimes(1);
    markerInitialized.emit(second as unknown as google.maps.marker.AdvancedMarkerElement);
    first.dispatchEvent(new Event("gmp-click"));
    second.dispatchEvent(new Event("gmp-click"));
    expect(listener).toHaveBeenCalledTimes(2);
    TestBed.resetTestingModule();
    second.dispatchEvent(new Event("gmp-click"));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("ignores the DOM click where Google handles clicks, so a click counts once", () => {
    const { marker, hitTarget } = fakeMarker(true);
    const { listener } = createDirective(marker);

    hitTarget.click();
    expect(listener).not.toHaveBeenCalled();
  });

  it("takes taps on the hit target itself where Google does not handle clicks", () => {
    const { marker, hitTarget } = fakeMarker(false);
    const { listener } = createDirective(marker);

    (hitTarget.firstElementChild as HTMLElement).click();
    expect(listener).toHaveBeenCalledTimes(1);
    // Outside the hit target, the marker takes no tap.
    marker.click();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("makes the hit target a labelled button that Enter and Space activate", () => {
    const { marker, hitTarget } = fakeMarker(false);
    const { listener } = createDirective(marker);

    expect(hitTarget.getAttribute("role")).toBe("button");
    expect(hitTarget.tabIndex).toBe(0);
    expect(hitTarget.getAttribute("aria-label")).toBe("ETH Lee");
    hitTarget.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    hitTarget.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    hitTarget.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe("isMarkerHitTargetEvent", () => {
  it("tells marker taps from map taps by the DOM target", () => {
    const hitTarget = document.createElement("div");
    hitTarget.className = "map-marker-hit-target";
    const inner = document.createElement("span");
    hitTarget.append(inner);
    const onTarget = new MouseEvent("click");
    Object.defineProperty(onTarget, "target", { value: inner });
    const onMap = new MouseEvent("click");
    Object.defineProperty(onMap, "target", { value: document.createElement("div") });

    expect(isMarkerHitTargetEvent({ domEvent: onTarget })).toBe(true);
    expect(isMarkerHitTargetEvent({ domEvent: onMap })).toBe(false);
    expect(isMarkerHitTargetEvent({})).toBe(false);
    expect(isMarkerHitTargetEvent(null)).toBe(false);
  });
});
