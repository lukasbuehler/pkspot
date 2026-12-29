import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const serverPort = process.env.PKSPOT_TEST_BUILD_PORT || "4180";
const baseUrl = `http://localhost:${serverPort}`;
const nvmNodeDir = path.join(process.env.HOME || "", ".nvm", "versions", "node");
const smokeFetchTimeoutMs = Number.parseInt(
  process.env.PKSPOT_TEST_BUILD_FETCH_TIMEOUT_MS || "15000",
  10
);

const angularJsonPath = path.join(repoRoot, "angular.json");
const srcProxyServerPath = path.join(repoRoot, "src", "proxy-server.mjs");
const srcProxyHelpersPath = path.join(
  repoRoot,
  "src",
  "proxy-server-helpers.mjs"
);
const distServerDir = path.join(repoRoot, "dist", "pkspot", "server");
const distBrowserDir = path.join(repoRoot, "dist", "pkspot", "browser");
const distProxyServerPath = path.join(distServerDir, "server.mjs");
const distProxyHelpersPath = path.join(
  distServerDir,
  "proxy-server-helpers.mjs"
);
const buildInfoPath = path.join(distServerDir, "build-info.mjs");
const sharedAssetPath = path.join(
  distBrowserDir,
  "en",
  "assets",
  "fonts",
  "icons_list.txt"
);

function getPreferredNodeBinDir() {
  const currentMajor = Number.parseInt(process.versions.node.split(".")[0] || "", 10);
  if (Number.isInteger(currentMajor) && currentMajor % 2 === 0) {
    return null;
  }

  if (!existsSync(nvmNodeDir)) {
    return null;
  }

  const preferredMajors = [22, 20, 18];
  const installedVersions = readdirSync(nvmNodeDir)
    .filter((entry) => /^v\d+\.\d+\.\d+$/.test(entry))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

  for (const preferredMajor of preferredMajors) {
    const match = installedVersions.find((version) =>
      version.startsWith(`v${preferredMajor}.`)
    );
    if (match) {
      const binDir = path.join(nvmNodeDir, match, "bin");
      if (existsSync(path.join(binDir, process.platform === "win32" ? "node.exe" : "node"))) {
        return binDir;
      }
    }
  }

  return null;
}

const preferredNodeBinDir = getPreferredNodeBinDir();
const npmCommand = preferredNodeBinDir
  ? path.join(preferredNodeBinDir, process.platform === "win32" ? "npm.cmd" : "npm")
  : process.platform === "win32"
    ? "npm.cmd"
    : "npm";
const nodeCommand = preferredNodeBinDir
  ? path.join(preferredNodeBinDir, process.platform === "win32" ? "node.exe" : "node")
  : process.execPath;
const runtimeEnv = preferredNodeBinDir
  ? {
      ...process.env,
      PATH: `${preferredNodeBinDir}${path.delimiter}${process.env.PATH || ""}`,
    }
  : process.env;

function runNpmScript(scriptName) {
  console.log(`\n==> npm run ${scriptName}`);
  if (preferredNodeBinDir) {
    console.log(`Using Node runtime from ${preferredNodeBinDir}`);
  }
  try {
    execFileSync(npmCommand, ["run", scriptName], {
      cwd: repoRoot,
      stdio: "inherit",
      env: runtimeEnv,
    });
  } catch (error) {
    if (error?.status === 86) {
      process.exit(86);
    }
    throw error;
  }
}

function getSupportedLanguageCodes() {
  const angularConfig = JSON.parse(readFileSync(angularJsonPath, "utf8"));
  const projectName =
    angularConfig.defaultProject || Object.keys(angularConfig.projects)[0];
  const project = angularConfig.projects[projectName];

  assert.ok(project?.i18n, "Expected i18n configuration in angular.json");

  const sourceLocale = project.i18n.sourceLocale;
  const locales = project.i18n.locales || {};
  const codes = [];

  if (typeof sourceLocale === "string") {
    codes.push(sourceLocale);
  } else if (sourceLocale?.code) {
    codes.push(sourceLocale.code);
  }

  codes.push(...Object.keys(locales));
  return [...new Set(codes)];
}

function assertFileExists(filePath, description) {
  assert.ok(existsSync(filePath), `${description} missing at ${filePath}`);
}

function assertBrowserEntryExists(locale) {
  const indexHtmlPath = path.join(distBrowserDir, locale, "index.html");
  const indexCsrHtmlPath = path.join(distBrowserDir, locale, "index.csr.html");

  assert.ok(
    existsSync(indexHtmlPath) || existsSync(indexCsrHtmlPath),
    `Browser entry for ${locale} missing at ${indexHtmlPath} or ${indexCsrHtmlPath}`
  );
}

async function waitForServer(url, serverProcess, logBuffer, timeoutMs = 60_000) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (serverProcess.exitCode !== null) {
      throw new Error(
        `SSR server exited early with code ${serverProcess.exitCode}\n${logBuffer.join("")}`
      );
    }

    try {
      const response = await fetchWithTimeout(
        url,
        {
          redirect: "manual",
          headers: { "cache-control": "no-cache" },
        },
        "SSR readiness probe"
      );
      if (response.status > 0) {
        return;
      }
    } catch {
      // Server not ready yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 500));
  }

  throw new Error(
    `Timed out waiting for SSR server at ${url}\n${logBuffer.join("")}`
  );
}

