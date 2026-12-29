export const CLIENT_REGION_HEADER = "x-pkspot-client-region";
export const LONG_LIVED_ASSET_CACHE_CONTROL =
  "public, max-age=31536000, immutable";
export const REVALIDATING_ASSET_CACHE_CONTROL =
  "public, max-age=0, must-revalidate";
export const DYNAMIC_SSR_CACHE_CONTROL = "no-cache";
export const MISSING_ASSET_CACHE_CONTROL = "no-store";
export const PUBLIC_CALLABLE_FUNCTIONS = new Set([
  "getPublicImportProvenance",
]);
const RETIRED_UI_LOCALE_REDIRECTS = {
  "de-CH": "de",
};
export const QR_STICKER_CAMPAIGNS = {
  nice: {
    campaign: "nice-spot-v1",
    medium: "qr",
    source: "sticker",
    targetPath: "/map",
  },
};
const STATIC_SSR_PATHS = new Set([
  "/",
  "/about",
  "/support",
  "/contact",
  "/sign-in",
  "/sign-up",
  "/forgot-password",
  "/terms-of-service",
  "/tos",
  "/privacy-policy",
  "/pp",
  "/impressum",
  "/data-sources",
  "/releases",
  "/contribute",
]);
// Release notes only change with a deploy, so every release page is static.
const STATIC_SSR_PREFIXES = ["/releases/"];

export { isSensitiveProbePath } from "./request-path-policy.mjs";

export function normalizeClientRegionHeader(value) {
  if (Array.isArray(value)) {
    return normalizeClientRegionHeader(value[0]);
  }

  if (typeof value !== "string") {
    return null;
  }

  const normalizedValue = value.trim().toUpperCase();
  return /^[A-Z]{2}$/u.test(normalizedValue) ? normalizedValue : null;
}

export function getTrustedClientRegionFromHeaders(headers) {
  return normalizeClientRegionHeader(headers?.[CLIENT_REGION_HEADER]);
}

export function applyTrustedClientRegionHeader(headers) {
  const normalizedRegion = getTrustedClientRegionFromHeaders(headers);

  if (normalizedRegion) {
    headers[CLIENT_REGION_HEADER] = normalizedRegion;
    return normalizedRegion;
  }

  delete headers[CLIENT_REGION_HEADER];
  return null;
}

export function getQrStickerCampaign(slug) {
  if (typeof slug !== "string") {
    return null;
  }

  return QR_STICKER_CAMPAIGNS[slug] ?? null;
}

export function getQrStickerRedirectTarget(originalUrl, slug = "nice") {
  const campaign = getQrStickerCampaign(slug);
  if (!campaign) {
    return null;
  }

  const sourceUrl = new URL(originalUrl || `/qr/${slug}`, "https://pkspot.app");
  const targetUrl = new URL(campaign.targetPath, "https://pkspot.app");

  sourceUrl.searchParams.forEach((value, key) => {
    if (!key.toLowerCase().startsWith("utm_")) {
      targetUrl.searchParams.append(key, value);
    }
  });

  targetUrl.searchParams.set("utm_source", campaign.source);
  targetUrl.searchParams.set("utm_medium", campaign.medium);
  targetUrl.searchParams.set("utm_campaign", campaign.campaign);

  return `${targetUrl.pathname}${targetUrl.search}`;
}

export function getRetiredUiLocaleRedirectTarget(originalUrl) {
  if (typeof originalUrl !== "string") {
    return null;
  }

  const queryStart = originalUrl.indexOf("?");
  const pathname =
    queryStart === -1 ? originalUrl : originalUrl.slice(0, queryStart);
  const search = queryStart === -1 ? "" : originalUrl.slice(queryStart);

  for (const [retiredLocale, targetLocale] of Object.entries(
    RETIRED_UI_LOCALE_REDIRECTS,
  )) {
    const localePrefix = `/${retiredLocale}`;
    if (pathname !== localePrefix && !pathname.startsWith(`${localePrefix}/`)) {
      continue;
    }

    return `/${targetLocale}${pathname.slice(localePrefix.length)}${search}`;
  }

  return null;
}

export function handleQrStickerRequest(req, res, next) {
  const slug = req?.params?.slug;
  const target = getQrStickerRedirectTarget(req?.originalUrl, slug);
  if (!target) {
    return next();
  }

  res.setHeader("Cache-Control", "no-store");
  return res.redirect(302, target);
}

