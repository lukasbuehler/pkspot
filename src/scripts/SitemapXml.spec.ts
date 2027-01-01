import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  DEFAULT_LOCALE,
  STATIC_PAGES,
  SUPPORTED_LOCALES,
  buildCommunitySitemapEntry,
  buildEventSitemapEntry,
  buildSitemapXml,
  buildSpotSitemapEntry,
  buildUserSitemapEntry,
  generateUrlWithHreflang,
} from "../../functions/src/sitemapXml";

describe("sitemapXml", () => {
  it("lists brand images only under the About page", () => {
    const { xml } = buildSitemapXml({ includeStaticPages: true });
    const entries = xml.split("<url>").slice(1);
    const about = entries.find((entry) =>
      entry.includes("<loc>https://pkspot.app/en/about</loc>")
    );
    expect(about).toContain(
      "<image:loc>https://pkspot.app/assets/logos/pkspot/pkspot_logo_stacked_dark.png</image:loc>"
    );
    expect(about).toContain(
      "<image:loc>https://pkspot.app/assets/banner_1200x630.png</image:loc>"
    );
    const others = entries.filter((entry) => !entry.includes("/about</loc>"));
    expect(others.some((entry) => entry.includes("/assets/"))).toBe(false);
  });

  it("lists the Download page in every language", () => {
    const { xml } = buildSitemapXml({ includeStaticPages: true });
    for (const locale of SUPPORTED_LOCALES) {
      expect(xml).toContain(`<loc>${BASE_URL}/${locale}/download</loc>`);
    }
  });

  it("omits lastmod on static pages without a real update date and uses the latest release date on /releases", () => {
    const { xml } = buildSitemapXml({ includeStaticPages: true });
    const entries = xml.split("<url>").slice(1);
    const releases = entries.find((entry) =>
      entry.includes("<loc>https://pkspot.app/en/releases</loc>")
    );
    expect(releases).toMatch(/<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/u);
    const others = entries.filter((entry) => !entry.includes("/releases</loc>"));
    expect(others.some((entry) => entry.includes("<lastmod>"))).toBe(false);
  });

  it("keeps account, auth utility pages, and individual events out of static entries", () => {
    const paths = STATIC_PAGES.map((page) => page.path);
    for (const path of [
      "/account",
      "/sign-in",
      "/sign-up",
      "/forgot-password",
      "/events/swissjam25",
    ]) {
      expect(paths).not.toContain(path);
    }
  });

  it("prefers spot slugs and falls back to the document id, omitting unknown lastmod", () => {
    expect(
      buildSpotSitemapEntry("spot-imax", {
        slug: "imax",
        time_updated: { seconds: 1704067200, nanoseconds: 0 },
      })
    ).toEqual({
      path: "/map/spots/imax",
      lastmod: "2024-01-01",
      changefreq: "weekly",
      priority: "0.9",
    });

    expect(buildSpotSitemapEntry("spot-dame-du-lac", {})).toEqual({
      path: "/map/spots/spot-dame-du-lac",
      changefreq: "weekly",
      priority: "0.8",
    });
  });

  it("uses the canonical community path ahead of the preferred slug fallback", () => {
    expect(
      buildCommunitySitemapEntry({
        canonicalPath: "/map/communities/lausanne",
        preferredSlug: "lausanne-old",
        scope: "locality",
        sourceMaxUpdatedAt: { seconds: 1706745600, nanoseconds: 0 },
      })
    ).toEqual({
      path: "/map/communities/lausanne",
      lastmod: "2024-02-01",
      changefreq: "weekly",
      priority: "0.7",
    });

    expect(
      buildCommunitySitemapEntry({
        preferredSlug: "switzerland",
        scope: "country",
      })
    ).toEqual({
      path: "/map/communities/switzerland",
      changefreq: "weekly",
      priority: "0.8",
    });

    expect(
      buildCommunitySitemapEntry({
        canonicalPath: "/map/communities/draft-page",
        published: false,
      })
    ).toBeNull();
  });

  it("normalizes absolute app canonical URLs before adding sitemap entries", () => {
    expect(
      buildCommunitySitemapEntry({
        canonicalPath: "https://origin.pkspot.app/de/map/community/zurich",
        scope: "locality",
      })
    ).toEqual({
      path: "/map/communities/zurich",
      changefreq: "weekly",
      priority: "0.7",
    });

    expect(
      buildEventSitemapEntry("fallback-event", {
        canonicalPath: "https://origin.pkspot.app/en/events/city-jam",
      })
    ).toEqual({
      path: "/events/city-jam",
      changefreq: "weekly",
      priority: "0.7",
    });
  });

  it("includes only explicitly searchable public profiles and omits unknown lastmod", () => {
    expect(
      buildUserSitemapEntry("lukas", {
        display_name: "Lukas",
        public_search: true,
      })
    ).toEqual({
      path: "/u/lukas",
      changefreq: "monthly",
      priority: "0.4",
    });

    expect(
      buildUserSitemapEntry("not-searchable", {
        display_name: "Hidden",
        public_search: false,
      })
    ).toBeNull();

    expect(
      buildUserSitemapEntry("private-user", { display_name: "   " })
    ).toBeNull();
  });

  it("uses event slugs and skips draft events", () => {
    expect(
      buildEventSitemapEntry("fallback-event", {
        startDate: { seconds: 1772323200, nanoseconds: 0 },
      })
    ).toEqual({
      path: "/events/fallback-event",
      lastmod: "2026-03-01",
      changefreq: "weekly",
      priority: "0.7",
    });

    expect(
      buildEventSitemapEntry("ignored-draft", {
        slug: "ignored-draft",
        status: "draft",
      })
    ).toBeNull();

    expect(
      buildEventSitemapEntry("slug-event", {
        slug: "city-jam",
        canonicalPath: "/events/canonical-city-jam",
        updatedAt: { seconds: 1775001600, nanoseconds: 0 },
      })
    ).toEqual({
      path: "/events/canonical-city-jam",
      lastmod: "2026-04-01",
      changefreq: "weekly",
      priority: "0.7",
    });
  });

  it("omits <lastmod> cleanly in generated XML when undefined and emits it when known", () => {
    const withoutLastmod = generateUrlWithHreflang(
      "/about",
      undefined,
      "monthly",
      "0.7"
    );
    expect(withoutLastmod).not.toContain("<lastmod>");
    expect(withoutLastmod).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/about</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.7</priority>`
    );

    const withLastmod = generateUrlWithHreflang(
      "/map/spots/imax",
      "2024-01-01",
      "weekly",
      "0.9"
    );
    expect(withLastmod).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/map/spots/imax</loc>\n    <lastmod>2024-01-01</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>`
    );
  });

  it("builds sitemap XML with spot, community, and Firestore event URLs using preferred paths", () => {
    const { xml, stats } = buildSitemapXml({
      spots: [
        {
          id: "spot-imax",
          data: {
            slug: "imax",
            time_updated: { seconds: 1704067200, nanoseconds: 0 },
          },
        },
        {
          id: "spot-dame-du-lac",
          data: {
            slug: "dame-du-lac",
          },
        },
      ],
      users: [
        {
          id: "lukas",
          data: { display_name: "Lukas", public_search: true },
        },
        {
          id: "private-user",
          data: { display_name: "", public_search: true },
        },
      ],
      communities: [
        {
          id: "lausanne",
          data: {
            canonicalPath: "/map/communities/lausanne",
            preferredSlug: "lausanne-old",
            scope: "locality",
            sourceMaxUpdatedAt: { seconds: 1706745600, nanoseconds: 0 },
          },
        },
        {
          id: "switzerland",
          data: {
            preferredSlug: "switzerland",
            scope: "country",
          },
        },
      ],
      events: [
        {
          id: "city-jam",
          data: {
            slug: "city-jam",
            canonicalPath: "https://origin.pkspot.app/en/events/city-jam",
            updatedAt: { seconds: 1775001600, nanoseconds: 0 },
          },
        },
        {
          id: "root-events-duplicate",
          data: {
            canonicalPath: "/events",
            updatedAt: { seconds: 1775001600, nanoseconds: 0 },
          },
        },
      ],
    });

    expect(xml).toContain(`${BASE_URL}/en/map/spots/imax`);
    expect(xml).toContain(`${BASE_URL}/de/map/spots/dame-du-lac`);
    expect(xml).not.toContain(`${BASE_URL}/de-CH/`);
    expect(xml).toContain(`${BASE_URL}/en/u/lukas`);
    expect(xml).not.toContain(`${BASE_URL}/en/u/private-user`);
    expect(xml).toContain(`${BASE_URL}/en/map/communities/lausanne`);
    expect(xml).not.toContain(`${BASE_URL}/en/map/communities/lausanne-old`);
    expect(xml).toContain(`${BASE_URL}/en/map/communities/switzerland`);
    expect(xml).toContain(`${BASE_URL}/en/events/city-jam`);
    expect(xml).not.toContain("origin.pkspot.app");
    expect(
      xml.match(/https:\/\/pkspot\.app\/en\/events(?=["<])/g)
    )?.toHaveLength(SUPPORTED_LOCALES.length * 2 + 1);

    // Real timestamps are emitted as <lastmod>; missing timestamps omit <lastmod>.
    expect(xml).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/map/spots/imax</loc>\n    <lastmod>2024-01-01</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>`
    );
    expect(xml).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/map/spots/dame-du-lac</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>`
    );
    expect(xml).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/map/communities/lausanne</loc>\n    <lastmod>2024-02-01</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.7</priority>`
    );
    expect(xml).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/map/communities/switzerland</loc>\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>`
    );
    expect(xml).toContain(
      `<loc>${BASE_URL}/${DEFAULT_LOCALE}/u/lukas</loc>\n    <changefreq>monthly</changefreq>\n    <priority>0.4</priority>`
    );
    expect(xml).toContain(
      `hreflang="x-default" href="${BASE_URL}/${DEFAULT_LOCALE}/map/spots/imax"`
    );

    expect(stats).toEqual({
      staticPageCount: STATIC_PAGES.length,
      spotCount: 2,
      userCount: 1,
      communityCount: 2,
      eventCount: 1,
      slugCount: 2,
      totalUrls:
        (STATIC_PAGES.length + 2 + 1 + 2 + 1) * SUPPORTED_LOCALES.length,
    });
  });
});

