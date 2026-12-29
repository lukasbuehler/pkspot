import { describe, expect, it } from "vitest";
import type { BorderSource } from "../../services/community-outline.service";
import { mapDataCredits } from "./map-data-credits";

const texts = (sources: string[], amenities = false) =>
  mapDataCredits(sources as BorderSource[], amenities).map(({ text }) => text);

describe("mapDataCredits", () => {
  it("names OpenStreetMap once for everything that comes from it", () => {
    expect(texts([])).toEqual([]);
    expect(texts([], true)).toEqual([
      "Amenity data © OpenStreetMap contributors",
    ]);
    expect(texts(["osm"])).toEqual(["Border © OpenStreetMap contributors"]);
    expect(texts(["osm"], true)).toEqual([
      "Border and amenity data © OpenStreetMap contributors",
    ]);
  });

  it("does not credit OpenStreetMap for a border from another source", () => {
    expect(texts(["census"])).toEqual(["Border: U.S. Census Bureau"]);
    expect(texts(["os"], true)).toEqual([
      "Border: Ordnance Survey",
      "Amenity data © OpenStreetMap contributors",
    ]);
    expect(texts(["os", "osm"])).toHaveLength(2);
  });

  it("links OpenStreetMap to its own page and the others to our Data sources", () => {
    expect(mapDataCredits(["os", "osm"], false).map(({ href }) => href)).toEqual([
      undefined,
      "https://www.openstreetmap.org/copyright",
    ]);
  });

  it("still points to the sources when the app does not know one yet", () => {
    expect(texts(["new"])).toEqual(["Border: see data sources"]);
  });
});
