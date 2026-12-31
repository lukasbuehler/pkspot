import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { getStorage } from "firebase-admin/storage";
import {
  SITEMAP_MANIFEST_PATH,
  StorageSitemapManifestStore,
  buildPageFingerprint,
  createSitemapManifest,
  hashStableValue,
  submitUrlsToIndexNow,
  syncIndexNowWithManifest,
  type IndexNowSyncResult,
  type SitemapManifestStore,
} from "./indexNow";
import {
  STATIC_PAGES,
  staticPageImages,
  staticPageLastMod,
  staticPageRevision,
  SUPPORTED_LOCALES,
  buildCommunitySitemapEntry,
  buildEventSitemapEntry,
  buildSpotSitemapEntry,
  buildUserSitemapEntry,
  generateUrlWithHreflang,
  getLastModTimestamp,
  spotSitemapImages,
  getNowDateString,
  type CommunitySitemapData,
  type EventSitemapData,
  type SitemapGenerationStats,
  type SpotSitemapData,
  type UserSitemapData,
} from "./sitemapXml";
import {
  MAX_BYTES,
  MAX_URLS,
  SitemapFileSet,
  StorageXmlWriter,
  type SitemapFileWriter,
} from "./sitemapFiles";
import { EVENT_DISCOVERY_COLLECTION } from "../../src/db/schemas/EventDiscoverySchema";

const BUCKET_NAME = "parkour-base-project.appspot.com";
const CHILD_SITEMAP_FILE_PATTERN = /^sitemap-[a-z]+-\d+\.xml$/u;
const SITEMAP_INDEX_CACHE_CONTROL = "public, max-age=3600";
const SITEMAP_CHILD_CACHE_CONTROL = "public, max-age=86400";

/**
 * Keep unreferenced child sitemap files for 48 hours before deleting them so
 * crawlers holding a previously cached `sitemap.xml` (up to 24h TTL across a
 * nightly cycle) never hit a 404.
 */
export const OBSOLETE_SITEMAP_RETENTION_MS = 48 * 60 * 60 * 1000;

function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

export interface SitemapSourceDoc<TData> {
  id: string;
  data(): TData;
  updateTime?: { seconds: number; nanoseconds: number };
}

export interface SitemapGenerationDependencies {
  usersStream: () => AsyncIterable<SitemapSourceDoc<UserSitemapData>>;
  communitiesStream: () => AsyncIterable<SitemapSourceDoc<CommunitySitemapData>>;
  eventsStream: () => AsyncIterable<SitemapSourceDoc<EventSitemapData>>;
  spotsStream: () => AsyncIterable<SitemapSourceDoc<SpotSitemapData>>;
  openFile: (name: string) => SitemapFileWriter;
  deleteObsoleteFiles?: (
    keepFiles: readonly string[],
    nowMs: number
  ) => Promise<string[]>;
  manifestStore: SitemapManifestStore;
  submitIndexNow?: (urls: string[]) => Promise<void>;
  locales?: readonly string[];
  now?: string;
  nowMs?: number;
}

export interface SitemapGenerationResult {
  success: boolean;
  spotCount: number;
  userCount: number;
  communityCount: number;
  eventCount: number;
  staticPageCount: number;
  totalUrls: number;
  slugCount: number;
  fileCount: number;
  files: string[];
  deletedObsoleteFiles: string[];
  indexNow: IndexNowSyncResult | null;
  url: string;
}

/**
 * Streams pages into separate per-entity sitemap groups (`pages`, `communities`,
 * `events`, `spots`), publishes `sitemap.xml` last, retires expired obsolete
 * child sitemap files, and submits only changed, new, or removed URLs to
 * IndexNow using the persisted manifest.
 */
