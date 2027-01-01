"""Measures which border level describes "the town" best, from GeoNames and the border files alone.

usage: python -I levels.py RAW_DIR WORK_DIR      (after the "geonames" step of build.py)

Every GeoNames town with at least 1,000 people asks: does the border around me
carry my name? Towns count by population, because the larger towns matter most.
A list such as [8, 6] means: take the level 8 border, or level 6 where there is
none. Per country this prints
- the shortest list within half a point of the best one,
- the list in rules.py, and how many people get their town once a border without
  the name of any town inside is given to the largest one, as the build does,
- each level alone,
- large cities that the list splits into districts although a higher level holds
  the whole city.
rules.py says how the lists follow from this and from the OpenStreetMap wiki.
"""

import collections, functools, itertools, math, multiprocessing as mp, os, pickle, sys

import numpy as np, pyarrow.parquet as pq, shapely

RAW, WORK = sys.argv[1:3] if len(sys.argv) > 2 else ("", "")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.argv = [sys.argv[0], RAW, WORK, ""]
from build import db, extra_layers, norm
from rules import EXTRA_LAYERS, TOWN_LEVELS, clean

MIN_POPULATION = 1000
TOLERANCE = 0.005
# Eurostat calls an area an urban centre from 1,500 people per square kilometre on.
BIG_CITY, CITY_DENSITY = 500_000, 1500


def load_towns():
    """GeoNames towns, without districts of towns (PPLX)."""
    t = pq.read_table(f"{WORK}/places", columns=["id", "name", "alts", "en", "lat", "lng", "code", "pop", "cc"], filters=[("pop", ">=", MIN_POPULATION)]).to_pydict()
    keep = [i for i in range(len(t["id"])) if t["code"][i].startswith("PPL") and t["code"][i] != "PPLX"]
    return {k: [v[i] for i in keep] for k, v in t.items()}


def start(towns):
    global TOWNS, TREE
    TOWNS = towns; TREE = shapely.STRtree(shapely.points(towns["lng"], towns["lat"]))


@functools.lru_cache(None)
def spellings(t):
    return {norm(v) for v in (TOWNS["name"][t], TOWNS["en"][t] or "", *(TOWNS["alts"][t] or "").split(",")) if v}


def pairs(g, name, en, level):
    """(town, level, border has its name, border becomes this town, border, size) for every town inside one of the shapes."""
    out, inside = [], collections.defaultdict(list)
    for s, t in zip(*(v.tolist() for v in TREE.query(g, predicate="contains"))):
        inside[s, TOWNS["cc"][t]].append(t)
    for (s, cc), found in inside.items():
        border = {norm(v) for v in clean(cc, name[s]) + clean(cc, en[s])}
        same = [t for t in found if spellings(t) & border]
        become = same or [max(found, key=lambda t: TOWNS["pop"][t])]
        x0, y0, x1, y1 = shapely.bounds(g[s]); km2 = shapely.area(g[s]) * 111.32**2 * math.cos(math.radians((y0 + y1) / 2))
        out += [(t, level[s], t in same, t in become, name[s], km2) for t in found]
    return out


def group_job(k):
    """One row group of the OpenStreetMap file."""
    text = lambda v: v[0] if isinstance(v, list) else v; out = []
    for batch in pq.ParquetFile(f"{RAW}/boundaries.parquet").iter_batches(batch_size=4000, row_groups=[k], columns=["boundary", "admin_level", "name", "names", "geometry"]):
        t = batch.to_pydict()
        ok = [i for i in range(len(t["name"])) if t["boundary"][i] == "administrative" and t["admin_level"][i] in ("4", "5", "6", "7", "8", "9", "10") and t["name"][i] and t["geometry"][i]]
        out += pairs(shapely.from_wkb([t["geometry"][i] for i in ok]), [text(t["name"][i]) for i in ok], [text(dict(t["names"][i] or ()).get("en")) for i in ok], [int(t["admin_level"][i]) for i in ok])
    return out


