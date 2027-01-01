import { detectSsrLayoutHints } from "./ssr-layout-hints";

/** The subset of the Workers Cache API this module needs. */
export interface SsrCacheStore {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete?(request: Request): Promise<boolean>;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export type SsrCacheStatus = "hit" | "stale" | "miss" | "bypass";

interface CachePolicy {
  /** Seconds a cached page is served without re-rendering. */
  freshSeconds: number;
  /** Further seconds a page may be served while it re-renders in the background. */
  staleSeconds: number;
}

export type SsrCacheAudience = "visitor" | "searchCrawler" | "linkPreview";

/**
 * Every audience reads the same stored page; only how old a copy it accepts
 * differs. The render never looks at who is asking (see
 * `withoutPersonalHeaders` and `detectSsrLayoutHints`), so one copy fits all.
 *
 * - Visitors get long-lived HTML because the app replaces the server-rendered
 *   data with live Firestore and Typesense data after hydration.
 * - Search crawlers never hydrate, so a copy counts as fresh for only a few
 *   minutes. An older copy is still served at once and re-rendered in the
 *   background: a crawler that waits for a render on every request crawls
 *   fewer pages, and the next crawl reads the fresh copy.
 * - Link-preview bots fetch a page right after someone shares it, often just
 *   after an edit, so they never get a stale copy.
 */
export const SSR_CACHE_POLICIES: Record<SsrCacheAudience, CachePolicy> = {
  visitor: { freshSeconds: 60 * 60, staleSeconds: 7 * 24 * 60 * 60 },
  searchCrawler: { freshSeconds: 5 * 60, staleSeconds: 7 * 24 * 60 * 60 },
  linkPreview: { freshSeconds: 5 * 60, staleSeconds: 0 },
};

/** How long the store keeps a page: as long as any audience may still read it. */
const STORED_SECONDS = Math.max(
  ...Object.values(SSR_CACHE_POLICIES).map(
    (policy) => policy.freshSeconds + policy.staleSeconds,
  ),
);

const LINK_PREVIEW_USER_AGENT =
  /facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp|telegram|discord|slack|skypeuripreview|embedly|iframely|pinterest|vkshare|twitterbot|linkedinbot|redditbot|mattermost|google-inspectiontool/i;
const SEARCH_CRAWLER_USER_AGENT = /bot\b|bot\/|crawl|spider|slurp|googleother/i;

/** Link previews win: several preview bots also carry "bot" in their name. */
export function ssrCacheAudience(userAgent: string): SsrCacheAudience {
  if (LINK_PREVIEW_USER_AGENT.test(userAgent)) return "linkPreview";
  if (SEARCH_CRAWLER_USER_AGENT.test(userAgent)) return "searchCrawler";
  return "visitor";
}

/** Request headers that must not change the render, since the cache key ignores them. */
const RENDER_IGNORED_HEADERS = [
  "accept-language",
  "authorization",
  "cookie",
  "x-pkspot-client-region",
];

/**
 * Query parameters the app reads, the only ones passed to the render and the
 * cache key. Any other name, such as a random cache-busting one, is dropped,
 * so it gets the cached page instead of a fresh render. Tracking IDs are
 * dropped the same way: every click has a unique value. The browser keeps the
 * full URL, so client-side code still sees every parameter after hydration.
 *
 * When a page starts reading a new query parameter, add it here, or the
 * server renders that page as if the parameter were missing.
 * `ssr-render-query-params.spec.ts` checks the common ways of reading one.
 */
export const RENDER_QUERY_PARAMS: ReadonlySet<string> = new Set([
  // Map, Spot and map links
  "filter", "type", "eventFilter", "communityFilter", "community",
  "q", "query", "ll", "coordinate", "place_id", "query_place_id", "address", "name",
  // Events, calendars and embeds
  "month", "day", "when", "view", "dates", "area", "country", "region",
  "category", "tier", "series", "intent", "spotId",
  "embedType", "eventId", "communityId", "communitySlug", "spotIds", "refs",
  "lang", "language", "showHeader", "showMap", "showSubscribe",
  "showGeolocation", "showSatelliteToggle", "mapFilter", "markerId", "programItemId",
  // Contact, safety, sign-in and account pages
  "topic", "source", "subjectType", "summary", "access", "notification",
  "notificationAction", "returnTo", "returnUrl", "startWith", "mode",
  "oobCode", "apiKey", "oneid", "checkout", "organization", "review",
  "userID", "mid",
  // Diagnostics and visual tests
  "mapProfile", "photos", "report", "state", "crop", "mapdrafts", "longTitle",
  "shortTitle", "activity", "stewards", "step", "website", "mapContent",
]);

const RENDERED_AT_HEADER = "X-PKSpot-Rendered-At";
/** Set by the renderer Worker to the build it was deployed from. */
export const RENDER_BUILD_HEADER = "X-PKSpot-Build";
export const SSR_CACHE_STATUS_HEADER = "X-PKSpot-SSR-Cache";

/** Keys re-rendering in this isolate, so a burst of stale hits renders once. */
const refreshing = new Set<string>();

export interface CachedRenderOptions {
  request: Request;
  render: (request: Request) => Promise<Response>;
  /** Changes with every deploy, so old HTML never points at removed bundles. */
  deploymentId?: string;
  /**
   * The build this Worker belongs to. When set, only pages rendered by the
   * same build are stored: the front and renderer Workers deploy a few
   * seconds apart, and HTML from the other build points at bundles this
   * deploy doesn't serve.
   */
  renderBuildId?: string;
  store?: SsrCacheStore;
  context?: WorkerExecutionContext;
  now?: () => number;
}

/**
 * Renders anonymous HTML through the per-data-centre Workers cache.
 * Requests are rendered without language, region or credential headers, so
 * every visitor with the same URL and layout gets identical HTML. The browser
 * picks the start region itself after hydration.
 */
export async function renderWithSsrCache({
  request,
  render,
  deploymentId,
  renderBuildId,
  store,
  context,
  now = Date.now,
}: CachedRenderOptions): Promise<{ response: Response; status: SsrCacheStatus }> {
  const url = withRenderQueryParams(request.url);
  const renderRequest = withoutPersonalHeaders(request, url);
  if (!deploymentId || !store || !context) {
    return { response: await render(renderRequest), status: "bypass" };
  }
  const policy = SSR_CACHE_POLICIES[ssrCacheAudience(request.headers.get("user-agent") ?? "")];
  const key = cacheKey(request, url, deploymentId);

  const cached = await store.match(key).catch(() => undefined);
  if (cached) {
    const ageSeconds = (now() - Number(cached.headers.get(RENDERED_AT_HEADER))) / 1000;
    if (ageSeconds >= 0 && ageSeconds < policy.freshSeconds) {
      return { response: cached, status: "hit" };
    }
    if (ageSeconds >= 0 && ageSeconds < policy.freshSeconds + policy.staleSeconds) {
      if (!refreshing.has(key.url)) {
        refreshing.add(key.url);
        context.waitUntil(
          render(renderRequest)
            .then((fresh) => storeIfCacheable(store, key, fresh, now(), renderBuildId))
            .catch(() => undefined)
            .finally(() => refreshing.delete(key.url)),
        );
      }
      return { response: cached, status: "stale" };
    }
    void cached.body?.cancel().catch(() => undefined);
  }

  const rendered = await render(renderRequest);
  if (!isCacheable(rendered, renderBuildId)) return { response: rendered, status: "miss" };
  const html = await rendered.text();
  const response = new Response(html, rendered);
  context.waitUntil(
    storeIfCacheable(store, key, new Response(html, rendered), now(), renderBuildId, html)
      .catch(() => undefined),
  );
  return { response, status: "miss" };
}

/** Keeps only the parameters the app reads, in a fixed order, so one page has one entry. */
function withRenderQueryParams(requestUrl: string): URL {
  const url = new URL(requestUrl);
  const kept = [...url.searchParams].filter(([name]) => RENDER_QUERY_PARAMS.has(name));
  url.search = "";
  for (const [name, value] of kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    url.searchParams.append(name, value);
  }
  return url;
}

function withoutPersonalHeaders(request: Request, url: URL): Request {
  const headers = new Headers(request.headers);
  for (const name of RENDER_IGNORED_HEADERS) headers.delete(name);
  // HEAD shares the GET entry; the caller drops the body.
  return new Request(url, { method: "GET", headers });
}

function cacheKey(request: Request, url: URL, deploymentId: string): Request {
  const layout = detectSsrLayoutHints(request.headers);
  const variant = `${layout.mobile ? "m" : "-"}${layout.tablet ? "t" : "-"}`;
  const key = new URL(
    `/__ssr-cache/${encodeURIComponent(deploymentId)}/${variant}${url.pathname}${url.search}`,
    url.origin,
  );
  return new Request(key.toString(), { method: "GET" });
}

function isCacheable(response: Response, renderBuildId?: string): boolean {
  if (renderBuildId && response.headers.get(RENDER_BUILD_HEADER) !== renderBuildId) return false;
  return response.status === 200 &&
    !response.headers.has("Set-Cookie") &&
    (response.headers.get("Content-Type") ?? "").startsWith("text/html");
}

async function storeIfCacheable(
  store: SsrCacheStore,
  key: Request,
  response: Response,
  renderedAt: number,
  renderBuildId?: string,
  knownHtml?: string,
): Promise<void> {
  if (!isCacheable(response, renderBuildId)) {
    await response.body?.cancel();
    // The page is gone or permanently moved now, for example a profile that
    // turned private or an event ID URL that now redirects to its slug. Drop
    // the old copy, or a stale hit would serve it for another week.
    if ([301, 308, 404, 410].includes(response.status)) {
      await store.delete?.(key);
    }
    return;
  }
  const html = knownHtml ?? await response.text();
  // A client-rendered fallback must not be stored for an hour or a week.
  if (!html.includes("ng-server-context")) return;
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", `public, max-age=${STORED_SECONDS}`);
  headers.set(RENDERED_AT_HEADER, String(renderedAt));
  await store.put(key, new Response(html, { status: 200, headers }));
}

/** Strips the cache bookkeeping before a cached page goes to the browser. */
export function toBrowserResponse(response: Response, status: SsrCacheStatus): Response {
  const headers = new Headers(response.headers);
  headers.delete(RENDERED_AT_HEADER);
  headers.delete(RENDER_BUILD_HEADER);
  headers.set(SSR_CACHE_STATUS_HEADER, status);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
