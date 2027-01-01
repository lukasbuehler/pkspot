import { onSchedule } from "firebase-functions/v2/scheduler";
import * as admin from "firebase-admin";
import { getStorage } from "firebase-admin/storage";
import {
  buildLocalizedIndexNowUrls,
  submitUrlsToIndexNow,
} from "./indexNow";
import {
  STATIC_PAGES,
  staticPageImages,
  SUPPORTED_LOCALES,
  buildCommunitySitemapEntry,
  buildEventSitemapEntry,
  buildSpotSitemapEntry,
  buildUserSitemapEntry,
  generateUrlWithHreflang,
  spotSitemapImages,
  getNowDateString,
  type CommunitySitemapData,
  type EventSitemapData,
  type SitemapGenerationStats,
  type SpotSitemapData,
  type UserSitemapData,
} from "./sitemapXml";
import { SitemapFileSet, StorageXmlWriter } from "./sitemapFiles";
import { EVENT_DISCOVERY_COLLECTION } from "../../src/db/schemas/EventDiscoverySchema";

const BUCKET_NAME = "parkour-base-project.appspot.com";

function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error;
  }
  return new Error(String(error));
}

/**
 * Streams pages from Firestore into sitemap files in Storage, then publishes
 * `sitemap.xml` as the index of those files.
 */
async function _generateAndUploadSitemap(): Promise<{
  success: boolean;
  spotCount: number;
  userCount: number;
  communityCount: number;
  eventCount: number;
  staticPageCount: number;
  totalUrls: number;
  slugCount: number;
  fileCount: number;
  url: string;
}> {
  const db = admin.firestore();
  const storage = getStorage();
  const bucket = storage.bucket(BUCKET_NAME);
  const sitemaps = new SitemapFileSet((name) => new StorageXmlWriter(bucket.file(name)));
  const now = getNowDateString();
  const indexNowUrls: string[] = [];

  let spotCount = 0;
  let userCount = 0;
  let communityCount = 0;
  let eventCount = 0;
  let slugCount = 0;
  const staticPaths = new Set<string>(STATIC_PAGES.map((page) => page.path));

  try {
    for (const page of STATIC_PAGES) {
      await sitemaps.addPage(
        "pages",
        generateUrlWithHreflang(
          page.path,
          now,
          page.changefreq,
          page.priority,
          staticPageImages(page.path)
        )
      );
      indexNowUrls.push(...buildLocalizedIndexNowUrls(page.path));
    }

    console.log("Streaming opted-in public user profiles from Firestore...");
    const usersStream = db
      .collection("public_user_profiles")
      .where("public_search", "==", true)
      .select("display_name", "public_search")
      .stream();
    for await (const doc of usersStream as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>) {
      const data = doc.data() as UserSitemapData;
      const entry = buildUserSitemapEntry(doc.id, data, now);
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
          entry.priority
        )
      );
      indexNowUrls.push(...buildLocalizedIndexNowUrls(entry.path));
    }
    console.log(`Streamed ${userCount} users with public profiles`);

    console.log("Streaming communities from Firestore...");
    const communitiesStream = db
      .collection("community_pages")
      .select(
        "canonicalPath",
        "preferredSlug",
        "published",
        "scope",
        "generatedAt",
        "sourceMaxUpdatedAt"
      )
      .stream();

    for await (const doc of communitiesStream as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>) {
      const data = doc.data() as CommunitySitemapData;
      const entry = buildCommunitySitemapEntry(data, now);
      if (!entry) {
        continue;
      }

      communityCount += 1;
      await sitemaps.addPage(
        "pages",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority
        )
      );
      indexNowUrls.push(...buildLocalizedIndexNowUrls(entry.path));
    }
    console.log(`Streamed ${communityCount} published communities`);

    console.log("Streaming events from Firestore...");
    const eventsStream = db
      .collection(EVENT_DISCOVERY_COLLECTION)
      .select(
        "slug",
        "published",
        "visibility",
        "publication_state",
        "time_updated",
        "start"
      )
      .stream();

    for await (const doc of eventsStream as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>) {
      const data = doc.data() as EventSitemapData;
      const entry = buildEventSitemapEntry(doc.id, data, now);
      if (!entry || staticPaths.has(entry.path)) {
        continue;
      }

      eventCount += 1;
      await sitemaps.addPage(
        "pages",
        generateUrlWithHreflang(
          entry.path,
          entry.lastmod,
          entry.changefreq,
          entry.priority
        )
      );
      indexNowUrls.push(...buildLocalizedIndexNowUrls(entry.path));
    }
    console.log(`Streamed ${eventCount} published events`);

    console.log("Streaming spots from Firestore...");
    const spotsStream = db
      .collection("spots")
      .select("slug", "time_updated", "media")
      .stream();

    for await (const doc of spotsStream as AsyncIterable<FirebaseFirestore.QueryDocumentSnapshot>) {
      const data = doc.data() as SpotSitemapData;
      const entry = buildSpotSitemapEntry(doc.id, data, now);
      const slug = data.slug?.trim();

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
          spotSitemapImages(data)
        )
      );
      indexNowUrls.push(...buildLocalizedIndexNowUrls(entry.path));
    }

    console.log(`Streamed ${spotCount} spots`);

    await sitemaps.finish(now);
  } catch (error) {
    await sitemaps.abort(toError(error));
    throw error;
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
      SUPPORTED_LOCALES.length,
  };

  console.log(`Sitemap uploaded successfully to ${publicUrl}`);
  console.log(
    `Total URLs in ${sitemaps.files.length} sitemap files: ${stats.totalUrls} (${stats.staticPageCount} static + ` +
      `${stats.spotCount} spots (${stats.slugCount} with slugs) + ${stats.userCount} users + ` +
      `${stats.communityCount} communities + ${stats.eventCount} events) × ` +
      `${SUPPORTED_LOCALES.length} locales`
  );

  try {
    await submitUrlsToIndexNow(indexNowUrls);
    console.log(`Submitted ${indexNowUrls.length} sitemap URLs to IndexNow`);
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
    totalUrls: stats.totalUrls,
    url: publicUrl,
  };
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
      `Sitemap generation complete. ${result.totalUrls} URLs indexed ` +
        `(${result.staticPageCount} static pages, ${result.spotCount} spots, ${result.userCount} users, ` +
        `${result.communityCount} communities).`
    );
  }
);
