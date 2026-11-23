// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseAgeLocationSignals } from "../functions/src/ageLocationSignals";
import { regionForCoordinates } from "../functions/src/ageRegionLookup";
import { signGeoRegionToken } from "./db/utils/geo-region-token";

const SECRET = "test-secret-with-enough-entropy";
const NOW = Date.UTC(2026, 10, 23, 12);

describe("regionForCoordinates", () => {
  it.each([
    [47.37, 8.54, { country: "CH" }],
    [47.14, 9.52, { country: "LI" }],
    [51.5, -0.12, { country: "GB" }],
    [-23.55, -46.63, { country: "BR" }],
    [34.05, -118.24, { country: "US", subdivision: "US-CA" }],
    [45.52, -122.68, { country: "US", subdivision: "US-OR" }],
    [30.27, -97.74, { country: "US", subdivision: "US-TX" }],
    [40.71, -74.0, { country: "US", subdivision: "US-NY" }],
    [38.9, -77.04, { country: "US", subdivision: "US-DC" }],
    [61.2, -149.9, { country: "US", subdivision: "US-AK" }],
    [21.31, -157.86, { country: "US", subdivision: "US-HI" }],
  ])("maps %s, %s", (lat, lng, expected) => {
    expect(regionForCoordinates(lat, lng)).toEqual(expected);
  });

  it("distinguishes neighbouring states across a border", () => {
    // Kansas City, Missouri and Kansas City, Kansas.
    expect(regionForCoordinates(39.1, -94.58)?.subdivision).toBe("US-MO");
    expect(regionForCoordinates(39.11, -94.68)?.subdivision).toBe("US-KS");
  });

  it.each([
    [0, 0],
    [91, 0],
    [0, 181],
    [Number.NaN, 0],
    ["47", 8],
    [undefined, undefined],
  ])("returns undefined for %s, %s", (lat, lng) => {
    expect(regionForCoordinates(lat, lng)).toBeUndefined();
  });
});

describe("parseAgeLocationSignals", () => {
  it("accepts a signed IP region, a storefront code and GPS", async () => {
    const ipToken = await signGeoRegionToken(
      { country: "US", subdivision: "US-OR" },
      SECRET,
      NOW,
    );
    await expect(parseAgeLocationSignals({
      ipToken,
      storeCountry: "USA",
      gps: { lat: 45.523, lng: -122.676 },
    }, SECRET, NOW)).resolves.toEqual({
      ip: { country: "US", subdivision: "US-OR" },
      store: { country: "US" },
      gps: { country: "US", subdivision: "US-OR" },
    });
  });

  it("drops a forged IP region and a store subdivision", async () => {
    const forged = await signGeoRegionToken({ country: "CH" }, "other", NOW);
    await expect(parseAgeLocationSignals({
      ipToken: forged,
      storeCountry: "US-CA",
    }, SECRET, NOW)).resolves.toEqual({});
  });

  it.each([
    [{ mandatorySharing: true }, "mandatory_sharing"],
    [{ requiredRegulatoryFeatures: ["x"] }, "regulatory_features"],
    [{ isEligibleForAgeFeatures: true }, "eligible_for_age_features"],
    [{ mandatorySharing: false, isEligibleForAgeFeatures: false }, undefined],
    [{ requiredRegulatoryFeatures: [] }, undefined],
  ])("maps platform flags %o to %s", async (platform, expected) => {
    const parsed = await parseAgeLocationSignals({ platform }, SECRET, NOW);
    expect(parsed.platformRequirement).toBe(expected);
  });

  it.each([null, "x", 42, [], { gps: "47,8" }, { storeCountry: "ZZZ" }])(
    "treats malformed input %# as missing signals",
    async (input) => {
      await expect(parseAgeLocationSignals(input, SECRET, NOW)).resolves
        .toEqual({});
    },
  );
});