async function fetchWithTimeout(url, options = {}, description = url) {
  const timeoutMs = Number.isFinite(smokeFetchTimeoutMs)
    ? smokeFetchTimeoutMs
    : 15_000;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: options.signal ?? controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(
        `Timed out after ${timeoutMs}ms while fetching ${description}: ${url}`
      );
    }

    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

// Check actual SSR output: metadata service unit tests cannot catch missing templates.
function assertPageIdentity(html, routeLabel, expectedHeading) {
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] || "";
  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  assert.equal(titles.length, 1, `${routeLabel} should have exactly one document title`);
  assert.match(titles[0][1], expectedHeading, `${routeLabel} title should identify the page`);
  const descriptions = [...head.matchAll(/<meta\b(?=[^>]*\bname="description")(?=[^>]*\bcontent="([^\"]+)")[^>]*>/gi)];
  assert.equal(descriptions.length, 1, `${routeLabel} needs one nonempty meta description`);
  const body = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  const headings = [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  assert.equal(headings.length, 1, `${routeLabel} should have exactly one primary H1`);
  const text = headings[0][1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text, expectedHeading, `${routeLabel} H1 should identify the page`);
}

/**
 * Root-absolute anchors ignore `<base href>`, so an app link such as
 * `/map/spots/x` without a locale makes every crawler hop through a redirect.
 */
function assertInternalLinksLocalized(html, routeLabel) {
  const unlocalized = [...html.matchAll(/<a\b[^>]*\shref="(\/[^"]*)"/gi)]
    .map((match) => match[1])
    .filter(
      (href) =>
        !href.startsWith("//") &&
        !/^\/(?:en|de|fr|it|es|nl)(?:[/?#]|$)/u.test(href) &&
        !/^\/(?:assets|favicon)/u.test(href),
    );
  assert.deepEqual(
    unlocalized,
    [],
    `${routeLabel} internal links should include the locale prefix`,
  );
}

function assertCrawlerSurface(html, routeLabel, expected = {}) {
  assertPageIdentity(html, routeLabel, expected.heading);
  assertInternalLinksLocalized(html, routeLabel);
  assert.match(html, /<!doctype html>/i, `${routeLabel} should return HTML`);
  assert.match(
    html,
    /<meta property="og:title"[^>]+content="[^"]+"/,
    `${routeLabel} should include an OpenGraph title`
  );
  assert.match(
    html,
    /<meta property="og:image"[^>]+content="https:\/\/[^"]+"/,
    `${routeLabel} should include an absolute OpenGraph image`
  );
  assert.match(
    html,
    /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/[^"]+"/,
    `${routeLabel} should include an absolute OpenGraph URL`
  );
  assert.match(
    html,
    /<link rel="canonical" href="https:\/\/pkspot\.app\/en\/[^"]+"/,
    `${routeLabel} should include a canonical link`
  );
  // Profiles only add Person markup when the profile is fully public, and site
  // identity markup lives on home and About, so a profile may have none.
  if (expected.structuredData !== false) {
    assert.match(
      html,
      /<script type="application\/ld\+json"[^>]*>/,
      `${routeLabel} should include structured data`
    );
  }

  if (expected.title) {
    assert.match(
      html,
      expected.title,
      `${routeLabel} should include the expected title signal`
    );
  }
  if (expected.ogUrl) {
    assert.match(
      html,
      expected.ogUrl,
      `${routeLabel} should include the expected OpenGraph URL`
    );
  }
  if (expected.body) {
    assert.match(
      html,
      expected.body,
      `${routeLabel} should include the expected body content`
    );
  }
}

function assertBodyCrawlerContent(html, routeLabel, expectedBodyPatterns) {
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  assert.ok(bodyMatch, `${routeLabel} should include a body element`);

  const body = bodyMatch[1] || "";
  assert.doesNotMatch(
    body,
    /Preparing map layout/,
    `${routeLabel} body should not stop at the map layout placeholder`
  );
  assert.doesNotMatch(
    body,
    /Falling back to client side rendering|Loading events/,
    `${routeLabel} body should not be a loading or CSR fallback shell`
  );

  for (const pattern of expectedBodyPatterns) {
    assert.match(
      body,
      pattern,
      `${routeLabel} body should include ${pattern.toString()}`
    );
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractLocalBrowserAssetUrls(html, locale) {
  const assetUrls = new Set();
  const htmlWithoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
  const attributePattern = /\b(?:href|src)=["']([^"']+)["']/gi;
  let match;

  while ((match = attributePattern.exec(htmlWithoutComments)) !== null) {
    const rawUrl = match[1];
    if (
      rawUrl.startsWith("http://") ||
      rawUrl.startsWith("https://") ||
      rawUrl.startsWith("//") ||
      rawUrl.startsWith("data:") ||
      rawUrl.startsWith("#")
    ) {
      continue;
    }

    const url = new URL(rawUrl, `${baseUrl}/${locale}/`);
    if (url.origin !== baseUrl || !url.pathname.startsWith(`/${locale}/`)) {
      continue;
    }

    if (/\.(?:css|js|webmanifest)$/u.test(url.pathname)) {
      assetUrls.add(`${url.pathname}${url.search}`);
    }
  }

  return [...assetUrls].sort();
}

function assertStaticSsrCacheHeaders(response, description) {
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=0, must-revalidate",
    `${description} should require revalidation`
  );
  assert.ok(
    !Number.isNaN(Date.parse(response.headers.get("last-modified") || "")),
    `${description} should include a valid Last-Modified header`
  );
}

function assertDynamicSsrCacheHeaders(response, description) {
  assert.equal(
    response.headers.get("cache-control"),
    "no-cache",
    `${description} should require fresh revalidation`
  );
  assert.equal(
    response.headers.get("last-modified"),
    null,
    `${description} should not expose build-time Last-Modified`
  );
}

function assertImmutableAssetCacheHeaders(response, assetUrl) {
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
    `Browser asset should be immutable: ${assetUrl}`
  );
}

