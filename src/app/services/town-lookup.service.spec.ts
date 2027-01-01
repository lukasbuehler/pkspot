import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConsentService } from "./consent.service";
import { AnalyticsService } from "./analytics.service";
import { TownLookupService } from "./town-lookup.service";

vi.mock("../../environments/environment.default", () => ({
  environment: { geo: { url: "https://geo.test" } },
}));

describe("TownLookupService", () => {
  const request = vi.fn();
  const answer = (town: unknown) => ({
    ok: true,
    json: async () => ({ match: town && { town, how: "inside" } }),
  });
  const create = (locale: string, consent = true) => {
    TestBed.configureTestingModule({
      providers: [
        { provide: LOCALE_ID, useValue: locale },
        { provide: ConsentService, useValue: { hasConsent: () => consent } },
        { provide: AnalyticsService, useValue: {} },
      ],
    });
    return TestBed.inject(TownLookupService);
  };

  beforeEach(() => vi.stubGlobal("fetch", request));
  afterEach(() => {
    vi.unstubAllGlobals();
    request.mockReset();
  });

  it("sends the position in the body and asks once per place", async () => {
    request.mockResolvedValue(answer({ name: "Genève", nameEn: "Geneva" }));
    const service = create("fr");
    expect(await service.getTownName({ lat: 46.204, lng: 6.143 })).toBe("Genève");
    expect(await service.getTownName({ lat: 46.204, lng: 6.143 })).toBe("Genève");
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      "https://geo.test/v1/reverse",
      expect.objectContaining({ method: "POST", body: '{"lat":46.204,"lng":6.143}' }),
    );
  });

  it.each([
    ["en", { name: "Genève", nameEn: "Geneva" }, "Geneva"],
    ["en-GB", { name: "Genève", nameEn: null }, "Genève"],
    ["de", { name: "東京都", nameEn: "Tokyo" }, "Tokyo"],
    ["de", { name: "L’Hospitalet de Llobregat", nameEn: "Hospitalet" }, "L’Hospitalet de Llobregat"],
    ["de", { name: null, nameEn: null }, null],
    ["de", null, null],
  ])("in %s, %o is shown as %s", async (locale, town, shown) => {
    request.mockResolvedValue(answer(town));
    expect(await create(locale).getTownName({ lat: 1, lng: 2 })).toBe(shown);
  });

  it("knows the country, also where the place has no name", async () => {
    request.mockResolvedValue(answer({ name: null, nameEn: null, countryCode: "CH" }));
    expect(await create("de").getTown({ lat: 1, lng: 2 })).toEqual({ name: null, countryCode: "CH" });
  });

  it("shows nothing when the lookup fails, and tries again the next time", async () => {
    request.mockResolvedValueOnce({ ok: false, status: 429 });
    request.mockResolvedValue(answer({ name: "Zürich", nameEn: "Zurich" }));
    const service = create("de");
    expect(await service.getTownName({ lat: 47.377, lng: 8.542 })).toBeNull();
    expect(await service.getTownName({ lat: 47.377, lng: 8.542 })).toBe("Zürich");
  });

  it("sends nothing before the terms are accepted", async () => {
    expect(await create("de", false).getTownName({ lat: 47, lng: 8 })).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("sends nothing when the caller already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await create("de", true).getTownName({ lat: 47, lng: 8 }, controller.signal)).toBeNull();
    expect(request).not.toHaveBeenCalled();
  });
});
