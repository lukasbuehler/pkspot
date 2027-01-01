import { test } from "node:test";
import assert from "node:assert/strict";
import { checkImages } from "./check-pr-images.mjs";

const files = (...paths) => paths.map((path) => ({ path, added: true }));
const filled = "- Image source: I drew it\n- Image permission: My own work, MIT";

test("passes without images", () => {
  assert.ok(checkImages([], "").ok);
  assert.ok(checkImages(files("src/a.ts", "docs/png.md", "svg"), "").ok);
});

test("finds every image type in any case", () => {
  for (const type of ["png", "jpg", "jpeg", "webp", "avif", "gif", "svg", "ico", "PNG", "heic", "xcf"]) {
    const result = checkImages(files(`src/a.${type}`), "");
    assert.equal(result.ok, false, type);
    assert.ok(result.message.includes(`src/a.${type}`));
  }
});

test("a changed image counts like a new one", () => {
  assert.equal(checkImages([{ path: "a.png", added: false }], "").ok, false);
});

test("passes when source and permission are named", () => {
  assert.ok(checkImages(files("a.png"), filled).ok);
});

test("says which line is missing", () => {
  const noPermission = checkImages(files("a.png"), "Image source: unsplash.com/x");
  assert.equal(noPermission.ok, false);
  assert.match(noPermission.message, /Missing in\s+the description: Image permission\./);
  const none = checkImages(files("a.png"), "I made this image, promise.");
  assert.match(none.message, /Image source and Image permission\./);
});

test("the example in the message passes the check", () => {
  const { message } = checkImages(files("a.png"), "");
  assert.ok(checkImages(files("a.png"), message).ok);
});
