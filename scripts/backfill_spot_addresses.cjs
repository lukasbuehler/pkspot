// Gives every Spot the address that `updateSpotFieldsOnWrite` stores today: the
// town with its GeoNames number, the region and the country, all in the names of
// GeoNames. It replaces the addresses from before that.
//
// The address of a community page is made of these names, so a new spelling would
// move its Spots to a new page. The plan therefore lets every page keep its
// address, its followers and its knowledge cards: where its town is spelled
// differently, the new key becomes an entry in `community_merges` that leads to
// the page. A page whose town already has another page has to be merged into that
// one first; nothing is written as long as there is one.
//
//   npm --prefix functions run build
//   export GCLOUD_PROJECT=<project>
//   export GEO_SERVER_KEY=...     # the secret of the same name
//   node scripts/backfill_spot_addresses.cjs --report=<file.json>   # dry run
//   node scripts/backfill_spot_addresses.cjs --apply=keys           # 1. the new keys of the pages
//   ...                                                             # 2. deploy the Functions
//   node scripts/backfill_spot_addresses.cjs --apply                # 3. everything else
//   GCLOUD_PROJECT=<project> npm run rebuild:communities            # 4. once, at the end
//
// The keys come first because the deployed Functions give new Spots the new names
// at once, and those Spots have to find their page. Step 3 needs the Functions: the
// version before them rebuilds the pages for every single Spot that changes. The plan
// covers all Spots, so another run only writes what is still missing.
//
// Uses gcloud Application Default Credentials; see lib/firebase-admin-app.cjs.
// Against the emulator, set FIRESTORE_EMULATOR_HOST, GCLOUD_PROJECT and GEO_REVERSE_URL.
// Tests: `npm run test:backfill-addresses` and `npm run emulators:test:community`.

const fs = require("node:fs");
const path = require("node:path");

const lib = (file) => require(path.resolve(__dirname, "../functions/lib", file));
/** Every write starts Functions, so they come in small groups. */
const AT_ONCE = 10;

function position(spot) {
  const lat = spot.location?.latitude ?? spot.location_raw?.lat;
  const lng = spot.location?.longitude ?? spot.location_raw?.lng;
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
}

const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const most = (map) => [...map].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
const group = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (key) groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
};
/** Firestore returns map keys in its own order. */
const same = (a, b) => {
  const sorted = (value) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== undefined).map((key) => [key, sorted(value[key])]))
      : value;
  return JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
};

/** Firestore refuses `undefined`, for example the region code of a town without one. */
const stored = (value) => JSON.parse(JSON.stringify(value ?? null));

/**
 * What has to change. `spots` have `id`, `data` and the new `address`; `pages`,
 * `merges` and `names` are the documents of `community_pages`, `community_merges`
 * and `place_names` by id. Reads and writes nothing.
 */
