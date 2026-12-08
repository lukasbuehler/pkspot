#!/usr/bin/env node
/**
 * Draws architecture diagrams from the code, so they stay true when the code
 * changes. Nothing here is hand-maintained except the topic patterns and the
 * names for a few SDKs and hosts.
 *
 * What it reads:
 * - Angular classes in src/app: `inject()` and constructor dependencies,
 *   Cloud Function calls through FunctionsAdapterService, Firestore paths
 *   through FirestoreAdapterService, Capacitor plugins, `/api/` routes.
 * - Cloud Functions exported from functions/src/index.ts: trigger type and,
 *   following every helper they call (also into src/db), the Firestore
 *   collections they read or write, the secrets and the outside hosts.
 * - The front Worker's own routes (src/cloudflare-front-worker.ts).
 * - Capacitor plugins in android/ and ios/: SDKs and the routes they call.
 * - Collection names from firestore.rules.
 *
 * Usage: node scripts/architecture/generate.mjs [topic ...] [--out <dir>]
 * Writes <topic>.mmd (Mermaid), <topic>.html and model.json; the default
 * output directory is docs/architecture (git-ignored).
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const rel = (file) => path.relative(ROOT, file);

// ---------------------------------------------------------------- topics

// "age" must not match page, image, storage or message, so it counts only at
// a word start (age-x, user_age) or as a capitalised word (setAgeDeclaration).
const AGE =
  /(?:^|[-_/.])age(?:[-_.A-Z]|$)|Age(?=[A-Z]|$)|adult|Adult|geo[-_]?region|GeoRegion|geo[-_]?token|GEO_TOKEN|region[-_]?signal|RegionSignal/;
// Proof of age from a platform or provider, not the self-declared range.
const VERIFICATION =
  /AgeAssurance|age-assurance|ageAssurance|age_assurance|AppleAge|appleAge|ExternalAgeVerification|externalAgeVerification|external_age|oneId|OneId|playIntegrity|PlayIntegrity|AdultVerification|adult-verification|[uU]pdateAgePolicy|^agePolicy|age-check/;
const GEO = /geo[-_]?region|GeoRegion|geo[-_]?token|GeoToken|GEO_TOKEN|region[-_]?signal|RegionSignal/;

const TOPICS = {
  age: {
    title: "Age assurance and eligibility",
    description:
      "Self-declared age ranges, platform age signals, verification providers, the region signals and the 18+ gate.",
    match: AGE,
  },
  "age-app": {
    title: "Age assurance: app side",
    description:
      "What the app, its native plugins and the Worker call for age checks, and which outside services they use. Data access is in age-data.",
    match: AGE,
    exclude: ["collection", "shared", "lib", "secret"],
  },
  "age-data": {
    title: "Age assurance: data side",
    description:
      "What each age-related Cloud Function reads and writes, and the secrets, shared code and outside services it needs.",
    match: AGE,
    exclude: ["component", "service", "plugin", "route"],
  },
  "age-verification": {
    title: "Age verification",
    description:
      "How someone proves they are an adult: Google Play, Apple and OneID, from the dialog to the stored result.",
    match: VERIFICATION,
  },
  geo: {
    title: "Geo region token",
    description:
      "Who issues, relays and checks the signed region token, and what it unlocks.",
    match: GEO,
    // The token is relayed through code whose names say nothing about it, so
    // this topic also follows anything that reaches a matching declaration.
    followReach: true,
  },
};

// ---------------------------------------------------------------- names

/** SDKs recognised in native code: import or symbol → external service. */
const NATIVE_SDKS = [
  [/com\.google\.android\.play\.agesignals/, "Google Play Age Signals"],
  [/com\.google\.android\.play\.core\.integrity/, "Google Play Integrity"],
  [/com\.android\.billingclient/, "Google Play Billing (store country)"],
  [/^import DeclaredAgeRange/m, "Apple Declared Age Range"],
  [/DCAppAttestService/, "Apple App Attest"],
  [/Storefront\b/, "App Store storefront (store country)"],
  [/^import PermissionKit/m, "Apple PermissionKit"],
  [/CTTelephonyNetworkInfo|TelephonyManager/, "SIM / network country"],
  [/CLLocationManager|LocationManager\b/, "Device location"],
];

/** npm packages worth showing as an outside service. */
const PACKAGES = {
  "google-auth-library": "Google service account auth",
  "@capacitor/geolocation": "Device location",
  stripe: "Stripe",
};

const HOSTS = {
  "playintegrity.googleapis.com": "Google Play Integrity",
  "www.googleapis.com": "Google APIs",
  "controller.myoneid.co.uk": "OneID",
  "controller.sandbox.myoneid.co.uk": "OneID (sandbox)",
  "api.resend.com": "Resend email",
};
/** Our own hosts and store links are not outside services. */
const IGNORED_HOSTS = /(^|\.)pkspot\.app$|^play\.google\.com$|^apps\.apple\.com$|^www\.w3\.org$|^schema\.org$/;

const CALLABLE_METHODS = {
  call: "auth",
  callPublic: "public",
  callUnauthenticated: "no auth",
  callAppChecked: "App Check",
  callAuthenticatedAppChecked: "auth + App Check",
};

const TRIGGERS = {
  onCall: "callable",
  onRequest: "http",
  onSchedule: "schedule",
  onDocumentWritten: "firestore",
  onDocumentCreated: "firestore",
  onDocumentUpdated: "firestore",
  onDocumentDeleted: "firestore",
  onObjectFinalized: "storage",
  onTaskDispatched: "task",
  onMessagePublished: "pubsub",
  beforeUserCreated: "auth",
  beforeUserSignedIn: "auth",
};

