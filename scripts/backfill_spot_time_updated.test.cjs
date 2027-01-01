const test = require("node:test");
const assert = require("node:assert/strict");
const {
  appliedEditMillis,
  hasUsableAddress,
  plannedTimeUpdated,
  readLimit,
  toMillis,
} = require("./backfill_spot_time_updated.cjs");

const at = (iso) => ({ toMillis: () => Date.parse(iso) });
const ms = (iso) => Date.parse(iso);

test("reads Timestamps and the plain maps that some scripts stored", () => {
  assert.equal(toMillis(at("2026-05-01T00:00:00Z")), ms("2026-05-01T00:00:00Z"));
  assert.equal(toMillis({ seconds: 10, nanoseconds: 5_000_000 }), 10_005);
  assert.equal(toMillis({ _seconds: 10 }), 10_000);
  assert.equal(toMillis(undefined), 0);
  assert.equal(toMillis("2026-05-01"), 0);
});

test("dates an edit by its decision and ignores edits that were not applied", () => {
  const timestamp = at("2026-05-01T00:00:00Z");
  const decision_at = at("2026-05-04T00:00:00Z");
  assert.equal(appliedEditMillis({ approved: true, timestamp, decision_at }), ms("2026-05-04T00:00:00Z"));
  assert.equal(appliedEditMillis({ approved: true, timestamp }), ms("2026-05-01T00:00:00Z"));
  assert.equal(appliedEditMillis({ approved: true, timestamp_raw_ms: 42 }), 42);
  assert.equal(appliedEditMillis({ approved: false, timestamp, decision_at }), 0);
  assert.equal(appliedEditMillis({ timestamp }), 0);
});

test("moves an imported Spot forward to its last edit", () => {
  const spot = {
    time_created: at("2026-01-01T00:00:00Z"),
    time_updated: at("2026-01-01T00:00:00Z"),
    updated_at: at("2026-06-01T00:00:00Z"),
  };
  assert.deepEqual(plannedTimeUpdated({ spot }), {
    source: "updated_at",
    millis: ms("2026-06-01T00:00:00Z"),
  });
});

test("uses the edit history for Spots edited before updated_at existed", () => {
  assert.deepEqual(
    plannedTimeUpdated({ spot: {}, latestEditMillis: 1000, documentCreatedMillis: 5000 }),
    { source: "edit_history", millis: 1000 },
  );
});

test("falls back to the document's creation only without any other date", () => {
  assert.deepEqual(
    plannedTimeUpdated({ spot: {}, documentCreatedMillis: 5000 }),
    { source: "document_created", millis: 5000 },
  );
  assert.equal(
    plannedTimeUpdated({ spot: { time_updated: at("2026-01-01T00:00:00Z") }, documentCreatedMillis: ms("2026-02-01T00:00:00Z") }),
    null,
  );
  assert.equal(plannedTimeUpdated({ spot: {} }), null);
});

test("never moves a date back and has nothing to do on a second run", () => {
  const time_updated = at("2026-06-01T00:00:00Z");
  assert.equal(plannedTimeUpdated({ spot: { time_updated, updated_at: at("2026-05-01T00:00:00Z") } }), null);
  assert.equal(plannedTimeUpdated({ spot: { time_updated, updated_at: time_updated } }), null);
});

test("accepts only a positive whole number as the limit", () => {
  assert.equal(readLimit([]), Infinity);
  assert.equal(readLimit(["--apply", "--limit=200"]), 200);
  assert.throws(() => readLimit(["--limit=0"]));
  assert.throws(() => readLimit(["--limit=all"]));
});

test("counts a Spot as geocoded on write only without a usable address", () => {
  assert.equal(hasUsableAddress(null), false);
  assert.equal(hasUsableAddress({ formatted: " " }), false);
  assert.equal(hasUsableAddress({ localityLocal: "Zürich" }), true);
  assert.equal(hasUsableAddress({ country: { code: "CH", name: "Switzerland" } }), true);
});
