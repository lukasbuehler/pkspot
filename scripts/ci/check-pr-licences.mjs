/**
 * Looks for licence and copyright notices in the files a PR adds:
 *
 * - `blocked`: a licence that does not fit into this MIT repository, or
 *   "all rights" kept by the author. Always fails.
 * - `notice`: a copyright notice of somebody else, or another permissive
 *   licence. Fails unless the description names the source and licence.
 *
 * It runs only here and sends nothing to another service. It finds notices that
 * are in the files. It cannot find copied code whose notice was removed.
 */
import { pathToFileURL } from "node:url";
import {
  baseRef,
  changedFiles,
  descriptionField,
  printable,
  pullRequestBody,
  readCommittedFile,
} from "./pr-contribution.mjs";

const MAX_BYTES = 10 * 1024 * 1024;
/**
 * Files that name licences without being under them: lockfiles (the npm licence
 * check covers those) and translations, which repeat the app's own text about
 * the licence of the Spot data.
 */
const NOT_SCANNED =
  /(?:^|\/)(?:package-lock\.json|Gemfile\.lock|Package\.resolved)$|^src\/locale\/[^/]+\.xlf$/;

/** A second licence file belongs to something from another source. */
const LICENCE_FILE = /(?:^|\/)(?:licen[cs]e|copying|notice|ofl)(?:[-_]\w+)?(?:\.(?:md|txt|markdown|html|rst))?$/i;

// "GPLv3" is a licence, "Oslo" is not.
const BLOCKED_ID = String.raw`CC-BY-(?:NC|SA|ND)|(?:[AL]?GPL|GFDL|SSPL|BUSL|MPL|EPL|CDDL|CPAL|EUPL|OSL)(?![a-uw-z])|Elastic-|PolyForm-`;
const PERMISSIVE_ID = String.raw`(?:MIT\b|ISC\b|0BSD\b|BSD-\d|Apache-\d|Zlib\b|Unlicense\b|CC0-|CC-BY-\d)`;
const KNOWN_SPDX = new RegExp(`^(?:${BLOCKED_ID}|${PERMISSIVE_ID})`, "i");
const BLOCKED_SPDX = new RegExp(`^(?:${BLOCKED_ID}|LicenseRef|NONE$)`, "i");

// An SPDX header, or a label such as `@license` in front of a known identifier.
// `readExpression` reads what follows, so no pattern has to limit its length.
const LICENCE_LABEL = new RegExp(
  String.raw`SPDX-License-Identifier:\s*|(?:@licen[cs]e:?|\blicen[cs]e["']?[ \t]*:)` +
    String.raw`(?=[ \t"'(]*(?:${BLOCKED_ID}|${PERMISSIVE_ID}))[ \t"']*`,
  "gi"
);
const TOKEN = /[ \t]*([()]|[\w.+-]*[\w+-])/y;
/** Not valid SPDX, but common: "MIT/GPL-3.0", "MIT, GPL-3.0" or "MIT (GPL-3.0)". */
const LOOSE_TOKEN = /[ \t(),/;|&]*([\w.+-]*[\w+-])/y;
/** Looks like the identifier of a licence that is not listed above: "BSL-1.0". */
const VERSIONED_ID = /^[a-z][\w.+-]*-\d+\.\d/i;
const MAX_NESTING = 50;

