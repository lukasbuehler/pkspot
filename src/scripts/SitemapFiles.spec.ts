import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_BYTES,
  MAX_URLS,
  SitemapFileSet,
  StorageXmlWriter,
  type SitemapFileWriter,
} from "../../functions/src/sitemapFiles";
import {
  BASE_URL,
  STATIC_PAGES,
  SUPPORTED_LOCALES,
  generateUrlWithHreflang,
} from "../../functions/src/sitemapXml";
import {
  OBSOLETE_SITEMAP_RETENTION_MS,
  generateSitemap,
  type SitemapSourceDoc,
} from "../../functions/src/sitemapFunctions";
import type {
  SitemapManifest,
  SitemapManifestStore,
} from "../../functions/src/indexNow";

/** Keeps files in memory and records the order in which they became public. */
function memoryStorage(failOn?: string) {
  const published = new Map<string, string>();
  const obsoleteSince = new Map<string, number>();
  const aborted: string[] = [];
  const deleted: string[] = [];
  const open = (name: string): SitemapFileWriter => {
    let content = "";
    return {
      append: async (chunk) => {
        if (name === failOn) throw new Error("upload failed");
        content += chunk;
      },
      close: async () => {
        published.set(name, content);
        // Rewriting a file clears any previous obsolete marker.
        obsoleteSince.delete(name);
      },
      abort: async () => void aborted.push(name),
    };
  };
  const deleteObsoleteFiles = async (
    keepFiles: readonly string[],
    nowMs: number
  ) => {
    const keepSet = new Set(keepFiles);
    const removed: string[] = [];
    for (const name of [...published.keys()]) {
      if (!/^sitemap-[a-z]+-\d+\.xml$/u.test(name) || keepSet.has(name)) {
        continue;
      }
      const sinceMs = obsoleteSince.get(name);
      if (sinceMs === undefined) {
        // Start retention clock when first observed as unreferenced.
        obsoleteSince.set(name, nowMs);
        continue;
      }
      if (nowMs - sinceMs >= OBSOLETE_SITEMAP_RETENTION_MS) {
        published.delete(name);
        obsoleteSince.delete(name);
        deleted.push(name);
        removed.push(name);
      }
    }
    return removed;
  };
  return {
    published,
    aborted,
    deleted,
    open,
    deleteObsoleteFiles,
  };
}

async function* docsFrom<TData>(
  records: {
    id: string;
    data: TData;
    updateTime?: { seconds: number; nanoseconds: number };
  }[]
): AsyncIterable<SitemapSourceDoc<TData>> {
  for (const record of records) {
    yield {
      id: record.id,
      data: () => record.data,
      updateTime: record.updateTime,
    };
  }
}

const page = (path: string) =>
  generateUrlWithHreflang(path, "2026-12-22", "weekly", "0.7");
const locs = (xml: string) =>
  [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);

