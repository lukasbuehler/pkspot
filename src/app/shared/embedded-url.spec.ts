// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildUnembeddedUrlFromHref } from "./embedded-url";

describe("buildUnembeddedUrlFromHref", () => {
  it("opens the real map rather than a nonexistent results page", () => {
    expect(buildUnembeddedUrlFromHref("https://pkspot.app/de/embedded/results?refs=test&showMap=false", { includeEmbedCtaUtm: false })).toBe("https://pkspot.app/de/map");
  });
  it.each([
    ["embedded/map?community=basel&showGeolocation=false", "map/communities/basel"],
    ["embedded/map?organization=wpf&showSatelliteToggle=true", "organizations/wpf"],
    ["embedded/map?area=47,7,48,8", "map"],
    ["embedded/map", "map"],
    ["embedded/map/?community=basel", "map/communities/basel"],
    ["embedded/map/?organization=wpf", "organizations/wpf"],
    ["embedded/map/?area=47,7,48,8", "map"],
    ["embedded/results/?refs=test", "map"],
    ["embedded/events/swissjam26/map?community=basel", "events/swissjam26/map?community=basel"],
  ])("opens the page that shows the same as %s", (embed, page) => {
    expect(buildUnembeddedUrlFromHref(`https://pkspot.app/de/${embed}`, { includeEmbedCtaUtm: false }))
      .toBe(`https://pkspot.app/de/${page}`);
  });
  it("removes embedded path segment and embed-only header query", () => {
    expect(
      buildUnembeddedUrlFromHref(
        "https://pkspot.app/en/embedded/events/swissjam26?showHeader=false"
      )
    ).toBe(
      "https://pkspot.app/en/events/swissjam26?utm_source=pkspot_embed&utm_medium=embed_cta&utm_campaign=open_on_pkspot&utm_content=bottom_banner"
    );
  });

  it("preserves existing event parameters while replacing CTA attribution", () => {
    expect(
      buildUnembeddedUrlFromHref(
        "https://pkspot.app/embedded/events/wpf-camp/map?foo=bar&utm_source=old#spots"
      )
    ).toBe(
      "https://pkspot.app/events/wpf-camp/map?foo=bar&utm_source=pkspot_embed&utm_medium=embed_cta&utm_campaign=open_on_pkspot&utm_content=bottom_banner#spots"
    );
  });

  it("matches showHeader case-insensitively", () => {
    expect(
      buildUnembeddedUrlFromHref(
        "https://pkspot.app/embedded/events/wpf-camp?ShowHeader=true"
      )
    ).toBe(
      "https://pkspot.app/events/wpf-camp?utm_source=pkspot_embed&utm_medium=embed_cta&utm_campaign=open_on_pkspot&utm_content=bottom_banner"
    );
  });

  it("leaves out the look and the insets of the frame", () => {
    expect(
      buildUnembeddedUrlFromHref(
        "https://pkspot.app/embedded/events?country=ch&theme=dark&safe-area=59,0,34,0",
        { includeEmbedCtaUtm: false },
      ),
    ).toBe("https://pkspot.app/events?country=ch");
  });

  it("can build a clean attribution link without CTA tracking", () => {
    expect(
      buildUnembeddedUrlFromHref(
        "https://pkspot.app/embedded/events/wpf-camp?showHeader=false",
        { includeEmbedCtaUtm: false },
      ),
    ).toBe("https://pkspot.app/events/wpf-camp");
  });
});