// ---------------------------------------------------------------- files

const SKIP_DIRS = new Set(["node_modules", "lib", "dist", "build", ".angular", "public", "test", "androidTest", "Pods"]);

function listFiles(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, ext, out);
    else if (entry.name.endsWith(ext) && !/\.(spec|test)\.ts$|\.d\.ts$/.test(entry.name)) out.push(full);
  }
  return out;
}

const sourceCache = new Map();
function source(file) {
  let sf = sourceCache.get(file);
  if (!sf) {
    sf = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    sourceCache.set(file, sf);
  }
  return sf;
}
const lineOf = (node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
const where = (node) => `${rel(node.getSourceFile().fileName)}:${lineOf(node)}`;

function resolveModule(fromFile, spec) {
  let base;
  if (spec.startsWith(".")) base = path.resolve(path.dirname(fromFile), spec);
  else if (spec.startsWith("src/")) base = path.join(ROOT, spec);
  else return null;
  for (const candidate of [base + ".ts", path.join(base, "index.ts"), base.replace(/\.js$/, ".ts")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// ---------------------------------------------------------------- symbols

const indexCache = new Map();
/** Top-level declarations, imports and re-exports of one file. */
function indexFile(file) {
  let index = indexCache.get(file);
  if (index) return index;
  index = { decls: new Map(), imports: new Map(), reexports: new Map(), stars: [] };
  indexCache.set(file, index);
  for (const statement of source(file).statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const spec = statement.moduleSpecifier.text;
      const target = resolveModule(file, spec);
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const add = (local, name) => index.imports.set(local, target ? { file: target, name } : { pkg: spec, name });
      if (clause.name) add(clause.name.text, "default");
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) add(bindings.name.text, "*");
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) add(element.name.text, element.propertyName?.text ?? element.name.text);
        }
      }
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && statement.name) {
      index.decls.set(statement.name.text, statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) index.decls.set(declaration.name.text, declaration);
      }
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const target = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? resolveModule(file, statement.moduleSpecifier.text)
        : file;
      if (!target) continue;
      if (!statement.exportClause) index.stars.push(target);
      else if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          index.reexports.set(element.name.text, { file: target, name: element.propertyName?.text ?? element.name.text });
        }
      }
    }
  }
  return index;
}

