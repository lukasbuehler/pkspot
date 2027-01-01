import { PassThrough, Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { SitemapFileSet, StorageXmlWriter, type SitemapFileWriter } from "../../functions/src/sitemapFiles";
import { BASE_URL, generateUrlWithHreflang, SUPPORTED_LOCALES } from "../../functions/src/sitemapXml";

/** Keeps files in memory and records the order in which they became public. */
function memoryStorage(failOn?: string) {
  const published = new Map<string, string>();
  const aborted: string[] = [];
  const open = (name: string): SitemapFileWriter => {
    let content = "";
    return {
      append: async (chunk) => {
        if (name === failOn) throw new Error("upload failed");
        content += chunk;
      },
      close: async () => void published.set(name, content),
      abort: async () => void aborted.push(name),
    };
  };
  return { published, aborted, open };
}

const page = (path: string) => generateUrlWithHreflang(path, "2026-12-22", "weekly", "0.7");
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((match) => match[1]);

describe("SitemapFileSet", () => {
  it("splits by URL count, keeps every page once and publishes the index last", async () => {
    const storage = memoryStorage();
    const files = new SitemapFileSet(storage.open, { urls: 2 * SUPPORTED_LOCALES.length, bytes: 1e6 });
    await files.addPage("pages", page("/map"));
    for (let i = 0; i < 5; i++) await files.addPage("spots", page(`/map/spots/s${i}`));
    await files.finish("2026-12-22");

    const names = ["sitemap-pages-1.xml", "sitemap-spots-1.xml", "sitemap-spots-2.xml", "sitemap-spots-3.xml"];
    expect([...storage.published.keys()]).toEqual([...names, "sitemap.xml"]);
    expect(locs(storage.published.get("sitemap.xml")!)).toEqual(names.map((name) => `${BASE_URL}/${name}`));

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
    for (let i = 0; i < 6; i++) await files.addPage("spots", page(`/map/spots/zürich-${i}`));
    await files.finish("2026-12-22");

    expect(files.files.length).toBeGreaterThan(1);
    for (const name of files.files) {
      expect(Buffer.byteLength(storage.published.get(name)!)).toBeLessThanOrEqual(limit);
    }
  });

  it("keeps the old index when a file fails", async () => {
    const storage = memoryStorage("sitemap-spots-1.xml");
    const files = new SitemapFileSet(storage.open);
    await files.addPage("pages", page("/map"));
    const error = await files.addPage("spots", page("/map/spots/a")).catch((caught: Error) => caught);
    await files.abort(error as Error);

    expect(storage.published.has("sitemap.xml")).toBe(false);
    expect(storage.aborted).toEqual(["sitemap-spots-1.xml"]);
  });

  it("refuses to reopen a finished group instead of overwriting its file", async () => {
    const files = new SitemapFileSet(memoryStorage().open);
    await files.addPage("pages", page("/map"));
    await files.addPage("spots", page("/map/spots/a"));
    await expect(files.addPage("pages", page("/about"))).rejects.toThrow(/already written/u);
  });
});

describe("StorageXmlWriter", () => {
  const largeChunk = "x".repeat(64 * 1024);

  it("uploads everything, then makes the file public", async () => {
    let stored = "";
    const makePublic = vi.fn(async () => undefined);
    const writer = new StorageXmlWriter({
      createWriteStream: () => new Writable({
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
    const writer = new StorageXmlWriter({ createWriteStream: () => stream, makePublic });
    await writer.append("start");
    stream.destroy(new Error("storage unavailable"));
    await new Promise((resolve) => setTimeout(resolve));

    await expect(writer.append(largeChunk)).rejects.toThrow("storage unavailable");
    await writer.abort(new Error("stop"));
    expect(makePublic).not.toHaveBeenCalled();
  });
});
