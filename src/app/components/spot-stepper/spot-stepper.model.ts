import { AmenityNames } from "../../../db/models/Amenities";
import { AmenityIcons } from "../../../db/schemas/Amenities";
import { LocaleCode, LocaleMap } from "../../../db/models/Interfaces";
import { LocalSpot } from "../../../db/models/Spot";
import { AmenitiesMap } from "../../../db/schemas/Amenities";
import {
  SpotAccess,
  SpotAccessIcons,
  SpotAccessNames,
  SpotTypes,
  SpotTypesIcons,
  SpotTypesNames,
} from "../../../db/schemas/SpotTypeAndAccess";

/** The questions of the new-Spot stepper, in the order they are asked. */
export const SPOT_STEPPER_STEPS = [
  "name",
  "location",
  "type",
  "access",
  "details",
] as const;

export type SpotStepperStep = (typeof SPOT_STEPPER_STEPS)[number];

/** The whole flow: the questions, then the thank-you sheet. */
export type SpotStepperPhase = SpotStepperStep | "thanks";

/** Longest name the stepper accepts, matching the classic editor's draft. */
export const SPOT_NAME_MAX_LENGTH = 200;

export function isSpotStepperPhase(value: unknown): value is SpotStepperPhase {
  return (
    value === "thanks" ||
    (SPOT_STEPPER_STEPS as readonly unknown[]).includes(value)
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

/** One line on the thank-you sheet: something the person added. */
export interface SpotContributionItem {
  readonly id: string;
  readonly icon: string;
  readonly label: string;
}

/**
 * Lists what the person added to the new Spot, for the thank-you sheet and
 * its counter. Unknown answers ("Other", untouched amenities) do not count.
 */
export function summarizeSpotContribution(
  spot: LocalSpot,
): SpotContributionItem[] {
  const items: SpotContributionItem[] = [];
  const name = draftSpotName(spot);
  if (name) {
    items.push({ id: "name", icon: "badge", label: name });
  }
  items.push({
    id: "location",
    icon: "location_on",
    label: $localize`:@@spotStepper.summary.location:Exact location`,
  });
  if (spot.hasBounds()) {
    items.push({
      id: "outline",
      icon: "pentagon",
      label: $localize`:@@spotStepper.summary.outline:Outline`,
    });
  }
  const type = spot.type();
  if (type !== SpotTypes.Other) {
    items.push({ id: "type", icon: SpotTypesIcons[type], label: SpotTypesNames[type] });
  }
  const access = spot.access();
  if (access !== SpotAccess.Other) {
    items.push({
      id: "access",
      icon: SpotAccessIcons[access],
      label: SpotAccessNames[access],
    });
  }
  const amenities = spot.amenities() ?? {};
  for (const key of Object.keys(amenities) as (keyof AmenitiesMap)[]) {
    if (amenities[key] !== true) continue;
    items.push({
      id: `amenity:${key}`,
      icon: AmenityIcons[key] ?? "check",
      label: AmenityNames[key] ?? key,
    });
  }
  if (draftSpotDescription(spot).trim()) {
    items.push({
      id: "description",
      icon: "notes",
      label: $localize`:@@spotStepper.summary.description:Description`,
    });
  }
  return items;
}