describe("crawler privacy and photos", () => {
  it("includes first-party photos in every localized Spot entry, but never reported/intake/external media", () => {
    const { xml } = buildSitemapXml({
      includeStaticPages: false,
      spots: [
        {
          id: "photo-spot",
          data: {
            media: [
              {
                type: "image",
                isInStorage: true,
                src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fphoto.jpg?alt=media&token=private",
              },
              {
                type: "image",
                isInStorage: true,
                isReported: true,
                src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fhidden.jpg?alt=media",
              },
              {
                type: "image",
                isInStorage: true,
                src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/media_intake%2Fpending.jpg?alt=media",
              },
              {
                type: "image",
                isInStorage: false,
                src: "https://external.example/photo.jpg",
              },
            ],
          },
        },
      ],
    });
    expect(xml.match(/<image:image>/g)).toHaveLength(SUPPORTED_LOCALES.length);
    expect(xml).toContain("photo_800x800.jpg?alt=media");
    expect(xml).not.toMatch(/token=|hidden.jpg|pending.jpg|external.example/);
  });

  it("excludes unlisted and private sessions even when published", () => {
    for (const visibility of ["private", "unlisted"]) {
      expect(
        buildEventSitemapEntry("session", { published: true, visibility })
      ).toBeNull();
    }
  });
});
