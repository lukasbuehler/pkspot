import {
  SUPPORTED_UI_LOCALES,
  LEGACY_UI_LOCALE_REDIRECTS,
} from "./app/config/ui-locales";
import { getLegacySsrRedirectTarget } from "./server-redirects";
import { isSensitiveProbePath } from "./request-path-policy.mjs";
import {
  renderWithSsrCache,
  toBrowserResponse,
  type SsrCacheStatus,
  type SsrCacheStore,
  type WorkerExecutionContext,
} from "./cloudflare-ssr-cache";
import { isEventCalendarFeedPath } from "./event-calendar-feed";

export interface CloudflareAssets {
  fetch(request: Request): Promise<Response>;
}

type RenderRequest = (
  request: Request,
) => Promise<Response | null> | Response | null;
const locales = new Set<string>(SUPPORTED_UI_LOCALES);
const sitemapLocalePattern = SUPPORTED_UI_LOCALES.map((locale) =>
  locale.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
).join("|");
const SITEMAP_PATH_PATTERN = new RegExp(
  `^(?:(?:\\/(?:${sitemapLocalePattern}))?\\/(?:assets\\/)?(sitemap\\.xml)|\\/(sitemap-[a-z]+-\\d+\\.xml))$`,
  "u",
);
const LEGACY_ASSET_HEADER = "X-PKSpot-Legacy-Asset";

export interface CloudflareWorkerEnvironment {
  ASSETS: CloudflareAssets;
  PKSPOT_APP_HOSTING_ASSET_FALLBACK?: string;
  /** Wrangler `version_metadata` binding; its id changes with every deploy. */
  CF_VERSION_METADATA?: { id?: string };
}

/** The Workers runtime's default cache; absent in Node tests and on workers.dev it is a no-op. */
function defaultSsrCacheStore(): SsrCacheStore | undefined {
  return (globalThis as { caches?: { default?: SsrCacheStore } }).caches?.default;
}

