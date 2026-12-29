import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkLicences, ownHolders, scanText } from "./check-pr-licences.mjs";

// The notices below are put together from parts, so that the check does not
// find them in this file.
const COPY = "Copy" + "right";
const SIGN = "(" + "c)";
const SPDX = "SPDX-License-" + "Identifier:";
const HOLDERS = ownHolders(`${COPY} ${SIGN} 2019-2027 Example Company and contributors`);
const kinds = (text) => [...new Set(scanText(text, HOLDERS).map(({ kind }) => kind))].sort();

test("blocks licences that do not fit into an MIT repository", () => {
  const blocked = [
    `// ${SPDX} GPL-3.0-only`,
    `/* ${SPDX} AGPL-3.0-or-later */`,
    `# ${SPDX} LGPL-2.1`,
    `// ${SPDX} ${"CC"}-BY-NC-4.0`,
    `// ${SPDX} MIT AND GPL-2.0-only`,
    `// ${SPDX} (MIT OR Apache-2.0) AND GPL-2.0-only`,
    `// ${SPDX} GPL-2.0-only WITH Classpath-exception-2.0 OR GPL-3.0-only`,
    `// ${SPDX} MIT AND ( GPL-3.0-only OR AGPL-3.0-only )`,
    " * @license " + "Elastic-2.0",
    " * @license " + "PolyForm-Noncommercial-1.0.0",
    '{"license":' + '"CPAL-1.0"}',
    "// License: " + "GPL-3.0",
    '{ "license": ' + '"AGPL-3.0" }',
    " * @license " + "GPL-3.0",
    " * @license " + "MPL-2.0",
    "License: " + "EPL-2.0",
    "/*\n * under the terms of the GNU General" + "\n * Public License as published",
    "# GNU Affero " + "General Public License",
    "// GNU Lesser " + "General Public License",
    "// Licensed under " + "the GPLv3",
    "<!-- https://creativecommons.org/" + "licenses/by-nc-sa/4.0/ -->",
    `# ${SPDX} GFDL-1.3-only`,
    "GNU Free " + "Documentation License Version 1.3",
    "/* Licence: CC " + "BY-NC 4.0 */",
    "// Mozilla Public" + " License 2.0",
    "// All rights" + " reserved.",
  ];
  for (const text of blocked) {
    assert.deepEqual(kinds(text), ["blocked"], text);
  }
});

test("an unknown licence name does not hide what else the file says", () => {
  assert.deepEqual(kinds(`// ${SPDX} NOASSERTION\n// All rights` + " reserved."), ["blocked", "notice"]);
  assert.deepEqual(kinds(`// ${SPDX} GNU General` + " Public License v3"), ["blocked", "notice"]);
});

test("reports copyright of others and other permissive licences as a notice", () => {
  const notices = [
    `/*! ${COPY} ${SIGN} 2020 Someone Else */`,
    `// ${COPY} 2015-present Example Inc.`,
    `// ${COPY} © Jane Doe`,
    `// ${COPY} by Jane Doe`,
    ` * ${COPY} OpenJS Foundation and other contributors`,
    `${COPY} OpenJS Foundation and other contributors`,
    `${COPY} jQuery Foundation and other contributors`,
    " * @license " + "BSD-3-Clause",
    `// ${COPY} 2024 3M Company`,
    `// ${COPY} ${SIGN} 2022 1Password`,
    `// ${COPY} ${SIGN} 2021-23 Jane Doe`,
    `// ${COPY} ${SIGN} 2026 Example Company, Jane Doe`,
    `// SPDX-File${COPY}Text: 2025 @someone`,
    `// © ${"2021"} Jane Doe`,
    ` * @copy${"right"} Jane Doe`,
    `// ${COPY} The Closure Library ${"Authors"}.`,
    `// SPDX-File${COPY}Text: 2026 Jane Doe\n// ${SPDX} MIT`,
    `// ${SPDX} Apache-2.0`,
    `// ${SPDX} ${"CC"}-BY-4.0`,
    `// ${SPDX} (Apache-2.0 OR GPL-3.0-only) AND MIT`,
    "Icons: CC " + "BY 4.0",
    "// Licensed under " + "the Apache " + "License, Version 2.0",
    `// ${COPY} ${SIGN} 2012 Example Companyish`,
  ];
  for (const text of notices) {
    assert.deepEqual(kinds(text), ["notice"], text);
  }
});