function assertRevalidatingAssetCacheHeaders(response, assetUrl) {
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=0, must-revalidate",
    `Stable asset URL should require revalidation: ${assetUrl}`
  );
}

function isVersionedAssetUrl(assetUrl) {
  const url = new URL(assetUrl, baseUrl);
  const filename = path.basename(url.pathname);
  return (
    url.searchParams.has("v") ||
    /-[a-z0-9]{8,}(?=\.[^.]+$)/iu.test(filename) ||
    /^(?:chunk|main|polyfills|styles)-[a-z0-9_-]{8,}\.(?:js|css)$/iu.test(filename)
  );
}

function assertBrowserAssetCacheHeaders(response, assetUrl) {
  const pathname = new URL(assetUrl, baseUrl).pathname;
  const extension = path.extname(pathname);
  const isVersioned = isVersionedAssetUrl(assetUrl);

  if ((extension === ".js" || extension === ".css") && !isVersioned) {
    assert.fail(`Browser JS/CSS asset should be fingerprinted: ${assetUrl}`);
  }

  if (isVersioned) {
    assertImmutableAssetCacheHeaders(response, assetUrl);
    return;
  }

  assertRevalidatingAssetCacheHeaders(response, assetUrl);
}

async function assertBrowserAssetsLoad(html, locale, serverLogs, serverLogOffset) {
  const assetUrls = extractLocalBrowserAssetUrls(html, locale);
  assert.ok(
    assetUrls.length > 0,
    `${locale} SSR HTML should reference local browser scripts or styles`
  );

  for (const assetUrl of assetUrls) {
    const response = await fetchWithTimeout(
      `${baseUrl}${assetUrl}`,
      {
        redirect: "manual",
      },
      `${locale} browser asset ${assetUrl}`
    );
    assert.equal(
      response.status,
      200,
      `${locale} browser asset referenced by SSR HTML should be served: ${assetUrl}`
    );
    assertBrowserAssetCacheHeaders(response, assetUrl);
    assert.ok(
      (await response.arrayBuffer()).byteLength > 0,
      `${locale} browser asset referenced by SSR HTML should not be empty: ${assetUrl}`
    );
  }

  const logs = serverLogs.slice(serverLogOffset).join("");
  assert.doesNotMatch(
    logs,
    /Failed to serve|Asset not found|File not found|ENOENT/i,
    `${locale} SSR server should not log static asset serving errors`
  );
}

