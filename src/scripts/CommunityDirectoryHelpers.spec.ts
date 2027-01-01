import { describe, expect, it } from "vitest";
import {
  buildSpotDirectory,
  communityDirectoryPath,
  directoryLetter,
  parseDirectoryPage,
} from "./CommunityDirectoryHelpers";

const spot = (id: string, name: string) => ({ id, name });

describe("buildSpotDirectory", () => {
  it("lists every Spot once, on pages of 100", () => {
    const spots = Array.from({ length: 205 }, (_, i) => spot(`id-${i}`, `Spot ${i}`));
    const pages = buildSpotDirectory(spots.toReversed());
    expect(pages.map(({ page, page_count, total, spots }) => [page, page_count, total, spots.length])).toEqual([
      [1, 3, 205, 100], [2, 3, 205, 100], [3, 3, 205, 5],
    ]);
    expect(pages.flatMap((page) => page.spots)).toEqual(spots);
  });
  it("sorts like a person would, and by ID when the names are the same", () => {
    const names = buildSpotDirectory([
      spot("1", "Zoo"), spot("2", "österleden"), spot("4", "Gavia"), spot("3", "Gavia"),
      spot("5", "Spot 10"), spot("6", "Spot 2"), spot("7", "\"Arches\""), spot("8", "Park"),
    ])[0]!.spots.map(({ id }) => id);
    expect(names).toEqual(["7", "3", "4", "2", "8", "6", "5", "1"]);
  });
  it("has no pages without Spots", () => {
    expect(buildSpotDirectory([])).toEqual([]);
  });
});

describe("directoryLetter", () => {
  it.each([
    ["Österleden", "O"], ["ape academy", "A"], ["\"Arches\"", "A"], ["3 Brücken", "#"],
    ["", "#"], ["???", "#"], ["강남역", "강"], ["Żoliborz", "Z"],
  ])("lists %s under %s", (name, letter) => expect(directoryLetter(name)).toBe(letter));
});

describe("addresses of the pages", () => {
  it("uses the community page for the first one", () => {
    expect(communityDirectoryPath("/map/communities/london", 1)).toBe("/map/communities/london");
    expect(communityDirectoryPath("/map/communities/london", 3)).toBe("/map/communities/london/page/3");
  });
  it.each([["2", 2], ["1", 1], ["0", null], ["02", null], ["2a", null], ["-1", null], [null, null]])(
    "reads %s as %s", (value, page) => expect(parseDirectoryPage(value)).toBe(page),
  );
});
