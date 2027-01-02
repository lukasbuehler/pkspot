// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasUsableAddress } from "../functions/src/spotAddressFunctions";
import { rebuildCommunityPagesForSpotWrite } from "../functions/src/communityFunctions";
import { addressOfTown } from "../functions/src/townAddress";
import { lookUpTown, type TownMatch } from "../functions/src/townLookup";

const match = (town: Partial<TownMatch["town"]>, how: TownMatch["how"] = "inside"): TownMatch => ({
  town: { geonamesId: 1, name: null, nameEn: null, region: { name: null, code: null }, countryCode: "CH", ...town },
  how,
});

describe("addresses of Spots", () => {
  const at = { lat: 47.37, lng: 8.54 };

  it("stores the town's own name, its number, region and country, and no street", () => {
    const town = { geonamesId: 2657896, name: "Zürich", nameEn: "Zurich", region: { name: "Zurich", code: "ZH" } };
    expect(addressOfTown(match(town), at)).toEqual({
      locality: "Zürich",
      geonames_id: 2657896,
      region: { code: "ZH", name: "Zurich" },
      country: { code: "CH", name: "Switzerland" },
      formatted: "Zürich, Switzerland",
    });
  });

  it("uses the English name where the town's own is not in Latin letters", () => {
    const osaka = { name: "大阪", nameEn: "Osaka", countryCode: "JP", region: { name: "Osaka", code: "27" } };
    expect(addressOfTown(match(osaka), at)?.locality).toBe("Osaka");
    expect(addressOfTown(match({ name: "Łódź", nameEn: "Lodz", countryCode: "PL" }), at)?.locality).toBe("Łódź");
  });

  it("leaves out region codes that nobody uses", () => {
    const copenhagen = { name: "København", nameEn: "Copenhagen", countryCode: "DK", region: { name: "Capital Region", code: "84" } };
    expect(addressOfTown(match(copenhagen), at)).toMatchObject({
      region: { name: "Capital Region" },
      formatted: "København, Capital Region, Denmark",
    });
    expect(addressOfTown(match(copenhagen), at)?.region).not.toHaveProperty("code");
  });

  it("knows only region and country outside of towns", () => {
    const county = { geonamesId: 2155400, name: "Hardin", nameEn: "Hardin", countryCode: "US", region: { name: "Illinois", code: "IL" } };
    expect(addressOfTown(match(county, "area"), at)).toEqual({
      region: { code: "IL", name: "Illinois" },
      country: { code: "US", name: "United States" },
      formatted: "Illinois, United States",
    });
  });

  it("knows only the country where we have no borders, and nothing at sea", () => {
    expect(addressOfTown(null, { lat: -1.29, lng: 36.82 })).toEqual({ country: { code: "KE", name: "Kenya" }, formatted: "Kenya" });
    expect(addressOfTown(null, { lat: -21.1, lng: 55.5 })?.country).toEqual({ code: "RE", name: "Réunion" });
    expect(addressOfTown(null, { lat: 30, lng: -45 })).toBeUndefined();
  });

  it("takes an address with only a country for usable, and an empty one not", () => {
    expect(hasUsableAddress({ country: { code: "KE", name: "Kenya" } })).toBe(true);
    expect(hasUsableAddress({ locality: " " })).toBe(false);
    expect(hasUsableAddress(null)).toBe(false);
  });
});

describe("town lookup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const answer = (...answers: Array<[body: unknown, status?: number]>) => {
    const request = vi.fn(async (_url: string, _init: RequestInit) => {
      const [body, status = 200] = answers.length > 1 ? answers.shift()! : answers[0];
      return new Response(JSON.stringify(body), { status });
    });
    vi.stubGlobal("fetch", request);
    return request;
  };

  it("sends the position in the body, never in the address", async () => {
    const request = answer([{ match: match({ geonamesId: 2657908 }) }]);
    expect((await lookUpTown({ lat: 47.17, lng: 8.52 }, "key"))?.town.geonamesId).toBe(2657908);
    const [url, init] = request.mock.calls[0];
    expect(url).not.toContain("47.17");
    expect(init.body).toBe('{"lat":47.17,"lng":8.52}');
    expect(init.headers).toMatchObject({ authorization: "Bearer key" });
  });

  it("asks once more when the Worker fails, but not when it refuses", async () => {
    vi.useFakeTimers();
    const failing = answer([{}, 502], [{ match: null }]);
    const asked = lookUpTown({ lat: 1, lng: 1 }, "key");
    await vi.runAllTimersAsync();
    expect(await asked).toBeNull();
    expect(failing).toHaveBeenCalledTimes(2);

    const refusing = answer([{ error: "forbidden" }, 403]);
    await expect(lookUpTown({ lat: 1, lng: 1 }, "wrong")).rejects.toThrow("403");
    expect(refusing).toHaveBeenCalledTimes(1);
  });
});

describe("community pages of Spots", () => {
  const collection = vi.fn(() => {
    throw new Error("read");
  });
  const rebuilds = async (before: object | null, after: object) => {
    const spot = (change: object | null) => change && ({ name: { en: "Rail" }, location_raw: { lat: 47, lng: 8 }, ...change }) as never;
    collection.mockClear();
    await rebuildCommunityPagesForSpotWrite({ collection } as never, "spot", spot(before), spot(after)).catch(() => undefined);
    return collection.mock.calls.length > 0;
  };
  const country = { code: "CH", name: "Switzerland" };
  const older = { address: { locality: "Bâle", country, formatted: "Marktplatz 1, 4001 Bâle" }, landing: { localitySlug: "bale" } };
  const filled = { address: { locality: "Basel", geonames_id: 1, country }, landing: { localitySlug: "basel" } };

  it("wait for the end of the backfill, which gives older Spots their number and names", async () => {
    expect(await rebuilds(older, filled)).toBe(false);
  });

  it("are rebuilt for new Spots, moved Spots and every later change", async () => {
    expect(await rebuilds({}, filled)).toBe(true);
    expect(await rebuilds(older, { ...filled, location_raw: { lat: 46, lng: 8 } })).toBe(true);
    expect(await rebuilds(older, { ...filled, name: { en: "New" } })).toBe(true);
    expect(await rebuilds(filled, { ...filled, address: { ...filled.address, geonames_id: 2 } })).toBe(true);
  });
});
