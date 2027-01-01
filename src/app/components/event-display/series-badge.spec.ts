import { describe, expect, it } from "vitest";
import { seriesBadge } from "./series-badge";

describe("seriesBadge", () => {
  it("uses the short name the series sets", () => {
    expect(seriesBadge("example-union", { name: "Example Union", short_name: " EXUN " }).shortLabel).toBe("EXUN");
  });

  it.each([
    ["Example Parkour League", "EPL"],
    ["Example Union", "EU"],
    ["One Two Three Four", "OTT"],
    ["Example", "EX"],
  ])("falls back to initials for %s", (name, expected) => {
    expect(seriesBadge("id", { name, short_name: "" }).shortLabel).toBe(expected);
  });

  it("reads a name from the ID while the series is not loaded", () => {
    expect(seriesBadge("example-parkour-tour", undefined)).toMatchObject({
      label: "Example Parkour Tour",
      shortLabel: "EPT",
      logoSrc: undefined,
    });
  });
});
