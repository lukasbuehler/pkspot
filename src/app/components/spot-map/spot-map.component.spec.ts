// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { signal } from "@angular/core";
import { LocalSpot, Spot } from "../../../db/models/Spot";
import { SpotId } from "../../../db/schemas/SpotSchema";
import { SpotMapComponent } from "./spot-map.component";

interface SpotMapLifecycleHarness {
  _filterBoundsDebounceTimer: ReturnType<typeof setTimeout> | null;
  _isDestroyed: boolean;
  _pendingTimers: Set<ReturnType<typeof setTimeout>>;
  _schedule(callback: () => void, delay?: number): ReturnType<typeof setTimeout>;
  _spotOpenRequestVersion: number;
}

function createLifecycleHarness(): SpotMapComponent & SpotMapLifecycleHarness {
  const component = Object.create(
    SpotMapComponent.prototype,
  ) as SpotMapComponent & SpotMapLifecycleHarness;
  component._filterBoundsDebounceTimer = null;
  component._isDestroyed = false;
  component._pendingTimers = new Set();
  component._spotOpenRequestVersion = 0;
  return component;
}

describe("SpotMapComponent lifecycle", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels scheduled callbacks when the component is destroyed", () => {
    vi.useFakeTimers();
    const component = createLifecycleHarness();
    const callback = vi.fn();

    component._schedule(callback, 100);
    component.ngOnDestroy();
    vi.runAllTimers();

    expect(callback).not.toHaveBeenCalled();
  });

  it("does not forward child events after the component is destroyed", () => {
    const component = createLifecycleHarness();
    const emit = vi.fn();
    Object.defineProperty(component, "communityMarkerClick", {
      value: { emit },
    });

    component.ngOnDestroy();
    component.onCommunityMarkerClick("zurich");

    expect(emit).not.toHaveBeenCalled();
  });

  it("drops a discarded new draft instead of restoring an earlier saved Spot", () => {
    const component = createLifecycleHarness();
    const earlier = new Spot(
      "earlier-spot" as SpotId,
      { name: { en: { text: "Earlier", provider: "user" } }, location_raw: { lat: 47, lng: 8 }, address: null },
      "en",
    );
    const draft = new LocalSpot(
      { name: { en: { text: "Draft", provider: "user" } }, location_raw: { lat: 46, lng: 7 }, address: null },
      "en",
    );
    Object.assign(component, {
      isEditing: signal(true),
      selectedSpot: signal<Spot | LocalSpot | null>(draft),
      // Left over from saving the earlier Spot.
      uneditedSpot: earlier.clone(),
    });

    component.discardEdit();

    expect(component.selectedSpot()).toBeNull();
    expect(component.uneditedSpot).toBeUndefined();
  });

  it("restores the saved version when an edit of that Spot is discarded", () => {
    const component = createLifecycleHarness();
    const spot = new Spot(
      "spot-1" as SpotId,
      { name: { en: { text: "Before", provider: "user" } }, location_raw: { lat: 47, lng: 8 }, address: null },
      "en",
    );
    const backup = spot.clone();
    Object.assign(component, {
      isEditing: signal(true),
      selectedSpot: signal<Spot | LocalSpot | null>(spot),
      uneditedSpot: backup,
    });

    component.discardEdit();

    expect(component.selectedSpot()).toBe(backup);
  });

  it("records create guard blocks only for unsaved Local Spots", () => {
    const source = readFileSync(
      resolve("src/app/components/spot-map/spot-map.component.ts"),
      "utf8",
    );
    expect(source.match(
      /spot instanceof LocalSpot && !\(spot instanceof Spot\)/g,
    )).toHaveLength(2);
  });

  it("chooses the save snackbar from the processed edit disposition", () => {
    const source = readFileSync(
      resolve("src/app/components/spot-map/spot-map.component.ts"),
      "utf8",
    );

    expect(source).toContain("waitForProcessingDisposition(spotId, editId)");
    expect(source).toContain("spotEditProcessingFailed(disposition)");
    expect(source).toContain("spotEditAwaitsOrganizationReview(disposition)");
    expect(source).toContain("spotEditAwaitsCommunityVote(disposition)");
    expect(source).toContain("Edit submitted for community voting");
    expect(source).not.toContain("const requiresOrganizationReview =");
  });
});
