import { SUPPORTED_UI_LOCALES } from "../../src/app/config/ui-locales";
import { RELEASES } from "../../src/app/releases/release-notes";
import { CURRENT_TERMS_VERSION } from "../../src/app/services/consent-version";

const BASE_URL = "https://pkspot.app";
const APP_HOSTS = new Set([
  "pkspot.app",
  "www.pkspot.app",
  "origin.pkspot.app",
]);

// Supported languages - shared with the Angular i18n and Worker setup
const SUPPORTED_LOCALES: readonly string[] = SUPPORTED_UI_LOCALES;
const DEFAULT_LOCALE = "en";

// Static pages from app.routes.ts (excluding redirects, auth-required,
// duplicate, and embedded pages). Account and auth forms are utility pages
// with no search value; `/account` also canonicalizes to sign-in when signed
// out, so listing them only sends crawlers to non-canonical or thin URLs.
const STATIC_PAGES = [
  { path: "/map", priority: "1.0", changefreq: "daily" },
  { path: "/events", priority: "0.8", changefreq: "weekly" },
  { path: "/about", priority: "0.7", changefreq: "monthly" },
  { path: "/download", priority: "0.7", changefreq: "monthly" },
  { path: "/support", priority: "0.5", changefreq: "monthly" },
  { path: "/releases", priority: "0.4", changefreq: "monthly" },
  { path: "/contribute", priority: "0.4", changefreq: "monthly" },
  { path: "/terms-of-service", priority: "0.3", changefreq: "yearly" },
  { path: "/privacy-policy", priority: "0.3", changefreq: "yearly" },
  { path: "/impressum", priority: "0.3", changefreq: "yearly" },
  { path: "/data-sources", priority: "0.3", changefreq: "yearly" },
  { path: "/embed", priority: "0.4", changefreq: "monthly" },
] as const;

const LATEST_RELEASE = RELEASES[0];

function staticPageLastMod(path: string): string | undefined {
  if (path === "/releases") {
    return getLastModDate(LATEST_RELEASE?.date);
  }
  return undefined;
}

function staticPageRevision(path: string): string | undefined {
  if (path === "/releases" && LATEST_RELEASE) {
    return `release:${LATEST_RELEASE.version}:${LATEST_RELEASE.date}`;
  }
  if (path === "/terms-of-service" || path === "/privacy-policy") {
    return `terms:${CURRENT_TERMS_VERSION}`;
  }
  return undefined;
}

/**
 * Brand images appear on every page (header logo, default share image, app
 * icon), so Google picks a random Spot or legal page as their landing page.
 * Listing them under About tells it which page they belong to.
 */
const STATIC_PAGE_IMAGES: Readonly<Record<string, readonly string[]>> = {
  "/about": [
    `${BASE_URL}/assets/banner_1200x630.png`,
    `${BASE_URL}/assets/logos/pkspot/pkspot_logo_stacked_dark.png`,
    `${BASE_URL}/assets/icons/icon-512.webp`,
  ],
};

function staticPageImages(path: string): readonly string[] {
  return STATIC_PAGE_IMAGES[path] ?? [];
}

export interface UserSitemapData {
  display_name?: string;
  public_search?: boolean;
}

export interface SpotSitemapData {
  media?: Array<{ type?: string; src?: string; isInStorage?: boolean; isReported?: boolean }>;
  slug?: string;
  time_updated?: { seconds: number; nanoseconds: number };
  rating?: number;
  num_reviews?: number;
  address?: unknown;
  place_names?: unknown;
  is_reported?: boolean;
  report_reason?: string;
  public_notice?: {
    code?: string;
    severity?: string;
    message?: string;
    source?: string;
  };
}

export interface CommunitySitemapData {
  canonicalPath?: string;
  preferredSlug?: string;
  published?: boolean;
  scope?: "country" | "region" | "locality";
  generatedAt?: { seconds: number; nanoseconds: number };
  sourceMaxUpdatedAt?: { seconds: number; nanoseconds: number };
}

export interface EventSitemapData {
  visibility?: string;
  publication_state?: string;
  slug?: string;
  canonicalPath?: string;
  published?: boolean;
  status?: string;
  time_updated?: { seconds: number; nanoseconds: number };
  updatedAt?: { seconds: number; nanoseconds: number };
  start?: { seconds: number; nanoseconds: number } | string;
  startDate?: { seconds: number; nanoseconds: number } | string;
}

export interface SitemapRecord<TData> {
  id: string;
  data: TData;
}

export interface SitemapGenerationStats {
  spotCount: number;
  userCount: number;
  communityCount: number;
  eventCount: number;
  slugCount: number;
  staticPageCount: number;
  totalUrls: number;
}