def extra_job(a):
    country, sql, layer = a
    rows = db().execute(f"select name, en, ST_AsWKB(g)::BLOB from ({sql}) where name is not null").fetchall()
    return [p for p in pairs(shapely.make_valid(shapely.from_wkb([bytes(r[2]) for r in rows])), [r[0] for r in rows], [r[1] for r in rows], [layer] * len(rows)) if TOWNS["cc"][p[0]] == country]


def rate(order, has, good, weight):
    free, right = np.ones(len(weight), bool), np.zeros(len(weight), bool)
    for level in order:
        right |= free & good[level]; free &= ~has[level]
    return weight[right].sum() / weight.sum(), right


def measure(towns):
    """All answers of all towns. Kept in WORK_DIR, because only the lists in rules.py change between runs."""
    file = f"{WORK}/levels.pickle"
    if not os.path.exists(file):
        jobs = range(pq.ParquetFile(f"{RAW}/boundaries.parquet").num_row_groups)
        with mp.get_context("spawn").Pool(4, initializer=start, initargs=(towns,)) as pool:
            extra = [pool.apply_async(extra_job, ((cc, extra_layers()[layer], layer),)) for cc, layer in EXTRA_LAYERS.items()]
            found = [p for part in pool.imap_unordered(group_job, jobs) for p in part] + [p for e in extra for p in e.get()]
        with open(file, "wb") as f: pickle.dump(found, f)
    with open(file, "rb") as f: return pickle.load(f)


if __name__ == "__main__":
    towns = load_towns(); by = collections.defaultdict(lambda: collections.defaultdict(dict)); whole = collections.defaultdict(list)
    for t, level, same, become, name, km2 in measure(towns):
        seen = by[towns["cc"][t]][level]; old = seen.get(t, (False, False)); seen[t] = (old[0] or same, old[1] or become)
        if same and towns["pop"][t] >= BIG_CITY: whole[t].append((level, name, round(towns["pop"][t] / km2)))
    for cc in sorted(TOWN_LEVELS):
        idx = [i for i, c in enumerate(towns["cc"]) if c == cc]; at = {t: k for k, t in enumerate(idx)}
        weight = np.array([towns["pop"][i] for i in idx], float); has, named, linked = {}, {}, {}
        for level, hits in by[cc].items():
            has[level], named[level], linked[level] = np.zeros((3, len(idx)), bool)
            for t, (same, become) in hits.items(): has[level][at[t]] = True; named[level][at[t]] = same; linked[level][at[t]] = become
        lists = [(rate(o, has, named, weight)[0], o) for n in range(1, 4) for o in itertools.permutations(has, n)]
        top = max(l[0] for l in lists); share, order = max((l for l in lists if l[0] >= top - TOLERANCE), key=lambda l: (-len(l[1]), l[0]))
        used = tuple(l for l in ([EXTRA_LAYERS[cc]] if cc in EXTRA_LAYERS else []) + TOWN_LEVELS[cc] if l in has)
        (ours, right), ends = rate(used, has, named, weight), rate(used, has, linked, weight)[0]
        alone = " ".join(f"{l}:{100 * rate((l,), has, named, weight)[0]:.0f}" for l in sorted(has, key=str))
        print(f"{cc}  best {str(list(order)):<20} {100 * share:5.1f} %   rules.py {str(list(used)):<18} {100 * ours:5.1f} %, {100 * ends:5.1f} % linked   alone {alone}")
        for k in np.flatnonzero((weight >= BIG_CITY) & ~right):
            higher = [w for w in whole[idx[k]] if isinstance(w[0], int) and w[0] < max(TOWN_LEVELS[cc], default=99)]
            if higher: print(f"      split city: {towns['name'][idx[k]]} (GeoNames {towns['id'][idx[k]]}, {weight[k] / 1e6:.1f} M), whole at (level, border, people per km2) {higher}")