function planAddresses({ spots, pages, merges, names }) {
  const { getSpotCommunityCandidates, COMMUNITY_PAGE_MIN_SPOTS } = lib("src/scripts/CommunityHelpers.js");
  const { deriveSpotCommunityData } = lib("src/scripts/SpotLandingHelpers.js");
  const { entityPlaceKey } = lib("src/scripts/EntityPlaceNames.js");
  const townOf = (spot) => getSpotCommunityCandidates(spot).find(({ scope }) => scope === "locality");
  const isLive = (key) => pages[key]?.scope === "locality" && pages[key].published !== false && !pages[key].redirect_to_community_key;
  const resolve = (key) => {
    for (let depth = 0; depth < 20 && merges[key]?.status === "active"; depth += 1) key = merges[key].target_community_key;
    return key;
  };

  const rows = spots.map(({ id, data, address }) => {
    const next = { ...data, address };
    const landing = stored(deriveSpotCommunityData(next));
    const town = townOf({ address, landing: landing ?? undefined });
    const oldKey = townOf(data)?.communityKey;
    return { id, data, address, landing, town, oldKey, page: oldKey && resolve(oldKey), key: town?.communityKey };
  });

  // The town that stands behind each page. Its own address wins, also when more of its Spots lie in the next town.
  const taken = new Set(rows.filter(({ address }) => address?.geonames_id).map(({ key }) => key));
  const behind = new Map();
  // After the first step those Spots come through the page's new key, where the merge names the same town twice.
  const isOwn = ({ oldKey, page }) => oldKey === page ||
    (merges[oldKey]?.source_origin === "town_names" && same(merges[oldKey].source_geography, merges[oldKey].target_geography));
  for (const [page, members] of group(rows.filter(({ page: key }) => isLive(key)), (row) => row.page)) {
    const own = members.filter(isOwn);
    const keys = new Map();
    for (const row of own.length ? own : members) if (row.key) count(keys, row.key);
    const key = taken.has(page) ? page : most(keys);
    if (key) behind.set(page, { key, size: members.length });
  }

  const aliases = new Map();
  const joins = [];
  for (const [key, claims] of group([...behind], ([, town]) => town.key)) {
    const [first, ...others] = claims.sort(([a, x], [b, y]) => y.size - x.size || (a < b ? -1 : 1)).map(([page]) => page);
    const home = isLive(resolve(key)) ? resolve(key) : first;
    if (key !== home && resolve(key) !== home) aliases.set(key, home);
    for (const page of [first, ...others]) if (page !== home) joins.push({ page, into: home });
  }
  // A town that was merged into a page stays there under its new spelling.
  for (const [key, members] of group(rows, (row) => row.key)) {
    if (aliases.has(key) || isLive(resolve(key)) || behind.has(key)) continue;
    const merged = new Map();
    for (const { oldKey, page } of members) if (oldKey !== page && isLive(page)) count(merged, page);
    const page = most(merged);
    if (page && merged.get(page) * 2 > members.length) aliases.set(key, page);
  }

  const towns = new Map(rows.filter(({ town }) => town).map(({ key, town }) => [key, stored(town)]));
  const pageOf = (key) => aliases.get(key) ?? resolve(key);
  // Rebuilds take the name of a page with merges from the merge, so those follow the new spelling.
  const identity = (page) => {
    const town = towns.get(behind.get(page)?.key);
    const current = pages[page];
    return { target_display_name: town?.displayName ?? current.displayName, target_geography: town?.geography ?? current.geography };
  };
  const mergeWrites = [...aliases].map(([key, page]) => {
    const { displayName, geography } = towns.get(key);
    return [key, {
      source_community_key: key, target_community_key: page, status: "active",
      source_scope: "locality", target_scope: "locality",
      source_display_name: displayName, source_geography: geography, ...identity(page),
      source_slugs: [], source_search_aliases: [...new Set([displayName, geography.regionName && `${displayName}, ${geography.regionName}`].filter(Boolean))],
      info_cards: "skip", source_origin: "town_names",
    }];
  });
  for (const [key, merge] of Object.entries(merges)) {
    if (merge.status !== "active" || !isLive(merge.target_community_key)) continue;
    const next = identity(merge.target_community_key);
    if (!same(next, { target_display_name: merge.target_display_name, target_geography: merge.target_geography })) mergeWrites.push([key, next]);
  }

  // Names in other languages belong to the number, so a new spelling takes over what is already there.
  const byNumber = new Map(Object.values(names).filter((entry) => entry.center && entry.names).map((entry) => [entry.geonamesId, entry]));
  const nameWrites = new Map();
  for (const { data, address } of rows) {
    const key = address && position(data) && entityPlaceKey({ countryCode: address.country?.code, locality: address.locality, ...position(data) });
    const known = key && byNumber.get(address.geonames_id);
    if (known && names[key]?.geonamesId !== address.geonames_id) nameWrites.set(key, { ...known, key });
  }

  const spotWrites = rows
    .filter(({ data, address, landing }) => address && !(same(address, data.address) && same(landing, data.landing)))
    .map(({ id, address, landing }) => ({ id, address, landing }));

  const sizes = (keyOf) => {
    const totals = new Map();
    for (const row of rows) if (keyOf(row)) count(totals, keyOf(row));
    return totals;
  };
  const before = sizes((row) => row.page), after = sizes((row) => row.key && pageOf(row.key));
  return {
    spotWrites, mergeWrites, nameWrites: [...nameWrites], joins, rows,
    pages: [...new Set([...before.keys(), ...after.keys()])]
      .map((page) => {
        const now = isLive(page) && before.get(page) >= COMMUNITY_PAGE_MIN_SPOTS;
        const then = (after.get(page) ?? 0) >= COMMUNITY_PAGE_MIN_SPOTS;
        const name = towns.get(behind.get(page)?.key ?? page)?.displayName;
        return { page, now, then, name: now ? pages[page].displayName : name, newName: then ? name ?? pages[page]?.displayName : undefined, spots: before.get(page) ?? 0, newSpots: after.get(page) ?? 0 };
      })
      .filter(({ now, then }) => now || then),
  };
}

async function inGroups(items, handle) {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(handle));
}