export interface ResolvedSitemapEntry {
  path: string;
  lastmod?: string;
  changefreq: string;
  priority: string;
}

export interface SitemapBuildResult {
  xml: string;
  stats: SitemapGenerationStats;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** Publish only first-party, unreported Spot photos. External consent-gated media
 * and intake files must never be advertised to crawlers by this sitemap.
 */
export function spotSitemapImages(spot: SpotSitemapData): string[] {
  const images = new Set<string>();
  for (const media of spot.media ?? []) {
    if (media.type !== "image" || media.isReported || !media.isInStorage || !media.src) continue;
    try {
      const url = new URL(media.src, BASE_URL);
      if (url.protocol !== "https:" || url.hostname !== "firebasestorage.googleapis.com" ||
          !decodeURIComponent(url.pathname).startsWith("/v0/b/parkour-base-project.appspot.com/o/spot_pictures/")) continue;
      // Match the structured-data photo size, without publishing download tokens.
      url.pathname = url.pathname.replace(/(?:_\d+x\d+)?(\.[a-zA-Z]+)$/, "_800x800$1");
      url.search = "?alt=media";
      url.hash = "";
      images.add(url.href);
    } catch { /* Malformed legacy media must not stop sitemap generation. */ }
  }
  return [...images].slice(0, 1000);
}

function buildSitemapHeader(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
`;
}

/**
 * Generates a URL entry with hreflang annotations for all supported locales.
 * Omits `<lastmod>` when no true update date is known.
 */
function generateUrlWithHreflang(
  path: string,
  lastmod: string | undefined,
  changefreq: string,
  priority: string,
  images: readonly string[] = [],
  locales: readonly string[] = SUPPORTED_LOCALES
): string {
  const lastmodLine = lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : "";
  let xml = "";

  for (const locale of locales) {
    const fullUrl = `${BASE_URL}/${locale}${path}`;

    xml += `  <url>
    <loc>${fullUrl}</loc>
${lastmodLine}    <changefreq>${changefreq}</changefreq>
    <priority>${priority}</priority>
`;

    for (const altLocale of locales) {
      const altUrl = `${BASE_URL}/${altLocale}${path}`;
      const hreflangCode = getHreflangCode(altLocale);
      xml += `    <xhtml:link rel="alternate" hreflang="${hreflangCode}" href="${altUrl}"/>
`;
    }

    xml += `    <xhtml:link rel="alternate" hreflang="x-default" href="${BASE_URL}/${DEFAULT_LOCALE}${path}"/>
`;

    for (const image of images) {
      xml += `    <image:image><image:loc>${escapeXml(image)}</image:loc></image:image>\n`;
    }
    xml += `  </url>
`;
  }

  return xml;
}

/**
 * Converts locale code to hreflang format.
 * e.g., "de" stays "de", "en" stays "en"
 */
function getHreflangCode(locale: string): string {
  return locale;
}

function getNowDateString(): string {
  return new Date().toISOString().split("T")[0];
}

type SitemapTimestamp =
  | SpotSitemapData["time_updated"]
  | CommunitySitemapData["generatedAt"]
  | CommunitySitemapData["sourceMaxUpdatedAt"]
  | EventSitemapData["time_updated"]
  | EventSitemapData["updatedAt"]
  | EventSitemapData["start"]
  | EventSitemapData["startDate"];

function getLastModTimestamp(
  timeUpdated: SitemapTimestamp
): string | undefined {
  if (typeof timeUpdated === "string") {
    const trimmed = timeUpdated.trim();
    if (!trimmed) {
      return undefined;
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
  }

  if (
    typeof timeUpdated?.seconds !== "number" ||
    !Number.isFinite(timeUpdated.seconds) ||
    timeUpdated.seconds <= 0
  ) {
    return undefined;
  }

  const millis =
    typeof timeUpdated.nanoseconds === "number" &&
    Number.isFinite(timeUpdated.nanoseconds) &&
    timeUpdated.nanoseconds >= 0
      ? Math.floor(timeUpdated.nanoseconds / 1_000_000)
      : 0;
  const parsed = new Date(timeUpdated.seconds * 1000 + millis);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
}

function getLastModDate(timeUpdated: SitemapTimestamp): string | undefined {
  return getLastModTimestamp(timeUpdated)?.split("T")[0];
}

function stripLocalePrefix(path: string): string {
  const pathParts = path.split("/");
  const maybeLocale = pathParts[1];

  if (!SUPPORTED_LOCALES.includes(maybeLocale)) {
    return path;
  }

  const unlocalizedPath = `/${pathParts.slice(2).join("/")}`;
  return unlocalizedPath === "/" ? path : unlocalizedPath;
}

function getCanonicalPath(value: string | undefined): string {
  const canonicalPath = value?.trim();
  if (!canonicalPath) {
    return "";
  }

  if (canonicalPath.startsWith("/")) {
    return stripLocalePrefix(canonicalPath);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(canonicalPath);
  } catch {
    return "";
  }

  if (!APP_HOSTS.has(parsedUrl.hostname)) {
    return "";
  }

  return stripLocalePrefix(parsedUrl.pathname);
}

function getSpotPath(id: string, data: SpotSitemapData): string {
  const slug = data.slug?.trim();
  return slug
    ? `/map/spots/${encodeURIComponent(slug)}`
    : `/map/spots/${encodeURIComponent(id)}`;
}

function getCommunityPath(data: CommunitySitemapData): string {
  const canonicalPath = getCanonicalPath(data.canonicalPath);
  if (canonicalPath) {
    return canonicalPath.replace(/^\/map\/community\//u, "/map/communities/");
  }

  const preferredSlug = data.preferredSlug?.trim();
  return preferredSlug
    ? `/map/communities/${encodeURIComponent(preferredSlug)}`
    : "";
}

function getEventPath(id: string, data: EventSitemapData): string {
  const canonicalPath = getCanonicalPath(data.canonicalPath);
  if (canonicalPath) {
    return canonicalPath;
  }

  const slug = data.slug?.trim();
  return `/events/${encodeURIComponent(slug || id)}`;
}

function buildStaticPageEntries(
  locales: readonly string[] = SUPPORTED_LOCALES
): string {
  return STATIC_PAGES.map((page) =>
    generateUrlWithHreflang(
      page.path,
      staticPageLastMod(page.path),
      page.changefreq,
      page.priority,
      staticPageImages(page.path),
      locales
    )
  ).join("");
}

function buildStats(
  staticPageCount: number,
  spotCount: number,
  userCount: number,
  communityCount: number,
  eventCount: number,
  slugCount: number,
  localeCount: number = SUPPORTED_LOCALES.length
): SitemapGenerationStats {
  return {
    spotCount,
    userCount,
    communityCount,
    eventCount,
    slugCount,
    staticPageCount,
    totalUrls:
      (staticPageCount + spotCount + userCount + communityCount + eventCount) *
      localeCount,
  };
}

function buildSpotEntries(
  spots: SitemapRecord<SpotSitemapData>[],
  locales: readonly string[] = SUPPORTED_LOCALES
): { xml: string; spotCount: number; slugCount: number } {
  let xml = "";
  let spotCount = 0;
  let slugCount = 0;

  for (const spot of spots) {
    const slug = spot.data.slug?.trim();
    const entry = buildSpotSitemapEntry(spot.id, spot.data);

    if (slug) {
      slugCount += 1;
    }

    spotCount += 1;
    xml += generateUrlWithHreflang(
      entry.path,
      entry.lastmod,
      entry.changefreq,
      entry.priority,
      spotSitemapImages(spot.data),
      locales
    );
  }

  return { xml, spotCount, slugCount };
}

function buildUserEntries(
  users: SitemapRecord<UserSitemapData>[],
  locales: readonly string[] = SUPPORTED_LOCALES
): { xml: string; userCount: number } {
  let xml = "";
  let userCount = 0;

  for (const user of users) {
    const entry = buildUserSitemapEntry(user.id, user.data);
    if (!entry) {
      continue;
    }

    userCount += 1;
    xml += generateUrlWithHreflang(
      entry.path,
      entry.lastmod,
      entry.changefreq,
      entry.priority,
      [],
      locales
    );
  }

  return { xml, userCount };
}

function buildCommunityEntries(
  communities: SitemapRecord<CommunitySitemapData>[],
  locales: readonly string[] = SUPPORTED_LOCALES
): { xml: string; communityCount: number } {
  let xml = "";
  let communityCount = 0;

  for (const community of communities) {
    const entry = buildCommunitySitemapEntry(community.data);
    if (!entry) {
      continue;
    }

    communityCount += 1;
    xml += generateUrlWithHreflang(
      entry.path,
      entry.lastmod,
      entry.changefreq,
      entry.priority,
      [],
      locales
    );
  }

  return { xml, communityCount };
}

function buildEventEntries(
  events: SitemapRecord<EventSitemapData>[],
  excludedPaths: Set<string> = new Set(),
  locales: readonly string[] = SUPPORTED_LOCALES
): { xml: string; eventCount: number } {
  let xml = "";
  let eventCount = 0;

  for (const event of events) {
    const entry = buildEventSitemapEntry(event.id, event.data);
    if (!entry || excludedPaths.has(entry.path)) {
      continue;
    }

    eventCount += 1;
    xml += generateUrlWithHreflang(
      entry.path,
      entry.lastmod,
      entry.changefreq,
      entry.priority,
      [],
      locales
    );
  }

  return { xml, eventCount };
}

export function buildSpotSitemapEntry(
  id: string,
  data: SpotSitemapData
): ResolvedSitemapEntry {
  const slug = data.slug?.trim();
  const lastmod = getLastModDate(data.time_updated);

  return {
    path: getSpotPath(id, data),
    ...(lastmod ? { lastmod } : {}),
    changefreq: "weekly",
    priority: slug ? "0.9" : "0.8",
  };
}

export function buildUserSitemapEntry(
  id: string,
  data: UserSitemapData
): ResolvedSitemapEntry | null {
  if (data.public_search !== true || !data.display_name?.trim()) {
    return null;
  }
  return {
    path: `/u/${encodeURIComponent(id)}`,
    changefreq: "monthly",
    priority: "0.4",
  };
}

export function buildCommunitySitemapEntry(
  data: CommunitySitemapData
): ResolvedSitemapEntry | null {
  if (data.published === false) {
    return null;
  }

  const path = getCommunityPath(data);
  if (!path) {
    return null;
  }

  const lastmod = getLastModDate(data.sourceMaxUpdatedAt ?? data.generatedAt);

  return {
    path,
    ...(lastmod ? { lastmod } : {}),
    changefreq: "weekly",
    priority:
      data.scope === "country"
        ? "0.8"
        : data.scope === "region"
          ? "0.75"
          : "0.7",
  };
}

export function buildEventSitemapEntry(
  id: string,
  data: EventSitemapData
): ResolvedSitemapEntry | null {
  if (
    data.published === false ||
    data.status === "draft" ||
    (data.visibility !== undefined && data.visibility !== "public") ||
    (data.publication_state !== undefined &&
      data.publication_state !== "published")
  ) {
    return null;
  }

  const path = getEventPath(id, data);
  if (!path) {
    return null;
  }

  const lastmod = getLastModDate(
    data.time_updated ?? data.updatedAt ?? data.start ?? data.startDate
  );

  return {
    path,
    ...(lastmod ? { lastmod } : {}),
    changefreq: "weekly",
    priority: "0.7",
  };
}

export function buildSitemapXml(params: {
  includeStaticPages?: boolean;
  locales?: readonly string[];
  spots?: SitemapRecord<SpotSitemapData>[];
  users?: SitemapRecord<UserSitemapData>[];
  communities?: SitemapRecord<CommunitySitemapData>[];
  events?: SitemapRecord<EventSitemapData>[];
}): SitemapBuildResult {
  const includeStaticPages = params.includeStaticPages ?? true;
  const locales = params.locales ?? SUPPORTED_LOCALES;
  const spots = params.spots ?? [];
  const users = params.users ?? [];
  const communities = params.communities ?? [];
  const events = params.events ?? [];

  const staticPageXml = includeStaticPages
    ? buildStaticPageEntries(locales)
    : "";
  const staticPageCount = includeStaticPages ? STATIC_PAGES.length : 0;
  const staticPaths = includeStaticPages
    ? new Set<string>(STATIC_PAGES.map((page) => page.path))
    : new Set<string>();
  const { xml: spotXml, spotCount, slugCount } = buildSpotEntries(
    spots,
    locales
  );
  const { xml: userXml, userCount } = buildUserEntries(users, locales);
  const { xml: communityXml, communityCount } = buildCommunityEntries(
    communities,
    locales
  );
  const { xml: eventXml, eventCount } = buildEventEntries(
    events,
    staticPaths,
    locales
  );

  return {
    xml:
      buildSitemapHeader() +
      staticPageXml +
      spotXml +
      userXml +
      communityXml +
      eventXml +
      "</urlset>",
    stats: buildStats(
      staticPageCount,
      spotCount,
      userCount,
      communityCount,
      eventCount,
      slugCount,
      locales.length
    ),
  };
}

export {
  BASE_URL,
  DEFAULT_LOCALE,
  STATIC_PAGES,
  staticPageImages,
  staticPageLastMod,
  staticPageRevision,
  SUPPORTED_LOCALES,
  buildSitemapHeader,
  buildEventEntries,
  generateUrlWithHreflang,
  getHreflangCode,
  getLastModDate,
  getLastModTimestamp,
  getNowDateString,
};
