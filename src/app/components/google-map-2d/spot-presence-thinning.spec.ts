import { describe, expect, it } from "vitest";
import { thinSpotPresenceDots } from "./spot-presence-thinning";

const dot = (id: string, lat: number, lng: number) => ({ id, location: { lat, lng } });
const ids = (dots: { id: string }[]) => dots.map((d) => d.id);

describe("thinSpotPresenceDots", () => {
  // Zürich, about 70 m apart: the same 16 px square at zoom 12, apart at 18.
  const a = dot("a", 47.3772, 8.5420);
  const b = dot("b", 47.3775, 8.5425);
  const far = dot("far", 47.5, 8.7);

  it("keeps only the first dot of a shared square", () => {
    expect(ids(thinSpotPresenceDots([a, b, far], 12))).toEqual(["a", "far"]);
    expect(ids(thinSpotPresenceDots([b, a, far], 12))).toEqual(["b", "far"]);
  });

  it("keeps both dots once zoomed in far enough to separate them", () => {
    expect(ids(thinSpotPresenceDots([a, b, far], 18))).toEqual(["a", "b", "far"]);
  });

  it("rounds the zoom so a fractional zoom does not reshuffle the dots", () => {
    expect(ids(thinSpotPresenceDots([a, b, far], 12.3))).toEqual(ids(thinSpotPresenceDots([a, b, far], 12)));
  });

  it("handles the date line and the poles", () => {
    const east = dot("east", 0, 179.99999);
    const west = dot("west", 0, -179.99999);
    const pole = dot("pole", 89.9, 0);
    expect(ids(thinSpotPresenceDots([east, west, pole], 10))).toEqual(["east", "west", "pole"]);
    expect(ids(thinSpotPresenceDots([dot("lng540", 0, 540), dot("lng180", 0, 180)], 3))).toHaveLength(1);
  });

  it("keeps every dot for an unknown zoom", () => {
    expect(ids(thinSpotPresenceDots([a, b], Number.NaN))).toEqual(["a", "b"]);
  });
});