export async function proxyPublicCallableRequest(
  req,
  res,
  fetchImpl,
) {
  const functionName = req?.params?.functionName;
  if (!PUBLIC_CALLABLE_FUNCTIONS.has(functionName)) {
    return res.status(404).send("Unknown public function");
  }

  const projectId = process.env["GCLOUD_PROJECT"] || "parkour-base-project";
  const functionUrl =
    `https://europe-west1-${projectId}.cloudfunctions.net/${functionName}`;

  try {
    const upstream = await fetchImpl(functionUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body),
    });
    const responseBody = await upstream.text();

    res.setHeader("Cache-Control", "no-store");
    res.setHeader(
      "Content-Type",
      upstream.headers.get("content-type") || "application/json",
    );
    return res.status(upstream.status).send(responseBody);
  } catch (error) {
    console.error(`Failed to proxy public function ${functionName}:`, error);
    return res.status(502).json({
      error: {
        status: "UNAVAILABLE",
        message: "The public function is temporarily unavailable.",
      },
    });
  }
}

/** Express-compatible handler; Express passes `next` as its third argument. */
export async function handlePublicCallableRequest(req, res) {
  return proxyPublicCallableRequest(req, res, fetch);
}

function hasVersionQuery(req) {
  const originalUrl = req?.originalUrl ?? req?.url;
  if (typeof originalUrl !== "string") {
    return false;
  }

  const queryStart = originalUrl.indexOf("?");
  if (queryStart === -1) {
    return false;
  }

  const params = new URLSearchParams(originalUrl.slice(queryStart + 1));
  return params.has("v");
}

function hasFingerprintInFilename(filePath) {
  if (typeof filePath !== "string") {
    return false;
  }

  const filename = filePath.split(/[\\/]/u).pop() ?? "";
  // Angular's generated chunks can use URL-safe base64 hashes. Limit that
  // alphabet to bundle names so stable hyphenated assets still revalidate.
  return (
    /-[a-z0-9]{8,}(?=\.[^.]+$)/iu.test(filename) ||
    /^(?:chunk|main|polyfills|styles)-[a-z0-9_-]{8,}\.(?:js|css)$/iu.test(filename)
  );
}

export function getStaticAssetCacheControl(req, filePath) {
  if (hasVersionQuery(req) || hasFingerprintInFilename(filePath)) {
    return LONG_LIVED_ASSET_CACHE_CONTROL;
  }

  return REVALIDATING_ASSET_CACHE_CONTROL;
}

function stripLocalePrefix(pathname, supportedLanguageCodes = []) {
  const normalizedPath = pathname || "/";
  const cleanPath = normalizedPath.split("?")[0].split("#")[0] || "/";
  const segments = cleanPath.split("/").filter(Boolean);

  if (
    segments.length > 0 &&
    supportedLanguageCodes.includes(segments[0])
  ) {
    const withoutLocale = `/${segments.slice(1).join("/")}`;
    return withoutLocale === "/" ? "/" : withoutLocale.replace(/\/+$/u, "");
  }

  return cleanPath === "/" ? "/" : cleanPath.replace(/\/+$/u, "");
}

export function isStaticSsrPath(pathname, supportedLanguageCodes = []) {
  const path = stripLocalePrefix(pathname, supportedLanguageCodes);
  return (
    STATIC_SSR_PATHS.has(path) ||
    STATIC_SSR_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

export function applySsrDocumentCacheHeaders(
  res,
  pathname,
  lastModified,
  supportedLanguageCodes = []
) {
  if (isStaticSsrPath(pathname, supportedLanguageCodes)) {
    res.setHeader("Cache-Control", REVALIDATING_ASSET_CACHE_CONTROL);
    res.setHeader("Last-Modified", lastModified);
    return;
  }

  res.setHeader("Cache-Control", DYNAMIC_SSR_CACHE_CONTROL);
  res.removeHeader("Last-Modified");
}

export function sendMissingAssetResponse(res, requestPath) {
  if (res.headersSent) {
    return;
  }

  res.setHeader("Cache-Control", MISSING_ASSET_CACHE_CONTROL);
  res.status(404).type("text/plain").send(`Asset not found: ${requestPath}`);
}