export async function generateSitemap(
  deps: SitemapGenerationDependencies
): Promise<SitemapGenerationResult> {
  const locales = deps.locales ?? SUPPORTED_LOCALES;
  const sitemaps = new SitemapFileSet(deps.openFile, {
    urls: MAX_URLS,
    bytes: MAX_BYTES,
    urlsPerPage: locales.length,
  });
  const now = deps.now ?? getNowDateString();
  const nowMs = deps.nowMs ?? Date.now();
  const manifestPages = new Map<string, string>();

  let spotCount = 0;
  let userCount = 0;
  let communityCount = 0;
  let eventCount = 0;
  let slugCount = 0;
  const staticPaths = new Set<string>(STATIC_PAGES.map((page) => page.path));

  const eventFingerprints: string[] = [];

  try {
    // Write dynamic entity groups BEFORE "pages" so a failure while streaming
    // large collections never overwrites an existing sitemap-pages-1.xml, and
    // so the /events listing fingerprint can incorporate the live event set.

    // Group 1: "communities"
    console.log("Streaming communities from Firestore...");
    for await (const doc of deps.communitiesStream()) {
      const data = doc.data();
      const entry = buildCommunitySitemapEntry(data);
      if (!entry) {
        continue;
      }

      communityCount += 1;
      await sitemaps.addPage(
        "communities",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority,
          [],
          locales
        )
      );
      // Include Firestore's document updateTime so changes like refreshed event
      // previews also trigger IndexNow even when sourceMaxUpdatedAt is unchanged.
      manifestPages.set(
        entry.path,
        buildPageFingerprint([
          getLastModTimestamp(data.sourceMaxUpdatedAt ?? data.generatedAt),
          getLastModTimestamp(doc.updateTime),
        ])
      );
    }
    console.log(`Streamed ${communityCount} published communities`);

    // Group 2: "events"
    console.log("Streaming events from Firestore...");
    for await (const doc of deps.eventsStream()) {
      const data = doc.data();
      const entry = buildEventSitemapEntry(doc.id, data);
      if (!entry || staticPaths.has(entry.path)) {
        continue;
      }

      eventCount += 1;
      await sitemaps.addPage(
        "events",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority,
          [],
          locales
        )
      );
      const fingerprint = buildPageFingerprint([
        getLastModTimestamp(
          data.time_updated ?? data.updatedAt ?? data.start ?? data.startDate
        ),
        getLastModTimestamp(doc.updateTime),
      ]);
      manifestPages.set(entry.path, fingerprint);
      eventFingerprints.push(`${entry.path}=${fingerprint}`);
    }
    console.log(`Streamed ${eventCount} published events`);

    // Group 3: "spots"
    console.log("Streaming spots from Firestore...");
    for await (const doc of deps.spotsStream()) {
      const data = doc.data();
      const entry = buildSpotSitemapEntry(doc.id, data);
      const slug = data.slug?.trim();
      const images = spotSitemapImages(data);

      if (slug) {
        slugCount += 1;
      }

      spotCount += 1;
      await sitemaps.addPage(
        "spots",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority,
          images,
          locales
        )
      );
      // Include published photo hash, public rating fields, localized place
      // metadata, and public Spot warning fields (canonical + legacy fallbacks)
      // so moderation, ratings, and place localization trigger IndexNow
      // resubmission without altering `<lastmod>`.
      const ratingRevision =
        typeof data.rating === "number" || typeof data.num_reviews === "number"
          ? `rating:${data.rating ?? ""}/${data.num_reviews ?? ""}`
          : undefined;
      const placeHash = hashStableValue({
        address: data.address,
        place_names: data.place_names,
      });
      const placeRevision = placeHash ? `place:${placeHash}` : undefined;
      const notice =
        data.public_notice && typeof data.public_notice === "object"
          ? {
              code: data.public_notice.code,
              severity: data.public_notice.severity,
              message: data.public_notice.message,
              source: data.public_notice.source,
            }
          : undefined;
      const warningHash = hashStableValue({
        public_notice: notice,
        is_reported: data.is_reported === true ? true : undefined,
        report_reason: data.report_reason?.trim() || undefined,
      });
      const warningRevision = warningHash ? `warn:${warningHash}` : undefined;
      manifestPages.set(
        entry.path,
        buildPageFingerprint(
          [
            getLastModTimestamp(data.time_updated),
            ratingRevision,
            placeRevision,
            warningRevision,
          ],
          images
        )
      );
    }
    console.log(`Streamed ${spotCount} spots`);

    // Group 4: "pages" (static routes + opted-in public user profiles)
    const eventsListingHash = hashStableValue(eventFingerprints.sort());
    for (const page of STATIC_PAGES) {
      const images = staticPageImages(page.path);
      await sitemaps.addPage(
        "pages",
        generateUrlWithHreflang(
          page.path,
          staticPageLastMod(page.path),
          page.changefreq,
          page.priority,
          images,
          locales
        )
      );
      const listingRevision =
        page.path === "/events" && eventsListingHash
          ? `events:${eventsListingHash}`
          : undefined;
      manifestPages.set(
        page.path,
        buildPageFingerprint(
          [staticPageRevision(page.path), listingRevision],
          images
        )
      );
    }

    console.log("Streaming opted-in public user profiles from Firestore...");
    for await (const doc of deps.usersStream()) {
      const data = doc.data();
      const entry = buildUserSitemapEntry(doc.id, data);
      if (!entry) {
        continue;
      }

      userCount += 1;
      await sitemaps.addPage(
        "pages",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority,
          [],
          locales
        )
      );
      manifestPages.set(
        entry.path,
        buildPageFingerprint([getLastModTimestamp(doc.updateTime)])
      );
    }
    console.log(`Streamed ${userCount} users with public profiles`);

    await sitemaps.finish(now);
  } catch (error) {
    await sitemaps.abort(toError(error));
    throw error;
  }

  let deletedObsoleteFiles: string[] = [];
  if (deps.deleteObsoleteFiles) {
    try {
      deletedObsoleteFiles = await deps.deleteObsoleteFiles(
        sitemaps.files,
        nowMs
      );
      if (deletedObsoleteFiles.length > 0) {
        console.log(
          `Retired ${deletedObsoleteFiles.length} obsolete sitemap file(s): ${deletedObsoleteFiles.join(", ")}`
        );
      }
    } catch (error) {
      console.error("Failed to retire obsolete sitemap files:", error);
    }
  }

  const publicUrl = `https://storage.googleapis.com/${BUCKET_NAME}/sitemap.xml`;
  const stats: SitemapGenerationStats = {
    spotCount,
    userCount,
    communityCount,
    eventCount,
    slugCount,
    staticPageCount: STATIC_PAGES.length,
    totalUrls:
      (STATIC_PAGES.length +
        spotCount +
        userCount +
        communityCount +
        eventCount) *
      locales.length,
  };

  console.log(`Sitemap uploaded successfully to ${publicUrl}`);
  console.log(
    `Total URLs in ${sitemaps.files.length} sitemap files: ${stats.totalUrls} (${stats.staticPageCount} static + ` +
      `${stats.spotCount} spots (${stats.slugCount} with slugs) + ${stats.userCount} users + ` +
      `${stats.communityCount} communities + ${stats.eventCount} events) × ` +
      `${locales.length} locales`
  );

  let indexNow: IndexNowSyncResult | null = null;
  try {
    const manifest = createSitemapManifest(manifestPages, locales);
    indexNow = await syncIndexNowWithManifest(
      deps.manifestStore,
      manifest,
      deps.submitIndexNow ?? submitUrlsToIndexNow
    );
    if (indexNow.mode === "baseline_initialized") {
      console.log(
        `Initialized IndexNow manifest baseline (${manifestPages.size} pages); skipped full submission.`
      );
    } else if (indexNow.mode === "unchanged") {
      console.log("No sitemap URL changes detected; skipped IndexNow submission.");
    } else {
      console.log(
        `Submitted ${indexNow.submittedUrls} changed sitemap URLs to IndexNow ` +
          `(+${indexNow.addedPages} added, ~${indexNow.changedPages} changed, -${indexNow.removedPages} removed pages).`
      );
    }
  } catch (error) {
    console.error("IndexNow submission failed:", error);
  }

  return {
    success: true,
    spotCount: stats.spotCount,
    userCount: stats.userCount,
    communityCount: stats.communityCount,
    eventCount: stats.eventCount,
    staticPageCount: stats.staticPageCount,
    slugCount: stats.slugCount,
    fileCount: sitemaps.files.length,
    files: [...sitemaps.files],
    deletedObsoleteFiles,
    totalUrls: stats.totalUrls,
    indexNow,
    url: publicUrl,
  };
}

