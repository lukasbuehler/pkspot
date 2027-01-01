import path from "node:path";
import express from "express";
import compression from "compression";
import {
  applySsrDocumentCacheHeaders,
  applyTrustedClientRegionHeader,
  handlePublicCallableRequest,
  handleQrStickerRequest,
  isSensitiveProbePath,
  getRetiredUiLocaleRedirectTarget,
  getStaticAssetCacheControl,
  REVALIDATING_ASSET_CACHE_CONTROL,
  sendMissingAssetResponse,
} from "./proxy-server-helpers.mjs";
import {
  LAST_MODIFIED,
  SUPPORTED_LANGUAGE_CODES as supportedLanguageCodes,
} from "./build-info.mjs";

const defaultLanguage = "en";
const indexNowKeyFile = "82fdb2d7e4c14ed3b16a03f9fe6d3295.txt";
const sitemapBucketUrl =
  "https://storage.googleapis.com/parkour-base-project.appspot.com";
const sitemapUrl = `${sitemapBucketUrl}/sitemap.xml`;
const serverExpressApps = {};
const localizedBrowserFileExtensions = new Set([
  ".css",
  ".ico",
  ".js",
  ".json",
  ".map",
  ".png",
  ".svg",
  ".txt",
  ".webmanifest",
  ".webp",
  ".woff",
  ".woff2",
]);

for (const lang of supportedLanguageCodes) {
  serverExpressApps[lang] = (await import(`./${lang}/server.mjs`)).app;
  console.log("Loaded server for lang:", lang);
}

function detectLanguage(req, res, next) {
  console.log(JSON.stringify(req.path));

  // Extract the first segment of the path (e.g., "en" from "/en/map")
  const pathSegments = req.path.split("/").filter(Boolean);
  const firstSegment = pathSegments[0];

  // If the first segment is a valid language code, pass control to the next middleware
  if (supportedLanguageCodes.includes(firstSegment)) {
    return next(); // TODO is return needed here?
  }

  // Extract the preferred language from the Accept-Language header
  const acceptLanguage = req.headers["accept-language"];
  let preferredLanguage = defaultLanguage;

  // TODO remove
  // console.log("preferredLanguage is", preferredLanguage);
  // console.log("pathSegments is", pathSegments.join(","));
  // console.log("first segment is", firstSegment);
  // console.log("path is", `${req.path}`);

  if (acceptLanguage) {
    const browserLanguages = acceptLanguage
      .split(",")
      .map((lang) => lang.split(";")[0]);
    const uniqueLanguages = new Set();

    for (const lang of browserLanguages) {
      const baseLang = lang.split("-")[0];
      if (!uniqueLanguages.has(lang)) {
        uniqueLanguages.add(lang); // Add full language code
      }
      if (!uniqueLanguages.has(baseLang)) {
        uniqueLanguages.add(baseLang); // Add base language
      }
    }

    const languages = Array.from(uniqueLanguages);

    preferredLanguage =
      languages.find((lang) => supportedLanguageCodes.includes(lang)) ||
      defaultLanguage;
  }

  const targetUrl =
    req.originalUrl === "/"
      ? `/${preferredLanguage}`
      : `/${preferredLanguage}${req.originalUrl}`;
  return res.redirect(301, targetUrl);
}

function isKnownAngularRoute(pathname) {
  const cleanPath = (pathname || "/").split("?")[0].split("#")[0] || "/";
  const segments = cleanPath.split("/").filter(Boolean);
  const [first, second, third, fourth] = segments;

  if (segments.length === 0) return true;

  const staticRoutes = new Set([
    "about",
    "support",
    "contact",
    "safety",
    "terms-of-service",
    "tos",
    "privacy-policy",
    "pp",
    "impressum",
    "data-sources",
    "activity",
    "kml-import",
    "embed",
    "events",
    "profile",
    "account",
    "sign-in",
    "sign-up",
    "forgot-password",
    "settings",
    "leaderboard",
  ]);

  if (staticRoutes.has(first)) return true;
  if (first === "moderation") return true;
  if (first === "s" && second) return true;
  if (first === "e" && second) return true;
  if (first === "u" && second) return true;
  if (first === "__" && second === "auth" && third === "action") return true;
  if (first === "event" && second) return true;

  if (first === "embedded") {
    return (
      second === "map" ||
      second === "results" ||
      (second === "event" && Boolean(third)) ||
      second === "events"
    );
  }

  if (first === "map") {
    if (!second) return true;
    if (second === "spots") {
      if (!third) return true;
      return !fourth || fourth === "edits" || fourth === "c";
    }
    if (second === "communities" || second === "community") return Boolean(third);
    if (second === "events" || second === "event") return Boolean(third);
    return true;
  }

  return false;
}