export function createCloudflareRequestHandler(
  render: RenderRequest,
  fetchLegacyAsset: (request: Request) => Promise<Response> = (request) => fetch(request),
  ssrCacheStore: () => SsrCacheStore | undefined = defaultSsrCacheStore,
  /** Set when a separate renderer Worker renders; see `renderWithSsrCache`. */
  renderBuildId?: string,
  /** Serves the iCal subscription feed; see `event-calendar-feed.ts`. */
  handleCalendarFeed?: (request: Request) => Promise<Response>,
) {
  return async (
    request: Request,
    environment: CloudflareWorkerEnvironment,
    context?: WorkerExecutionContext,
  ): Promise<Response> => {
    const url = new URL(request.url);
    const response = await routeRequest(
      request,
      url,
      environment.ASSETS,
      (renderRequest) => renderWithSsrCache({
        request: renderRequest,
        render: async (cacheRequest) =>
          (await render(cacheRequest)) ?? nullRenderResponse(url),
        deploymentId: environment.CF_VERSION_METADATA?.id,
        renderBuildId,
        store: ssrCacheStore(),
        context,
      }),
      // Only enable this after retaining App Hosting behind a Worker Route.
      // A same-host fetch from a Custom Domain would call the Worker again.
      environment.PKSPOT_APP_HOSTING_ASSET_FALLBACK === "route-origin" &&
      url.hostname === "pkspot.app" && !request.headers.has(LEGACY_ASSET_HEADER)
        ? fetchLegacyAsset : undefined,
      handleCalendarFeed,
    );
    const headers = new Headers(response.headers);
    if (
      url.hostname === "test.pkspot.app" ||
      url.hostname.endsWith(".test.pkspot.app") ||
      url.hostname.endsWith(".workers.dev")
    ) {
      headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    }
    return new Response(request.method === "HEAD" ? null : response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };
}

async function routeRequest(
  request: Request,
  url: URL,
  assets: CloudflareAssets,
  render: (request: Request) => Promise<{ response: Response; status: SsrCacheStatus }>,
  fetchLegacyAsset?: (request: Request) => Promise<Response>,
  handleCalendarFeed?: (request: Request) => Promise<Response>,
): Promise<Response> {
  // Apply the shared policy before redirects, asset lookups or Angular SSR.
  if (isSensitiveProbePath(url.pathname)) {
    return new Response("Not Found", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET, HEAD" },
    });
  }
  // The feed has no locale prefix and a file extension, so it must be routed
  // before the locale redirect and the static asset lookup.
  if (handleCalendarFeed && isEventCalendarFeedPath(url.pathname)) {
    return handleCalendarFeed(request);
  }
  const [, first] = url.pathname.split("/");
  const retired = Object.hasOwn(LEGACY_UI_LOCALE_REDIRECTS, first)
    ? LEGACY_UI_LOCALE_REDIRECTS[
        first as keyof typeof LEGACY_UI_LOCALE_REDIRECTS
      ]
    : undefined;
  if (retired)
    return redirect(
      `/${retired}${url.pathname.slice(first.length + 1)}${url.search}`,
      301,
    );
  if (url.pathname.endsWith("/index.html")) {
    return redirect(`${url.pathname.slice(0, -11) || "/"}${url.search}`, 301);
  }
  const legacy = getLegacySsrRedirectTarget(url.pathname + url.search);
  if (legacy) return redirect(legacy, 301);
  // The index and the files it lists, such as /sitemap-spots-1.xml.
  const sitemap = url.pathname.match(SITEMAP_PATH_PATTERN);
  if (sitemap) {
    return redirect(
      `https://storage.googleapis.com/parkour-base-project.appspot.com/${sitemap[1] ?? sitemap[2]}`,
      301,
    );
  }

  const localized = locales.has(first);
  if (
    url.pathname.includes("/assets/") ||
    url.pathname.startsWith("/.well-known/") ||
    // A last part made of digits is no extension: `/releases/1.3` is a page.
    /\/[^/]+\.(?!\d+$)[^./]+$/u.test(url.pathname)
  ) {
    const assetUrl = new URL(url);
    if (!localized) {
      assetUrl.pathname = `/en${url.pathname.startsWith("/.well-known/") ? "/assets" : ""}${url.pathname}`;
    }
    const response = await assets.fetch(new Request(assetUrl, request));
    const legacyBundle = localized && url.pathname.split("/").length === 3 &&
      /\/(?:main|polyfills|chunk|styles)-[a-zA-Z0-9_-]+\.(?:js|css)$/u.test(url.pathname);
    if (response.status === 404 && fetchLegacyAsset && legacyBundle) {
      try {
        const originRequest = new Request(request);
        originRequest.headers.set(LEGACY_ASSET_HEADER, "1");
        const legacy = await fetchLegacyAsset(originRequest);
        const expectedType = url.pathname.endsWith(".css")
          ? /text\/css/u : /(?:application|text)\/(?:x-)?javascript/u;
        const notModified = legacy.status === 304 &&
          (request.headers.has("If-None-Match") || request.headers.has("If-Modified-Since"));
        if (notModified || (legacy.status === 200 && expectedType.test(legacy.headers.get("Content-Type") ?? ""))) {
          await response.body?.cancel();
          return legacy;
        }
        await legacy.body?.cancel();
      } catch {
        console.warn("App Hosting legacy bundle fallback failed");
      }
    }
    const headers = new Headers(response.headers);
    if (response.status === 404) headers.set("Cache-Control", "no-store");
    if (url.pathname === "/firebase-messaging-sw.js") {
      headers.set("Service-Worker-Allowed", "/");
      headers.set("Cache-Control", "public, max-age=0, must-revalidate");
    }
    if (url.pathname.endsWith("/apple-app-site-association"))
      headers.set("Content-Type", "application/json");
    return new Response(response.body, { status: response.status, headers });
  }
  if (!localized) {
    const locale = preferredLocale(
      request.headers.get("Accept-Language") ?? "",
    );
    const response = redirect(
      `/${locale}${url.pathname === "/" ? "" : url.pathname}${url.search}`,
      302,
    );
    response.headers.set("Vary", "Accept-Language");
    return response;
  }
  // Express renders the map at the locale root without an extra redirect.
  if (url.pathname === `/${first}` || url.pathname === `/${first}/`)
    url.pathname = `/${first}/map`;
  const { response, status } = await render(new Request(url, request));
  // Browsers revalidate every navigation; the Worker answers from its edge cache.
  const browserResponse = toBrowserResponse(response, status);
  browserResponse.headers.set("Cache-Control", "no-cache");
  return browserResponse;
}

function nullRenderResponse(url: URL): Response {
  // Angular can return null after a navigation error, not only a missing route.
  // Log no URL/query data; the Worker invocation identifies the request.
  console.error("Cloudflare SSR returned no response", {
    locale: url.pathname.split("/")[1],
  });
  return new Response("Not Found", { status: 404 });
}

function redirect(location: string, status: number): Response {
  return new Response(null, {
    status,
    headers: { Location: location, "Cache-Control": "no-cache" },
  });
}

function preferredLocale(header: string): string {
  const preferences = header.split(",").map((entry) => {
    const [language, ...parameters] = entry.trim().toLowerCase().split(";");
    const quality = parameters.find((value) => value.trim().startsWith("q="));
    return {
      locale: language.split("-")[0],
      weight: quality ? Number(quality.trim().slice(2)) : 1,
    };
  });
  return (
    preferences
      .filter(({ weight }) => weight > 0 && weight <= 1)
      .sort((a, b) => b.weight - a.weight)
      .find(({ locale }) => locales.has(locale))?.locale ?? "en"
  );
}