function resolveExport(file, name, seen = new Set()) {
  const key = `${file}#${name}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const index = indexFile(file);
  const reexport = index.reexports.get(name);
  if (reexport && !(reexport.file === file && reexport.name === name)) return resolveExport(reexport.file, reexport.name, seen);
  if (index.decls.has(name)) return { file, name, node: index.decls.get(name) };
  if (index.imports.has(name)) return resolveIdentifier(file, name, seen);
  for (const star of index.stars) {
    const found = resolveExport(star, name, seen);
    if (found) return found;
  }
  return null;
}

function resolveIdentifier(file, name, seen = new Set()) {
  const index = indexFile(file);
  if (index.decls.has(name)) return { file, name, node: index.decls.get(name) };
  const imported = index.imports.get(name);
  if (!imported) return null;
  if (imported.pkg) return { pkg: imported.pkg };
  if (imported.name === "*") return null;
  return resolveExport(imported.file, imported.name, seen);
}

function isReference(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isQualifiedName(parent) && parent.right === node) return false;
  if ("name" in parent && parent.name === node && !ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) return false;
  return true;
}

const decoratorNames = (node) =>
  (ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [])
    .map((decorator) => decorator.expression)
    .map((expression) => (ts.isCallExpression(expression) ? expression.expression.getText() : expression.getText()));
const angularKind = (node) => {
  if (!ts.isClassDeclaration(node)) return null;
  const names = decoratorNames(node);
  if (names.includes("Component")) return "component";
  if (names.includes("Injectable")) return "service";
  if (names.includes("Directive") || names.includes("Pipe")) return "component";
  return null;
};

const calleeName = (call) => {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return "";
};

// ---------------------------------------------------------------- firestore

function ruleCollections() {
  const names = new Set();
  const rules = fs.readFileSync(path.join(ROOT, "firestore.rules"), "utf8");
  for (const match of rules.matchAll(/match\s+(\/\S+)/g)) {
    for (const segment of match[1].split("/")) {
      if (/^[a-z][a-z0-9_]*$/.test(segment) && segment !== "databases" && segment !== "documents") names.add(segment);
    }
  }
  return names;
}
const COLLECTIONS = ruleCollections();

/** "users/X/private_data/age" → "users/private_data"; null when not a path. */
function firestorePath(text, single) {
  if (!text || /\s|^\/|:\/\//.test(text)) return null;
  const segments = text.split("/");
  if (!COLLECTIONS.has(segments[0])) return null;
  if (segments.length < 2 && !single) return null;
  const collections = segments.filter((_, i) => i % 2 === 0);
  if (!collections.every((segment) => /^[a-z][a-z0-9_]*$/.test(segment))) return null;
  return collections.join("/");
}

const literalText = (node) => {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => "X" + span.literal.text).join("");
  return null;
};

const FIRESTORE_CALL = /^(collection|collectionGroup|doc|(get|set|update|delete|add)(Document|Collection)\w*|\w*Snapshot\w*)$/;
const READS = new Set(["get", "getAll", "onSnapshot", "listDocuments", "count", "stream", "getDoc", "getDocs", "getCountFromServer"]);
const WRITES = new Set(["set", "update", "create", "delete", "add", "recursiveDelete", "setDoc", "updateDoc", "deleteDoc", "addDoc"]);
const CHAIN = new Set(["where", "orderBy", "limit", "limitToLast", "doc", "collection", "select", "startAfter", "startAt", "endBefore", "endAt", "offset", "withConverter"]);

function adapterOp(name) {
  if (/Snapshot|Listener|^get/.test(name)) return "read";
  if (/^(set|update|delete|add)/.test(name)) return "write";
  return null;
}

/** Whether the reference produced at `node` is read or written. */
function opsFrom(node, depth = 0) {
  const ops = new Set();
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (!parent) break;
    if (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent)) {
      current = parent;
      continue;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === current && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
      const name = parent.name.text;
      if (READS.has(name)) ops.add("read");
      else if (WRITES.has(name)) ops.add("write");
      else if (CHAIN.has(name)) {
        current = parent.parent;
        continue;
      }
      break;
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(current)) {
      const name = calleeName(parent);
      if (READS.has(name)) ops.add("read");
      else if (WRITES.has(name)) ops.add("write");
      else if (CHAIN.has(name) || /^(query|collection|doc)$/.test(name)) {
        current = parent;
        continue;
      }
      break;
    }
    if (ts.isVariableDeclaration(parent) && parent.initializer === current && ts.isIdentifier(parent.name) && depth < 3) {
      const name = parent.name.text;
      let scope = parent;
      while (scope.parent && !ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
      const visit = (child) => {
        if (ts.isIdentifier(child) && child.text === name && child !== parent.name && isReference(child)) {
          for (const op of opsFrom(child, depth + 1)) ops.add(op);
        }
        ts.forEachChild(child, visit);
      };
      visit(scope);
    }
    break;
  }
  return ops;
}

// ---------------------------------------------------------------- facts

/**
 * Follows `start` and everything it references, collecting what the code
 * touches. Angular classes stop the walk and become dependencies instead.
 */
function collectFacts(file, start, { workerFile = false } = {}) {
  const facts = new Map();
  const add = (key, fact) => {
    const existing = facts.get(key);
    if (existing) {
      for (const op of fact.ops ?? []) existing.ops.add(op);
    } else facts.set(key, { ...fact, ops: new Set(fact.ops ?? []) });
  };
  const visited = new Set();
  const queue = [{ file, node: start }];
  const ownClass = ts.isClassDeclaration(start) ? start : null;
  while (queue.length) {
    const item = queue.pop();
    const inWorker = workerFile || /cloudflare-[a-z-]+\.ts$/.test(item.file);
    const inApp = item.file.startsWith(path.join(ROOT, "src", "app"));
    const visit = (node) => {
      if (ts.isIdentifier(node) && isReference(node)) {
        const resolved = resolveIdentifier(item.file, node.text);
        if (resolved?.pkg) {
          const name = Object.keys(PACKAGES).find((pkg) => resolved.pkg === pkg || resolved.pkg.startsWith(pkg + "/"));
          if (name) add(`ext:${PACKAGES[name]}`, { type: "ext", name: PACKAGES[name], at: where(node) });
        } else if (resolved?.node && resolved.node !== ownClass) {
          const kind = angularKind(resolved.node);
          if (kind) {
            add(`ng:${resolved.name}`, { type: "inject", name: resolved.name, at: where(node) });
          } else {
            const key = `${resolved.file}#${resolved.name}`;
            if (resolved.file !== file && resolved.file.includes(`${path.sep}functions${path.sep}src${path.sep}`)) {
              add(`lib:${rel(resolved.file)}`, { type: "lib", name: rel(resolved.file), at: where(node) });
            }
            const sharedDir = `${path.sep}src${path.sep}db${path.sep}`;
            if (resolved.file.includes(sharedDir) && !item.file.includes(sharedDir)) {
              add(`shared:${rel(resolved.file)}#${resolved.name}`, { type: "shared", name: rel(resolved.file), symbol: resolved.name, at: where(node) });
            }
            if (!visited.has(key)) {
              visited.add(key);
              queue.push({ file: resolved.file, node: resolved.node });
            }
          }
        }
      }
      if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        const first = node.arguments[0];
        const firstText = first ? literalText(first) : null;
        if (inApp && name in CALLABLE_METHODS && firstText) {
          add(`fn:${firstText}`, { type: "callable", name: firstText, via: CALLABLE_METHODS[name], at: where(node) });
        }
        if (name === "registerPlugin" && firstText) add(`plugin:${firstText}`, { type: "plugin", name: firstText, at: where(node) });
        if (name === "defineSecret" && firstText) add(`secret:${firstText}`, { type: "secret", name: firstText, store: "Secret Manager", at: where(node) });
      }
      if (inWorker && ts.isPropertyAccessExpression(node)) {
        const name = node.name.text;
        if (name === "cf") add("ext:Cloudflare IP geolocation", { type: "ext", name: "Cloudflare IP geolocation", at: where(node) });
        if (/^[A-Z][A-Z0-9_]*(SECRET|TOKEN|KEY)[A-Z0-9_]*$/.test(name) && ts.isIdentifier(node.expression) && /^env(ironment)?$/.test(node.expression.text)) {
          add(`secret:${name}`, { type: "secret", name, store: "Worker secret", at: where(node) });
        }
      }
      const text = literalText(node);
      if (text !== null && !(node.parent && ts.isTaggedTemplateExpression(node.parent))) {
        const call = node.parent && ts.isCallExpression(node.parent) && node.parent.arguments.includes(node) ? node.parent : null;
        const viaCall = call && FIRESTORE_CALL.test(calleeName(call));
        const collection = firestorePath(text, Boolean(viaCall));
        if (collection) {
          const ops = viaCall ? opsFrom(call) : new Set();
          const adapter = viaCall ? adapterOp(calleeName(call)) : null;
          if (adapter) ops.add(adapter);
          add(`col:${collection}`, { type: "collection", name: collection, ops, at: where(node) });
        }
        const route = text.match(/^(?:https:\/\/(?:[a-z]+\.)?pkspot\.app)?(\/api\/[a-z0-9-]+)$/);
        if (route) add(`route:${route[1]}`, { type: "route", name: route[1], at: where(node) });
        const url = text.match(/^https:\/\/([a-z0-9.-]+)/i);
        if (url && !IGNORED_HOSTS.test(url[1])) {
          const label = HOSTS[url[1]] ?? url[1];
          add(`ext:${label}`, { type: "ext", name: label, at: where(node) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(item.node);
  }
  return facts;
}

// ---------------------------------------------------------------- model

const nodes = new Map();
const edges = new Map();
function addNode(id, kind, label, extra = {}) {
  if (!nodes.has(id)) nodes.set(id, { id, kind, label, ...extra });
  return nodes.get(id);
}
function addEdge(from, to, kind, { label = "", at = "", ops } = {}) {
  const key = `${from}->${to}->${kind}`;
  const edge = edges.get(key) ?? { from, to, kind, labels: new Set(), ops: new Set(), at: [] };
  if (label) edge.labels.add(label);
  for (const op of ops ?? []) edge.ops.add(op);
  if (at && edge.at.length < 3 && !edge.at.includes(at)) edge.at.push(at);
  edges.set(key, edge);
}

function factNodeId(fact) {
  switch (fact.type) {
    case "callable": return `fn:${fact.name}`;
    case "inject": return `ng:${fact.name}`;
    case "plugin": return `plugin:${fact.name}`;
    case "secret": return `secret:${fact.name}`;
    case "collection": return `col:${fact.name}`;
    case "route": return `route:${fact.name}`;
    case "ext": return `ext:${fact.name}`;
    case "lib": return `lib:${fact.name}`;
    case "shared": return `shared:${fact.name}`;
  }
  return null;
}

/** Adds edges from `from` for every fact; returns nothing. */
function linkFacts(from, facts) {
  for (const fact of facts.values()) {
    const to = factNodeId(fact);
    if (!to || to === from) continue;
    switch (fact.type) {
      case "callable":
        addNode(to, "function", fact.name);
        addEdge(from, to, "call", { label: fact.via, at: fact.at });
        break;
      case "inject":
        addEdge(from, to, "inject", { at: fact.at });
        break;
      case "plugin":
        addNode(to, "plugin", fact.name, { platforms: new Set() });
        addEdge(from, to, "native", { at: fact.at });
        break;
      case "secret":
        addNode(to, "secret", fact.name, { stores: new Set() }).stores.add(fact.store);
        addEdge(from, to, "secret", { at: fact.at });
        break;
      case "collection":
        addNode(to, "collection", fact.name);
        addEdge(from, to, "data", { ops: fact.ops, at: fact.at });
        break;
      case "route":
        addNode(to, "route", fact.name);
        addEdge(from, to, "fetch", { at: fact.at });
        break;
      case "ext":
        addNode(to, "ext", fact.name);
        addEdge(from, to, "ext", { at: fact.at });
        break;
      case "lib":
        addNode(to, "lib", path.basename(fact.name, ".ts"), { file: fact.name });
        addEdge(from, to, "lib", { at: fact.at });
        break;
      case "shared":
        addNode(to, "shared", path.basename(fact.name, ".ts"), { file: fact.name, symbols: new Set() }).symbols.add(fact.symbol);
        addEdge(from, to, "shared", { label: fact.symbol, at: fact.at });
        break;
    }
  }
}

// Angular classes ----------------------------------------------------------
for (const file of listFiles(path.join(ROOT, "src", "app"), ".ts")) {
  for (const statement of source(file).statements) {
    const kind = angularKind(statement);
    if (!kind || !statement.name) continue;
    const id = `ng:${statement.name.text}`;
    addNode(id, kind, statement.name.text, { file: rel(file) });
    linkFacts(id, collectFacts(file, statement));
  }
}

// Cloud Functions ----------------------------------------------------------
const functionsIndex = path.join(ROOT, "functions", "src", "index.ts");
const deployed = new Set();
for (const statement of source(functionsIndex).statements) {
  if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
    for (const element of statement.exportClause.elements) deployed.add(element.name.text);
  }
}
for (const name of deployed) {
  const resolved = resolveExport(functionsIndex, name);
  if (!resolved || !ts.isVariableDeclaration(resolved.node) || !resolved.node.initializer) continue;
  const init = resolved.node.initializer;
  if (!ts.isCallExpression(init)) continue;
  const trigger = TRIGGERS[calleeName(init)];
  if (!trigger) continue;
  const id = `fn:${name}`;
  const fnNode = addNode(id, "function", name);
  Object.assign(fnNode, { trigger, file: rel(resolved.file) });
  const options = init.arguments.find((arg) => ts.isObjectLiteralExpression(arg));
  if (options?.getText().includes("enforceAppCheck: true")) fnNode.appCheck = true;
  if (trigger === "firestore") {
    const first = init.arguments[0];
    let pathText = first ? literalText(first) : null;
    if (!pathText && options) {
      const documentProperty = options.properties.find((property) => property.name?.getText() === "document");
      if (documentProperty && ts.isPropertyAssignment(documentProperty)) {
        pathText = literalText(documentProperty.initializer);
        if (!pathText && ts.isIdentifier(documentProperty.initializer)) {
          const constant = resolveIdentifier(resolved.file, documentProperty.initializer.text);
          if (constant?.node?.initializer) pathText = literalText(constant.node.initializer);
        }
      }
    }
    const collection = firestorePath(pathText, true);
    if (collection) {
      addNode(`col:${collection}`, "collection", collection);
      addEdge(`col:${collection}`, id, "trigger", { label: calleeName(init).replace(/^onDocument/, "").toLowerCase(), at: where(init) });
    }
  }
  linkFacts(id, collectFacts(resolved.file, init));
}

// Front Worker routes ----------------------------------------------------------
const workerFile = path.join(ROOT, "src", "cloudflare-front-worker.ts");
const visitWorker = (node) => {
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken && /pathname$/.test(node.left.getText())) {
    let routePath = literalText(node.right);
    if (!routePath && ts.isIdentifier(node.right)) {
      const constant = resolveIdentifier(workerFile, node.right.text);
      if (constant?.node?.initializer) routePath = literalText(constant.node.initializer);
    }
    let statement = node.parent;
    while (statement && !ts.isIfStatement(statement)) statement = statement.parent;
    if (routePath && statement) {
      const id = `route:${routePath}`;
      addNode(id, "route", routePath, { file: rel(workerFile) });
      linkFacts(id, collectFacts(workerFile, statement.thenStatement, { workerFile: true }));
    }
  }
  ts.forEachChild(node, visitWorker);
};
visitWorker(source(workerFile));

