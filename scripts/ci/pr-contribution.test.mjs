import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { descriptionField, parseNameStatus, printable } from "./pr-contribution.mjs";

// Put together from parts, so that the licence check does not find it here.
const COPYRIGHT = "Copy" + "right (" + "c)";

const template = readFileSync(".github/PULL_REQUEST_TEMPLATE.md", "utf8");

test("the untouched template names nothing", () => {
  for (const field of ["Code source and licence", "Image source", "Image permission"]) {
    assert.match(template, new RegExp(`^- ${field}:$`, "m"));
    assert.equal(descriptionField(template, field), "");
  }
});

test("a filled template line is read, also with Windows line breaks", () => {
  const body = template
    .replace("- Image source:", "- Image source: drawn by me")
    .replaceAll("\n", "\r\n");
  assert.equal(descriptionField(body, "Image source"), "drawn by me");
  assert.equal(descriptionField(body, "Image permission"), "");
});

test("decoration, case and a value in the lines below are accepted", () => {
  assert.equal(descriptionField("**Image Source:** by me", "Image source"), "by me");
  assert.equal(descriptionField("**image source**: by me", "Image source"), "by me");
  assert.equal(
    descriptionField("- Image source:\n  - a.png: me\n  - b.png: Ana\n\nMore", "Image source"),
    "- a.png: me - b.png: Ana"
  );
  assert.equal(descriptionField("Code source and license: x, MIT", "Code source and licence"), "x, MIT");
});

test("a value in any script counts", () => {
  assert.equal(descriptionField("Image source: 山田太郎", "Image source"), "山田太郎");
});

test("placeholders, comments and text of the next part do not count", () => {
  for (const value of ["", "n/a", "None", "TODO", "?", "-", "...", "unknown"]) {
    assert.equal(descriptionField(`Image source: ${value}`, "Image source"), "", value);
  }
  assert.equal(descriptionField("<!-- Image source: me -->", "Image source"), "");
  assert.equal(descriptionField("<!-- open\nImage source: me", "Image source"), "");
  assert.equal(descriptionField("Image source:\n\nI fixed the map.", "Image source"), "");
  assert.equal(descriptionField("Image source:\n## Licence\ntext", "Image source"), "");
  assert.equal(descriptionField("Image source:\n- [x] I agree", "Image source"), "");
});

test("the git output is split into added and modified files", () => {
  assert.deepEqual(
    parseNameStatus("A\0new\nline.png\0M\0b.ts\0R100\0old.png\0moved.png\0T\0c\0"),
    [
      { path: "new\nline.png", added: true },
      { path: "b.ts", added: false },
      { path: "c", added: false },
    ]
  );
  assert.deepEqual(parseNameStatus(""), []);
});

test("untrusted text cannot start a line in the log", () => {
  assert.equal(printable("a\n::error::b\r\u001b[31mc"), "a ::error::b [31mc");
});

test("both checks work on the merge commit of a PR", (context) => {
  const repo = mkdtempSync(path.join(tmpdir(), "pr-checks-"));
  context.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      stdio: ["ignore", "pipe", "ignore"],
    });
  const write = (name, content) => writeFileSync(path.join(repo, name), content);
  const commit = (message) => {
    git("add", "-A");
    git("-c", "commit.gpgsign=false", "commit", "-q", "--no-verify", "-m", message);
  };
  const run = (script, body) => {
    try {
      const output = execFileSync(process.execPath, [path.resolve(`scripts/ci/${script}`)], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, PR_BODY: body },
      });
      return { ok: true, output };
    } catch (error) {
      return { ok: false, output: `${error.stdout}${error.stderr}` };
    }
  };

  git("init", "-q", "-b", "base");
  write("LICENSE", `${COPYRIGHT} 2026 Owner\n`);
  write("old.png", "image that only moves");
  commit("base");
  git("checkout", "-q", "-b", "pr");
  mkdirSync(path.join(repo, "moved"));
  renameSync(path.join(repo, "old.png"), path.join(repo, "moved/old.png"));
  write("mine.ts", `// ${COPYRIGHT} 2026 Owner\n`);
  symlinkSync("/etc/hosts", path.join(repo, "link.ts"));
  commit("harmless");
  git("checkout", "-q", "base");
  // A commit on the base branch must not count as a change of the PR.
  write("base.png", "added on the base branch");
  commit("base moves on");
  git("-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "--no-verify", "pr", "-m", "merge");

  assert.match(run("check-pr-images.mjs", "").output, /adds or changes no images/);
  const clean = run("check-pr-licences.mjs", "");
  assert.ok(clean.ok, clean.output);
  assert.match(clean.output, /Scanned 2 added/);

  git("checkout", "-q", "pr");
  write("new icon.SVG", "<svg/>");
  // A new holder in LICENSE does not count before it is merged.
  write("LICENSE", `${COPYRIGHT} 2026 Owner\n${COPYRIGHT} 2020 Someone Else\n`);
  write("theirs.ts", `// ${COPYRIGHT} 2020 Someone Else\n`);
  commit("adds things");
  git("checkout", "-q", "base");
  git("-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "--no-verify", "pr", "-m", "merge 2");

  const images = run("check-pr-images.mjs", "");
  assert.equal(images.ok, false);
  assert.match(images.output, /new icon\.SVG/);
  assert.match(images.output, /^::error::/m);
  assert.ok(!images.output.includes("base.png"));
  assert.ok(run("check-pr-images.mjs", "Image source: me\nImage permission: my own work").ok);

  const licences = run("check-pr-licences.mjs", "");
  assert.equal(licences.ok, false);
  assert.match(licences.output, /theirs\.ts/);
  assert.ok(run("check-pr-licences.mjs", "Code source and licence: example.com, MIT").ok);
});
