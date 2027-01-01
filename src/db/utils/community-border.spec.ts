import { describe, expect, it } from "vitest";
import {
  communityBorderQuery,
  decodeRing,
  encodeRing,
} from "./community-border";

describe("communityBorderQuery", () => {
  it("asks for a country by its code", () => {
    expect(communityBorderQuery({ scope: "country", countryCode: "ch" })).toBe(
      "country=CH",
    );
    expect(communityBorderQuery({ scope: "country" })).toBeNull();
    expect(
      communityBorderQuery({ scope: "country", countryCode: "Switzerland" }),
    ).toBeNull();
  });

  it("asks for all towns of a community, in the same order every time", () => {
    const zurich = { geonames_id: 2657896, near: [47.4, 8.5] as [number, number] };
    const opfikon = { geonames_id: 2659522, near: [47.4, 8.6] as [number, number] };
    const query = communityBorderQuery({
      scope: "locality",
      countryCode: "ch",
      towns: [zurich, opfikon],
    });
    expect(query).toBe("town=2657896,47.4,8.5&town=2659522,47.4,8.6");
    expect(
      communityBorderQuery({ scope: "locality", towns: [opfikon, zurich] }),
    ).toBe(query);
  });

  it("has nothing to ask for without towns", () => {
    expect(communityBorderQuery({ scope: "locality", countryCode: "ch" })).toBeNull();
    expect(communityBorderQuery({ scope: "locality", towns: [] })).toBeNull();
    expect(communityBorderQuery({ scope: "region", countryCode: "ch" })).toBeNull();
  });
});

describe("encodeRing", () => {
  it("writes the format that Google documents", () => {
    // Google's own example, moved by one digit because it counts in 1e-5.
    expect(encodeRing([385, -1202, 407, -1209.5, 432.52, -1264.53])).toBe(
      "_p~iF~ps|U_ulLnnqC_mqNvxq`@",
    );
  });

  it("gives every point back, all over the world", () => {
    const ring = [
      47.3769, 8.5417, -33.8688, 151.2093, 40.7128, -74.006, -54.8019, -68.303,
      85, 180, -85, -180, 0, 0,
    ];
    expect(decodeRing(encodeRing(ring)).flatMap(({ lat, lng }) => [lat, lng])).toEqual(
      ring,
    );
    expect(decodeRing("")).toEqual([]);
  });
});
