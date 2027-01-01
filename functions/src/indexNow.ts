import { createHash } from "node:crypto";
import { BASE_URL, SUPPORTED_LOCALES } from "./sitemapXml";

export const INDEXNOW_KEY = "82fdb2d7e4c14ed3b16a03f9fe6d3295";
export const INDEXNOW_KEY_LOCATION = `${BASE_URL}/${INDEXNOW_KEY}.txt`;
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
export const INDEXNOW_BATCH_SIZE = 10000;
export const SITEMAP_MANIFEST_PATH = "internal/sitemap-indexnow-manifest.json";

const INDEXNOW_HOST = new URL(BASE_URL).hostname;

type PartialLocaleMap = Record<string, Record<string, string | null>>;

export interface SitemapManifest {
  version: 1;
  locales: string[];
  pages: Record<string, string>;
  /**
   * Per-locale overrides for paths whose acknowledged fingerprint differs from
   * `pages[path]` after a partial multi-batch failure:
   * - string: that locale acknowledged `path` at this fingerprint.
   * - null: that locale acknowledged removal of `path`.
   * Omitted once every batch completes cleanly.
   */
  partialLocalePages?: PartialLocaleMap;
  /**
   * Write-ahead record of a batch persisted immediately before calling
   * IndexNow. If the function times out or a post-submit Storage save fails,
   * the next run reconciles these uncertain transitions even if the page was
   * rolled back or removed in the meantime.
   */
  inFlightLocalePages?: PartialLocaleMap;
}

export interface SitemapManifestStore {
  load(): Promise<SitemapManifest | null>;
  save(manifest: SitemapManifest): Promise<void>;
}

export interface IndexNowDiffResult {
  urls: string[];
  addedPages: number;
  changedPages: number;
  removedPages: number;
  addedLocales: string[];
  removedLocales: string[];
}

export interface IndexNowSyncResult {
  mode: "baseline_initialized" | "unchanged" | "submitted";
  submittedUrls: number;
  addedPages: number;
  changedPages: number;
  removedPages: number;
  addedLocales: string[];
  removedLocales: string[];
}

