import { describe, expect, it } from "vitest";
import {
  mapObjectTypeChips,
  type MapObjectTypeLabels,
} from "./map-object-mode.model";

const labels: MapObjectTypeLabels = {
  spots: { singular: "Spot", plural: "Spots" },
  events: { singular: "Event", plural: "Events" },
  communities: { singular: "Community", plural: "Communities" },
};
const values = (chips: ReturnType<typeof mapObjectTypeChips>) =>
  chips.map((chip) => chip.value);

describe("map object type chips", () => {
  it("keeps every chip without a number while the counts are unknown", () => {
    // Before the first search answers, or after it failed: 0 would be a guess.
    const chips = mapObjectTypeChips(null, "all", labels);
    expect(values(chips)).toEqual(["spots", "events", "communities"]);
    expect(chips.every((chip) => chip.count === undefined)).toBe(true);
  });

  it("drops types with nothing in view, except the selected one", () => {
    const counts = { spots: 12, events: 0, communities: 0 };
    expect(values(mapObjectTypeChips(counts, "all", labels))).toEqual([
      "spots",
    ]);
    expect(values(mapObjectTypeChips(counts, "events", labels))).toEqual([
      "spots",
      "events",
    ]);
  });

  it("uses the singular label only for exactly one", () => {
    const chips = mapObjectTypeChips(
      { spots: 1, events: 2, communities: 1 },
      "all",
      labels,
    );
    expect(chips.map((chip) => `${chip.count} ${chip.label}`)).toEqual([
      "1 Spot",
      "2 Events",
      "1 Community",
    ]);
  });
});
