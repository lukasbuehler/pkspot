export type MapObjectMode = "all" | "spots" | "events" | "communities";

export interface MapObjectCounts {
  spots: number;
  events: number;
  communities: number;
}

/** A type chip in the map panel; "all" is the unselected state, not a chip. */
export interface MapObjectTypeChip {
  value: Exclude<MapObjectMode, "all">;
  label: string;
  /** Undefined while the viewport's count is unknown. */
  count?: number;
}

export type MapObjectTypeLabels = Record<
  MapObjectTypeChip["value"],
  { singular: string; plural: string }
>;

/**
 * The map panel's type chips. `counts` is null while the viewport's counts are
 * unknown: before the first search answers, or when it failed (offline, or
 * search unavailable). Then every chip stays, without a number, because 0
 * would be a guess. A type with a known 0 is a dead choice and is dropped,
 * unless it is the selected type, so it can still be turned off.
 */
export function mapObjectTypeChips(
  counts: MapObjectCounts | null,
  mode: MapObjectMode,
  labels: MapObjectTypeLabels,
): MapObjectTypeChip[] {
  const types: MapObjectTypeChip["value"][] = [
    "spots",
    "events",
    "communities",
  ];
  return types
    .map((value) => {
      const count = counts?.[value];
      const label = labels[value];
      return {
        value,
        count,
        label: count === 1 ? label.singular : label.plural,
      };
    })
    .filter((chip) => chip.count !== 0 || chip.value === mode);
}