// Native plugins ----------------------------------------------------------
function nativePlugins(dir, ext, platform, nameOf, typeNames) {
  const files = listFiles(dir, ext);
  const texts = new Map(files.map((file) => [file, fs.readFileSync(file, "utf8")]));
  const byType = new Map();
  for (const [file, text] of texts) for (const type of typeNames(text)) byType.set(type, file);
  for (const [file, text] of texts) {
    const name = nameOf(text);
    if (!name) continue;
    // The plugin file plus the app's own types it uses, two levels deep.
    const related = new Set([file]);
    let frontier = [file];
    for (let level = 0; level < 2; level++) {
      const next = [];
      for (const current of frontier) {
        for (const [type, other] of byType) {
          if (!related.has(other) && new RegExp(`\\b${type}\\b`).test(texts.get(current))) {
            related.add(other);
            next.push(other);
          }
        }
      }
      frontier = next;
    }
    const id = `plugin:${name}`;
    const node = addNode(id, "plugin", name, { platforms: new Set() });
    node.platforms.add(platform);
    for (const other of related) {
      const otherText = texts.get(other);
      const at = (needle) => {
        const index = otherText.search(needle);
        return `${rel(other)}:${otherText.slice(0, Math.max(index, 0)).split("\n").length}`;
      };
      for (const [pattern, label] of NATIVE_SDKS) {
        if (pattern.test(otherText)) {
          addNode(`ext:${label}`, "ext", label);
          addEdge(id, `ext:${label}`, "ext", { label: platform, at: at(pattern) });
        }
      }
      for (const match of otherText.matchAll(/"((?:https:\/\/(?:[a-z]+\.)?pkspot\.app)?\/api\/[a-z0-9-]+)"/g)) {
        const route = match[1].replace(/^https:\/\/[^/]+/, "");
        addNode(`route:${route}`, "route", route);
        addEdge(id, `route:${route}`, "fetch", { label: platform, at: at(match[0]) });
      }
    }
  }
}
nativePlugins(
  path.join(ROOT, "android", "app", "src", "main", "java"),
  ".java",
  "Android",
  (text) => text.match(/@CapacitorPlugin\(\s*name\s*=\s*"([^"]+)"/)?.[1],
  (text) => [...text.matchAll(/^(?:public\s+)?(?:final\s+)?(?:class|interface|enum)\s+(\w+)/gm)].map((m) => m[1]),
);
nativePlugins(
  path.join(ROOT, "ios", "App", "App"),
  ".swift",
  "iOS",
  (text) => text.match(/jsName\s*=\s*"([^"]+)"/)?.[1],
  (text) => [...text.matchAll(/^(?:public\s+|private\s+|fileprivate\s+|final\s+)*(?:class|struct|enum|actor)\s+(\w+)/gm)].map((m) => m[1]),
);