// These run on text whose line breaks and comment marks became single spaces.
// `\s` instead of a space keeps the patterns from matching this file.
const BLOCKED_TEXT = [
  /\bGNU\s(?:Affero\s|Lesser\s|Library\s)?General\sPublic\sLicen[cs]e/i,
  /\b(?:licen[cs]ed|released|distributed|published|available)\sunder\s(?:the\s)?(?:terms\sof\s)?(?:the\s)?(?:GNU\s)?[AL]?GPL/i,
  /\blicen[cs]e\s?:?\s(?:GNU\s)?[AL]?GPL/i,
  /\bGNU\sFree\sDocumentation\sLicen[cs]e/i,
  /\bCC[-\s]BY[-\s](?:NC|SA|ND)(?:SA|ND)?\b/i,
  /\bCreative\sCommons\sAttribution[-\s](?:Non-?Commercial|Share-?Alike|No-?Deriv)/i,
  /\bServer\sSide\sPublic\sLicense/i,
  /\bBusiness\sSource\sLicense/i,
  /\bMozilla\sPublic\sLicense/i,
  /\bEclipse\sPublic\sLicense/i,
];
const BLOCKED_URL = /creativecommons\.org\/licenses\/by-(?:nc|sa|nd)[a-z-]*/i;
const ALL_RIGHTS = /\ball\srights\sreserved\b/i;
const BSD_TEXT = /\bRedistribution\sand\suse\sin\ssource\sand\sbinary\sforms\b/i;
/** Many files say "all rights" and then give a permissive licence anyway. */
const PERMISSIVE_TEXT = [
  BSD_TEXT,
  /\bPermission\sis\shereby\sgranted,\sfree\sof\scharge\b/i,
  /\bPermission\sto\suse,\scopy,\smodify,/i,
  /\bApache\sLicense\b/i,
  /\b(?:MIT|BSD|ISC)(?:-style)?\slicen[cs]e\b/i,
];

const NOTICE_TEXT = [
  /\bLicensed\sunder\sthe\s(?:Apache|BSD|ISC|zlib)\b/i,
  /\bApache\sLicense,?\s(?:Version\s|v)?2/i,
  /\bCC[-\s]BY[-\s]\d/i,
  BSD_TEXT,
];
// "Copyright" with a sign, a year or "by", a sign with a year, or a tag.
const COPYRIGHT =
  /(?:\bSPDX-FileCopyrightText:[ \t]*|\bcopyright[ \t]*(?:(?:\(c\)|©|&copy;)[ \t,]*|(?=\d{4}\b)|by[ \t]+)|@copyright[ \t]+|(?:\(c\)|©|&copy;)[ \t]*(?=\d{4}\b))([^\r\n]{0,120})/gi;
// "Copyright" and a name, at the start of a comment line or for a legal person.
const COPYRIGHT_HEADER = new RegExp(
  String.raw`^[ \t]*(?:(?:\/\/|\/?\*|#|;|<!--)[!*\/ \t]*Copyright[ \t]+(?=\p{Lu})` +
    String.raw`|Copyright[ \t]+(?=[^\r\n]{0,80}\b(?:Authors|Contributors|contributors|Foundation|Inc|LLC|Ltd|GmbH)\b))` +
    String.raw`(?!(?:Notice|Holder|Owner|Licen|Act|Law|Policy|Statement|Complaint))(\p{L}[^\r\n]{0,120})`,
  "gmu"
);

const normalizeName = (name) =>
  name
    // Years come first, such as "2020", "2019, 2021", "2021-23" or "2015-present".
    .replace(/^(?:[\s,–-]|\d{4}(?:\s*[–-]\s*\d{2})?(?!\w)|present\b|by\b|\(c\)|©)+/i, "")
    .replace(/\s+and\s+contributors\b/i, "")
    .trim()
    .toLowerCase();

/** The names in the copyright lines of LICENSE, so they are kept in one place. */
export function ownHolders(licenseText) {
  const holders = [...licenseText.matchAll(/^Copyright \(c\) (.+)$/gim)].map(
    ([, name]) => normalizeName(name)
  );
  return ["pk spot", ...holders];
}

/** Text may follow an own name, but not a second holder: "PK Spot, Jane Doe". */
const SECOND_HOLDER =
  /^(?:[\p{L}\p{N}]|\s*(?:[,;/&+]|and\b)\s*(?!https?:|www\.|(?:licen[cs]ed|released|all rights)\b)[\p{L}\p{N}])/u;

const isOwn = (name, holders) =>
  holders.some(
    (holder) => name.startsWith(holder) && !SECOND_HOLDER.test(name.slice(holder.length))
  );

const SEVERITY = [null, "notice", "blocked"];

