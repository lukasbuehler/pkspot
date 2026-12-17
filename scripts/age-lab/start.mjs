#!/usr/bin/env node
/**
 * Age lab: the web app on http://localhost:4200 against local Firebase
 * emulators, with self-declaration switched on and a fake IP region, so every
 * age path can be tried in a browser without touching production.
 *
 *   npm run age-lab                 start everything (Ctrl+C stops and saves)
 *   npm run age-lab -- --fresh      start with empty emulator data
 *   npm run age-lab:do -- help      fake store signals, native refreshes, the
 *                                   IP region, the switch and time passing
 *
 * Emulator data is kept in .firebase-emulators-age-lab between runs.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const dataDir = resolve(root, ".firebase-emulators-age-lab");
// firebase.json with a free Emulator UI port; git-ignored like dataDir.
const configFile = resolve(root, ".firebase-emulators-age-lab.json");
const secretFile = resolve(root, "functions/.secret.local");
const GEO_PORT = 4310;
const PROJECT = "demo-pkspot";

const fresh = process.argv.includes("--fresh");
const children = [];
let stopping = false;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed`);
  }
}

function start(name, command, args, env = {}) {
  // Its own process group, so stopping reaches the Firebase CLI behind the
  // Java wrapper too (and the emulators get to export their data).
  const child = spawn(command, args, {
    cwd: root,
    stdio: "inherit",
    detached: true,
    env: { ...process.env, ...env },
  });
  child.on("exit", (code) => {
    if (!stopping) {
      console.error(`\n[age-lab] ${name} stopped (${code}); stopping the lab.`);
      void stop(1);
    }
  });
  children.push({ name, child });
  return child;
}

/** The emulator reads Functions secrets from this file; it is git-ignored. */
function geoTokenSecret() {
  const existing = existsSync(secretFile) ? readFileSync(secretFile, "utf8") : "";
  const match = /^PKSPOT_GEO_TOKEN_SECRET=(.+)$/mu.exec(existing);
  if (match) return match[1].trim();
  const secret = randomBytes(32).toString("hex");
  writeFileSync(
    secretFile,
    `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}PKSPOT_GEO_TOKEN_SECRET=${secret}\n`,
  );
  return secret;
}

/** Free when nothing answers on IPv4 or IPv6 localhost (as Firebase checks). */
async function portFree(port) {
  const answers = (host) =>
    new Promise((resolveAnswer) => {
      const socket = connect({ port, host });
      socket.setTimeout(500);
      socket.once("connect", () => {
        socket.destroy();
        resolveAnswer(true);
      });
      socket.once("timeout", () => {
        socket.destroy();
        resolveAnswer(false);
      });
      socket.once("error", () => resolveAnswer(false));
    });
  const [v4, v6] = await Promise.all([answers("127.0.0.1"), answers("::1")]);
  return !v4 && !v6;
}

async function waitFor(check, label, timeoutMs = 240_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if (await check()) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

/**
 * Stands in for the front Worker's `/api/geo-token`: signs the region set
 * with `npm run age-lab:do -- ip <region>` (Switzerland at start).
 */
function startGeoServer(secret) {
  const load = createRequire(resolve(root, "functions/package.json"));
  const { signGeoRegionToken } = load("./lib/src/db/utils/geo-region-token.js");
  const { normalizeIsoRegion } = load("./lib/src/db/utils/iso-region-codes.js");
  let region = { country: "CH" };

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const send = (status, body) => {
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/geo-token") {
      if (!region) return send(200, { token: null });
      return send(200, {
        token: await signGeoRegionToken(region, secret, Date.now()),
        ...region,
      });
    }
    if (url.pathname === "/lab/ip" && request.method === "POST") {
      const value = (url.searchParams.get("region") ?? "").trim().toUpperCase();
      if (value === "NONE" || value === "") {
        region = undefined;
        return send(200, { region: null });
      }
      const [country, subdivision] = value.split("-");
      const next = normalizeIsoRegion(country, subdivision ? `${country}-${subdivision}` : undefined);
      if (!next) return send(400, { error: `Unknown region ${value}` });
      region = next;
      return send(200, { region });
    }
    if (url.pathname === "/lab/ip") return send(200, { region: region ?? null });
    send(404, { error: "not found" });
  });
  server.listen(GEO_PORT, "127.0.0.1");
  return server;
}

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log("\n[age-lab] Stopping; the emulators save their data first…");
  for (const { child } of [...children].reverse()) {
    if (child.exitCode !== null) continue;
    try {
      if (child.pid) process.kill(-child.pid, "SIGINT");
      else child.kill("SIGINT");
    } catch {
      child.kill("SIGINT");
    }
  }
  await Promise.all(
    children.map(
      ({ child }) =>
        new Promise((r) => (child.exitCode !== null ? r() : child.once("exit", r))),
    ),
  );
  process.exit(code);
}

async function main() {
  for (const port of [4200, 4400, 4500, 5001, 8080, 9099, 9199, GEO_PORT]) {
    if (!(await portFree(port))) {
      throw new Error(
        `Port ${port} is in use. Stop the other dev server or emulators first.`,
      );
    }
  }
  if (fresh && existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true });

  let uiPort;
  for (const candidate of [4000, 4005, 4010, 4015]) {
    if (await portFree(candidate)) {
      uiPort = candidate;
      break;
    }
  }
  const config = JSON.parse(readFileSync(resolve(root, "firebase.json"), "utf8"));
  config.emulators = {
    ...config.emulators,
    ui: uiPort ? { enabled: true, port: uiPort } : { enabled: false },
  };
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

  const secret = geoTokenSecret();
  console.log("[age-lab] Building Functions…");
  run("npm", ["--prefix", "functions", "run", "build"]);

  const geo = startGeoServer(secret);
  children.push({
    name: "geo",
    child: { exitCode: null, kill: () => geo.close(), once: (_e, r) => geo.close(r) },
  });

  start("emulators", "node", [
    "scripts/run_firebase_with_local_java.js",
    "--config",
    configFile,
    "emulators:start",
    "--only",
    "auth,firestore,functions,storage",
    "--project",
    PROJECT,
    ...(existsSync(dataDir) ? ["--import", dataDir] : []),
    "--export-on-exit",
    dataDir,
  ]);

  await waitFor(async () => {
    const response = await fetch("http://127.0.0.1:4400/emulators");
    const body = await response.json();
    return !!body.functions && !!body.firestore && !!body.auth;
  }, "the emulators");
  // Functions load after the hub reports them; a callable answers once ready.
  await waitFor(async () => {
    const response = await fetch(
      `http://127.0.0.1:5001/${PROJECT}/europe-west1/refreshAgeEligibility`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: {} }),
      },
    );
    return response.status !== 404;
  }, "the Functions");

  run("node", ["scripts/age-lab/lab.cjs", "seed"]);

  start("web", "npx", ["ng", "serve", "--configuration=emulators", "--port", "4200"]);

  console.log(`
[age-lab] Ready once Angular says so:
  App          http://localhost:4200/de/  (the emulators, never production)
  Emulator UI  ${uiPort ? `http://localhost:${uiPort}/` : "(no free port)"}     (Firestore and Auth data)
  Signals      npm run age-lab:do -- help
Sign up with any email and password; Google sign-in shows the emulator's fake account picker.
`);
}

process.on("SIGINT", () => void stop(0));
process.on("SIGTERM", () => void stop(0));
main().catch((error) => {
  console.error(`[age-lab] ${error.message}`);
  void stop(1);
});
