const test = require("node:test");
const assert = require("node:assert/strict");
const { backfill, planAddresses } = require("./backfill_spot_addresses.cjs");

const country = { code: "CZ", name: "Czechia" };
const address = (locality, region, geonames_id) => ({ locality, region: { name: region }, country, ...(geonames_id ? { geonames_id } : {}) });
const spots = (number, before, after) =>
  Array.from({ length: number }, (_, i) => ({ id: `${before.locality}-${after.locality}-${i}`, data: { address: before, location_raw: { lat: 49.7, lng: 13.4 } }, address: after }));
const page = (key, displayName) => ({ [key]: { communityKey: key, scope: "locality", published: true, displayName, geography: { countryCode: "CZ", localityName: displayName } } });
const merge = (source, target) => ({ [source]: { status: "active", source_community_key: source, target_community_key: target, target_display_name: "Old", target_geography: {} } });
const plan = (input) => planAddresses({ pages: {}, merges: {}, names: {}, ...input });

const OLD = "locality:cz:plzensky-kraj:plzen-mesto", NEW = "locality:cz:plzen:plzen";
const oldPlzen = address("Plzeň-město", "Plzeňský kraj"), plzen = address("Plzeň", "Plzeň", 3068160);

test("a page keeps its address when its town is spelled differently, and takes the new name", () => {
  const { mergeWrites, pages, joins, spotWrites } = plan({ spots: spots(6, oldPlzen, plzen), pages: page(OLD, "Plzeň-město") });
  assert.equal(spotWrites.length, 6);
  assert.deepEqual(joins, []);
  assert.deepEqual(pages.map(({ page: key, name, newName, newSpots }) => [key, name, newName, newSpots]), [[OLD, "Plzeň-město", "Plzeň", 6]]);
  const [[key, alias]] = mergeWrites;
  assert.equal(key, NEW);
  assert.equal(alias.target_community_key, OLD);
  assert.equal(alias.target_display_name, "Plzeň");
  assert.equal(alias.source_origin, "town_names");
  // These regions have no code, and Firestore refuses a field that is `undefined`.
  assert.ok(!("regionCode" in alias.source_geography) && !("regionCode" in alias.target_geography));
});

test("a second run with the new addresses changes nothing", () => {
  const first = plan({ spots: spots(6, oldPlzen, plzen), pages: page(OLD, "Plzeň-město") });
  const again = plan({
    spots: first.rows.map(({ id, data, address: next, landing }) => ({ id, data: { ...data, address: next, landing }, address: next })),
    pages: page(OLD, "Plzeň"), merges: Object.fromEntries(first.mergeWrites),
  });
  assert.deepEqual([again.spotWrites, again.mergeWrites, again.joins], [[], [], []]);
});

test("a page keeps the name of its town in a second run, also when a merged town has more Spots", () => {
  const suburb = address("Stařenice", "Plzeňský kraj"), numbered = address("Stařenice", "Plzeň", 2);
  const input = { spots: [...spots(5, oldPlzen, plzen), ...spots(7, suburb, numbered)], pages: page(OLD, "Plzeň-město"), merges: merge("locality:cz:plzensky-kraj:starenice", OLD) };
  const first = plan(input);
  const merges = { ...input.merges };
  for (const [key, change] of first.mergeWrites) merges[key] = { ...merges[key], ...change };
  const again = plan({ ...input, merges, spots: first.rows.map(({ id, data, address: next, landing }) => ({ id, data: { ...data, address: next, landing }, address: next })) });
  assert.deepEqual([again.spotWrites, again.mergeWrites, again.joins], [[], [], []]);
});

test("a page whose town already has a page has to be merged first", () => {
  const { joins } = plan({
    spots: [...spots(6, oldPlzen, plzen), ...spots(8, address("Plzeň", "Plzeň"), plzen)],
    pages: { ...page(OLD, "Plzeň-město"), ...page(NEW, "Plzeň") },
  });
  assert.deepEqual(joins, [{ page: OLD, into: NEW }]);
});

test("a Spot outside of all borders does not hold a page at its older spelling", () => {
  const { mergeWrites } = plan({ spots: [...spots(6, oldPlzen, plzen), ...spots(1, oldPlzen, oldPlzen)], pages: page(OLD, "Plzeň-město") });
  assert.deepEqual(mergeWrites.map(([key, { target_community_key: target }]) => [key, target]), [[NEW, OLD]]);
});

test("a merged town stays in its page under a new spelling", () => {
  const zurich = "locality:cz:plzensky-kraj:plzen", suburb = "locality:cz:plzensky-kraj:starenice";
  const { mergeWrites } = plan({
    spots: [...spots(6, address("Plzeň", "Plzeňský kraj"), address("Plzeň", "Plzeňský kraj", 1)), ...spots(2, address("Stařenice", "Plzeňský kraj"), address("Stará Ves", "Plzeňský kraj", 2))],
    pages: page(zurich, "Plzeň"), merges: merge(suburb, zurich),
  });
  const writes = Object.fromEntries(mergeWrites);
  assert.equal(writes["locality:cz:plzensky-kraj:stara-ves"].target_community_key, zurich);
  // The older merge names its page too, and a rebuild may take the name from there.
  assert.equal(writes[suburb].target_display_name, "Plzeň");
  assert.equal(writes[suburb].status, undefined);
});

test("a town that was only called after its neighbour gets its own page", () => {
  const { mergeWrites, pages } = plan({
    spots: [...spots(6, address("Plzeň", "K"), address("Plzeň", "K", 1)), ...spots(5, address("Plzeň", "K"), address("Dýšina", "K", 2))],
    pages: page("locality:cz:k:plzen", "Plzeň"),
  });
  assert.deepEqual(mergeWrites, []);
  assert.deepEqual(pages.map(({ page: key, now, then, newSpots }) => [key, now, then, newSpots]), [["locality:cz:k:plzen", true, true, 6], ["locality:cz:k:dysina", false, true, 5]]);
});

test("the names in other languages move to the new spelling by the number of the town", () => {
  const known = { key: "CZ:plzen-mesto:50:13", source: "geonames", geonamesId: 3068160, center: [49.7, 13.4], names: { de: "Pilsen" } };
  const { nameWrites } = plan({ spots: spots(2, oldPlzen, plzen), names: { [known.key]: known } });
  assert.deepEqual(nameWrites, [["CZ:plzen:50:13", { ...known, key: "CZ:plzen:50:13" }]]);
});

test("writes nothing in a dry run, and nothing when a lookup fails", async () => {
  const doc = (id, data) => ({ id, data: () => data, updateTime: 1, ref: { update: () => assert.fail("wrote a Spot") } });
  const db = { collection: (name) => ({ get: async () => ({ docs: name === "spots" ? [doc("a", { address: oldPlzen, location_raw: { lat: 49.7, lng: 13.4 } }), doc("typesense", {})] : [] }), doc: () => assert.fail("wrote") }) };
  const town = { geonamesId: 3068160, name: "Plzeň", nameEn: "Pilsen", region: { name: "Plzeň", code: null }, countryCode: "CZ" };
  const { summary } = await backfill({ db, apply: false, lookUp: async () => ({ town, how: "inside" }) });
  assert.deepEqual([summary.spots, summary.toWrite, summary.written], [1, 1, 0]);
  await assert.rejects(backfill({ db, apply: "all", log: () => undefined, lookUp: async () => { throw new Error("HTTP 503"); } }), /lookups failed/);
});