/**
 * Retires public child sitemap files (`sitemap-<group>-<n>.xml`) that are no
 * longer listed in `sitemap.xml`. The 48-hour retention timer starts when a
 * file is first observed as unreferenced (stored in custom object metadata
 * `obsoleteSince`), not from its last upload time, so missed scheduled runs
 * never cause newly obsolete files to be deleted while cached indexes still
 * point at them.
 */
async function deleteObsoleteStorageSitemaps(
  bucket: ReturnType<ReturnType<typeof getStorage>["bucket"]>,
  keepFiles: readonly string[],
  nowMs: number
): Promise<string[]> {
  const keepSet = new Set(keepFiles);
  const [existingFiles] = await bucket.getFiles({ prefix: "sitemap-" });
  const deleted: string[] = [];
  for (const file of existingFiles) {
    if (!CHILD_SITEMAP_FILE_PATTERN.test(file.name) || keepSet.has(file.name)) {
      continue;
    }
    const customMetadata = file.metadata?.metadata as
      | Record<string, unknown>
      | undefined;
    const rawObsoleteSince = customMetadata?.["obsoleteSince"];
    const obsoleteSinceMs =
      typeof rawObsoleteSince === "string" || typeof rawObsoleteSince === "number"
        ? Number(rawObsoleteSince)
        : Number.NaN;

    if (!Number.isFinite(obsoleteSinceMs)) {
      // First run noticing this child is unreferenced: start its retention clock.
      await file.setMetadata({
        metadata: {
          ...(customMetadata ?? {}),
          obsoleteSince: String(nowMs),
        },
      });
      continue;
    }

    if (nowMs - obsoleteSinceMs >= OBSOLETE_SITEMAP_RETENTION_MS) {
      await file.delete({ ignoreNotFound: true });
      deleted.push(file.name);
    }
  }
  return deleted;
}