// ---------------------------------------------------------------- topics

const KIND_ORDER = ["component", "service", "plugin", "route", "function", "lib", "shared", "collection", "secret", "ext"];

function selectTopic(topic) {
  const matches = (node) => topic.match.test(node.label) || (node.file && topic.match.test(path.basename(node.file)));
  const matched = new Set([...nodes.values()].filter(matches).map((node) => node.id));
  // Code whose name says nothing about the topic but which reaches it. Only
  // its links into the topic are drawn, not everything else it does.
  const reach = new Set();
  if (topic.followReach) {
    for (let round = 0; round < 3; round++) {
      for (const edge of edges.values()) {
        const inTopic = matched.has(edge.to) || reach.has(edge.to);
        if (inTopic && !matched.has(edge.from) && ["shared", "fetch", "call", "secret"].includes(edge.kind)) reach.add(edge.from);
      }
    }
  }
  const keep = new Set([...matched, ...reach]);
  // What the topic's own code uses: one step out to infrastructure.
  for (const edge of edges.values()) {
    if (!matched.has(edge.from)) continue;
    const target = nodes.get(edge.to);
    if (!target) continue;
    if (["function", "plugin", "route", "collection", "secret", "ext"].includes(target.kind)) keep.add(edge.to);
    if (target.kind === "shared" && matches(target)) keep.add(edge.to);
  }
  const core = new Set([...matched, ...reach]);
  const selectedEdges = [...edges.values()].filter(
    (edge) => keep.has(edge.from) && keep.has(edge.to) && (matched.has(edge.from) || core.has(edge.to)),
  );
  // Callers outside the topic are grouped per target, so twenty pages
  // reading one service stay one box.
  const groups = new Map();
  for (const edge of edges.values()) {
    if (!matched.has(edge.to) || keep.has(edge.from)) continue;
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) continue;
    const callerKind = from.kind === "function" ? "function" : ["component", "service"].includes(from.kind) ? "ui" : null;
    if (!callerKind || !["service", "lib", "function", "route"].includes(to.kind)) continue;
    if (to.kind === "function" && from.kind === "function") continue;
    const groupId = `group:${callerKind}:${edge.to}`;
    const group = groups.get(groupId) ?? { id: groupId, kind: "group", callerKind, target: edge.to, members: new Set() };
    group.members.add(from.label);
    groups.set(groupId, group);
  }
  const excluded = new Set(topic.exclude ?? []);
  const shown = (id) => !excluded.has(nodes.get(id)?.kind);
  const selectedNodes = [...keep].filter(shown).map((id) => nodes.get(id)).filter(Boolean);
  for (const [id, group] of groups) {
    if (!shown(group.target) || (group.callerKind === "ui" && excluded.has("service"))) groups.delete(id);
  }
  for (const group of groups.values()) {
    if (nodes.get(group.target)?.kind === "lib" && !selectedNodes.some((node) => node.id === group.target)) {
      selectedNodes.push(nodes.get(group.target));
    }
  }
  return {
    nodes: selectedNodes,
    edges: selectedEdges.filter((edge) => shown(edge.from) && shown(edge.to)),
    groups: [...groups.values()],
  };
}