describe("SitemapFileSet", () => {
  it("splits by URL count, keeps every page once and publishes the index last", async () => {
    const storage = memoryStorage();
    const files = new SitemapFileSet(storage.open, {
      urls: 2 * SUPPORTED_LOCALES.length,
      bytes: 1e6,
    });
    await files.addPage("pages", page("/map"));
    for (let i = 0; i < 5; i++) {
      await files.addPage("spots", page(`/map/spots/s${i}`));
    }
    await files.finish("2026-12-22");

    const names = [
      "sitemap-pages-1.xml",
      "sitemap-spots-1.xml",
      "sitemap-spots-2.xml",
      "sitemap-spots-3.xml",
    ];
    expect([...storage.published.keys()]).toEqual([...names, "sitemap.xml"]);
    expect(locs(storage.published.get("sitemap.xml")!)).toEqual(
      names.map((name) => `${BASE_URL}/${name}`)
    );

    const urls = names.flatMap((name) => {
      const xml = storage.published.get(name)!;
      const document = new DOMParser().parseFromString(xml, "application/xml");
      expect(document.querySelector("parsererror")).toBeNull();
      expect(document.documentElement.localName).toBe("urlset");
      return locs(xml);
    });
    expect(urls).toHaveLength(6 * SUPPORTED_LOCALES.length);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it("starts a new file before the size limit, counting bytes and the closing tag", async () => {
    const storage = memoryStorage();
    const limit = 12_000;
    const files = new SitemapFileSet(storage.open, { urls: 1000, bytes: limit });
    for (let i = 0; i < 6; i++) {
      await files.addPage("spots", page(`/map/spots/zürich-${i}`));
    }
    await files.finish("2026-12-22");

    expect(files.files.length).toBeGreaterThan(1);
    for (const name of files.files) {
      expect(Buffer.byteLength(storage.published.get(name)!)).toBeLessThanOrEqual(
        limit
      );
    }
  });

  it("keeps the old index when a file fails", async () => {
    const storage = memoryStorage("sitemap-spots-1.xml");
    const files = new SitemapFileSet(storage.open);
    await files.addPage("pages", page("/map"));
    const error = await files
      .addPage("spots", page("/map/spots/a"))
      .catch((caught: Error) => caught);
    await files.abort(error as Error);

    expect(storage.published.has("sitemap.xml")).toBe(false);
    expect(storage.aborted).toEqual(["sitemap-spots-1.xml"]);
  });

  it("refuses to reopen a finished group instead of overwriting its file", async () => {
    const files = new SitemapFileSet(memoryStorage().open);
    await files.addPage("pages", page("/map"));
    await files.addPage("spots", page("/map/spots/a"));
    await expect(files.addPage("pages", page("/about"))).rejects.toThrow(
      /already written/u
    );
  });

  it("writes separate pages, communities, events, and spots groups and diffs IndexNow across runs", async () => {
    const storage = memoryStorage();
    let storedManifest: SitemapManifest | null = null;
    const manifestStore: SitemapManifestStore = {
      load: async () => storedManifest,
      save: async (manifest) => {
        storedManifest = manifest;
      },
    };
    const submittedBatches: string[][] = [];
    const submitIndexNow = async (urls: string[]) => {
      submittedBatches.push(urls);
    };

    const day0Ms = Date.parse("2026-12-31T03:00:00Z");
    const run1 = await generateSitemap({
      usersStream: () =>
        docsFrom([
          { id: "lukas", data: { display_name: "Lukas", public_search: true } },
        ]),
      communitiesStream: () =>
        docsFrom([
          {
            id: "ch",
            data: {
              canonicalPath: "/map/communities/switzerland",
              scope: "country",
              sourceMaxUpdatedAt: { seconds: 1706745600, nanoseconds: 0 },
            },
            updateTime: { seconds: 1706745600, nanoseconds: 0 },
          },
          {
            id: "no-date-community",
            data: { preferredSlug: "basel", scope: "locality" },
            updateTime: { seconds: 1706745600, nanoseconds: 0 },
          },
        ]),
      eventsStream: () =>
        docsFrom([
          {
            id: "jam-1",
            data: {
              slug: "city-jam",
              published: true,
              visibility: "public",
              publication_state: "published",
              time_updated: { seconds: 1775001600, nanoseconds: 0 },
            },
          },
        ]),
      spotsStream: () =>
        docsFrom([
          {
            id: "spot-1",
            data: {
              slug: "imax",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              media: [
                {
                  type: "image",
                  isInStorage: true,
                  src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fimax.jpg?alt=media&token=secret",
                },
              ],
            },
          },
          {
            id: "spot-2",
            data: {
              slug: "no-date-spot",
              rating: 4.5,
              num_reviews: 2,
              place_names: { locality: { en: "Liege", de: "Liege" } },
            },
          },
          {
            id: "spot-place-only",
            data: {
              slug: "place-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              address: { locality: "Zurich", country: "Switzerland" },
              place_names: { locality: { en: "Zurich", de: "Zürich" } },
            },
          },
          {
            id: "spot-warning",
            data: {
              slug: "warning-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
            },
          },
        ]),
      openFile: storage.open,
      deleteObsoleteFiles: storage.deleteObsoleteFiles,
      manifestStore,
      submitIndexNow,
      now: "2026-12-31",
      nowMs: day0Ms,
    });

    const expectedFiles = [
      "sitemap-communities-1.xml",
      "sitemap-events-1.xml",
      "sitemap-spots-1.xml",
      "sitemap-pages-1.xml",
    ];
    expect(run1.files).toEqual(expectedFiles);
    expect([...storage.published.keys()]).toEqual([
      ...expectedFiles,
      "sitemap.xml",
    ]);
    expect(locs(storage.published.get("sitemap.xml")!)).toEqual(
      expectedFiles.map((name) => `${BASE_URL}/${name}`)
    );

    // Each group holds only its own entities; unknown lastmod is omitted while /releases keeps its real release date.
    const pagesXml = storage.published.get("sitemap-pages-1.xml")!;
    expect(pagesXml).toContain(`${BASE_URL}/en/map`);
    expect(pagesXml).toContain(`${BASE_URL}/en/u/lukas`);
    expect(pagesXml).not.toContain("/map/communities/");
    expect(pagesXml).not.toContain("/events/city-jam");
    expect(pagesXml).toContain(
      `<loc>${BASE_URL}/en/map</loc>\n    <changefreq>daily</changefreq>`
    );
    expect(pagesXml).toContain(
      `<loc>${BASE_URL}/en/u/lukas</loc>\n    <changefreq>monthly</changefreq>`
    );

    const communitiesXml = storage.published.get("sitemap-communities-1.xml")!;
    expect(communitiesXml).toContain(`${BASE_URL}/en/map/communities/switzerland`);
    expect(communitiesXml).toContain("<lastmod>2024-02-01</lastmod>");
    expect(communitiesXml).toContain(
      `<loc>${BASE_URL}/en/map/communities/basel</loc>\n    <changefreq>weekly</changefreq>`
    );

    const eventsXml = storage.published.get("sitemap-events-1.xml")!;
    expect(eventsXml).toContain(`${BASE_URL}/en/events/city-jam`);
    expect(eventsXml).toContain("<lastmod>2026-04-01</lastmod>");

    const spotsXml = storage.published.get("sitemap-spots-1.xml")!;
    expect(spotsXml).toContain(`${BASE_URL}/en/map/spots/imax`);
    expect(spotsXml).toContain("<lastmod>2024-01-01</lastmod>");
    expect(spotsXml).toContain(
      `<loc>${BASE_URL}/en/map/spots/no-date-spot</loc>\n    <changefreq>weekly</changefreq>`
    );

    // First run initializes baseline without hammering IndexNow.
    expect(run1.indexNow?.mode).toBe("baseline_initialized");
    expect(submittedBatches).toHaveLength(0);

    // Simulate 3 missed nightly runs (+72h): sitemap-events-1.xml is already >48h
    // old when the last event is finally removed, yet it MUST NOT be deleted on
    // this first run because cached indexes could still reference it!
    // Also verify multiple Spots detect photo moderation, rating changes, and
    // localized place updates without touching time_updated.
    const day3Ms = day0Ms + 72 * 60 * 60 * 1000;
    const run2 = await generateSitemap({
      usersStream: () =>
        docsFrom([
          { id: "lukas", data: { display_name: "Lukas", public_search: true } },
        ]),
      communitiesStream: () =>
        docsFrom([
          {
            id: "ch",
            data: {
              canonicalPath: "/map/communities/switzerland",
              scope: "country",
              sourceMaxUpdatedAt: { seconds: 1706745600, nanoseconds: 0 },
            },
            updateTime: { seconds: 1707000000, nanoseconds: 0 },
          },
          {
            id: "no-date-community",
            data: { preferredSlug: "basel", scope: "locality" },
            updateTime: { seconds: 1706745600, nanoseconds: 0 },
          },
        ]),
      eventsStream: () => docsFrom([]),
      spotsStream: () =>
        docsFrom([
          {
            id: "spot-1",
            data: {
              slug: "imax",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              media: [
                {
                  type: "image",
                  isInStorage: true,
                  isReported: true,
                  src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fimax.jpg?alt=media&token=secret",
                },
              ],
            },
          },
          {
            id: "spot-2",
            data: {
              slug: "no-date-spot",
              rating: 4.8,
              num_reviews: 3,
              place_names: { locality: { en: "Liege", de: "Lüttich" } },
            },
          },
          {
            id: "spot-place-only",
            data: {
              slug: "place-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              address: { locality: "Zurich", country: "Switzerland" },
              place_names: { locality: { en: "Zurich", de: "Zürich", fr: "Zurich" } },
            },
          },
          {
            id: "spot-warning",
            data: {
              slug: "warning-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              is_reported: true,
              report_reason: "Temporarily closed",
              public_notice: {
                code: "temporarily_closed",
                severity: "warning",
                message: "Temporarily closed",
                source: "moderator",
              },
            },
          },
          {
            id: "spot-3",
            data: {
              slug: "new-spot",
              time_updated: { seconds: 1776000000, nanoseconds: 0 },
            },
          },
        ]),
      openFile: storage.open,
      deleteObsoleteFiles: storage.deleteObsoleteFiles,
      manifestStore,
      submitIndexNow,
      now: "2027-01-03",
      nowMs: day3Ms,
    });

    expect(run2.files).toEqual([
      "sitemap-communities-1.xml",
      "sitemap-spots-1.xml",
      "sitemap-pages-1.xml",
    ]);
    // Even after missed runs, retention starts when first observed as unreferenced.
    expect(run2.deletedObsoleteFiles).toEqual([]);
    expect(storage.published.has("sitemap-events-1.xml")).toBe(true);
    expect(run2.indexNow?.mode).toBe("submitted");
    expect(run2.indexNow?.addedPages).toBe(1);
    expect(run2.indexNow?.changedPages).toBe(6);
    expect(run2.indexNow?.removedPages).toBe(1);
    expect(submittedBatches).toHaveLength(1);
    expect(submittedBatches[0].sort()).toEqual(
      SUPPORTED_LOCALES.flatMap((locale) => [
        `${BASE_URL}/${locale}/events`,
        `${BASE_URL}/${locale}/map/communities/switzerland`,
        `${BASE_URL}/${locale}/events/city-jam`,
        `${BASE_URL}/${locale}/map/spots/imax`,
        `${BASE_URL}/${locale}/map/spots/no-date-spot`,
        `${BASE_URL}/${locale}/map/spots/place-spot`,
        `${BASE_URL}/${locale}/map/spots/warning-spot`,
        `${BASE_URL}/${locale}/map/spots/new-spot`,
      ]).sort()
    );

    // +48h AFTER becoming unreferenced (Day 5): now safely retired.
    const day5Ms = day3Ms + OBSOLETE_SITEMAP_RETENTION_MS;
    const run3 = await generateSitemap({
      usersStream: () =>
        docsFrom([
          { id: "lukas", data: { display_name: "Lukas", public_search: true } },
        ]),
      communitiesStream: () =>
        docsFrom([
          {
            id: "ch",
            data: {
              canonicalPath: "/map/communities/switzerland",
              scope: "country",
              sourceMaxUpdatedAt: { seconds: 1706745600, nanoseconds: 0 },
            },
            updateTime: { seconds: 1707000000, nanoseconds: 0 },
          },
          {
            id: "no-date-community",
            data: { preferredSlug: "basel", scope: "locality" },
            updateTime: { seconds: 1706745600, nanoseconds: 0 },
          },
        ]),
      eventsStream: () => docsFrom([]),
      spotsStream: () =>
        docsFrom([
          {
            id: "spot-1",
            data: {
              slug: "imax",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              media: [
                {
                  type: "image",
                  isInStorage: true,
                  isReported: true,
                  src: "https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fimax.jpg?alt=media&token=secret",
                },
              ],
            },
          },
          {
            id: "spot-2",
            data: {
              slug: "no-date-spot",
              rating: 4.8,
              num_reviews: 3,
              place_names: { locality: { en: "Liege", de: "Lüttich" } },
            },
          },
          {
            id: "spot-place-only",
            data: {
              slug: "place-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              address: { locality: "Zurich", country: "Switzerland" },
              place_names: { locality: { en: "Zurich", de: "Zürich", fr: "Zurich" } },
            },
          },
          {
            id: "spot-warning",
            data: {
              slug: "warning-spot",
              time_updated: { seconds: 1704067200, nanoseconds: 0 },
              is_reported: true,
              report_reason: "Temporarily closed",
              public_notice: {
                code: "temporarily_closed",
                severity: "warning",
                message: "Temporarily closed",
                source: "moderator",
              },
            },
          },
          {
            id: "spot-3",
            data: {
              slug: "new-spot",
              time_updated: { seconds: 1776000000, nanoseconds: 0 },
            },
          },
        ]),
      openFile: storage.open,
      deleteObsoleteFiles: storage.deleteObsoleteFiles,
      manifestStore,
      submitIndexNow,
      now: "2027-01-05",
      nowMs: day5Ms,
    });

    expect(run3.deletedObsoleteFiles).toEqual(["sitemap-events-1.xml"]);
    expect(storage.published.has("sitemap-events-1.xml")).toBe(false);
    expect(run3.indexNow?.mode).toBe("unchanged");
    expect(submittedBatches).toHaveLength(1);
  });

  it("stays strictly under 50,000 URLs and 50 MB per file with 8 languages and loses zero URLs", async () => {
    const PROTOCOL_MAX_URLS = 50_000;
    const PROTOCOL_MAX_BYTES = 50_000_000;
    const eightLocales = ["en", "de", "fr", "it", "es", "nl", "pt", "ja"] as const;

    const spotCount = 9_000;
    const communityCount = 800;
    const eventCount = 200;
    const userCount = 50;

    interface StreamedFileStats {
      bytes: number;
      urlCount: number;
      startsWithXmlDecl: boolean;
      endsWithRootClose: boolean;
      locs: string[];
    }
    const published = new Map<string, StreamedFileStats>();
    let indexXml = "";

    const openStreamingVerifier = (name: string): SitemapFileWriter => {
      let bytes = 0;
      let urlCount = 0;
      let firstChunk = "";
      let tail = "";
      let remainder = "";
      const fileLocs: string[] = [];

      return {
        append: async (chunk) => {
          if (name === "sitemap.xml") {
            indexXml += chunk;
          }
          bytes += Buffer.byteLength(chunk);
          if (firstChunk.length < 128) {
            firstChunk += chunk.slice(0, 128 - firstChunk.length);
          }
          tail = (tail + chunk).slice(-32);

          const text = remainder + chunk;
          const lastTagClose = text.lastIndexOf(">");
          const complete = lastTagClose >= 0 ? text.slice(0, lastTagClose + 1) : "";
          remainder = lastTagClose >= 0 ? text.slice(lastTagClose + 1) : text;

          for (const match of complete.matchAll(/<loc>([^<]+)<\/loc>/gu)) {
            fileLocs.push(match[1]);
          }
          urlCount += (complete.match(/<url>/gu) ?? []).length;
        },
        close: async () => {
          if (remainder) {
            for (const match of remainder.matchAll(/<loc>([^<]+)<\/loc>/gu)) {
              fileLocs.push(match[1]);
            }
            urlCount += (remainder.match(/<url>/gu) ?? []).length;
          }
          const expectedClose =
            name === "sitemap.xml" ? "</sitemapindex>" : "</urlset>";
          published.set(name, {
            bytes,
            urlCount,
            startsWithXmlDecl: firstChunk.startsWith(
              '<?xml version="1.0" encoding="UTF-8"?>'
            ),
            endsWithRootClose: tail.trimEnd().endsWith(expectedClose),
            locs: fileLocs,
          });
        },
        abort: async () => undefined,
      };
    };

    let storedManifest: SitemapManifest | null = null;
    const result = await generateSitemap({
      locales: eightLocales,
      usersStream: async function* () {
        for (let i = 0; i < userCount; i++) {
          yield {
            id: `user-${i}`,
            data: () => ({ display_name: `User ${i}`, public_search: true }),
          };
        }
      },
      communitiesStream: async function* () {
        for (let i = 0; i < communityCount; i++) {
          yield {
            id: `comm-${i}`,
            data: () => ({
              preferredSlug: `community-${i}`,
              scope: i < 20 ? "country" : "locality",
              sourceMaxUpdatedAt: { seconds: 1735603200 + i, nanoseconds: 0 },
            }),
          };
        }
      },
      eventsStream: async function* () {
        for (let i = 0; i < eventCount; i++) {
          yield {
            id: `event-${i}`,
            data: () => ({
              slug: `parkour-jam-${i}`,
              published: true,
              visibility: "public",
              publication_state: "published",
              time_updated: { seconds: 1767225600 + i, nanoseconds: 0 },
            }),
          };
        }
      },
      spotsStream: async function* () {
        for (let i = 0; i < spotCount; i++) {
          yield {
            id: `spot-${i}`,
            data: () => ({
              slug: `zurich-parkour-spot-${i}`,
              time_updated: { seconds: 1735603200 + i, nanoseconds: 0 },
              media: [
                {
                  type: "image",
                  isInStorage: true,
                  src: `https://firebasestorage.googleapis.com/v0/b/parkour-base-project.appspot.com/o/spot_pictures%2Fspot_${i}.jpg?alt=media`,
                },
              ],
            }),
          };
        }
      },
      openFile: openStreamingVerifier,
      manifestStore: {
        load: async () => storedManifest,
        save: async (manifest) => {
          storedManifest = manifest;
        },
      },
      submitIndexNow: async () => undefined,
      now: "2026-12-31",
    });

    // Multi-file split across all 4 groups, with spots spanning >= 3 files.
    const spotFiles = result.files.filter((name) =>
      name.startsWith("sitemap-spots-")
    );
    expect(spotFiles.length).toBeGreaterThanOrEqual(3);
    expect(result.files).toContain("sitemap-pages-1.xml");
    expect(result.files).toContain("sitemap-communities-1.xml");
    expect(result.files).toContain("sitemap-events-1.xml");

    // Index lists every generated child file and was published last.
    const publishedOrder = [...published.keys()];
    expect(publishedOrder[publishedOrder.length - 1]).toBe("sitemap.xml");
    expect(publishedOrder.slice(0, -1)).toEqual(result.files);
    const indexDoc = new DOMParser().parseFromString(indexXml, "application/xml");
    expect(indexDoc.querySelector("parsererror")).toBeNull();
    expect(locs(indexXml)).toEqual(
      result.files.map((name) => `${BASE_URL}/${name}`)
    );

    // Every child file stays strictly under both protocol limits and internal limits.
    const emittedUrls = new Set<string>();
    let totalEmittedUrls = 0;
    for (const fileName of result.files) {
      const stats = published.get(fileName)!;
      expect(stats.startsWithXmlDecl, fileName).toBe(true);
      expect(stats.endsWithRootClose, fileName).toBe(true);
      expect(stats.urlCount, fileName).toBeGreaterThan(0);
      expect(stats.urlCount, fileName).toBeLessThan(PROTOCOL_MAX_URLS);
      expect(stats.urlCount, fileName).toBeLessThanOrEqual(MAX_URLS);
      expect(stats.bytes, fileName).toBeLessThan(PROTOCOL_MAX_BYTES);
      expect(stats.bytes, fileName).toBeLessThanOrEqual(MAX_BYTES);
      expect(stats.locs.length, fileName).toBe(stats.urlCount);
      for (const loc of stats.locs) {
        emittedUrls.add(loc);
      }
      totalEmittedUrls += stats.locs.length;
    }

    // Exact expected set/count match: zero lost URLs, zero duplicates.
    const expectedPaths = [
      ...STATIC_PAGES.map((p) => p.path),
      ...Array.from({ length: userCount }, (_, i) => `/u/user-${i}`),
      ...Array.from(
        { length: communityCount },
        (_, i) => `/map/communities/community-${i}`
      ),
      ...Array.from({ length: eventCount }, (_, i) => `/events/parkour-jam-${i}`),
      ...Array.from(
        { length: spotCount },
        (_, i) => `/map/spots/zurich-parkour-spot-${i}`
      ),
    ];
    const expectedTotalUrls = expectedPaths.length * eightLocales.length;
    expect(result.totalUrls).toBe(expectedTotalUrls);
    expect(totalEmittedUrls).toBe(expectedTotalUrls);
    expect(emittedUrls.size).toBe(expectedTotalUrls);
    for (const path of expectedPaths) {
      for (const locale of eightLocales) {
        expect(emittedUrls.has(`${BASE_URL}/${locale}${path}`)).toBe(true);
      }
    }
  });
});

describe("StorageXmlWriter", () => {
  const largeChunk = "x".repeat(64 * 1024);

  it("uploads everything, then makes the file public", async () => {
    let stored = "";
    const makePublic = vi.fn(async () => undefined);
    const writer = new StorageXmlWriter({
      createWriteStream: () =>
        new Writable({
          write: (chunk, _encoding, done) => {
            expect(makePublic).not.toHaveBeenCalled();
            stored += String(chunk);
            setTimeout(done);
          },
        }),
      makePublic,
    });
    await writer.append(largeChunk);
    await writer.append("end");
    await writer.close();

    expect(stored).toBe(`${largeChunk}end`);
    expect(makePublic).toHaveBeenCalledOnce();
  });

  it("reports an upload that failed between two writes instead of waiting forever", async () => {
    const stream = new PassThrough();
    const makePublic = vi.fn(async () => undefined);
    const writer = new StorageXmlWriter({
      createWriteStream: () => stream,
      makePublic,
    });
    await writer.append("start");
    stream.destroy(new Error("storage unavailable"));
    await new Promise((resolve) => setTimeout(resolve));

    await expect(writer.append(largeChunk)).rejects.toThrow(
      "storage unavailable"
    );
    await writer.abort(new Error("stop"));
    expect(makePublic).not.toHaveBeenCalled();
  });
});
