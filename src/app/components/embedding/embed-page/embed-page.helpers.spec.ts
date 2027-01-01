// @vitest-environment node
import { framedThemePreference, THEME_PREFERENCES, type ThemePreference } from "../../../shared/theme";
import { convertToParamMap } from "@angular/router";
import { describe, expect, it } from "vitest";
import {
  buildEmbedPageQueryParams,
  clampSafeAreaInset,
  embedCreditTextForLanguage,
  embedTermsComment,
  eventCommunitiesAfterSelection,
  NO_SAFE_AREA,
  mapEmbedContentParams,
  normalizeEmbedLanguage,
  parseSafeAreaInsets,
  readEmbedPageEventId,
  readEmbedPageEventView,
  readEmbedPageLanguage,
  readEmbedPageMapContent,
  readEmbedPageType,
  withSafeAreaQuery,
  withThemeQuery,
} from "./embed-page.helpers";

describe("embed page helpers", () => {
  it("reads canonical embed page query parameters", () => {
    const paramMap = convertToParamMap({
      eventId: " swissjam26 ",
      embedType: "event-map",
      language: "de-CH",
    });

    expect(readEmbedPageEventId(paramMap)).toBe("swissjam26");
    expect(readEmbedPageType(paramMap)).toBe("event-map");
    expect(readEmbedPageLanguage(paramMap)).toBe("de");
  });

  it("accepts short aliases but canonicalizes the generated query state", () => {
    const paramMap = convertToParamMap({
      type: "event",
      lang: "fr",
    });

    expect(readEmbedPageType(paramMap)).toBe("event");
    expect(readEmbedPageLanguage(paramMap)).toBe("fr");
    expect(
      buildEmbedPageQueryParams({
        eventId: " swissjam26 ",
        embedType: "event-map",
        language: "fr",
      }),
    ).toEqual({
      eventId: "swissjam26",
      embedType: "event-map",
      language: "fr",
    });
  });

  it("omits eventId and language when the default language is used", () => {
    expect(
      buildEmbedPageQueryParams({
        eventId: "",
        embedType: "event",
        language: "auto",
      }),
    ).toEqual({
      eventId: null,
      embedType: "event",
      language: null,
    });
  });

  it("keeps event calendar filters in the configurator URL", () => {
    expect(
      buildEmbedPageQueryParams({
        eventId: "",
        embedType: "events",
        language: "auto",
        eventFilters: {
          communities: ["locality:ch:zh:zuerich"],
          countries: ["CH"],
          regions: ["europe"],
          categories: [],
          listingTiers: [],
          seriesIds: [],
        },
        showSubscribe: false,
      }),
    ).toEqual({
      area: "locality:ch:zh:zuerich",
      country: "ch",
      region: "europe",
      showSubscribe: "false",
      eventId: null,
      embedType: "events",
      language: null,
    });
    expect(readEmbedPageType(convertToParamMap({ embedType: "events" }))).toBe("events");
  });

  it("starts with the calendar and keeps a chosen list in the address", () => {
    const params = (embedType: "events" | "event", eventView: "list" | "calendar") =>
      buildEmbedPageQueryParams({ eventId: "", embedType, language: "auto", eventView })["view"];
    expect(params("events", "list")).toBe("list");
    expect(params("events", "calendar")).toBeUndefined();
    expect(params("event", "list")).toBeUndefined();
    expect(readEmbedPageEventView(convertToParamMap({}))).toBe("calendar");
    expect(readEmbedPageEventView(convertToParamMap({ view: "list" }))).toBe("list");
  });

  it("normalizes locale variants for embed credit text", () => {
    expect(normalizeEmbedLanguage("fr-CH")).toBe("fr");
    expect(normalizeEmbedLanguage("pt-BR")).toBe("en");
    expect(normalizeEmbedLanguage("de-CH")).toBe("de");
    expect(embedCreditTextForLanguage("de-CH").dataByLabel).toBe(
      "Eventdaten von",
    );
  });

  it("points the snippet to the Embedding Terms on the site the frame comes from", () => {
    expect(embedTermsComment("https://test.pkspot.app/de/embedded/map?area=1,2,3,4")).toBe(
      "<!-- PK Spot embed. By using this code you accept the Embedding Terms: https://test.pkspot.app/terms-of-service#embedding -->",
    );
    expect(embedTermsComment("/embedded/map")).toContain("https://pkspot.app/terms-of-service#embedding");
    expect(embedTermsComment("capacitor://pkspot.app/embedded/map")).toContain(
      " https://pkspot.app/terms-of-service#embedding",
    );
  });

  it("keeps every community of a restored embed URL when the picker restores the first", () => {
    const restored = ["locality:ch:zh:zuerich", "locality:ch:be:bern"];
    expect(eventCommunitiesAfterSelection(restored, "locality:ch:zh:zuerich")).toBe(restored);
    expect(eventCommunitiesAfterSelection(restored, "country:ch")).toEqual(["country:ch"]);
    expect(eventCommunitiesAfterSelection(restored, "")).toEqual([]);
  });
});