/**
 * Reads the licence expression that starts at `start`, however long it is.
 * "A OR B" counts as its best part, "A AND B" as its worst, and `kind` is `null`
 * when the whole is fine, for example MIT or a choice with MIT. More licence
 * names right behind the expression count as AND. `valid` is false when the expression is incomplete
 * or nested too deeply to read, and `null` means that there is none.
 */
function readExpression(text, start) {
  let end = start;
  let known = true;
  const peek = () => {
    TOKEN.lastIndex = end;
    return TOKEN.exec(text)?.[1];
  };
  const next = () => {
    const token = peek();
    if (token !== undefined) {
      end = TOKEN.lastIndex;
    }
    return token;
  };
  const takes = (word) => peek()?.toUpperCase() === word && next() !== undefined;
  const name = () => {
    const token = next();
    if (token === undefined || /^(?:[()]|AND|OR|WITH)$/i.test(token)) {
      throw new SyntaxError("A licence name is missing.");
    }
    return token;
  };

  const one = (depth) => {
    if (takes("(")) {
      if (depth === MAX_NESTING) {
        throw new SyntaxError("The expression is nested too deeply.");
      }
      const severity = any(depth + 1);
      if (!takes(")")) {
        throw new SyntaxError("A closing parenthesis is missing.");
      }
      return severity;
    }
    const licence = name();
    known &&= KNOWN_SPDX.test(licence);
    // After WITH comes the name of an exception. A licence there is a mistake.
    const exception = takes("WITH") ? name() : "";
    if (BLOCKED_SPDX.test(licence) || BLOCKED_SPDX.test(exception)) {
      return 2;
    }
    return licence === "MIT" ? 0 : 1;
  };
  const all = (depth) => {
    let severity = one(depth);
    while (takes("AND")) {
      severity = Math.max(severity, one(depth));
    }
    return severity;
  };
  const any = (depth) => {
    let severity = all(depth);
    while (takes("OR")) {
      severity = Math.min(severity, all(depth));
    }
    return severity;
  };
  /**
   * The worst of the licence names that follow, up to any other word. A list
   * like this is not a valid expression, so an OR in it does not count.
   */
  const following = () => {
    let severity = 0;
    let isException = false;
    LOOSE_TOKEN.lastIndex = end;
    for (let match; (match = LOOSE_TOKEN.exec(text)); ) {
      const [, token] = match;
      if (/^(?:AND|OR|WITH)$/i.test(token)) {
        isException = /^WITH$/i.test(token);
        continue;
      }
      const blocked = BLOCKED_SPDX.test(token);
      const after = text.slice(LOOSE_TOKEN.lastIndex, LOOSE_TOKEN.lastIndex + 11);
      if (/-compatible$/i.test(token) || /^ compatible$/i.test(after) || !(blocked || KNOWN_SPDX.test(token) || VERSIONED_ID.test(token))) {
        if (isException) {
          isException = false;
          continue;
        }
        break;
      }
      isException = false;
      severity = Math.max(severity, blocked ? 2 : token === "MIT" ? 0 : 1);
      end = LOOSE_TOKEN.lastIndex;
    }
    return severity;
  };

  if (peek() === undefined) {
    return null;
  }
  try {
    const severity = Math.max(any(0), following());
    return { valid: true, known, end, kind: SEVERITY[severity] };
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error;
    }
    return { valid: false, known: false, end, kind: "blocked" };
  }
}