// ---------------------------------------------------------------- mermaid

const mermaidId = (id) => id.replace(/[^a-zA-Z0-9]/g, "_");
// Dots are escaped too, or Mermaid turns host names into links.
const escapeLabel = (text) => text.replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;").replace(/\./g, "#46;");

const TRIGGER_MARK = { callable: "", http: "HTTP", schedule: "schedule", firestore: "Firestore trigger", storage: "Storage trigger", task: "task", pubsub: "Pub/Sub", auth: "Auth trigger" };

function nodeLabel(node) {
  switch (node.kind) {
    case "function": {
      const notes = [TRIGGER_MARK[node.trigger] ?? "", node.appCheck ? "App Check" : ""].filter(Boolean).join(" · ");
      return notes ? `${node.label}<br/><small>${notes}</small>` : node.label;
    }
    case "plugin": return `${node.label} plugin<br/><small>${[...node.platforms].sort().join(" · ")}</small>`;
    case "secret": return `${node.label}<br/><small>${[...node.stores].sort().join(" + ")}</small>`;
    case "collection": return node.label.split("/").join(" / ");
    case "shared": return `${node.label}.ts<br/><small>shared by app, Worker and Functions</small>`;
    case "lib": return `${node.label}.ts`;
    default: return node.label.replace(/(Component|Service)$/, "") + (node.kind === "service" ? " service" : "");
  }
}
const SHAPES = {
  component: ["[", "]"], service: ["(", ")"], plugin: ["[/", "/]"], route: ["[\\", "\\]"],
  function: ["[[", "]]"], lib: ["[[", "]]"], shared: ["[", "]"], collection: ["[(", ")]"],
  secret: ["{{", "}}"], ext: [">", "]"], group: ["[", "]"],
};
const LAYERS = [
  ["app", "PK Spot app (Angular)", ["component", "service"]],
  ["native", "Native code", ["plugin"]],
  ["worker", "Cloudflare front Worker", ["route"]],
  ["shared", "Shared code (src/db)", ["shared"]],
  ["functions", "Cloud Functions", ["function", "lib"]],
  ["firestore", "Firestore", ["collection"]],
  ["secrets", "Secrets", ["secret"]],
  ["outside", "Outside services", ["ext"]],
];

function edgeLine(edge) {
  const from = mermaidId(edge.from);
  const to = mermaidId(edge.to);
  const label = (text) => (text ? `|"${escapeLabel(text)}"|` : "");
  switch (edge.kind) {
    case "call": return `${from} ==>${label([...edge.labels].join(" / "))} ${to}`;
    case "trigger": return `${from} -.->${label("on " + [...edge.labels].join("/"))} ${to}`;
    case "data": {
      const ops = [...edge.ops].sort();
      const text = ops.length === 2 ? "reads + writes" : ops[0] === "read" ? "reads" : ops[0] === "write" ? "writes" : "";
      return `${from} -->${label(text)} ${to}`;
    }
    case "fetch": return `${from} -->${label("GET")} ${to}`;
    case "native": return `${from} -->${label("native call")} ${to}`;
    case "shared": return `${from} -.->${label([...edge.labels].slice(0, 3).join(", "))} ${to}`;
    case "secret": case "ext": case "lib": return `${from} -.-> ${to}`;
    default: return `${from} --> ${to}`;
  }
}