interface ManifestStorageFile {
  download(): Promise<[Buffer]>;
  save(
    data: string | Buffer,
    options?: {
      resumable?: boolean;
      metadata?: { contentType?: string; cacheControl?: string };
    }
  ): Promise<void>;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entryValue]) => `${JSON.stringify(key)}:${stableJson(entryValue)}`)
    .join(",")}}`;
}

/**
 * Produces a short deterministic digest for structured public metadata (such as
 * localized place names, address fields, warnings, or listings) without storing
 * raw payloads.
 */
export function hashStableValue(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const serialized = stableJson(value);
  if (serialized === "{}" || serialized === "[]") {
    return undefined;
  }
  return createHash("sha256").update(serialized).digest("hex").slice(0, 16);
}

export function buildLocalizedIndexNowUrls(
  path: string,
  locales: readonly string[] = SUPPORTED_LOCALES
): string[] {
  return locales.map((locale) => `${BASE_URL}/${locale}${path}`);
}

/**
 * Produces a deterministic fingerprint for a sitemap page from its known
 * timestamps/revisions and any published public image URLs (never tokens).
 */
export function buildPageFingerprint(
  revisions: ReadonlyArray<string | undefined>,
  images: readonly string[] = []
): string {
  const parts = revisions
    .map((value) => value?.trim() ?? "")
    .filter((value) => value.length > 0);
  if (images.length > 0) {
    const normalizedImages = Array.from(new Set(images)).sort();
    const digest = createHash("sha256")
      .update(normalizedImages.join("\n"))
      .digest("hex")
      .slice(0, 16);
    parts.push(`img:${digest}`);
  }
  return parts.join("|");
}

export function createSitemapManifest(
  pages: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
  locales: readonly string[] = SUPPORTED_LOCALES
): SitemapManifest {
  const normalizedPages: Record<string, string> = Object.create(null);
  const entries =
    pages instanceof Map ? pages.entries() : Object.entries(pages);
  for (const [path, fingerprint] of entries) {
    normalizedPages[path] = fingerprint;
  }
  return {
    version: 1,
    locales: Array.from(new Set(locales)),
    pages: normalizedPages,
  };
}

function acknowledgedFingerprint(
  manifest: SitemapManifest,
  prevLocaleSet: ReadonlySet<string>,
  locale: string,
  path: string
): string | null {
  const overrides = manifest.partialLocalePages?.[locale];
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, path)) {
    return overrides[path];
  }
  if (
    prevLocaleSet.has(locale) &&
    Object.prototype.hasOwnProperty.call(manifest.pages, path)
  ) {
    return manifest.pages[path];
  }
  return null;
}

function hasInFlightTransition(
  manifest: SitemapManifest,
  locale: string,
  path: string
): boolean {
  const overrides = manifest.inFlightLocalePages?.[locale];
  return Boolean(
    overrides && Object.prototype.hasOwnProperty.call(overrides, path)
  );
}

interface LocalizedTransition {
  locale: string;
  path: string;
  url: string;
  nextFingerprint: string | null;
}

interface ComputedManifestDiff extends IndexNowDiffResult {
  prevLocales: string[];
  prevLocaleSet: Set<string>;
  transitions: LocalizedTransition[];
}

function computeManifestDiff(
  previous: SitemapManifest,
  current: SitemapManifest
): ComputedManifestDiff {
  const prevLocales = Array.from(new Set(previous.locales));
  const currLocales = Array.from(new Set(current.locales));
  const prevLocaleSet = new Set(prevLocales);
  const currLocaleSet = new Set(currLocales);
  const addedLocales = currLocales.filter((locale) => !prevLocaleSet.has(locale));
  const removedLocales = prevLocales.filter((locale) => !currLocaleSet.has(locale));
  const commonLocales = currLocales.filter((locale) => prevLocaleSet.has(locale));

  const allLocales = Array.from(
    new Set([
      ...prevLocales,
      ...currLocales,
      ...Object.keys(previous.partialLocalePages ?? {}),
      ...Object.keys(previous.inFlightLocalePages ?? {}),
    ])
  );
  const allPaths = new Set<string>([
    ...Object.keys(previous.pages),
    ...Object.keys(current.pages),
  ]);
  for (const map of [previous.partialLocalePages, previous.inFlightLocalePages]) {
    for (const overrides of Object.values(map ?? {})) {
      for (const path of Object.keys(overrides)) {
        allPaths.add(path);
      }
    }
  }

  let addedPages = 0;
  let changedPages = 0;
  let removedPages = 0;
  const transitions: LocalizedTransition[] = [];

  for (const path of allPaths) {
    const hasCurrentPage = Object.prototype.hasOwnProperty.call(
      current.pages,
      path
    );
    const currentFp = hasCurrentPage ? current.pages[path] : null;
    const wasAcknowledged = allLocales.some(
      (locale) =>
        acknowledgedFingerprint(previous, prevLocaleSet, locale, path) !== null
    );
    const wasInFlightPresent = allLocales.some((locale) => {
      const inFlight = previous.inFlightLocalePages?.[locale];
      return Boolean(
        inFlight &&
          Object.prototype.hasOwnProperty.call(inFlight, path) &&
          inFlight[path] !== null
      );
    });
    const isNowPresent = hasCurrentPage && currLocales.length > 0;

    if (!wasAcknowledged && isNowPresent) {
      addedPages += 1;
    } else if ((wasAcknowledged || wasInFlightPresent) && !isNowPresent) {
      removedPages += 1;
    } else if (
      wasAcknowledged &&
      isNowPresent &&
      commonLocales.some(
        (locale) =>
          acknowledgedFingerprint(previous, prevLocaleSet, locale, path) !==
            currentFp || hasInFlightTransition(previous, locale, path)
      )
    ) {
      changedPages += 1;
    }

    for (const locale of allLocales) {
      const prevFp = acknowledgedFingerprint(previous, prevLocaleSet, locale, path);
      const nextFp = currLocaleSet.has(locale) ? currentFp : null;
      if (prevFp !== nextFp || hasInFlightTransition(previous, locale, path)) {
        transitions.push({
          locale,
          path,
          url: `${BASE_URL}/${locale}${path}`,
          nextFingerprint: nextFp,
        });
      }
    }
  }

  return {
    urls: transitions.map((item) => item.url),
    addedPages,
    changedPages,
    removedPages,
    addedLocales,
    removedLocales,
    prevLocales,
    prevLocaleSet,
    transitions,
  };
}

/**
 * Computes only the localized URLs that are new, updated, or removed compared
 * to the previous sitemap manifest (including added/removed locales and any
 * uncertain in-flight transitions).
 */
export function diffSitemapManifests(
  previous: SitemapManifest,
  current: SitemapManifest
): IndexNowDiffResult {
  const {
    urls,
    addedPages,
    changedPages,
    removedPages,
    addedLocales,
    removedLocales,
  } = computeManifestDiff(previous, current);
  return {
    urls,
    addedPages,
    changedPages,
    removedPages,
    addedLocales,
    removedLocales,
  };
}

function isStorageNotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const err = error as { code?: unknown; status?: unknown };
  return err.code === 404 || err.code === "404" || err.status === 404;
}

function parsePartialLocaleMap(raw: unknown): PartialLocaleMap | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const result: PartialLocaleMap = Object.create(null);
  for (const [locale, rawEntries] of Object.entries(
    raw as Record<string, unknown>
  )) {
    if (
      typeof rawEntries !== "object" ||
      rawEntries === null ||
      Array.isArray(rawEntries)
    ) {
      return null;
    }
    const localeEntries: Record<string, string | null> = Object.create(null);
    for (const [path, value] of Object.entries(
      rawEntries as Record<string, unknown>
    )) {
      if (value !== null && typeof value !== "string") {
        return null;
      }
      localeEntries[path] = value;
    }
    if (Object.keys(localeEntries).length > 0) {
      result[locale] = localeEntries;
    }
  }
  return result;
}

export function parseSitemapManifest(raw: string): SitemapManifest | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const candidate = parsed as Record<string, unknown>;
    if (candidate["version"] !== 1 || !Array.isArray(candidate["locales"])) {
      return null;
    }
    const locales = candidate["locales"];
    if (
      !locales.every(
        (locale): locale is string =>
          typeof locale === "string" && locale.trim().length > 0
      )
    ) {
      return null;
    }
    const rawPages = candidate["pages"];
    if (
      typeof rawPages !== "object" ||
      rawPages === null ||
      Array.isArray(rawPages)
    ) {
      return null;
    }
    const pages: Record<string, string> = Object.create(null);
    for (const [path, fingerprint] of Object.entries(
      rawPages as Record<string, unknown>
    )) {
      if (typeof fingerprint !== "string") {
        return null;
      }
      pages[path] = fingerprint;
    }

    let partialLocalePages: PartialLocaleMap | undefined;
    if (candidate["partialLocalePages"] !== undefined) {
      const parsedPartial = parsePartialLocaleMap(
        candidate["partialLocalePages"]
      );
      if (!parsedPartial) {
        return null;
      }
      partialLocalePages = parsedPartial;
    }

    let inFlightLocalePages: PartialLocaleMap | undefined;
    if (candidate["inFlightLocalePages"] !== undefined) {
      const parsedInFlight = parsePartialLocaleMap(
        candidate["inFlightLocalePages"]
      );
      if (!parsedInFlight) {
        return null;
      }
      inFlightLocalePages = parsedInFlight;
    }

    return {
      version: 1,
      locales: Array.from(new Set(locales)),
      pages,
      ...(partialLocalePages && Object.keys(partialLocalePages).length > 0
        ? { partialLocalePages }
        : {}),
      ...(inFlightLocalePages && Object.keys(inFlightLocalePages).length > 0
        ? { inFlightLocalePages }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Persists the private IndexNow diff manifest in Cloud Storage. Never call
 * `makePublic()` on this file: it is internal state for the nightly job.
 */
export class StorageSitemapManifestStore implements SitemapManifestStore {
  constructor(private readonly file: ManifestStorageFile) {}

  async load(): Promise<SitemapManifest | null> {
    let buffer: Buffer;
    try {
      [buffer] = await this.file.download();
    } catch (error) {
      if (isStorageNotFoundError(error)) {
        return null;
      }
      throw error;
    }

    const parsed = parseSitemapManifest(buffer.toString("utf8"));
    if (!parsed) {
      console.warn(
        `Invalid sitemap manifest at ${SITEMAP_MANIFEST_PATH}; resetting baseline.`
      );
      return null;
    }
    return parsed;
  }

  async save(manifest: SitemapManifest): Promise<void> {
    await this.file.save(JSON.stringify(manifest), {
      resumable: false,
      metadata: {
        contentType: "application/json; charset=utf-8",
        cacheControl: "no-store",
      },
    });
  }
}

function chunkItems<T>(items: T[], batchSize = INDEXNOW_BATCH_SIZE): T[][] {
  const chunks: T[][] = [];

  for (let index = 0; index < items.length; index += batchSize) {
    chunks.push(items.slice(index, index + batchSize));
  }

  return chunks;
}

function uniqueUrls(urls: string[]): string[] {
  return Array.from(new Set(urls));
}

export async function submitUrlsToIndexNow(
  urls: string[],
  fetchFn: typeof fetch = fetch
): Promise<void> {
  const uniqueUrlList = uniqueUrls(urls);
  if (uniqueUrlList.length === 0) {
    return;
  }

  for (const urlList of chunkItems(uniqueUrlList)) {
    const response = await fetchFn(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        host: INDEXNOW_HOST,
        key: INDEXNOW_KEY,
        keyLocation: INDEXNOW_KEY_LOCATION,
        urlList,
      }),
    });

    if (!response.ok) {
      const responseText = await response.text();
      throw new Error(
        `IndexNow submission failed with ${response.status}: ${responseText}`
      );
    }
  }
}

function compactPartialLocaleMap(
  map: PartialLocaleMap
): PartialLocaleMap | undefined {
  const compacted: PartialLocaleMap = Object.create(null);
  let hasAny = false;
  for (const [locale, entries] of Object.entries(map)) {
    const keys = Object.keys(entries);
    if (keys.length === 0) {
      continue;
    }
    const copy: Record<string, string | null> = Object.create(null);
    for (const key of keys) {
      copy[key] = entries[key];
    }
    compacted[locale] = copy;
    hasAny = true;
  }
  return hasAny ? compacted : undefined;
}

/**
 * Diffs the current sitemap pages against the stored manifest and submits only
 * changed/new/removed localized URLs to IndexNow in bounded batches.
 *
 * - On first run (or after corrupt state), saves the baseline manifest without
 *   submitting the entire site.
 * - Persists a write-ahead `inFlightLocalePages` intent before calling IndexNow
 *   so Storage failures, timeouts, or mid-run rollbacks never drop removals.
 * - Checkpoints acknowledged batches with exact per-(locale, path) fingerprints
 *   in O(N) time without quadratic map scans.
 */
export async function syncIndexNowWithManifest(
  store: SitemapManifestStore,
  current: SitemapManifest,
  submit: (urls: string[]) => Promise<void> = submitUrlsToIndexNow,
  batchSize = INDEXNOW_BATCH_SIZE
): Promise<IndexNowSyncResult> {
  const previous = await store.load();
  if (!previous) {
    await store.save(current);
    return {
      mode: "baseline_initialized",
      submittedUrls: 0,
      addedPages: 0,
      changedPages: 0,
      removedPages: 0,
      addedLocales: [],
      removedLocales: [],
    };
  }

  const {
    prevLocales,
    prevLocaleSet,
    addedPages,
    changedPages,
    removedPages,
    addedLocales,
    removedLocales,
    transitions,
  } = computeManifestDiff(previous, current);

  if (transitions.length === 0) {
    if (previous.partialLocalePages || previous.inFlightLocalePages) {
      await store.save(current);
    }
    return {
      mode: "unchanged",
      submittedUrls: 0,
      addedPages: 0,
      changedPages: 0,
      removedPages: 0,
      addedLocales: [],
      removedLocales: [],
    };
  }

  // Deep-copy baseline state for exact per-batch checkpointing.
  const checkpointPages: Record<string, string> = Object.create(null);
  for (const [path, fingerprint] of Object.entries(previous.pages)) {
    checkpointPages[path] = fingerprint;
  }
  const checkpointPartial: PartialLocaleMap = Object.create(null);
  for (const [locale, overrides] of Object.entries(
    previous.partialLocalePages ?? {}
  )) {
    const copy: Record<string, string | null> = Object.create(null);
    for (const [path, value] of Object.entries(overrides)) {
      copy[path] = value;
    }
    checkpointPartial[locale] = copy;
  }
  const checkpointInFlight: PartialLocaleMap = Object.create(null);
  for (const [locale, overrides] of Object.entries(
    previous.inFlightLocalePages ?? {}
  )) {
    const copy: Record<string, string | null> = Object.create(null);
    for (const [path, value] of Object.entries(overrides)) {
      copy[path] = value;
    }
    checkpointInFlight[locale] = copy;
  }

  const buildCheckpointManifest = (): SitemapManifest => {
    const partial = compactPartialLocaleMap(checkpointPartial);
    const inFlight = compactPartialLocaleMap(checkpointInFlight);
    return {
      version: 1,
      locales: prevLocales,
      pages: checkpointPages,
      ...(partial ? { partialLocalePages: partial } : {}),
      ...(inFlight ? { inFlightLocalePages: inFlight } : {}),
    };
  };

  let checkpointDirty = false;
  let submittedUrls = 0;

  try {
    for (const batch of chunkItems(transitions, batchSize)) {
      // Write-ahead intent: record this batch as in-flight BEFORE calling
      // IndexNow. If this save fails, submit() is never called; if submit()
      // succeeds and a later save or timeout occurs, the next run reconciles
      // these URLs even if they were rolled back or removed.
      for (const item of batch) {
        checkpointInFlight[item.locale] ??= Object.create(null);
        checkpointInFlight[item.locale][item.path] = item.nextFingerprint;
      }
      await store.save(buildCheckpointManifest());

      await submit(batch.map((item) => item.url));
      submittedUrls += batch.length;

      for (const item of batch) {
        const baseFp =
          prevLocaleSet.has(item.locale) &&
          Object.prototype.hasOwnProperty.call(checkpointPages, item.path)
            ? checkpointPages[item.path]
            : null;
        if (item.nextFingerprint === baseFp) {
          if (checkpointPartial[item.locale]) {
            delete checkpointPartial[item.locale][item.path];
          }
        } else {
          checkpointPartial[item.locale] ??= Object.create(null);
          checkpointPartial[item.locale][item.path] = item.nextFingerprint;
        }
        if (checkpointInFlight[item.locale]) {
          delete checkpointInFlight[item.locale][item.path];
        }
      }
      checkpointDirty = true;
    }
  } catch (error) {
    if (checkpointDirty) {
      try {
        await store.save(buildCheckpointManifest());
      } catch (saveError) {
        console.error(
          "Failed to checkpoint partial IndexNow manifest:",
          saveError
        );
      }
    }
    throw error;
  }

  // Every localized transition succeeded: save clean canonical manifest.
  await store.save(current);

  return {
    mode: "submitted",
    submittedUrls,
    addedPages,
    changedPages,
    removedPages,
    addedLocales,
    removedLocales,
  };
}
