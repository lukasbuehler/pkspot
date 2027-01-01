// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAddressFromGeocodeResponse,
  hasAbbreviatedAddressName,
  shouldRefreshAddress,
} from "../functions/src/spotAddressFunctions";
import { rebuildCommunityPagesForSpotWrite } from "../functions/src/communityFunctions";
import { lookUpTownNumber } from "../functions/src/townNumber";

const component = (long_name: string, short_name: string, types: string[]) => ({ long_name, short_name, types });

describe("reverse-geocoded Spot addresses", () => {
  it("names towns and regions with Google's long name and keeps short names as codes", () => {
    const address = extractAddressFromGeocodeResponse({
      results: [{
        formatted_address: "Stadtgarten 1, 44135 Dortmund, Germany",
        geometry: {},
        place_id: "dortmund",
        address_components: [
          component("Dortmund", "DO", ["locality", "political"]),
          component("North Rhine-Westphalia", "NRW", ["administrative_area_level_1", "political"]),
          component("Germany", "DE", ["country", "political"]),
        ],
      }],
    });

    expect(address.locality).toBe("Dortmund");
    expect(address.region).toEqual({ code: "NRW", name: "North Rhine-Westphalia" });
    expect(address.country).toEqual({ code: "DE", name: "Germany" });
  });

  it("refreshes stored abbreviations but leaves short real town names alone", () => {
    const base = { formatted: "x", country: { code: "DE", name: "Germany" }, localityLocal: "x" };
    expect(hasAbbreviatedAddressName({ ...base, locality: "DO" })).toBe(true);
    expect(hasAbbreviatedAddressName({ ...base, locality: "СПБ" })).toBe(true);
    expect(hasAbbreviatedAddressName({ ...base, locality: "Zug" })).toBe(false);
    // Region codes as names are left for the next address change (thousands of Spots).
    expect(hasAbbreviatedAddressName({ ...base, locality: "Wil", region: { code: "SG", name: "SG" } })).toBe(false);
    expect(shouldRefreshAddress({ ...base, locality: "DO" })).toBe(true);
    expect(shouldRefreshAddress({ ...base, locality: "Dortmund" })).toBe(false);
    // A normal Spot without local-language fields is no longer refreshed.
    expect(shouldRefreshAddress({ formatted: "x", country: { code: "FR", name: "France" }, locality: "Vagney" })).toBe(false);
    expect(shouldRefreshAddress(undefined)).toBe(true);
  });
});

describe("town numbers of Spots", () => {
  afterEach(() => vi.unstubAllGlobals());

  const answer = (body: unknown, status = 200) => {
    const request = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", request);
    return request;
  };
  const match = (how: string, geonamesId: number | null) => ({ match: { town: { geonamesId }, how } });

  it("sends the position in the body, never in the address", async () => {
    const request = answer(match("inside", 2657908));
    expect(await lookUpTownNumber({ lat: 47.17, lng: 8.52 }, "key")).toBe(2657908);
    const [url, init] = request.mock.calls[0];
    expect(url).not.toContain("47.17");
    expect(init.body).toBe('{"lat":47.17,"lng":8.52}');
    expect(init.headers).toMatchObject({ authorization: "Bearer key" });
  });

  it("has no number outside of towns, where only the county or state is known", async () => {
    answer(match("area", 2155400));
    expect(await lookUpTownNumber({ lat: -25, lng: 133 }, "key")).toBeUndefined();
    answer(match("inside", null));
    expect(await lookUpTownNumber({ lat: 1, lng: 1 }, "key")).toBeUndefined();
    answer({ match: null });
    expect(await lookUpTownNumber({ lat: 0, lng: 0 }, "key")).toBeUndefined();
  });

  it("reports a refused lookup instead of taking it for no town", async () => {
    answer({ error: "forbidden" }, 403);
    await expect(lookUpTownNumber({ lat: 1, lng: 1 }, "wrong")).rejects.toThrow("403");
  });

  it("does not rebuild the community pages for a Spot's first number", async () => {
    const collection = vi.fn(() => {
      throw new Error("read");
    });
    const rebuild = (before: number | undefined, after: number, locality = "Zug") => {
      const spot = (geonames_id: number | undefined, name: string) =>
        ({ name: { en: "Rail" }, address: { locality: name, geonames_id, country: { code: "CH", name: "Switzerland" } } }) as never;
      collection.mockClear();
      return rebuildCommunityPagesForSpotWrite({ collection } as never, "spot", spot(before, "Zug"), spot(after, locality)).catch(() => undefined);
    };
    await rebuild(undefined, 1);
    expect(collection).not.toHaveBeenCalled();
    await rebuild(2, 1);
    expect(collection).toHaveBeenCalled();
    await rebuild(undefined, 1, "Baar");
    expect(collection).toHaveBeenCalled();
  });
});
