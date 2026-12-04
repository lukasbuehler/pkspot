import { describe, expect, it } from "vitest";
import { LocalSpot } from "../../../db/models/Spot";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";
import {
  amenityExamplesForType,
  draftSpotName,
  isSpotStepperPhase,
  countSpotContribution,
  isSpotStepperStep,
  toggleAmenity,
  withLocaleText,
} from "./spot-stepper.model";

function draft(): LocalSpot {
  return new LocalSpot(
    {
      name: { en: { text: "Unnamed Spot", provider: "user" } },
      location_raw: { lat: 47.3769, lng: 8.5417 },
      address: null,
    },
    "en",
  );
}

describe("spot stepper model", () => {
  it("treats the draft placeholder as no name yet", () => {
    const spot = draft();
    expect(draftSpotName(spot)).toBe("");

    spot.names.set(withLocaleText(spot.names(), "en", "Riverside Walls"));
    expect(draftSpotName(spot)).toBe("Riverside Walls");
  });

  it("writes a new locale map so signals see every change", () => {
    const before = { de: { text: "Mauer", provider: "user" } };
    const after = withLocaleText(before, "en", "Wall");

    expect(after).not.toBe(before);
    expect(after).toEqual({
      de: { text: "Mauer", provider: "user" },
      en: { text: "Wall", provider: "user" },
    });
    expect(withLocaleText(after, "en", "")).toEqual(before);
  });

  it("toggles an amenity between known and unknown, never to false", () => {
    const on = toggleAmenity({ outdoor: true }, "lighting");
    expect(on).toEqual({ outdoor: true, lighting: true });

    const off = toggleAmenity(on, "lighting");
    expect(off).toEqual({ outdoor: true });
    expect("lighting" in off).toBe(false);
  });

  it("offers indoor amenities for gyms and outdoor ones elsewhere", () => {
    expect(amenityExamplesForType(SpotTypes.ParkourGym)).toContain("changing_room");
    expect(amenityExamplesForType(SpotTypes.ParkourGym)).not.toContain("lighting");
    expect(amenityExamplesForType(SpotTypes.Park)).toContain("lighting");
    expect(amenityExamplesForType(SpotTypes.Other)).toContain("outdoor");
  });

  it("recognises every phase and nothing else", () => {
    for (const phase of ["name", "location", "type", "access", "details", "media", "rating", "thanks"]) {
      expect(isSpotStepperPhase(phase)).toBe(true);
    }
    // Only the questions before the save are steps; the rest follow it.
    expect(isSpotStepperStep("details")).toBe(true);
    expect(isSpotStepperStep("media")).toBe(false);
    expect(isSpotStepperPhase("review")).toBe(false);
    expect(isSpotStepperPhase(null)).toBe(false);
  });

  it("counts only what the person actually added", () => {
    const spot = draft();
    // The location always counts: the pin is part of every new Spot.
    expect(countSpotContribution(spot)).toBe(1);

    spot.names.set(withLocaleText(spot.names(), "en", "Riverside Walls"));
    spot.paths.set([[
      { lat: 47.3768, lng: 8.5416 },
      { lat: 47.3768, lng: 8.5419 },
      { lat: 47.3771, lng: 8.5419 },
    ]]);
    spot.type.set(SpotTypes.Park);
    spot.access.set(SpotAccess.Public);
    spot.amenities.set({ outdoor: true, lighting: true, wc: false, covered: null });
    spot.descriptions.set(withLocaleText(undefined, "en", "Low walls."));

    // Name, location, outline, type, access, two amenities, description.
    expect(countSpotContribution(spot)).toBe(8);
  });

  it("does not count unknown type, access or a blank description", () => {
    const spot = draft();
    spot.type.set(SpotTypes.Other);
    spot.access.set(SpotAccess.Other);
    spot.descriptions.set(withLocaleText(undefined, "en", "   "));

    expect(countSpotContribution(spot)).toBe(1);
  });
});