async function main() {
  const supportedLanguageCodes = getSupportedLanguageCodes();

  runNpmScript("build:prod");

  console.log("\n==> verifying copied server files and build info");
  assertFileExists(distProxyServerPath, "Copied proxy server");
  assertFileExists(distProxyHelpersPath, "Copied proxy server helpers");
  assert.equal(
    readFileSync(path.join(distServerDir, "request-path-policy.mjs"), "utf8"),
    readFileSync(path.join(repoRoot, "src/request-path-policy.mjs"), "utf8"),
    "Express must package the same request path policy used by Cloudflare",
  );
  assertFileExists(buildInfoPath, "Generated build info");
  assert.equal(
    readFileSync(distProxyServerPath, "utf8"),
    readFileSync(srcProxyServerPath, "utf8"),
    "dist server.mjs should match src/proxy-server.mjs"
  );
  assert.equal(
    readFileSync(distProxyHelpersPath, "utf8"),
    readFileSync(srcProxyHelpersPath, "utf8"),
    "dist proxy-server-helpers.mjs should match the source helper file"
  );

  const buildInfoModule = await import(
    `${pathToFileURL(buildInfoPath).href}?ts=${Date.now()}`
  );

  assert.deepEqual(
    buildInfoModule.SUPPORTED_LANGUAGE_CODES,
    supportedLanguageCodes,
    "build-info.mjs should export the supported languages from angular.json"
  );
  assert.ok(
    !Number.isNaN(Date.parse(buildInfoModule.LAST_MODIFIED)),
    "LAST_MODIFIED should be a valid HTTP date string"
  );

  console.log("\n==> verifying localized browser and server output");
  for (const lang of supportedLanguageCodes) {
    assertBrowserEntryExists(lang);
    assertFileExists(
      path.join(distServerDir, lang, "server.mjs"),
      `SSR server bundle for ${lang}`
    );
  }
  assert.ok(
    !existsSync(path.join(distBrowserDir, "de-CH")) &&
      !existsSync(path.join(distServerDir, "de-CH")),
    "Retired de-CH browser and server bundles should not be emitted",
  );
  assertFileExists(sharedAssetPath, "Shared icons asset manifest");

  console.log("\n==> starting SSR smoke server");
  const serverLogs = [];
  // Spawn the server itself instead of an npm wrapper. Signalling npm does not
  // reliably terminate its child on Linux, which left otherwise successful CI
  // jobs running until GitHub's six-hour limit.
  const serverProcess = spawn(nodeCommand, [distProxyServerPath], {
    cwd: repoRoot,
    env: {
      ...runtimeEnv,
      PORT: serverPort,
      NG_ALLOWED_HOSTS: "pkspot.app,pkspot--parkour-base-project.europe-west4.hosted.app",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const collectLogs = (chunk) => {
    const text = chunk.toString();
    serverLogs.push(text);
    process.stdout.write(text);
  };

  serverProcess.stdout.on("data", collectLogs);
  serverProcess.stderr.on("data", collectLogs);

  try {
    await waitForServer(`${baseUrl}/robots.txt`, serverProcess, serverLogs);

    console.log("\n==> exercising SSR and static asset routes");
    const redirectResponse = await fetchWithTimeout(
      `${baseUrl}/`,
      {
        redirect: "manual",
        headers: {
          "accept-language": "de-CH,de;q=0.9,en;q=0.8",
        },
      },
      "root locale redirect"
    );
    assert.equal(redirectResponse.status, 301, "Root should redirect by locale");
    assert.equal(
      redirectResponse.headers.get("location"),
      "/de",
      "Root redirect should normalize Swiss German to German"
    );

    const retiredLocaleRedirect = await fetchWithTimeout(
      `${baseUrl}/de-CH/map/spots/josefhalle?filter=dry`,
      { redirect: "manual" },
      "retired locale redirect",
    );
    assert.equal(
      retiredLocaleRedirect.status,
      301,
      "Retired de-CH URLs should redirect permanently",
    );
    assert.equal(
      retiredLocaleRedirect.headers.get("location"),
      "/de/map/spots/josefhalle?filter=dry",
      "Retired locale redirect should preserve the route and query string",
    );

    for (const locale of supportedLanguageCodes) {
      const serverLogOffset = serverLogs.length;
      const ssrResponse = await fetchWithTimeout(
        `${baseUrl}/${locale}/`,
        {
          redirect: "manual",
        },
        `${locale} SSR route`
      );
      assert.equal(
        ssrResponse.status,
        200,
        `${locale} SSR route should render`
      );
      assertStaticSsrCacheHeaders(ssrResponse, `${locale} SSR route`);
      const ssrHtml = await ssrResponse.text();
      assert.match(ssrHtml, /<!doctype html>/i, `${locale} SSR should return HTML`);
      assert.match(
        ssrHtml,
        new RegExp(`<base href="/${escapeRegExp(locale)}/"`, "i"),
        `${locale} SSR should render locale base href`
      );
      assert.match(
        ssrHtml,
        /<app-root|pkspot/i,
        `${locale} SSR HTML should contain the app shell`
      );
      const ssrLogs = serverLogs.slice(serverLogOffset).join("");
      assert.doesNotMatch(
        ssrLogs,
        /Falling back to client side rendering|is not allowed/i,
        `${locale} SSR request should not fall back to client-side rendering`
      );
      await assertBrowserAssetsLoad(ssrHtml, locale, serverLogs, serverLogOffset);

      const staleHtmlRevalidationResponse = await fetchWithTimeout(
        `${baseUrl}/${locale}/`,
        {
          redirect: "manual",
          headers: {
            "if-modified-since": new Date(Date.now() + 86_400_000).toUTCString(),
          },
        },
        `${locale} SSR revalidation route`
      );
      assert.equal(
        staleHtmlRevalidationResponse.status,
        200,
        `${locale} SSR HTML should render fresh content instead of returning 304 from the proxy`
      );
      assertStaticSsrCacheHeaders(
        staleHtmlRevalidationResponse,
        `${locale} revalidated SSR route`
      );
    }

    const staticAboutResponse = await fetchWithTimeout(
      `${baseUrl}/en/about`,
      {
        redirect: "manual",
      },
      "static about SSR route"
    );
    assert.equal(
      staticAboutResponse.status,
      200,
      "Static about SSR route should render"
    );
    assertStaticSsrCacheHeaders(staticAboutResponse, "Static about SSR route");
    // Site identity markup lives on About (and home), not on every page.
    assert.match(
      await staticAboutResponse.text(),
      /"@type":"Organization"/,
      "About should carry the Organization structured data"
    );

    // The Download page is where "parkour app" searches land: its own title,
    // canonical and app markup must be in the server HTML of every language.
    for (const locale of ["en", "de"]) {
      const downloadResponse = await fetchWithTimeout(
        `${baseUrl}/${locale}/download`,
        { redirect: "manual" },
        `${locale} download SSR route`
      );
      assert.equal(downloadResponse.status, 200, `${locale} Download page should render`);
      const downloadHtml = await downloadResponse.text();
      assert.match(
        downloadHtml,
        /<title>[^<]*Parkour[^<]*\| PK Spot<\/title>/iu,
        `${locale} Download page should have its own title`
      );
      assert.match(
        downloadHtml,
        new RegExp(`<link rel="canonical" href="https://pkspot\\.app/${locale}/download"`, "u"),
        `${locale} Download page should be its own canonical URL`
      );
      assert.match(downloadHtml, /<h1[^>]*>/u, `${locale} Download page should render its heading`);
      assert.match(
        downloadHtml,
        /"@type":"SoftwareApplication"/u,
        `${locale} Download page should carry the app structured data`
      );
      assert.doesNotMatch(
        downloadHtml,
        /<meta name="robots" content="noindex/u,
        `${locale} Download page should be indexable`
      );
    }

    const socialPreviewResponse = await fetchWithTimeout(
      `${baseUrl}/en/map/spots/josefhalle`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "spot social preview SSR route"
    );
    assert.equal(
      socialPreviewResponse.status,
      200,
      "Spot SSR route should render for social crawlers"
    );
    assertDynamicSsrCacheHeaders(socialPreviewResponse, "Spot SSR route");
    const socialPreviewHtml = await socialPreviewResponse.text();
    assertCrawlerSurface(socialPreviewHtml, "Spot SSR route", {
      heading: /Sportzentrum Josef/i,
      title: /Sportzentrum Josef: Parkour Spot in Z[üu]rich \| PK Spot/,
      ogUrl:
        /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/map\/spots\/josefhalle"/,
      body: /Sportzentrum Josef/i,
    });
    assertBodyCrawlerContent(socialPreviewHtml, "Spot SSR route", [
      /Sportzentrum Josef/i,
      /Josefstrasse|Zürich|Zurich/i,
    ]);
    // Otherwise Google Images attaches the app icon to random Spot pages.
    assert.doesNotMatch(
      socialPreviewHtml,
      /"@type":"(?:Organization|SoftwareApplication)"/,
      "Spot pages should not repeat the site identity structured data"
    );
    assert.match(
      socialPreviewHtml,
      /<meta property="og:title"[^>]+content="Sportzentrum Josef: Parkour Spot in Z[üu]rich \| PK Spot"/,
      "Spot SSR HTML should include the spot-specific OpenGraph title"
    );
    assert.match(
      socialPreviewHtml,
      /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/map\/spots\/josefhalle"/,
      "Spot SSR HTML should include the canonical spot OpenGraph URL"
    );
    assert.doesNotMatch(
      socialPreviewHtml,
      /<meta property="og:title"[^>]+content="PK Spot - The spot for Parkour and Freerunning"/,
      "Spot SSR HTML should not fall back to the default OpenGraph title"
    );

    for (const [locale, spotLabel, eventLabel] of [
      ["fr", "Spot de parkour", "Événement de parkour"],
      ["it", "Spot di parkour", "Evento di parkour"],
    ]) {
      for (const [route, name, label] of [
        ["map/spots/josefhalle", "Sportzentrum Josef", spotLabel],
        ["events/swissjam25", "Swiss Jam 2025", eventLabel],
      ]) {
        const response = await fetchWithTimeout(`${baseUrl}/${locale}/${route}`,
          { headers: { "user-agent": "Googlebot/2.1" } }, `${locale} entity localization`);
        assert.equal(response.status, 200);
        const html = await response.text();
        assertPageIdentity(html, `${locale} ${route}`, new RegExp(escapeRegExp(name)));
        assert.match(html, new RegExp(`<title>${name}[^<]*${label}[^<]*</title>`));
        assert.match(html, new RegExp(`<meta name="description"[^>]+content="${label}`));
        assert.match(html, new RegExp(`<link rel="canonical"[^>]+href="https://pkspot.app/${locale}/${route}"`));
        assertBodyCrawlerContent(html, `${locale} ${route}`, [new RegExp(name), new RegExp(label)]);
      }
    }

    const communityPreviewResponse = await fetchWithTimeout(
      `${baseUrl}/en/map/communities/switzerland`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "community social preview SSR route"
    );
    assert.equal(
      communityPreviewResponse.status,
      200,
      "Community SSR route should render for social crawlers"
    );
    assertDynamicSsrCacheHeaders(communityPreviewResponse, "Community SSR route");
    const communityPreviewHtml = await communityPreviewResponse.text();
    assertCrawlerSurface(communityPreviewHtml, "Community SSR route", {
      heading: /Switzerland/i,
      title: /Switzerland/i,
      ogUrl:
        /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/map\/communities\/switzerland"/,
      body: /Switzerland/i,
    });
    assertBodyCrawlerContent(communityPreviewHtml, "Community SSR route", [
      /Switzerland/i,
      /Communities in Switzerland|Country Directory/i,
    ]);

    // A translated shell must also expose translated crawler metadata. These
    // pages use stored community facts; rendering must not depend on GeoNames.
    for (const [locale, heading, description, placeName] of [
      ["fr", "Parkour en Suisse", "Découvre des Spots de parkour en Suisse", "Suisse"],
      ["it", "Parkour in Svizzera", "Scopri gli Spots di parkour in Svizzera", "Svizzera"],
    ]) {
      const response = await fetchWithTimeout(
        `${baseUrl}/${locale}/map/communities/switzerland`,
        { headers: { "user-agent": "Googlebot/2.1" } },
        `${locale} localized community SSR route`
      );
      assert.equal(response.status, 200);
      const html = await response.text();
      assertPageIdentity(html, `${locale} community`, new RegExp(escapeRegExp(placeName)));
      assert.match(html, new RegExp(`<title>${heading}[^<]*</title>`));
      assert.match(html, new RegExp(`<meta name="description"[^>]+content="${description}`));
      assert.match(html, new RegExp(`<link rel="canonical"[^>]+href="https://pkspot.app/${locale}/map/communities/switzerland"`));
      assertBodyCrawlerContent(html, `${locale} localized community`, [new RegExp(`<h1[^>]*>\\s*${placeName}\\s*</h1>`)]);
    }

    const zurichCommunityResponse = await fetchWithTimeout(
      `${baseUrl}/en/map/communities/zuerich`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "Googlebot/2.1",
        },
      },
      "Zurich community SSR route"
    );
    assert.equal(
      zurichCommunityResponse.status,
      200,
      "Zurich community SSR route should render for crawlers"
    );
    assertDynamicSsrCacheHeaders(
      zurichCommunityResponse,
      "Zurich community SSR route"
    );
    const zurichCommunityHtml = await zurichCommunityResponse.text();
    assertCrawlerSurface(zurichCommunityHtml, "Zurich community SSR route", {
      heading: /Z[üu]rich/i,
      title: /Parkour in Z[üu]rich, Switzerland \| PK Spot Community/,
      ogUrl:
        /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/map\/communities\/zuerich"/,
      body: /Z[üu]rich/i,
    });
    assertBodyCrawlerContent(zurichCommunityHtml, "Zurich community SSR route", [
      /Z[üu]rich/i,
      /Sportzentrum Josef|Josefhalle/i,
      /href="\/en\/map\/spots\/josefhalle"|href="\/map\/spots\/josefhalle"/i,
    ]);

    const mapResponse = await fetchWithTimeout(
      `${baseUrl}/en/map`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "Googlebot/2.1",
        },
      },
      "map SSR route"
    );
    assert.equal(mapResponse.status, 200, "Map SSR route should render");
    assertDynamicSsrCacheHeaders(mapResponse, "Map SSR route");
    const mapHtml = await mapResponse.text();
    assertPageIdentity(mapHtml, "Map SSR route", /parkour|spots/i);
    assert.match(mapHtml, /<!doctype html>/i, "Map SSR route should return HTML");
    assertBodyCrawlerContent(mapHtml, "Map SSR route", [
      /PK Spot/i,
      /find spots, communities, and events near you/i,
    ]);

    const eventsPageResponse = await fetchWithTimeout(
      `${baseUrl}/en/events`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "events SSR route"
    );
    assert.equal(
      eventsPageResponse.status,
      200,
      "Events SSR route should render for social crawlers"
    );
    assertDynamicSsrCacheHeaders(eventsPageResponse, "Events SSR route");
    const eventsPageHtml = await eventsPageResponse.text();
    assertPageIdentity(eventsPageHtml, "Events directory SSR", /events/i);
    assertBodyCrawlerContent(eventsPageHtml, "Events SSR route", [
      /Events/,
      /Discover parkour events around the world/,
    ]);
    assert.doesNotMatch(
      eventsPageHtml,
      /href="\/en\/events\/swissjam25"|href="\/events\/swissjam25"/,
      "Events discovery SSR should not inject the Swiss Jam static detail fallback"
    );

    const eventPreviewResponse = await fetchWithTimeout(
      `${baseUrl}/en/events/swissjam25`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "event social preview SSR route"
    );
    assert.equal(
      eventPreviewResponse.status,
      200,
      "Event SSR route should render for social crawlers"
    );
    assertDynamicSsrCacheHeaders(eventPreviewResponse, "Event SSR route");
    const eventPreviewHtml = await eventPreviewResponse.text();
    assertCrawlerSurface(eventPreviewHtml, "Event SSR route", {
      heading: /Swiss Jam 2025/i,
      title: /Swiss Jam 2025: Parkour event [^<]* \| PK Spot/,
      ogUrl:
        /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/events\/swissjam25"/,
      body: /Swiss Jam 2025/,
    });
    assertBodyCrawlerContent(eventPreviewHtml, "Event SSR route", [
      /Swiss Jam 2025/,
      /Winterthur|Zurich|Zürich|Switzerland/i,
    ]);
    assert.match(
      eventPreviewHtml,
      /<meta property="og:title"[^>]+content="Swiss Jam 2025: Parkour event [^"]* \| PK Spot"/,
      "Event SSR HTML should include the event-specific OpenGraph title"
    );
    assert.match(
      eventPreviewHtml,
      /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/events\/swissjam25"/,
      "Event SSR HTML should include the canonical event OpenGraph URL"
    );
    assert.doesNotMatch(
      eventPreviewHtml,
      /<meta property="og:url"[^>]+content="https:\/\/pkspot\.app\/en\/events"/,
      "Event SSR HTML should not fall back to the generic events OpenGraph URL"
    );

    const mapEventPreviewResponse = await fetchWithTimeout(
      `${baseUrl}/en/map/events/swissjam25`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "Googlebot/2.1",
        },
      },
      "map event SSR route"
    );
    assert.equal(
      mapEventPreviewResponse.status,
      301,
      "Map event SSR route should permanently redirect to the canonical event page"
    );
    assert.equal(
      mapEventPreviewResponse.headers.get("location"),
      "/en/events/swissjam25",
      "Map event SSR route should preserve the locale in its canonical target"
    );

    // Missing and non-public profiles answer a real 404 with noindex, so
    // they get no search entry and no rich link preview.
    const missingProfileResponse = await fetchWithTimeout(
      `${baseUrl}/en/u/not-a-real-user`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "missing profile SSR route"
    );
    assert.equal(
      missingProfileResponse.status,
      404,
      "A missing or non-public profile should return a real 404 status"
    );
    const missingProfileHtml = await missingProfileResponse.text();
    assert.match(missingProfileHtml, /<!doctype html>/i, "Missing profiles should still render HTML");
    assert.match(
      missingProfileHtml,
      /<meta name="robots" content="noindex,nofollow"/,
      "Missing profiles should stay out of the index"
    );

    for (const [route, heading] of [
      ["about", /about|PK Spot|parkour/i], ["contact", /contact/i], ["support", /support/i],
      ["terms-of-service", /terms/i], ["privacy-policy", /privacy/i],
      ["impressum", /impressum|legal/i], ["data-sources", /data sources/i],
    ]) {
      const response = await fetchWithTimeout(`${baseUrl}/en/${route}`, {
        redirect: "manual", headers: { "user-agent": "Googlebot/2.1" },
      }, `${route} identity SSR`);
      assert.equal(response.status, 200, `${route} should render`);
      assertPageIdentity(await response.text(), `${route} SSR`, heading);
    }

    for (const route of ["map/spots/not-a-real-spot", "events/not-a-real-event"]) {
      const response = await fetchWithTimeout(`${baseUrl}/en/${route}`, {
        redirect: "manual", headers: { "user-agent": "Googlebot/2.1" },
      }, `missing entity ${route}`);
      assert.equal(response.status, 404, `${route} must remain a 404, not a redirect or server error`);
      assert.match(await response.text(), /<!doctype html>/i, "Missing entities should still render HTML");
    }

    for (const route of ["/.env", "/backend/.env", "/.git/logs/HEAD", "/info.php", "/en/.env.production"]) {
      const response = await fetchWithTimeout(`${baseUrl}${route}`, {
        redirect: "manual",
      }, `sensitive path ${route}`);
      assert.equal(response.status, 404, `${route} should be rejected before SSR`);
      assert.equal(response.headers.get("Location"), null);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(await response.text(), "Not Found");
    }

    const notFoundResponse = await fetchWithTimeout(
      `${baseUrl}/en/this-route-should-not-exist`,
      {
        redirect: "manual",
        headers: {
          "user-agent": "WhatsApp/2.24.1 A",
        },
      },
      "unknown SSR route"
    );
    assert.equal(
      notFoundResponse.status,
      404,
      "Unknown SSR routes should return a real 404 status"
    );
    const notFoundHtml = await notFoundResponse.text();
    assert.match(
      notFoundHtml,
      /not found|404/i,
      "Unknown SSR route should render a not-found surface"
    );

    const robotsResponse = await fetchWithTimeout(
      `${baseUrl}/robots.txt`,
      {},
      "robots.txt"
    );
    assert.equal(robotsResponse.status, 200, "robots.txt should be served");
    assertStaticSsrCacheHeaders(robotsResponse, "robots.txt");
    const robotsText = await robotsResponse.text();
    assert.match(robotsText, /User-agent/i, "robots.txt should have content");

    // The iCal feed is served without a locale prefix and never by Angular.
    // Search may be unreachable in CI, so accept the feed's own error response.
    const calendarFeedResponse = await fetchWithTimeout(
      `${baseUrl}/calendar/events.ics?country=ch`,
      { redirect: "manual" },
      "event calendar feed"
    );
    const calendarFeedType = calendarFeedResponse.headers.get("content-type") ?? "";
    const calendarFeedBody = await calendarFeedResponse.text();
    if (calendarFeedResponse.status === 200) {
      assert.match(calendarFeedType, /^text\/calendar/, "Calendar feed should be text/calendar");
      assert.match(calendarFeedBody, /^BEGIN:VCALENDAR\r\n/, "Calendar feed should be an iCalendar document");
      assert.match(calendarFeedBody, /X-WR-CALNAME:PK Spot events · Switzerland/, "Calendar feed should be named after the country filter");
    } else {
      assert.ok(
        [502, 503].includes(calendarFeedResponse.status),
        `Calendar feed should succeed or return a retryable error, got ${calendarFeedResponse.status}`
      );
      assert.doesNotMatch(calendarFeedBody, /<!doctype html>/i, "Calendar feed must not fall through to Angular");
    }

    const embeddedEventsResponse = await fetchWithTimeout(
      `${baseUrl}/en/embedded/events?country=ch`,
      { redirect: "manual" },
      "embedded events SSR route"
    );
    assert.equal(embeddedEventsResponse.status, 200, "Embedded events page should render");
    // Embedded pages render only the click-to-load dialog on the server, so
    // nothing loads from other services before the visitor chooses to.
    const embeddedEventsBody = await embeddedEventsResponse.text();
    assert.match(
      embeddedEventsBody,
      /<app-embed-consent-gate/,
      "Embedded events SSR should render the click-to-load dialog"
    );
    assert.doesNotMatch(
      embeddedEventsBody,
      /<app-embedded-events-page/,
      "Embedded events SSR must not render the content before the visitor loads it"
    );

    const messagingWorkerResponse = await fetchWithTimeout(
      `${baseUrl}/firebase-messaging-sw.js`,
      {},
      "Firebase messaging service worker"
    );
    assert.equal(
      messagingWorkerResponse.status,
      200,
      "Firebase messaging service worker should be served from the origin root"
    );
    assertRevalidatingAssetCacheHeaders(
      messagingWorkerResponse,
      "/firebase-messaging-sw.js"
    );
    assert.equal(
      messagingWorkerResponse.headers.get("service-worker-allowed"),
      "/",
      "Firebase messaging service worker should control the whole origin"
    );
    const messagingWorkerText = await messagingWorkerResponse.text();
    assert.match(
      messagingWorkerText,
      /firebase\.messaging\(\)/,
      "Firebase messaging service worker should initialize FCM"
    );

    for (const sdkAsset of [
      "firebase-app-compat.js",
      "firebase-messaging-compat.js",
    ]) {
      const sdkResponse = await fetchWithTimeout(
        `${baseUrl}/assets/firebase/${sdkAsset}`,
        {},
        sdkAsset
      );
      assert.equal(sdkResponse.status, 200, `${sdkAsset} should be served`);
      assert.ok(
        (await sdkResponse.arrayBuffer()).byteLength > 0,
        `${sdkAsset} should not be empty`
      );
    }

    const llmsResponse = await fetchWithTimeout(
      `${baseUrl}/llms.txt`,
      {},
      "llms.txt"
    );
    assert.equal(llmsResponse.status, 200, "llms.txt should be served");
    assertRevalidatingAssetCacheHeaders(llmsResponse, "llms.txt");
    const llmsText = await llmsResponse.text();
    assert.match(llmsText, /^# PK Spot/m, "llms.txt should describe PK Spot");
    assert.match(
      llmsText,
      /https:\/\/pkspot\.app\/sitemap\.xml/,
      "llms.txt should link the sitemap"
    );

    const indexNowKeyResponse = await fetchWithTimeout(
      `${baseUrl}/82fdb2d7e4c14ed3b16a03f9fe6d3295.txt`,
      {},
      "IndexNow key file"
    );
    assert.equal(
      indexNowKeyResponse.status,
      200,
      "IndexNow key file should be served"
    );
    assertRevalidatingAssetCacheHeaders(
      indexNowKeyResponse,
      "IndexNow key file"
    );
    const indexNowKeyText = await indexNowKeyResponse.text();
    assert.equal(
      indexNowKeyText.trim(),
      "82fdb2d7e4c14ed3b16a03f9fe6d3295",
      "IndexNow key file should contain the submitted key"
    );

    const faviconResponse = await fetchWithTimeout(
      `${baseUrl}/favicon.ico`,
      {},
      "favicon.ico"
    );
    assert.equal(faviconResponse.status, 200, "Root favicon should be served");
    assertRevalidatingAssetCacheHeaders(faviconResponse, "/favicon.ico");
    const faviconBytes = await faviconResponse.arrayBuffer();
    assert.ok(faviconBytes.byteLength > 0, "Favicon response should not be empty");

    for (const locale of supportedLanguageCodes) {
      const assetUrl = `/${locale}/assets/fonts/icons_list.txt`;
      const assetResponse = await fetchWithTimeout(
        `${baseUrl}${assetUrl}`,
        {},
        `${locale} icons asset`
      );
      assert.equal(
        assetResponse.status,
        200,
        `${locale} language-specific assets should be served`
      );
      assertRevalidatingAssetCacheHeaders(assetResponse, assetUrl);
      const assetText = await assetResponse.text();
      assert.ok(
        assetText.includes("location_on") || assetText.length > 0,
        `${locale} icons_list.txt should contain icon names`
      );
    }

    console.log("\n==> verifying hostname validation and proxy trust");

    const runCurl = (args) => {
      return execFileSync("curl", ["-s", "-o", "/dev/null", "-w", "%{http_code}", ...args]).toString();
    };

    // 1. Verify that the configured allowed host works
    const allowedHostStatus = runCurl(["-H", "Host: pkspot.app", `${baseUrl}/en/`]);
    assert.equal(
      allowedHostStatus,
      "200",
      "Should allow request with configured Host: pkspot.app"
    );

    const appHostingStatus = runCurl([
      "-H", "Host: pkspot--parkour-base-project.europe-west4.hosted.app", `${baseUrl}/en/`,
    ]);
    assert.equal(appHostingStatus, "200", "Should allow the configured App Hosting hostname");

    // 2. Verify that localhost is still allowed by default
    const localhostStatus = runCurl(["-H", "Host: localhost", `${baseUrl}/en/`]);
    assert.equal(
      localhostStatus,
      "200",
      "Should allow request with Host: localhost"
    );

    // 3. Verify that an unauthorized host is BLOCKED (returns 400)
    const unauthorizedHostStatus = runCurl(["-H", "Host: unauthorized.example.com", `${baseUrl}/en/`]);
    assert.equal(
      unauthorizedHostStatus,
      "400",
      "Should block request with unauthorized Host"
    );

    // 4. Verify that proxy trust works: internal host + X-Forwarded-Host: pkspot.app
    console.log(
      "Verifying X-Forwarded-Host (this requires server.ts to use req.get('host'))"
    );
    const proxyStatus = runCurl([
      "-H", "Host: t-2975313843---pkspot-nbklb32npa-ez.a.run.app",
      "-H", "X-Forwarded-Host: pkspot.app",
      `${baseUrl}/en/`
    ]);
    assert.equal(
      proxyStatus,
      "200",
      "Should allow request with internal Host if X-Forwarded-Host is in allowed list"
    );

    console.log("\nBuild pipeline smoke test passed.");
  } finally {
    serverProcess.kill("SIGTERM");
    await new Promise((resolve) => {
      serverProcess.once("exit", () => resolve());
      setTimeout(() => {
        if (serverProcess.exitCode === null) {
          serverProcess.kill("SIGKILL");
        }
      }, 5_000);
    });
  }
}

main().catch((error) => {
  console.error("\nBuild pipeline smoke test failed.");
  console.error(error);
  process.exitCode = 1;
});