function toMermaid(selection) {
  const lines = ["flowchart LR"];
  const byKind = new Map();
  for (const node of selection.nodes) {
    if (!byKind.has(node.kind)) byKind.set(node.kind, []);
    byKind.get(node.kind).push(node);
  }
  const groupLabel = (group) => {
    const members = [...group.members].sort();
    const shown = members.slice(0, 8).map((name) => name.replace(/(Component|Service)$/, ""));
    const more = members.length > shown.length ? `<br/>… and ${members.length - shown.length} more` : "";
    const plural = members.length === 1 ? "" : "es";
    const head = group.callerKind === "function"
      ? `${members.length} other function${members.length === 1 ? "" : "s"}`
      : `${members.length} other app class${plural}`;
    return `${head}<br/><small>${shown.join(", ")}${more}</small>`;
  };
  for (const [layerId, title, kinds] of LAYERS) {
    const members = kinds.flatMap((kind) => byKind.get(kind) ?? []).sort((a, b) => a.label.localeCompare(b.label));
    const layerGroups = selection.groups.filter((group) => (group.callerKind === "function" ? layerId === "functions" : layerId === "app"));
    if (!members.length && !layerGroups.length) continue;
    lines.push(`  subgraph ${layerId}["${title}"]`, "    direction TB");
    if (layerId === "functions") {
      const byFile = new Map();
      for (const node of members) {
        const file = node.kind === "lib" ? node.file : node.file ?? "functions";
        const key = path.basename(file ?? "functions", ".ts");
        if (!byFile.has(key)) byFile.set(key, []);
        byFile.get(key).push(node);
      }
      for (const [file, fileNodes] of byFile) {
        lines.push(`    subgraph f_${mermaidId(file)}["${file}.ts"]`);
        for (const node of fileNodes) {
          const [open, close] = SHAPES[node.kind];
          lines.push(`      ${mermaidId(node.id)}${open}"${escapeLabel(nodeLabel(node)).replace(/#lt;(\/?(br\/|small))#gt;/g, "<$1>")}"${close}:::${node.kind}`);
        }
        lines.push("    end");
      }
    } else {
      for (const node of members) {
        const [open, close] = SHAPES[node.kind];
        lines.push(`    ${mermaidId(node.id)}${open}"${escapeLabel(nodeLabel(node)).replace(/#lt;(\/?(br\/|small))#gt;/g, "<$1>")}"${close}:::${node.kind}`);
      }
    }
    for (const group of layerGroups) {
      lines.push(`    ${mermaidId(group.id)}["${escapeLabel(groupLabel(group)).replace(/#lt;(\/?(br\/|small))#gt;/g, "<$1>")}"]:::group`);
    }
    lines.push("  end");
  }
  const sorted = [...selection.edges].sort((a, b) => KIND_ORDER.indexOf(nodes.get(a.from)?.kind) - KIND_ORDER.indexOf(nodes.get(b.from)?.kind));
  for (const edge of sorted) lines.push("  " + edgeLine(edge));
  for (const group of selection.groups) lines.push(`  ${mermaidId(group.id)} -.-> ${mermaidId(group.target)}`);
  return lines.join("\n");
}

// ---------------------------------------------------------------- output

function commit() {
  try {
    return execSync("git rev-parse --short HEAD", { cwd: ROOT }).toString().trim();
  } catch {
    return "unknown";
  }
}