/** Returns `{ kind, match }` for every notice in the text of one file. */
export function scanText(text, holders) {
  const findings = [];
  const add = (kind, match) => findings.push({ kind, match: match.trim() });

  // A known expression is judged as a whole and then taken out, so that the
  // patterns below do not stumble over one half of "MIT OR ...". Text with an
  // unknown name stays, because it can be a licence written out in words.
  let permissive = false;
  let rest = "";
  let copied = 0;
  for (const label of text.matchAll(LICENCE_LABEL)) {
    const start = label.index + label[0].length;
    const expression = readExpression(text, start);
    if (!expression) {
      continue;
    }
    const { valid, known, end, kind } = expression;
    if (kind) {
      add(kind, `${valid ? "licence" : "unreadable licence expression"} ${text.slice(start, end)}`);
    }
    permissive ||= known && kind !== "blocked";
    if (known) {
      rest += text.slice(copied, label.index);
      copied = end;
    }
  }
  rest += text.slice(copied);

  const folded = rest.replace(/[\s*#;/"']+/g, " ");
  for (const pattern of BLOCKED_TEXT) {
    const match = folded.match(pattern);
    if (match) {
      add("blocked", match[0]);
    }
  }
  const url = text.match(BLOCKED_URL);
  if (url) {
    add("blocked", url[0]);
  }
  const allRights = folded.match(ALL_RIGHTS);
  if (allRights) {
    permissive ||= PERMISSIVE_TEXT.some((pattern) => pattern.test(folded));
    add(permissive ? "notice" : "blocked", allRights[0]);
  }

  for (const pattern of NOTICE_TEXT) {
    const match = folded.match(pattern);
    if (match) {
      add("notice", match[0]);
    }
  }
  for (const match of [...text.matchAll(COPYRIGHT), ...text.matchAll(COPYRIGHT_HEADER)]) {
    const name = normalizeName(match[1]);
    // Markup or a placeholder such as "© 2026 {{ name }}" is not a name.
    if (/^[@"'“]?[\p{L}\p{N}]/u.test(name) && /\p{L}/u.test(name) && !isOwn(name, holders)) {
      add("notice", match[0]);
    }
  }
  return findings;
}

/** `files` are the added files with their content as a Buffer. */
export function checkLicences(files, body, holders) {
  const lines = { blocked: [], notice: [] };
  const skipped = [];
  let scanned = 0;
  for (const { path, content } of files) {
    if (NOT_SCANNED.test(path) || content.subarray(0, 8000).includes(0)) {
      continue;
    }
    if (content.length > MAX_BYTES) {
      skipped.push(`  - ${printable(path)}`);
      continue;
    }
    scanned++;
    const findings = scanText(content.toString("utf8"), holders);
    if (findings.length === 0 && LICENCE_FILE.test(path)) {
      findings.push({ kind: "notice", match: "a licence file" });
    }
    for (const { kind, match } of findings) {
      lines[kind].push(`  - ${printable(path)}: ${printable(match)}`);
    }
  }

  const source = descriptionField(body, "Code source and licence");
  const message = [`Scanned ${scanned} added text file(s) for licence and copyright notices.`];
  if (skipped.length > 0) {
    message.push(`Too large to scan, please check by hand:\n${skipped.join("\n")}`);
  }
  if (lines.blocked.length > 0) {
    message.push(`These notices do not fit the MIT License of this repository:
${lines.blocked.join("\n")}

PK Spot cannot take in code or content under such terms. Please remove it, or
use a source under a permissive licence such as MIT. If the text only talks
about a licence, say so in the pull request, and a maintainer will look at it.`);
  }
  if (lines.notice.length > 0) {
    message.push(`These notices name another author or licence:
${lines.notice.join("\n")}

${
  source
    ? "The description names a source and licence. A maintainer still has to check them."
    : `Please name the source and its licence in the description of the pull request.
The check then runs again by itself:

  - Code source and licence: https://github.com/example/project, MIT`
}`);
  }
  return {
    ok: lines.blocked.length === 0 && (lines.notice.length === 0 || source !== ""),
    message: message.join("\n\n"),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const added = changedFiles(baseRef())
    .filter((file) => file.added && !NOT_SCANNED.test(file.path))
    .map(({ path }) => ({ path, content: readCommittedFile(path) }));
  // From the base branch, so that a PR cannot add a holder and use it at once.
  const holders = ownHolders(readCommittedFile("LICENSE", baseRef()).toString("utf8"));
  const result = checkLicences(added, pullRequestBody(), holders);
  console.log(result.message);
  if (!result.ok) {
    console.log("::error::Added files contain licence or copyright notices that need attention.");
    process.exitCode = 1;
  }
}