describe("safe-area embed parameter", () => {
  it("reads four insets and rejects anything index.html would ignore", () => {
    expect(parseSafeAreaInsets("59,0,34,0")).toEqual([59, 0, 34, 0]);
    expect(parseSafeAreaInsets("59.4, 0, 34, 0")).toEqual([59, 0, 34, 0]);
    for (const value of [null, "", "59,0,34", "59,0,34,0,0", "59,0,201,0", "-1,0,0,0", "a,0,0,0", "59,,34,0"]) {
      expect(parseSafeAreaInsets(value)).toEqual(NO_SAFE_AREA);
    }
  });

  it("adds safe-area only when an inset is set, after any existing query", () => {
    expect(withSafeAreaQuery("https://pkspot.app/embedded/events", [59, 0, 34, 0])).toBe(
      "https://pkspot.app/embedded/events?safe-area=59,0,34,0",
    );
    expect(withSafeAreaQuery("https://pkspot.app/embedded/map?showGeolocation=true", [59, 0, 34, 0])).toBe(
      "https://pkspot.app/embedded/map?showGeolocation=true&safe-area=59,0,34,0",
    );
    expect(withSafeAreaQuery("https://pkspot.app/embedded/events", NO_SAFE_AREA)).toBe(
      "https://pkspot.app/embedded/events",
    );
    expect(withSafeAreaQuery("", [59, 0, 34, 0])).toBe("");
  });

  it("clamps typed insets and keeps them in the embed page URL", () => {
    expect(clampSafeAreaInset("300")).toBe(200);
    expect(clampSafeAreaInset(-4)).toBe(0);
    expect(clampSafeAreaInset("")).toBe(0);
    expect(clampSafeAreaInset(null)).toBe(0);
    expect(
      buildEmbedPageQueryParams({ eventId: "", embedType: "map", language: "auto", safeArea: [59, 0, 34, 0] })["safeArea"],
    ).toBe("59,0,34,0");
    expect(
      buildEmbedPageQueryParams({ eventId: "", embedType: "map", language: "auto", safeArea: NO_SAFE_AREA })["safeArea"],
    ).toBeUndefined();
  });
});

describe("theme embed parameter", () => {
  it("names a fixed look only, so other embeds follow the visitor's device", () => {
    expect(withThemeQuery("https://pkspot.app/embedded/events", "dark")).toBe(
      "https://pkspot.app/embedded/events?theme=dark",
    );
    expect(withThemeQuery("https://pkspot.app/embedded/map?showGeolocation=true", "light")).toBe(
      "https://pkspot.app/embedded/map?showGeolocation=true&theme=light",
    );
    expect(withThemeQuery("https://pkspot.app/embedded/events", "system")).toBe(
      "https://pkspot.app/embedded/events",
    );
    expect(withThemeQuery("", "dark")).toBe("");
  });

  it("is what a frame reads back", () => {
    for (const theme of THEME_PREFERENCES) {
      const { search } = new URL(withThemeQuery("https://pkspot.app/embedded/map?area=1,2,3,4", theme));
      expect(framedThemePreference(search)).toBe(theme);
    }
  });

  it("stays in the address of the embed page", () => {
    const params = (theme: ThemePreference) =>
      buildEmbedPageQueryParams({ eventId: "", embedType: "map", language: "auto", theme });
    expect(params("dark")["theme"]).toBe("dark");
    expect(params("system")).not.toHaveProperty("theme");
  });
});

describe("event header", () => {
  it("is kept in the address for the event map, the only embed that has one", () => {
    const params = (embedType: "event" | "event-map", showEventHeader: boolean) =>
      buildEmbedPageQueryParams({ eventId: "jam", embedType, language: "auto", showEventHeader });
    expect(params("event-map", true)).toMatchObject({ showHeader: "true" });
    expect(params("event-map", false)).not.toHaveProperty("showHeader");
    expect(params("event", true)).not.toHaveProperty("showHeader");
  });
});

describe("embed page addresses from before", () => {
  it("opens a community as a map of that community", () => {
    const old = convertToParamMap({ embedType: "community", communitySlug: "basel" });
    expect(readEmbedPageType(old)).toBe("map");
    expect(readEmbedPageMapContent(old)).toBe("community");
  });

  it("opens an address with only an event on that event, and anything else on the default", () => {
    expect(readEmbedPageType(convertToParamMap({ eventId: "swissjam25" }))).toBe("event");
    expect(readEmbedPageType(convertToParamMap({}))).toBeNull();
    expect(readEmbedPageType(convertToParamMap({ embedType: "events", eventId: "swissjam25" }))).toBe("events");
  });
});

describe("map embed settings", () => {
  const map = { content: "all", community: "basel", organization: "wpf", area: "47,7,48,8" } as const;

  it("sends only what the chosen content needs", () => {
    expect(mapEmbedContentParams(map)).toEqual({});
    expect(mapEmbedContentParams({ ...map, content: "community" })).toEqual({ community: "basel" });
    expect(mapEmbedContentParams({ ...map, content: "organization" })).toEqual({ organization: "wpf" });
    expect(mapEmbedContentParams({ ...map, content: "area" })).toEqual({ area: "47,7,48,8" });
    expect(mapEmbedContentParams({ ...map, content: "area", area: "" })).toBeNull();
  });

  it("keeps the settings in the address of the embed page, for the map only", () => {
    const params = (embedType: "map" | "spot", content: "all" | "area") =>
      buildEmbedPageQueryParams({ eventId: "", embedType, language: "auto", map: { ...map, content } });
    expect(params("map", "area")).toMatchObject({ mapContent: "area", area: "47,7,48,8" });
    expect(params("map", "area")).not.toHaveProperty("organization");
    expect(params("map", "all")).not.toHaveProperty("mapContent");
    expect(params("spot", "area")).not.toHaveProperty("mapContent");
  });
});