/**
 * Streams pages from Firestore into sitemap files in Storage, then publishes
 * `sitemap.xml` as the index of those files.
 */
async function _generateAndUploadSitemap(): Promise<SitemapGenerationResult> {
  const db = admin.firestore();
  const storage = getStorage();
  const bucket = storage.bucket(BUCKET_NAME);

  return generateSitemap({
    usersStream: () =>
      db
        .collection("public_user_profiles")
        .where("public_search", "==", true)
        .select("display_name", "public_search")
        .stream() as AsyncIterable<SitemapSourceDoc<UserSitemapData>>,
    communitiesStream: () =>
      db
        .collection("community_pages")
        .select(
          "canonicalPath",
          "preferredSlug",
          "published",
          "scope",
          "generatedAt",
          "sourceMaxUpdatedAt"
        )
        .stream() as AsyncIterable<SitemapSourceDoc<CommunitySitemapData>>,
    eventsStream: () =>
      db
        .collection(EVENT_DISCOVERY_COLLECTION)
        .select(
          "slug",
          "published",
          "visibility",
          "publication_state",
          "time_updated",
          "start"
        )
        .stream() as AsyncIterable<SitemapSourceDoc<EventSitemapData>>,
    spotsStream: () =>
      db
        .collection("spots")
        .select(
          "slug",
          "time_updated",
          "media",
          "rating",
          "num_reviews",
          "address",
          "place_names",
          "is_reported",
          "report_reason",
          "public_notice"
        )
        .stream() as AsyncIterable<SitemapSourceDoc<SpotSitemapData>>,
    openFile: (name) =>
      new StorageXmlWriter(
        bucket.file(name),
        name === "sitemap.xml"
          ? SITEMAP_INDEX_CACHE_CONTROL
          : SITEMAP_CHILD_CACHE_CONTROL
      ),
    deleteObsoleteFiles: (keepFiles, nowMs) =>
      deleteObsoleteStorageSitemaps(bucket, keepFiles, nowMs),
    manifestStore: new StorageSitemapManifestStore(
      bucket.file(SITEMAP_MANIFEST_PATH)
    ),
  });
}

/**
 * Scheduled function to regenerate sitemap nightly at 3 AM UTC. To regenerate
 * on demand, run its Cloud Scheduler job
 * `firebase-schedule-generateSitemapOnSchedule-europe-west1`.
 */
export const generateSitemapOnSchedule = onSchedule(
  {
    schedule: "0 3 * * *", // Every day at 3:00 AM UTC
    timeZone: "UTC",
    region: "europe-west1",
    memory: "512MiB",
    timeoutSeconds: 540,
  },
  async () => {
    console.log("Starting scheduled sitemap generation...");
    const result = await _generateAndUploadSitemap();
    console.log(
      `Sitemap generation complete. ${result.totalUrls} URLs across ${result.fileCount} files ` +
        `(${result.staticPageCount} static pages, ${result.spotCount} spots, ${result.userCount} users, ` +
        `${result.communityCount} communities, ${result.eventCount} events).`
    );
  }
);
