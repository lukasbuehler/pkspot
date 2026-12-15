import { LocaleCode, LocaleMap } from "../../../db/models/Interfaces";
import { LocalSpot } from "../../../db/models/Spot";
import { AmenitiesMap } from "../../../db/schemas/Amenities";
import { SpotAccess, SpotTypes } from "../../../db/schemas/SpotTypeAndAccess";

/**
 * The questions about the Spot, in the order they are asked. The Spot is
 * saved once, after the last of them.
 */
export const SPOT_STEPPER_STEPS = [
  "name",
  "location",
  "type",
  "access",
  "details",
] as const;

export type SpotStepperStep = (typeof SPOT_STEPPER_STEPS)[number];

/** Optional asks once the Spot is saved, since both need its ID. */
export const SPOT_STEPPER_FOLLOW_UPS = ["media", "rating"] as const;

export type SpotStepperFollowUp = (typeof SPOT_STEPPER_FOLLOW_UPS)[number];

/** Everything after the save: the optional asks, then the thank-you sheet. */
export type SpotStepperAfterSave = SpotStepperFollowUp | "thanks";

/** The whole flow: the questions, the optional asks, the thank-you sheet. */
export type SpotStepperPhase = SpotStepperStep | SpotStepperAfterSave;

/** Longest name the stepper accepts, matching the classic editor's draft. */
export const SPOT_NAME_MAX_LENGTH = 200;

export function isSpotStepperStep(value: unknown): value is SpotStepperStep {
  return (SPOT_STEPPER_STEPS as readonly unknown[]).includes(value);
}

export function isSpotStepperPhase(value: unknown): value is SpotStepperPhase {
  return (
    value === "thanks" ||
    isSpotStepperStep(value) ||
    (SPOT_STEPPER_FOLLOW_UPS as readonly unknown[]).includes(value)
  );
}

/** Types whose Spots are usually indoors, so indoor amenities come first. */
const INDOOR_TYPES = new Set<SpotTypes>([
  SpotTypes.ParkourGym,
  SpotTypes.TrampolinePark,
  SpotTypes.GymnasticsGym,
]);

const INDOOR_EXAMPLES: (keyof AmenitiesMap)[] = [
  "indoor",
  "changing_room",
  "lockers",
  "wc",
  "drinking_water",
  "parking_on_site",
  "heated",
  "entry_fee",
];

const OUTDOOR_EXAMPLES: (keyof AmenitiesMap)[] = [
  "outdoor",
  "covered",
  "lighting",
  "drinking_water",
  "wc",
  "parking_on_site",
  "water_feature",
  "entry_fee",
];

/**
 * A short, relevant set of amenities to offer as quick toggles. Everything
 * else stays reachable through the detailed amenities dialog.
 */
export function amenityExamplesForType(
  type: SpotTypes,
): readonly (keyof AmenitiesMap)[] {
  return INDOOR_TYPES.has(type) ? INDOOR_EXAMPLES : OUTDOOR_EXAMPLES;
}

/** Turns a quick toggle on (true) or back to unknown (removed). */
export function toggleAmenity(
  amenities: AmenitiesMap | undefined,
  key: keyof AmenitiesMap,
): AmenitiesMap {
  const next: AmenitiesMap = { ...(amenities ?? {}) };
  if (next[key] === true) {
    delete next[key];
  } else {
    next[key] = true;
  }
  return next;
}

/** The text of the name the person typed, ignoring the "Unnamed Spot" draft. */
export function draftSpotName(spot: LocalSpot): string {
  const entry = spot.names()[spot.locale];
  const text = entry?.text.trim() ?? "";
  const placeholder = $localize`Unnamed Spot`.trim().toLocaleLowerCase();
  return text.toLocaleLowerCase() === placeholder ? "" : text;
}

/** A new name map for the Spot's locale, so the signal sees a new value. */
export function withLocaleText(
  map: LocaleMap | undefined,
  locale: LocaleCode,
  text: string,
): LocaleMap {
  const next: LocaleMap = { ...(map ?? {}) };
  if (text) {
    next[locale] = { text, provider: "user" };
  } else {
    delete next[locale];
  }
  return next;
}

export function draftSpotDescription(spot: LocalSpot): string {
  return spot.descriptions()?.[spot.locale]?.text ?? "";
}

/**
 * How many answers the person gave, for analytics. Unknown answers ("Other",
 * untouched amenities) do not count; the name and location always do.
 */
export function countSpotContribution(spot: LocalSpot): number {
  let count = draftSpotName(spot) ? 2 : 1;
  if (spot.hasBounds()) count++;
  if (spot.type() !== SpotTypes.Other) count++;
  if (spot.access() !== SpotAccess.Other) count++;
  const amenities = spot.amenities() ?? {};
  count += Object.values(amenities).filter((value) => value === true).length;
  if (draftSpotDescription(spot).trim()) count++;
  return count;
}