function isLocalizedBrowserFileRequest(assetName) {
  return (
    typeof assetName === "string" &&
    !assetName.includes("/") &&
    localizedBrowserFileExtensions.has(path.extname(assetName))
  );
}

function run() {
  const port = process.env.PORT || 8080;
  const server = express();
  const __dirname = path.dirname(new URL(import.meta.url).pathname);

  server.use(compression());
  // Do not redirect or bootstrap Angular for requests for server secrets.
  server.use((req, res, next) => {
    if (!isSensitiveProbePath(req.path)) return next();
    res.setHeader("Cache-Control", "no-store");
    res.status(404).type("text/plain").send("Not Found");
  });
  server.set("trust proxy", 1); // Express trusts exactly 1 proxy hop (For Firebase App Hosting)
  server.use((req, _res, next) => {
    applyTrustedClientRegionHeader(req.headers);
    next();
  });

  server.get("*", (req, res, next) => {
    const redirectTarget = getRetiredUiLocaleRedirectTarget(req.originalUrl);
    if (!redirectTarget) {
      return next();
    }

    return res.redirect(301, redirectTarget);
  });

  // The iCal subscription feed has no locale prefix. Each localized app
  // serves the same feed, so the default one answers it.
  server.get("/calendar/events.ics", serverExpressApps[defaultLanguage]());

  server.get("/qr/:slug", async (req, res, next) => {
    return handleQrStickerRequest(req, res, next);
  });

  server.post(
    "/api/functions/:functionName",
    express.json({ limit: "4kb" }),
    handlePublicCallableRequest,
  );

  const rootIconPaths = {
    "/favicon.ico": "../browser/en/favicon.ico",
    "/favicon-16x16.png": "../browser/en/assets/icons/favicon-16x16.png",
    "/favicon-32x32.png": "../browser/en/assets/icons/favicon-32x32.png",
    "/favicon-48x48.png": "../browser/en/assets/icons/favicon-48x48.png",
    "/apple-touch-icon.png": "../browser/en/assets/icons/apple-touch-icon.png",
  };

  server.get(Object.keys(rootIconPaths), (req, res) => {
    const iconRelativePath = rootIconPaths[req.path];
    if (!iconRelativePath) {
      return res.status(404).send(`Icon not found: ${req.path}`);
    }

    const iconPath = path.join(__dirname, iconRelativePath);
    console.log(`Serving root icon: ${req.path} from ${iconPath}`);

    res.setHeader("Cache-Control", getStaticAssetCacheControl(req, iconPath));
    return res.sendFile(iconPath, (err) => {
      if (err) {
        console.error(`Failed to serve root icon ${req.path}:`, err.message);
        sendMissingAssetResponse(res, req.path);
      }
    });
  });

  server.get("/firebase-messaging-sw.js", (req, res) => {
    const workerPath = path.join(
      __dirname,
      "../browser/en/firebase-messaging-sw.js",
    );
    res.setHeader("Cache-Control", REVALIDATING_ASSET_CACHE_CONTROL);
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Service-Worker-Allowed", "/");
    return res.sendFile(workerPath, (err) => {
      if (err) {
        console.error("Failed to serve Firebase messaging worker:", err.message);
        sendMissingAssetResponse(res, req.path);
      }
    });
  });

  server.get(["/sitemap.xml", "/assets/sitemap.xml"], (_req, res) => {
    res.redirect(301, sitemapUrl);
  });

  // The files the index lists, such as /sitemap-spots-1.xml.
  server.get(/^\/sitemap-[a-z]+-\d+\.xml$/u, (req, res) => {
    res.redirect(301, `${sitemapBucketUrl}${req.path}`);
  });

  server.get("/:lang/assets/sitemap.xml", (req, res, next) => {
    if (!supportedLanguageCodes.includes(req.params.lang)) {
      return next();
    }

    return res.redirect(301, sitemapUrl);
  });

  // Serve browser entry files emitted next to each localized index, such as
  // /en/main.js, /en/polyfills.js, /en/styles.css, and /en/chunk-*.js.
  server.get("/:lang/:asset", (req, res, next) => {
    const { lang, asset } = req.params;
    if (
      !supportedLanguageCodes.includes(lang) ||
      !isLocalizedBrowserFileRequest(asset)
    ) {
      return next();
    }

    const assetPath = path.join(__dirname, `../browser/${lang}`, asset);
    console.log(`Serving localized browser file: ${req.path} from ${assetPath}`);

    res.setHeader("Cache-Control", getStaticAssetCacheControl(req, assetPath));
    return res.sendFile(assetPath, (err) => {
      if (err) {
        console.error(
          `Failed to serve localized browser file ${req.path}:`,
          err.message,
        );
        sendMissingAssetResponse(res, req.path);
      }
    });
  });

  server.get("/assets/*", (req, res) => {
    const assetPath = path.join(__dirname, "../browser/en", req.path);
    console.log(`Serving asset: ${req.path} from ${assetPath}`);

    // Keep fingerprinted assets immutable, but force stable URLs to revalidate.
    res.setHeader("Cache-Control", getStaticAssetCacheControl(req, assetPath));

    // Send file with error handling
    res.sendFile(assetPath, (err) => {
      if (err) {
        console.error(`Failed to serve asset ${req.path}:`, err.message);
        sendMissingAssetResponse(res, req.path);
      }
    });
  });

  // Handle language-specific asset requests (e.g., /en/assets/*)
  server.get("/:lang/assets/*", (req, res) => {
    const { lang } = req.params;
    if (supportedLanguageCodes.includes(lang)) {
      const assetPath = path.join(
        __dirname,
        `../browser/${lang}`,
        req.path.substring(lang.length + 1),
      );
      console.log(
        `Serving language-specific asset: ${req.path} from ${assetPath}`,
      );

      // Keep fingerprinted assets immutable, but force stable URLs to revalidate.
      res.setHeader("Cache-Control", getStaticAssetCacheControl(req, assetPath));

      res.sendFile(assetPath, (err) => {
        if (err) {
          console.error(
            `Failed to serve language-specific asset ${req.path}:`,
            err.message,
          );
          sendMissingAssetResponse(res, req.path);
        }
      });
    } else {
      res.status(404).send("Language not supported");
    }
  });

  // Serve .well-known files for iOS Universal Links and Android App Links
  server.get("/.well-known/*", (req, res) => {
    const wellKnownPath = path.join(
      __dirname,
      "../browser/en/assets",
      req.path,
    );
    console.log(`Serving .well-known file: ${req.path} from ${wellKnownPath}`);

    // Set appropriate content type for apple-app-site-association
    if (req.path.includes("apple-app-site-association")) {
      res.setHeader("Content-Type", "application/json");
    }

    // Override global cache header - revalidate frequently
    res.setHeader("Cache-Control", "public, max-age=3600");

    res.sendFile(wellKnownPath, (err) => {
      if (err) {
        console.error(
          `Failed to serve .well-known file ${req.path}:`,
          err.message,
        );
        res.status(404).send(`File not found: ${req.path}`);
      }
    });
  });

  server.get("/robots.txt", (req, res) => {
    res.setHeader("Cache-Control", REVALIDATING_ASSET_CACHE_CONTROL);
    res.setHeader("Last-Modified", LAST_MODIFIED);
    res.sendFile(path.join(__dirname, "../browser/en/robots.txt"));
  });

  server.get(`/${indexNowKeyFile}`, (req, res) => {
    res.setHeader("Cache-Control", REVALIDATING_ASSET_CACHE_CONTROL);
    res.setHeader("Last-Modified", LAST_MODIFIED);
    res.sendFile(path.join(__dirname, "../browser/en", indexNowKeyFile));
  });

  // Handle index.html requests at any path depth - redirect to SSR routes
  server.get("**/index.html", (req, res) => {
    // Remove /index.html from the path to get the directory path
    const pathWithoutIndex = req.path.replace(/\/index\.html$/, "");

    if (pathWithoutIndex === "") {
      // Root index.html -> redirect to root for language detection
      res.redirect(301, "/");
    } else {
      // Check if path starts with a supported language
      const pathSegments = pathWithoutIndex.split("/").filter(Boolean);
      const firstSegment = pathSegments[0];

      if (supportedLanguageCodes.includes(firstSegment)) {
        // Path like "/en/some/path/index.html" -> redirect to "/en/some/path"
        res.redirect(301, pathWithoutIndex);
      } else {
        // Path like "/some/path/index.html" -> redirect to "/some/path" for language detection
        res.redirect(301, pathWithoutIndex || "/");
      }
    }
  });

  // Android Early Access redirect (covers /android-early-access and /:lang/android-early-access)
  server.get("**/android-early-access", (req, res) => {
    res.redirect(
      301,
      "https://play.google.com/store/apps/details?id=com.pkspot.app",
    );
  });

  server.use((req, res, next) => {
    applySsrDocumentCacheHeaders(
      res,
      req.path,
      LAST_MODIFIED,
      supportedLanguageCodes,
    );
    next();
  });

  // Redirect based on preffered language
  server.get("*", detectLanguage);

  // Mount language specific angular SSR server apps
  for (const lang of supportedLanguageCodes) {
    server.use(`/${lang}`, (req, res, next) => {
      if (!isKnownAngularRoute(req.path)) {
        res.status(404);
      }
      next();
    });
    server.use(`/${lang}`, serverExpressApps[lang]());
  }

  // Catch-all route for unmatched requests
  server.use((req, res) => {
    res.status(404).send("Not Found");
  });

  server.listen(port, () => {
    console.log(`Node Express server listening on http://localhost:${port}`);
  });
}

run();