function evidenceRows(selection) {
  return selection.edges
    .map((edge) => ({
      from: nodes.get(edge.from)?.label ?? edge.from,
      to: nodes.get(edge.to)?.label ?? edge.to,
      kind: edge.kind === "data" ? [...edge.ops].sort().join(" + ") || "uses" : edge.kind,
      at: edge.at,
    }))
    .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

const htmlEscape = (text) => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function toHtml(topicKey, topic, mermaid, selection) {
  const rows = evidenceRows(selection)
    .map((row) => `<tr><td>${htmlEscape(row.from)}</td><td>${htmlEscape(row.kind)}</td><td>${htmlEscape(row.to)}</td><td><code>${row.at.map(htmlEscape).join("<br>")}</code></td></tr>`)
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEscape(topic.title)}</title>
<style>
:root { --bg:#fbfbfa; --fg:#1d1d1b; --muted:#6b6b66; --line:#deddd8; --card:#ffffff; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#161615; --fg:#ecebe6; --muted:#a3a29c; --line:#34342f; --card:#1f1f1d; } }
:root[data-theme="dark"] { --bg:#161615; --fg:#ecebe6; --muted:#a3a29c; --line:#34342f; --card:#1f1f1d; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg); font:15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 1600px; margin: 0 auto; padding: 24px 16px 48px; }
h1 { font-size: 1.5rem; margin: 0 0 4px; }
p.meta { color: var(--muted); margin: 0 0 16px; }
.diagram { background: var(--card); border: 1px solid var(--line); border-radius: 12px; overflow: auto; padding: 12px; }
.diagram svg { max-width: none !important; height: auto; }
.legend { display:flex; flex-wrap:wrap; gap:8px 16px; color:var(--muted); font-size:.85rem; margin: 12px 0 24px; }
details { margin-top: 16px; }
table { border-collapse: collapse; width: 100%; font-size: .85rem; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
code { font-size: .8rem; color: var(--muted); }
.controls { display:flex; gap:8px; margin-bottom:8px; }
button { font: inherit; padding: 4px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--fg); cursor: pointer; }
</style>
</head>
<body>
<main>
<h1>${htmlEscape(topic.title)}</h1>
<p class="meta">${htmlEscape(topic.description)} Generated from the code at commit <code>${commit()}</code> by <code>scripts/architecture/generate.mjs ${topicKey}</code>.</p>
<div class="controls"><button data-zoom="1.25">Zoom in</button><button data-zoom="0.8">Zoom out</button><button data-zoom="reset">Fit width</button></div>
<div class="diagram" id="diagram"></div>
<div class="legend">
<span>▭ UI component</span><span>◖◗ app service</span><span>▱ native plugin</span><span>⏢ Worker route</span><span>⫼ Cloud Function</span><span>⛁ Firestore collection</span><span>⬡ secret</span><span>⊳ outside service</span>
<span>━ calls a Cloud Function</span><span>─ reads, writes, fetches</span><span>┄ uses, triggered by</span>
</div>
<details><summary>Where each line comes from (${selection.edges.length})</summary>
<table><thead><tr><th>From</th><th>Relation</th><th>To</th><th>Code</th></tr></thead><tbody>
${rows}
</tbody></table></details>
</main>
<script type="text/plain" id="source">${mermaid.replace(/<\/script/gi, "<\\/script")}</script>
<script type="module">
import mermaid from "https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs";
import elkLayouts from "https://cdn.jsdelivr.net/npm/@mermaid-js/layout-elk@0.1.7/dist/mermaid-layout-elk.esm.min.mjs";
mermaid.registerLayoutLoaders(elkLayouts);
const theme = () => {
  const forced = document.documentElement.dataset.theme;
  return forced ? forced === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
};
const CLASSES = {
  light: { component:"#e8f0fe,#4a6fa5", service:"#dfe9f9,#3c5f96", plugin:"#e6f4ea,#3f7d4f", route:"#fff4dc,#a77a19", function:"#fdeee4,#b0603a", lib:"#f7e9e1,#9a6a52", shared:"#f1e8fb,#7b52ab", collection:"#f3f2ef,#6b6b66", secret:"#fde8ec,#b23a54", ext:"#ececec,#555555", group:"#f6f6f4,#8a8a84" },
  dark: { component:"#1f2c40,#7d9fd6", service:"#1c2a3f,#6f93cf", plugin:"#1c3324,#79b789", route:"#3a2f15,#d9a947", function:"#3d261a,#e0916b", lib:"#33261f,#c89a82", shared:"#2d2240,#ad8ad8", collection:"#2a2a27,#a3a29c", secret:"#3d1c25,#e07a91", ext:"#2b2b2b,#b5b5b5", group:"#232321,#8a8a84" },
};
let scale = "fit";
async function render() {
  const dark = theme();
  const palette = CLASSES[dark ? "dark" : "light"];
  const defs = Object.entries(palette).map(([name, colors]) => {
    const [fill, stroke] = colors.split(",");
    return "  classDef " + name + " fill:" + fill + ",stroke:" + stroke + ",color:" + (dark ? "#ecebe6" : "#1d1d1b") + (name === "group" ? ",stroke-dasharray:4 3" : "");
  }).join("\\n");
  const text = document.getElementById("source").textContent + "\\n" + defs;
  mermaid.initialize({ startOnLoad: false, layout: "elk", elk: { mergeEdges: false, nodePlacementStrategy: "NETWORK_SIMPLEX" }, theme: dark ? "dark" : "neutral", securityLevel: "strict", flowchart: { htmlLabels: true, curve: "basis", nodeSpacing: 28, rankSpacing: 70 }, maxTextSize: 200000, maxEdges: 2000 });
  const { svg } = await mermaid.render("arch", text);
  const host = document.getElementById("diagram");
  host.innerHTML = svg;
  applyScale();
}
function applyScale() {
  const svg = document.querySelector("#diagram svg");
  if (!svg) return;
  const width = svg.viewBox.baseVal.width;
  svg.style.width = scale === "fit" ? "100%" : (width * scale) + "px";
}
document.querySelectorAll("[data-zoom]").forEach((button) => button.addEventListener("click", () => {
  const value = button.dataset.zoom;
  scale = value === "reset" ? "fit" : (scale === "fit" ? 1 : scale) * Number(value);
  applyScale();
}));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
render();
</script>
</body>
</html>
`;
}

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outDir = path.resolve(ROOT, outIndex >= 0 ? args[outIndex + 1] : "docs/architecture");
const wanted = args.filter((arg, i) => !arg.startsWith("--") && !(outIndex >= 0 && i === outIndex + 1));
const topicKeys = wanted.length ? wanted : Object.keys(TOPICS);
fs.mkdirSync(outDir, { recursive: true });

const serialise = (value) => (value instanceof Set ? [...value] : value);
fs.writeFileSync(
  path.join(outDir, "model.json"),
  JSON.stringify({ commit: commit(), nodes: [...nodes.values()], edges: [...edges.values()] }, (_, value) => serialise(value), 2),
);
for (const key of topicKeys) {
  const topic = TOPICS[key];
  if (!topic) {
    console.error(`Unknown topic "${key}". Known: ${Object.keys(TOPICS).join(", ")}`);
    process.exitCode = 1;
    continue;
  }
  const selection = selectTopic(topic);
  const mermaid = toMermaid(selection);
  fs.writeFileSync(path.join(outDir, `${key}.mmd`), mermaid + "\n");
  fs.writeFileSync(path.join(outDir, `${key}.html`), toHtml(key, topic, mermaid, selection));
  console.log(`${key}: ${selection.nodes.length} nodes, ${selection.edges.length} edges, ${selection.groups.length} groups → ${rel(path.join(outDir, key + ".html"))}`);
}
console.log(`model: ${nodes.size} nodes, ${edges.size} edges → ${rel(path.join(outDir, "model.json"))}`);