/** `apply` is "keys" for the first step, "all" for everything, or empty for a dry run. */
async function backfill({ db, lookUp, apply, log = console.log }) {
  const { addressOfTown } = lib("functions/src/townAddress.js");
  const all = async (collection) => Object.fromEntries((await db.collection(collection).get()).docs.map((doc) => [doc.id, doc.data()]));
  // `spots/typesense` and `spots/run-*` are control documents, not Spots.
  const docs = (await db.collection("spots").get()).docs.filter(({ id }) => id !== "typesense" && !id.startsWith("run-"));
  const [pages, merges, names] = await Promise.all([all("community_pages"), all("community_merges"), all("place_names")]);
  const summary = { spots: docs.length, withoutPosition: 0, outsideOfBorders: 0, toWrite: 0, written: 0, changedMeanwhile: 0, failed: 0 };

  const spots = [];
  await inGroups(docs, async (doc) => {
    const data = doc.data(), at = position(data);
    let address = data.address;
    try {
      const match = at && await lookUp(at);
      if (!at) summary.withoutPosition += 1;
      else if (!match) summary.outsideOfBorders += 1;
      // A Spot outside of all borders keeps what it has, or gets its country.
      if (match || (at && !data.address?.country)) address = addressOfTown(match, at) ?? address;
    } catch (error) {
      summary.failed += 1;
      log(`skip ${doc.id}: ${error.message}`);
    }
    spots.push({ id: doc.id, data, address });
  });
  const plan = planAddresses({ spots, pages, merges, names });
  summary.toWrite = plan.spotWrites.length;
  Object.assign(summary, { mergeWrites: plan.mergeWrites.length, nameWrites: plan.nameWrites.length, joins: plan.joins.length });
  if (!apply) return { summary, plan };
  if (summary.failed) throw new Error(`${summary.failed} lookups failed. Nothing was written.`);
  if (plan.joins.length) throw new Error(`Merge these pages first: ${plan.joins.map(({ page, into }) => `${page} into ${into}`).join(", ")}`);

  // Pages must find their Spots at any moment, so the new keys come before the Spots.
  const mergedAt = new Date();
  await inGroups(plan.mergeWrites, ([key, data]) =>
    db.collection("community_merges").doc(key).set(data.status ? { ...data, merged_at: mergedAt } : data, data.status ? {} : { mergeFields: Object.keys(data) }));
  await inGroups(plan.nameWrites, ([key, data]) => db.collection("place_names").doc(key).set(data));
  if (apply === "keys") return { summary, plan };
  const byId = new Map(docs.map((doc) => [doc.id, doc]));
  await inGroups(plan.spotWrites, async ({ id, address, landing }) => {
    const doc = byId.get(id);
    try {
      // The precondition keeps a Spot that changed during the run. Run the script again for those.
      await doc.ref.update({ address, ...(landing ? { landing } : {}) }, { lastUpdateTime: doc.updateTime });
      summary.written += 1;
    } catch (error) {
      if (error.code === 9 || error.code === 5) summary.changedMeanwhile += 1;
      else summary.failed += 1;
      log(`skip ${id}: ${error.message}`);
    }
  });
  return { summary, plan };
}

function resolveExplicitProjectId() {
  const candidates = [
    process.env.GCLOUD_PROJECT,
    process.env.GOOGLE_CLOUD_PROJECT,
    process.env.FIREBASE_PROJECT,
  ].filter(Boolean);
  const unique = [...new Set(candidates)];
  if (unique.length > 1) {
    throw new Error(`Conflicting project environment variables: ${unique.join(", ")}.`);
  }
  if (!unique.length) {
    throw new Error("Set GCLOUD_PROJECT, GOOGLE_CLOUD_PROJECT, or FIREBASE_PROJECT explicitly.");
  }
  return unique[0];
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply") ? "all" : args.includes("--apply=keys") ? "keys" : undefined;
  if (!apply && args.some((arg) => arg.startsWith("--apply"))) throw new Error("Use --apply=keys or --apply.");
  const report = args.find((arg) => arg.startsWith("--report="))?.slice("--report=".length);
  const serverKey = process.env.GEO_SERVER_KEY;
  if (!serverKey) throw new Error("Set GEO_SERVER_KEY first.");
  const reverseUrl = process.env.GEO_REVERSE_URL;
  if (process.env.FIRESTORE_EMULATOR_HOST && !reverseUrl) {
    throw new Error("Set GEO_REVERSE_URL when running against FIRESTORE_EMULATOR_HOST.");
  }
  const { lookUpTown } = lib("functions/src/townLookup.js");
  const admin = require("firebase-admin");
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    admin.initializeApp({ projectId: process.env.GCLOUD_PROJECT || "demo-pkspot" });
  } else {
    const projectId = resolveExplicitProjectId();
    require(path.resolve(__dirname, "lib/firebase-admin-app.cjs")).initAdminApp(admin, { projectId });
  }
  console.log(`${apply ? `Applying (${apply})` : "Dry run"} on ${admin.app().options.projectId}`);
  const { summary, plan } = await backfill({
    db: admin.firestore(),
    lookUp: (at) => lookUpTown(at, serverKey, reverseUrl),
    apply,
  });
  if (report) {
    const spots = plan.rows.map(({ id, data, address, oldKey, page, key }) => ({ id, before: data.address, after: address, oldKey, page, key }));
    fs.writeFileSync(report, JSON.stringify({ summary, pages: plan.pages, joins: plan.joins, merges: plan.mergeWrites, spots }, null, 1));
  }
  console.log(JSON.stringify(summary, null, 2));
  if (summary.failed > 0) process.exitCode = 1;
  if (!apply) console.log("Dry run only. Re-run with --apply to write.");
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { backfill, planAddresses };
