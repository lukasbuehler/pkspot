import compression from "compression";
import express from "express";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "../..");
const distRoot = path.resolve(repoRoot, process.env.STORE_SCREENSHOT_DIST_ROOT ?? "dist/store-screenshots");
const port = Number(process.env["PORT"] ?? process.env["STORE_SCREENSHOT_SSR_PORT"] ?? 4300);
const locales = (process.env["STORE_SCREENSHOT_SSR_LOCALES"] ?? "en,de,it,fr,es,nl")
  .split(",")
  .map((locale) => locale.trim())
  .filter(Boolean);

const server = express();
server.use(compression());
const scenarios = process.env["STORE_SCREENSHOT_SCENARIOS"] === "1";
if (scenarios) useScenarios(server);
// The screenshot bundle's file names carry no hash. The Simulator's web view
// keeps what it loaded, so scenario runs must never serve it from a cache.
const cache = scenarios
  ? { cacheControl: false, etag: false, lastModified: false, setHeaders: (res) => res.set("Cache-Control", "no-store") }
  : { maxAge: "1y" };

const defaultBrowserDistFolder = findFirstExistingBrowserDistFolder();
server.use(
  "/assets",
  express.static(path.join(defaultBrowserDistFolder, "assets"), {
    index: false,
    ...cache,
  }),
);
server.use(
  "/media",
  express.static(path.join(defaultBrowserDistFolder, "media"), {
    index: false,
    ...cache,
  }),
);

for (const locale of locales) {
  const browserDistFolder = path.join(distRoot, "browser", locale);
  const serverBundlePath = path.join(distRoot, "server", locale, "server.mjs");

  if (!existsSync(browserDistFolder) || !existsSync(serverBundlePath)) {
    throw new Error(
      `Missing built locale "${locale}". Run "npm run build:store-screenshots" first.`,
    );
  }

  const { app } = await import(pathToFileURL(serverBundlePath).href);
  server.use(
    `/${locale}`,
    express.static(browserDistFolder, {
      index: false,
      ...cache,
    }),
  );
  server.use(`/${locale}`, app());
}

server.get("/", (_req, res) => {
  res.redirect(302, "/en/");
});

server.use((error, _req, res, _next) => {
  console.error("[store-screenshots:ssr]", error);
  res.status(500).send("Store screenshot SSR server error");
});

const instance = server.listen(port, "127.0.0.1", () => {
  console.log(`[store-screenshots:ssr] listening on http://127.0.0.1:${port}`);
  console.log(`[store-screenshots:ssr] locales: ${locales.join(", ")}`);
});

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

function shutdown() {
  instance.close(() => process.exit(0));
}

/**
 * Lets scripts/store-screenshots/simulator.mjs drive the iOS app, which loads
 * this server instead of its bundled files. The script posts a scenario (a
 * route and an inline script that seeds fixtures, like Playwright's init
 * scripts); the server root redirects to that route, every HTML page gets
 * the script at the top of <head>, and the page reports back once it settled.
 * Only for local screenshot runs: the server listens on 127.0.0.1.
 */
function useScenarios(app) {
  let scenario = null;
  let ready = null;
  app.post("/__store-screenshot/scenario", express.json({ limit: "5mb" }), (req, res) => {
    scenario = req.body;
    ready = null;
    res.json({ ok: true });
  });
  // The app starts at the server root: Capacitor opens any URL outside its
  // server URL in Safari, so the root itself must lead to the scenario.
  app.get("/", (_req, res) => {
    if (!scenario) return res.status(404).send("No store screenshot scenario");
    res.set("Cache-Control", "no-store").redirect(302, scenario.path);
  });
  app.post("/__store-screenshot/ready", express.json(), (req, res) => {
    if (scenario && req.body?.id === scenario.id && !ready) ready = req.body;
    res.json({ ok: true });
  });
  app.get("/__store-screenshot/ready", (_req, res) => {
    res.set("Cache-Control", "no-store").json(ready ?? { pending: true });
  });
  app.use((_req, res, next) => {
    if (!scenario) return next();
    const tag = `<script>${scenario.script.replaceAll("</script", "<\\/script")}</script>`;
    const write = res.write.bind(res);
    const end = res.end.bind(res);
    const isHtml = () => String(res.getHeader("content-type") ?? "").includes("text/html");
    const chunks = [];
    const toBuffer = (chunk, encoding) => Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk, typeof encoding === "string" ? encoding : "utf8");
    res.write = (chunk, encoding, callback) => {
      if (!isHtml()) return write(chunk, encoding, callback);
      chunks.push(toBuffer(chunk, encoding));
      if (typeof encoding === "function") encoding();
      else if (typeof callback === "function") callback();
      return true;
    };
    res.end = (chunk, encoding, callback) => {
      if (!isHtml()) return end(chunk, encoding, callback);
      if (chunk && typeof chunk !== "function") chunks.push(toBuffer(chunk, encoding));
      const html = Buffer.concat(chunks).toString("utf8").replace(/<head[^>]*>/i, (head) => head + tag);
      if (!res.headersSent) {
        res.setHeader("Content-Length", Buffer.byteLength(html));
        res.setHeader("Cache-Control", "no-store");
      }
      return end(html, "utf8", [chunk, encoding, callback].find((item) => typeof item === "function"));
    };
    next();
  });
}

function findFirstExistingBrowserDistFolder() {
  for (const locale of locales) {
    const browserDistFolder = path.join(distRoot, "browser", locale);
    if (existsSync(browserDistFolder)) {
      return browserDistFolder;
    }
  }

  throw new Error('Missing built browser output. Run "npm run build:store-screenshots" first.');
}
