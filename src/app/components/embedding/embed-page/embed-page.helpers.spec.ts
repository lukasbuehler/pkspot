// @vitest-environment node
import { convertToParamMap } from "@angular/router";
import { describe, expect, it } from "vitest";
import {
  buildEmbedPageQueryParams,
  embedCreditTextForLanguage,
  eventCommunitiesAfterSelection,
  normalizeEmbedLanguage,
  readEmbedPageEventId,
  readEmbedPageLanguage,
  readEmbedPageType,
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

  it("normalizes locale variants for embed credit text", () => {
    expect(normalizeEmbedLanguage("fr-CH")).toBe("fr");
    expect(normalizeEmbedLanguage("pt-BR")).toBe("en");
    expect(normalizeEmbedLanguage("de-CH")).toBe("de");
    expect(embedCreditTextForLanguage("de-CH").dataByLabel).toBe(
      "Eventdaten von",
    );
  });

  it("keeps every community of a restored embed URL when the picker restores the first", () => {
    const restored = ["locality:ch:zh:zuerich", "locality:ch:be:bern"];
    expect(eventCommunitiesAfterSelection(restored, "locality:ch:zh:zuerich")).toBe(restored);
    expect(eventCommunitiesAfterSelection(restored, "country:ch")).toEqual(["country:ch"]);
    expect(eventCommunitiesAfterSelection(restored, "")).toEqual([]);
  });
});
