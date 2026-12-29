/**
 * Shared by the checks in .github/workflows/pr-contribution-checks.yml: which
 * files a PR changes, and what its description says.
 *
 * The checks also run for PRs from forks. File names, file contents and the
 * description are untrusted, so they are only read, never executed.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MAX_BUFFER = 256 * 1024 * 1024;

const git = (...args) => execFileSync("git", args, { maxBuffer: MAX_BUFFER });

/**
 * A PR checks out its merge commit, whose first parent is the base branch.
 * Locally, pass a base instead: `node scripts/ci/<check>.mjs origin/development`.
 */
export const baseRef = () => process.argv[2] ?? "HEAD^1";

/** Added and modified files. A file that only moved is neither. */
export function changedFiles(base) {
  const output = git(
    "diff",
    "--name-status",
    "-z",
    "--find-renames=100%",
    "--ignore-submodules=all",
    "--diff-filter=AMRT",
    `${base}...HEAD`
  ).toString("utf8");
  return parseNameStatus(output);
}

export function parseNameStatus(output) {
  const fields = output.split("\0");
  const files = [];
  for (let index = 0; index + 1 < fields.length; ) {
    const status = fields[index++][0];
    const path = fields[index++];
    if (status === "R") {
      index++;
      continue;
    }
    files.push({ path, added: status === "A" });
  }
  return files;
}

/** Reads from git, not from disk, so that a symlink is never followed. */
export const readCommittedFile = (path, ref = "HEAD") =>
  git("cat-file", "blob", `${ref}:${path}`);

/** The description of the PR, or the PR_BODY variable for a local run. */
export function pullRequestBody() {
  if (process.env.PR_BODY !== undefined) {
    return process.env.PR_BODY;
  }
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) {
    return "";
  }
  return JSON.parse(readFileSync(eventPath, "utf8")).pull_request?.body ?? "";
}

const FIELDS = ["Code source and licence", "Image source", "Image permission"];
const PLACEHOLDER =
  /^(?:n\/?a|none|no|yes|nothing|empty|to ?do|tbd|unknown|not sure|[^\p{L}\p{N}]*)$/iu;

/**
 * The value of a "- Name: value" line of the PR template, or "" when it is
 * missing, empty or a placeholder. The value may go on in the lines below it,
 * up to the next empty line, heading, checkbox or field.
 */
export function descriptionField(body, name) {
  const lines = body
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .split("\n")
    // Markdown decoration around the name or the value does not matter.
    .map((line) => line.replace(/[*_`]/g, "").trim());
  const fieldStart = (field) =>
    new RegExp(`^(?:[-+>]\\s*)*${field.replace("licence", "licen[cs]e")}\\s*:`, "i");
  const isEnd = (line) =>
    line === "" ||
    /^#|^[-+]?\s*\[[ x]\]/i.test(line) ||
    FIELDS.some((field) => fieldStart(field).test(line));

  const start = lines.findIndex((line) => fieldStart(name).test(line));
  if (start === -1) {
    return "";
  }
  const value = [lines[start].replace(fieldStart(name), "")];
  for (const line of lines.slice(start + 1)) {
    if (isEnd(line)) {
      break;
    }
    value.push(line);
  }
  const text = value.join(" ").trim();
  return PLACEHOLDER.test(text) ? "" : text;
}

/** Untrusted text for the log: one line, short, no control characters. */
export const printable = (text) =>
  text.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").slice(0, 200);