test("a permissive licence is a notice although it keeps all rights", () => {
  const mit =
    `// ${COPY} ${SIGN} Example Inc. All rights` +
    " reserved.\n// Permission is hereby granted, free\n// of charge, to any person";
  assert.deepEqual(kinds(mit), ["notice"]);
  const spdx = `// ${SPDX} MIT\n// ${COPY} ${SIGN} 2025 Example Inc. All rights` + " reserved.";
  assert.deepEqual(kinds(spdx), ["notice"]);
  const bsd =
    `${COPY} ${SIGN} 2012 Jane Doe\nAll rights` +
    " reserved.\nRedistribution and use in" +
    " source and binary forms, with or without";
  assert.deepEqual(kinds(bsd), ["notice"]);
});

test("own notices, MIT and ordinary text are fine", () => {
  const fine = [
    `// ${SPDX} MIT`,
    `// ${SPDX} (MIT OR GPL-3.0-or-later)`,
    `/* ${SPDX} MIT OR (GPL-2.0-only AND Apache-2.0) */`,
    `// ${COPY} ${SIGN} 2026 Example Company`,
    `// ${COPY} ${SIGN} 2026 Example Company and contributors`,
    `// ${SPDX} MIT OR ${"CC"}-BY-SA-4.0`,
    `// ${COPY} ${SIGN} 2026 Example Company. More text, with a comma`,
    `<p>© ${"2026"} PK Spot</p>`,
    `<p>© ${"2026"} {{ name }}</p>`,
    "<p>© {{ year }} {{ name }}</p>",
    " * @license MIT",
    '{ "license": "MIT" }',
    "<h2>\n  Copyright Complaints\n</h2>",
    " * Copyright notices are found by this check.",
    "You keep the copyright to your contribution.",
    "The above copyright notice and this permission notice shall be included",
    "Map data © OpenStreetMap contributors",
    "allow-licenses: MIT, GPL-3.0-only",
    "const a = (c) => c;",
  ];
  for (const text of fine) {
    assert.deepEqual(kinds(text), [], text);
  }
});

test("the holder comes from the LICENSE of this repository", () => {
  const holders = ownHolders(readFileSync("LICENSE", "utf8"));
  assert.ok(holders.length > 1);
  assert.deepEqual(scanText(readFileSync("LICENSE", "utf8"), holders), []);
});

const file = (path, text) => ({ path, content: Buffer.from(text) });

test("a notice passes once the description names source and licence", () => {
  const files = [file("a.js", `// ${COPY} ${SIGN} 2020 Jane Doe`)];
  const result = checkLicences(files, "", HOLDERS);
  assert.equal(result.ok, false);
  assert.match(result.message, /a\.js: .*Jane Doe/);
  assert.ok(checkLicences(files, "Code source and licence: example.com, MIT", HOLDERS).ok);
  assert.ok(checkLicences(files, result.message, HOLDERS).ok, "the example in the message");
});

test("a blocked licence fails whatever the description says", () => {
  const files = [file("a.js", `// ${SPDX} GPL-3.0-only`)];
  assert.equal(checkLicences(files, "Code source and licence: x, GPL", HOLDERS).ok, false);
});

test("an added licence file needs a source, whatever is in it", () => {
  for (const path of ["lib/LICENSE", "lib/licence.md", "COPYING", "fonts/OFL.txt", "a/NOTICE"]) {
    assert.equal(checkLicences([file(path, "Do what you want.")], "", HOLDERS).ok, false, path);
  }
  for (const path of ["src/notice.component.ts", "src/age-notice.component.ts", "src/licence.ts"]) {
    assert.ok(checkLicences([file(path, "")], "", HOLDERS).ok, path);
  }
});

test("lockfiles, translations and binary files are not scanned, large files are named", () => {
  const gpl = `${SPDX} GPL-3.0-only`;
  const files = [
    file("functions/package-lock.json", gpl),
    file("src/locale/messages.pt.xlf", gpl),
    file("font.ttf", `\0${gpl}`),
  ];
  assert.ok(checkLicences(files, "", HOLDERS).ok);
  const large = checkLicences([file("big.js", "a".repeat(10 * 1024 * 1024 + 1))], "", HOLDERS);
  assert.match(large.message, /check by hand:\n {2}- big\.js/);
});
