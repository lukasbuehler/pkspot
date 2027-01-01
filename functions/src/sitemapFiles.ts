import { once } from "node:events";
import type { Writable } from "node:stream";
import { BASE_URL, buildSitemapHeader, SUPPORTED_LOCALES } from "./sitemapXml";

/** Limits of the sitemap protocol are 50,000 URLs and 50 MB per file. */
export const MAX_URLS = 30_000;
export const MAX_BYTES = 40 * 1024 * 1024;
const FOOTER = "</urlset>";
const XML_BUFFER_TARGET_BYTES = 64 * 1024;

export interface SitemapFileWriter {
  append(chunk: string): Promise<void>;
  /** Resolves once the file is stored and public. */
  close(): Promise<void>;
  abort(error: Error): Promise<void>;
}

/** The part of a Cloud Storage file that a sitemap upload needs. */
interface StorageFile {
  createWriteStream(options: {
    resumable: boolean;
    metadata: { contentType: string; cacheControl: string };
  }): Writable;
  makePublic(): Promise<unknown>;
}

/** Uploads one public sitemap file, buffering small chunks. */
export class StorageXmlWriter implements SitemapFileWriter {
  private buffer = "";
  private readonly writeStream: Writable;
  private readonly uploaded: Promise<void>;

  constructor(
    private readonly file: StorageFile,
    cacheControl = "public, max-age=86400",
  ) {
    this.writeStream = file.createWriteStream({
      resumable: false,
      metadata: {
        contentType: "application/xml",
        cacheControl,
      },
    });
    this.uploaded = new Promise<void>((resolve, reject) => {
      this.writeStream.on("finish", resolve);
      this.writeStream.on("error", reject);
    });
    // Awaited in flush() and close(); a failure in between must not crash the process.
    this.uploaded.catch(() => undefined);
  }

  async append(chunk: string): Promise<void> {
    this.buffer += chunk;
    if (this.buffer.length >= XML_BUFFER_TARGET_BYTES) {
      await this.flush();
    }
  }

  async close(): Promise<void> {
    await this.flush();
    this.writeStream.end();
    await this.uploaded;
    await this.file.makePublic();
  }

  async abort(error: Error): Promise<void> {
    this.writeStream.destroy(error);
    await this.uploaded.catch(() => undefined);
  }

  private async flush(): Promise<void> {
    if (!this.buffer) {
      return;
    }

    if (!this.writeStream.write(this.buffer)) {
      // A stream that already failed never drains, but `uploaded` has the error.
      await Promise.race([once(this.writeStream, "drain"), this.uploaded]);
    }
    this.buffer = "";
  }
}

/**
 * Writes sitemap entries into as many files as the protocol limits need, then
 * `sitemap.xml` as the index that lists them. The index comes last, so it never
 * points to a file that is not there yet.
 *
 * The files are listed under pkspot.app, which redirects them to Storage: an
 * index may only list sitemaps of its own site.
 */
export class SitemapFileSet {
  readonly files: string[] = [];
  private current: {
    group: string;
    number: number;
    urls: number;
    bytes: number;
    writer: SitemapFileWriter;
  } | null = null;

  constructor(
    private readonly openFile: (name: string) => SitemapFileWriter,
    private readonly limits: {
      urls: number;
      bytes: number;
      urlsPerPage?: number;
    } = { urls: MAX_URLS, bytes: MAX_BYTES },
  ) {}

  /**
   * Adds the entries of one page, one per language. Pages of a group must come
   * one after another: only one file is open at a time.
   */
  async addPage(
    group: string,
    xml: string,
    urls = this.limits.urlsPerPage ?? SUPPORTED_LOCALES.length,
  ): Promise<void> {
    const bytes = Buffer.byteLength(xml);
    const full = this.current !== null &&
      (this.current.urls + urls > this.limits.urls ||
        this.current.bytes + bytes > this.limits.bytes);
    if (!this.current || this.current.group !== group || full) {
      const number = this.current?.group === group ? this.current.number + 1 : 1;
      await this.closeCurrent();
      const name = `sitemap-${group}-${number}.xml`;
      if (this.files.includes(name)) throw new Error(`${name} is already written`);
      const header = buildSitemapHeader();
      this.current = {
        group,
        number,
        urls: 0,
        bytes: Buffer.byteLength(header) + FOOTER.length,
        writer: this.openFile(name),
      };
      this.files.push(name);
      await this.current.writer.append(header);
    }
    this.current.urls += urls;
    this.current.bytes += bytes;
    await this.current.writer.append(xml);
  }

  /** Closes the last file and publishes the index. */
  async finish(lastmod: string): Promise<void> {
    await this.closeCurrent();
    const index = this.openFile("sitemap.xml");
    try {
      await index.append(buildSitemapIndexXml(this.files, lastmod));
      await index.close();
    } catch (error) {
      await index.abort(error as Error);
      throw error;
    }
  }

  /** Drops the open file; the previous index stays in place. */
  async abort(error: Error): Promise<void> {
    await this.current?.writer.abort(error);
    this.current = null;
  }

  private async closeCurrent(): Promise<void> {
    if (!this.current) return;
    await this.current.writer.append(FOOTER);
    await this.current.writer.close();
    this.current = null;
  }
}

export function buildSitemapIndexXml(files: readonly string[], lastmod: string): string {
  const entries = files.map((name) => `  <sitemap>
    <loc>${BASE_URL}/${name}</loc>
    <lastmod>${lastmod}</lastmod>
  </sitemap>
`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries}</sitemapindex>`;
}
