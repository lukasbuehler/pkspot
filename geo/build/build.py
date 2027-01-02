"""Builds the town file and the country file for the pkspot-geo Worker from public border and place name files.

usage: python -I build.py RAW_DIR WORK_DIR OUT.pmtiles [STEP ...]

The country file is written next to the town file: countries.json for towns.pmtiles.
RAW_DIR holds the files of sources.txt: borders, sea and land of OpenStreetMap, borders of
Ordnance Survey (UK), the US Census Bureau and the Australian Bureau of Statistics,
and the GeoNames places. No PK Spot data is used.
"""

import collections, concurrent.futures, glob, gzip, hashlib, json, math, multiprocessing as mp, os, re, shutil, struct, subprocess, sys, time, unicodedata

import duckdb, numpy as np, pyarrow as pa, pyarrow.parquet as pq, shapely

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rules import AU_STATES, CONTESTED, EXTRA_LAYERS, EXTRA_LEVELS, GEONAMES_SPELLING, LAST_RESORT, LATIN, LOCAL_NAMES, REGION_LEVEL, TOWN_LEVELS, WHOLE_CITIES, clean

RAW, WORK, OUT = sys.argv[1:4] if len(sys.argv) > 3 else ("", "", "")
TOLERANCE_M = 30
NAME_REACH = 0.03  # degrees, about 2 to 3 km
ZOOM = int(os.environ.get("GEO_ZOOM", "10"))
EXTENT = 16384
WORKERS = int(os.environ.get("GEO_WORKERS", "7"))
T0 = time.time()


def log(*a):
    print(f"[{time.time() - T0:5.0f}s]", *a, flush=True)


def db():
    c = duckdb.connect()
    c.execute("INSTALL spatial; LOAD spatial; SET geometry_always_xy = true; SET threads = 9; SET memory_limit = '10GB'")
    c.execute("SET preserve_insertion_order = false")
    return c


def norm(s):
    """Comparison key: no case, accents or punctuation, and "St" equals "Saint"."""
    s = re.sub(r"\bsaint\b", "st", s.lower())
    return "".join(ch for ch in unicodedata.normalize("NFKD", s) if ch.isalnum())


# ---------------------------------------------------------------- 1. borders


def assign(shapes, x, y):
    """Index of the smallest shape that contains each point, or -1."""
    got = np.full(len(x), -1)
    tree = shapely.STRtree(shapely.points(x, y))
    for k in np.argsort(shapely.area(shapes)):
        i = tree.query(shapes[k])
        i = i[got[i] < 0]
        shapely.prepare(shapes[k])
        got[i[shapely.contains_xy(shapes[k], x[i], y[i])]] = k
    return got


def extra_layers():
    """Queries for the official files that fill the gaps of OpenStreetMap."""
    places = " union all ".join(f"select GEOID, NAME, geom from st_read('/vsizip/{f}')" for f in sorted(glob.glob(f"{RAW}/places/*.zip")))
    return {
        "ucl": f"""select 'au' || UCL_CODE21 uid, UCL_NAME21 as name, null::varchar en, geom g from st_read('/vsizip/{RAW}/ucl.zip')
            where geom is not null and not regexp_matches(UCL_NAME21, '^(Remainder|Migratory|No usual|Outside)')""",
        "bua": f"select gsscode uid, concat_ws('/', name1_text, name2_text) as name, null::varchar en, ST_Transform(geometry, 'EPSG:27700', 'OGC:CRS84') g from st_read('{RAW}/bua.gpkg')",
        "usplace": f"select 'us' || GEOID uid, NAME as name, null::varchar en, geom g from ({places})",
    }


def borders():
    """Picks the town borders of every country and writes them per country and layer."""
    c, src = db(), f"'{RAW}/boundaries.parquet'"
    small = "ST_AsWKB(ST_SimplifyPreserveTopology(geometry, 0.0005))::BLOB"
    # India has no country outline in this file, so its states stand in for it.
    rows = c.execute(f"""select coalesce("ISO3166-1:alpha2", "ISO3166-2"[1:2]), {small} from {src}
        where boundary = 'administrative' and geometry is not null and (
          (admin_level in ('2','3','4') and "ISO3166-1:alpha2" is not null) or (admin_level = '4' and "ISO3166-2" like 'IN-%'))""").fetchall()
    iso = np.array([r[0] for r in rows]); shapes = shapely.from_wkb([bytes(r[1]) for r in rows])
    c.execute(f"""create table u as select type[1] || id as uid, admin_level::int al, name[1] as name, names['en'][1] en, wikidata wd, "ISO3166-2" iso2,
        ST_X(p) x, ST_Y(p) y from (select *, ST_PointOnSurface(geometry) p from {src}
        where boundary = 'administrative' and try_cast(admin_level as int) between 4 and 10 and name is not null and geometry is not null)""")
    u = c.execute("select * from u").to_arrow_table().to_pydict()
    x, y = np.array(u["x"], float), np.array(u["y"], float)
    k = assign(shapes, x, y); cc = np.where(k < 0, "", iso[k])
    log("admin units", len(x), "without a country", int((k < 0).sum()))

    picked, found = [], set()
    for i, country in enumerate(cc):
        levels = TOWN_LEVELS.get(country)
        if levels is None:
            continue
        al, name = u["al"][i], u["name"][i]
        rank = levels.index(al) + 1 + (country in EXTRA_LAYERS) if al in levels else EXTRA_LEVELS.get(country, {}).get(al)
        city = next((v for (w_cc, w_al, w), v in WHOLE_CITIES.items() if (w_cc, w_al) == (country, al) and re.fullmatch(w, name)), None)
        if city: rank = 0; found.add(city)
        if rank is not None:
            picked.append((u["uid"][i], country, rank, name, u["en"][i], u["wd"][i], x[i], y[i], city))
    assert found == set(WHOLE_CITIES.values()), f"no border for {set(WHOLE_CITIES.values()) - found}"
    c.register("picked", pa.table(dict(zip(("uid", "cc", "rank", "name", "en", "wd", "x", "y", "city"), map(list, zip(*picked))))))
    shutil.rmtree(f"{WORK}/borders", ignore_errors=True)
    c.execute(f"""copy (select p.*, 'osm' || p.rank as layer, ST_AsWKB(l.geometry)::BLOB g from picked p join {src} l on l.type[1] || l.id = p.uid
        where l.boundary = 'administrative') to '{WORK}/borders' (format parquet, partition_by (cc, layer))""")
    extra = extra_layers()
    for country, layer in EXTRA_LAYERS.items():
        c.execute(f"""copy (select uid, '{country}' cc, 1 as rank, name, en, null::varchar wd, ST_X(ST_PointOnSurface(g)) x, ST_Y(ST_PointOnSurface(g)) y, null::bigint city,
            '{layer}' as layer, ST_AsWKB(g)::BLOB g from ({extra[layer]})) to '{WORK}/borders' (format parquet, partition_by (cc, layer), overwrite_or_ignore)""")

    want = np.array([al == REGION_LEVEL.get(country, 4) and country in TOWN_LEVELS and i2 is not None for al, country, i2 in zip(u["al"], cc, u["iso2"])])
    c.register("reg", pa.table({"uid": [a for a, w in zip(u["uid"], want) if w], "cc": [str(v) for v in cc[want]]}))
    c.execute(f"""copy (select r.cc, l."ISO3166-2" iso2, {small} g from reg r join {src} l on l.type[1] || l.id = r.uid where l.boundary = 'administrative') to '{WORK}/regions.parquet' (format parquet)""")
    log("town borders", len(picked), "regions", int(want.sum()))


def shapefile(archive, member):
    """Bounds and shape of every record. Read by hand, because GDAL sorts the islands of every shape and takes two minutes."""
    raw = subprocess.run(["unzip", "-p", f"{RAW}/{archive}", member], stdout=subprocess.PIPE, check=True).stdout
    at = 100
    while at < len(raw):
        size = 2 * struct.unpack_from(">i", raw, at + 4)[0]; at += 8
        rings, points = struct.unpack_from("<2i", raw, at + 36); starts = np.frombuffer(raw, "<i4", rings, at + 44)
        # Every record is one polygon: the outer ring first, then the islands.
        shape = shapely.from_ragged_array(shapely.GeometryType.POLYGON, np.frombuffer(raw, "<f8", 2 * points, at + 44 + 4 * rings).reshape(-1, 2), (np.r_[starts, points], [0, rings]))
        yield struct.unpack_from("<4d", raw, at + 4), shape[0]
        at += size


def sea():
    """The sea as OpenStreetMap draws it."""
    out = collections.defaultdict(list)
    for box, shape in shapefile("water.zip", "*/water_polygons.shp"):
        for k, v in zip(("x0", "y0", "x1", "y1"), box): out[k].append(v)
        out["g"].append(shapely.to_wkb(shape))
    pq.write_table(pa.table(dict(out)), f"{WORK}/sea.parquet")
    log("sea", len(out["g"]))


# ---------------------------------------------------------------- 2. GeoNames


def geonames():
    """Unpacks the places and municipalities of our countries and the spellings we need."""
    cc = "|".join(sorted(TOWN_LEVELS))
    jobs = [
        f"unzip -p {RAW}/allCountries.zip | LC_ALL=C awk -F'\\t' '($7==\"P\" || $8 ~ /^ADM[1-5]$/) && $9 ~ /^({cc})$/' > {WORK}/places.tsv",
        f"unzip -p {RAW}/alternateNamesV2.zip alternateNamesV2.txt | LC_ALL=C awk -F'\\t' '($3==\"wkdt\" || $3==\"en\") && $8!=\"1\" && $7!=\"1\"' > {WORK}/alt.tsv",
    ]
    for p in [subprocess.Popen(["bash", "-c", j]) for j in jobs]:
        assert p.wait() == 0
    c = db(); csv = "delim='\t', header=false, quote='', escape='', all_varchar=true, null_padding=true"
    c.execute(f"""create table a as select column1::bigint id, column2 lang, column3 v, coalesce(column4, '') = '1' pref from read_csv('{WORK}/alt.tsv', {csv})""")
    shutil.rmtree(f"{WORK}/places", ignore_errors=True)
    c.execute(f"create table p as select * from read_csv('{WORK}/places.tsv', {csv})")
    # Without a preferred English name, the main name wins if it is one of them: "Tiberias", not "Teverya".
    c.execute(f"""copy (select column00::bigint id, column01 as name, column03 alts, column04::double lat, column05::double lng, column07 code, column08 cc, column10 a1, coalesce(try_cast(column14 as bigint), 0) pop, e.v en, w.v wd
        from p
        left join (select a.id, arg_max(v, 2 * pref::int + (v = column01)::int) v from a join p on a.id = column00::bigint where lang = 'en' group by a.id) e on e.id = column00::bigint
        left join (select id, any_value(v) v from a where lang = 'wkdt' group by id) w on w.id = column00::bigint
        where column07 not in ('PPLH', 'PPLQ', 'PPLW', 'PPLCH')) to '{WORK}/places' (format parquet, partition_by (cc))""")
    log("GeoNames places", c.execute(f"select count(*), count(wd), count(en) from '{WORK}/places/*/*.parquet'").fetchone())


# ---------------------------------------------------------------- 3. simplify and link


def ashore(g, simple):
    """Cuts the sea off, so a border follows the coast and does not cross the bay. Towns that lie only on water stay."""
    # Read in pieces: the whole sea takes more than 1 GB, once per worker.
    x0, y0, x1, y1 = shapely.total_bounds(g); near = []
    for part in pq.ParquetFile(f"{WORK}/sea.parquet").iter_batches(batch_size=2000):
        v = {k: part[k].to_numpy() for k in ("x0", "y0", "x1", "y1")}
        near += part.filter(pa.array((v["x0"] < x1) & (v["x1"] > x0) & (v["y0"] < y1) & (v["y1"] > y0)))["g"].to_pylist()
    sea = shapely.from_wkb(near)
    if not len(sea): return g
    town, piece = shapely.STRtree(sea).query(g, predicate="intersects")
    used, piece = np.unique(piece, return_inverse=True); sea = simple(sea[used]); g = g.copy()
    for i, k in zip(*np.unique(town, return_index=True)):
        dry = shapely.difference(g[i], shapely.union_all(sea[piece[k : k + np.searchsorted(town[k:], i, "right")]]))
        if not shapely.is_empty(dry): g[i] = dry
    return g


def english(cc, local, main, en, alts):
    """The English name, or the best one in Latin letters where GeoNames has none."""
    if en: return clean(cc, en)[0]
    if LATIN.search(local): return local
    # Without the accents of the transcription, if people write it like that: "Naxos", not "Náxos".
    main = clean(cc, main)[0]; plain = "".join(ch for ch in unicodedata.normalize("NFKD", main) if not unicodedata.combining(ch))
    return plain if plain in (alts or "").split(",") else main


def spelling(cc, own, spell, name, alts):
    """How we write a town: as on its border if GeoNames knows that spelling, else as GeoNames writes it."""
    # "Halle (Saale)" is called that.
    if "(" in name and name in own: return name
    alts = (alts or "").split(","); short = clean(cc, name); short = short[:-1] or short
    # "Tjörns kommun" is the municipality of Tjörn, but "Stevns Kommune" that of Stevns.
    short.sort(key=lambda v: v not in alts and v not in spell[len(own):])
    if cc in GEONAMES_SPELLING: return short[0]
    known = [*short, *alts]; keys = {norm(v) for v in spell}
    # Borders with names in two languages ("Casteddu/Cagliari"): the one that GeoNames puts first.
    first = sorted((v for v in own if norm(v) == norm(short[0])), key=lambda v: v != short[0])
    return next((v for v in first or spell if v in known), None) or next((v for v in known if norm(v) in keys), short[0])


def country_job(cc):
    """Simplifies the borders of a country and gives each its town at GeoNames."""
    t = time.time(); T = collections.defaultdict(list)
    files = [os.path.join(d, f) for d, _, fs in os.walk(f"{WORK}/borders/cc={cc}") for f in fs]
    by = collections.defaultdict(list)
    for f in files:
        by[os.path.basename(os.path.dirname(f))].append(f)
    for layer, fs in by.items():
        t0 = pa.concat_tables([pq.ParquetFile(f).read() for f in fs]).to_pydict()
        g = shapely.make_valid(shapely.from_wkb([bytes(b) for b in t0.pop("g")]))
        ok = [i for i in range(len(g)) if g[i].geom_type in ("Polygon", "MultiPolygon", "GeometryCollection") and t0["name"][i]]
        # Shared borders are simplified once, so neighbours never overlap.
        k = max(math.cos(math.radians(float(np.median(t0["y"])))), 0.05); s = np.array([k, 1.0])
        simple = lambda v: shapely.transform(shapely.coverage_simplify(shapely.transform(v, lambda a: a * s), TOLERANCE_M / 111320), lambda a: a / s)
        h = simple(g[ok])
        if layer.startswith("layer=osm"): h = ashore(h, simple)
        for j, i in enumerate(ok):
            for key in ("uid", "rank", "name", "en", "wd", "x", "y", "city"):
                T[key].append(t0[key][i])
            T["source"].append(SOURCES.get(layer.removeprefix("layer="), "osm"))
            T["g"].append(h[j])
    g = np.array(T["g"], dtype=object); n = len(g)

    R = pq.read_table(f"{WORK}/regions.parquet", filters=[("cc", "=", cc)]).to_pydict()
    region = [None] * n
    if R["g"]:
        k = assign(shapely.from_wkb([bytes(b) for b in R["g"]]), np.array(T["x"]), np.array(T["y"]))
        region = [R["iso2"][v].split("-", 1)[-1] if v >= 0 else None for v in k]
    # The ABS says itself which state a town is in, so nothing from OpenStreetMap touches its borders.
    if cc == "AU": region = [AU_STATES.get(v[2]) for v in T["uid"]]

    out = link(cc, T, g, region)
    out["g"] = shapely.to_wkb(g).tolist()
    types = {"id": pa.int64(), "rank": pa.int32(), "g": pa.binary()}
    pq.write_table(pa.table({k: pa.array(v, types.get(k, pa.string())) for k, v in out.items()}), f"{WORK}/towns/{cc}.parquet")
    return cc, n, dict(collections.Counter(out["how"])), round(time.time() - t, 1)


def link(cc, T, g, region):
    """The town of every border, and what we write about it."""
    P = {k: [] for k in ("id", "name", "alts", "lat", "lng", "code", "a1", "pop", "en", "wd")}
    if os.path.isdir(f"{WORK}/places/cc={cc}"):
        P = pa.concat_tables([pq.ParquetFile(f"{WORK}/places/cc={cc}/{f}").read() for f in os.listdir(f"{WORK}/places/cc={cc}")]).to_pydict()
    inside, close = collections.defaultdict(list), collections.defaultdict(list)
    if P["id"]:
        points = shapely.points(P["lng"], P["lat"]); tree = shapely.STRtree(g)
        for bag, how in ((inside, {"predicate": "within"}), (close, {"predicate": "dwithin", "distance": NAME_REACH})):
            for p, town in zip(*(v.tolist() for v in tree.query(points, **how))):
                bag[town].append(p)
    wd = {w: i for i, w in enumerate(P["wd"]) if w and P["code"][i].startswith("PPL")}
    by_id = {v: i for i, v in enumerate(P["id"])}
    main = [norm(v or "") for v in P["name"]]
    admin = [v.startswith("ADM") for v in P["code"]]
    # A few cities have a second, empty entry in local script ("姫路" next to Himeji). Never the one we want.
    stray = {p for p, v in enumerate(P["name"]) if not P["pop"][p] and not LATIN.search(v or "")}
    # Districts (PPLX) only win when no real town has the name.
    key = lambda p: (P["code"][p] == "PPLX", -P["pop"][p])

    def named(cand, spell):
        """The first place with one of the spellings."""
        for w in dict.fromkeys(filter(None, map(norm, spell))):
            for p in cand:
                if main[p] == w and p not in stray: return p
            for p in cand:
                if P["alts"][p] and (P["pop"][p] or P["code"][p].startswith("PPLA")) and w in map(norm, P["alts"][p].split(",")): return p

    out = collections.defaultdict(list)
    for i in range(len(g)):
        own = clean(cc, T["name"][i]); spell = own + clean(cc, T["en"][i])
        cand = sorted((p for p in inside.get(i, ()) if not admin[p]), key=key)
        if T["city"][i]:
            hit, how = by_id[T["city"][i]], "whole city"; spell += LOCAL_NAMES.get(T["city"][i], [])
        else:
            hit, how = named(cand, spell), "name"
        if hit is None:
            # The point of a town can sit just outside its border, in a park or on the river.
            hit, how = named(sorted((p for p in close.get(i, ()) if not admin[p]), key=key), spell), "name nearby"
        if hit is None:
            # Municipalities that carry no town's name, such as merged ones.
            towns_of = set(map(norm, spell))
            hit = next((p for p in close.get(i, ()) if admin[p] and any(norm(v) in towns_of for v in clean(cc, P["name"][p]))), None); how = "municipality"
        if hit is None and T["wd"][i] in wd: hit, how = wd[T["wd"][i]], "wikidata"
        if hit is None and cand and P["pop"][cand[0]] > 0: hit, how = cand[0], "largest"
        if hit is None and cand: hit, how = min(cand, key=lambda p: (P["lat"][p] - T["y"][i]) ** 2 + (P["lng"][p] - T["x"][i]) ** 2), "central"
        if hit is None: how = "none"
        local = spelling(cc, own, spell, P["name"][hit], P["alts"][hit]) if hit is not None else None
        # The built-up areas of the Ordnance Survey leave out Northern Ireland. There a district with the name of a
        # town is that town ("Belfast City District"); the others hold several ("Derry and Strabane District").
        rank = LAST_RESORT - 1 if region[i] == "NIR" and how == "name" else T["rank"][i]
        # Ireland has borders for "County Galway" on the level of its cities.
        if cc == "IE" and (local or "").startswith("County "): rank = LAST_RESORT
        out["uid"].append(T["uid"][i]); out["cc"].append(cc); out["rank"].append(rank); out["border"].append(T["name"][i]); out["how"].append(how); out["source"].append(T["source"][i])
        out["id"].append(P["id"][hit] if hit is not None else None)
        out["name"].append(local)
        out["en"].append(english(cc, local, P["name"][hit], P["en"][hit], P["alts"][hit]) if hit is not None else None)
        out["a1"].append(f"{cc}.{P['a1'][hit]}" if hit is not None else None); out["region"].append(region[i])
    return out


def towns():
    shutil.rmtree(f"{WORK}/towns", ignore_errors=True); os.makedirs(f"{WORK}/towns")
    size = lambda cc: sum(os.path.getsize(os.path.join(d, f)) for d, _, fs in os.walk(f"{WORK}/borders/cc={cc}") for f in fs)
    todo = sorted((d[3:] for d in os.listdir(f"{WORK}/borders")), key=size, reverse=True); total = collections.Counter()
    with mp.get_context("spawn").Pool(WORKERS, initializer=_init, initargs=(RAW, WORK, OUT), maxtasksperchild=4) as pool:
        for cc, n, how, s in pool.imap_unordered(country_job, todo, chunksize=1):
            total.update(how)
            if n > 5000: log(cc, n, how, f"{s}s")
    log("towns linked to GeoNames by", dict(total))


def _init(*paths):
    global RAW, WORK, OUT
    RAW, WORK, OUT = paths


# ---------------------------------------------------------------- 4. tiles

# GeoNames: number, name, English name, region name. Then region code, country, rank and source of the border.
FIELDS = ("id", "n", "e", "r", "rc", "c", "k", "s")
SOURCES = {"ucl": "abs", "bua": "os", "usplace": "census"}


def varints(v):
    """Protobuf varints of an array of non-negative integers."""
    v = np.asarray(v, np.uint64); size = 1 + sum((v >= 1 << s).astype(int) for s in (7, 14, 21, 28))
    off = np.r_[0, np.cumsum(size)]; buf = np.zeros(off[-1], np.uint8)
    for k in range(5):
        m = size > k
        buf[off[:-1][m] + k] = ((v[m] >> np.uint64(7 * k)) & np.uint64(127)).astype(np.uint8) | ((size[m] > k + 1).astype(np.uint8) << 7)
    return buf.tobytes()


def one(v):
    out = bytearray()
    while v > 127:
        out.append(v & 127 | 128); v >>= 7
    return bytes(out + bytes([v]))


def block(field, b):
    return one(field << 3 | 2) + one(len(b)) + b


def draw(g, x, y):
    """Vector tile commands for a polygon that is already cut to the tile x, y."""
    parts = shapely.get_parts(g); parts = parts[shapely.get_type_id(parts) == 3]; out = []; last = np.zeros(2, np.int64)
    for ring in shapely.get_rings(shapely.orient_polygons(parts, exterior_cw=False)):
        q = np.clip(np.round((shapely.get_coordinates(ring)[:-1] - (x, y)) * EXTENT), 0, EXTENT).astype(np.int64)
        q = q[np.r_[True, (np.diff(q, axis=0) != 0).any(1)]]
        if len(q) < 3: continue
        d = np.diff(q, axis=0, prepend=last[None]); z = ((d << 1) ^ (d >> 63)).reshape(-1); last = q[-1]
        out += [[9], z[:2], [(len(q) - 1) << 3 | 2], z[2:], [15]]
    return varints(np.concatenate(out)) if out else b""


def cut(g, x, y, size, emit):
    """Halves the square until one tile is left, so a large border is never clipped as a whole for each tile."""
    if shapely.is_empty(g): return
    if size == 1:
        b = draw(g, x, y)
        if b: emit(x, y, b)
        return
    h = size // 2; x0, y0, x1, y1 = shapely.bounds(g)
    for qx in (x, x + h):
        for qy in (y, y + h):
            if x1 > qx and x0 < qx + h and y1 > qy and y0 < qy + h:
                cut(shapely.clip_by_rect(g, qx, qy, qx + h, qy + h), qx, qy, h, emit)


def tile_job(a):
    """Cuts every n-th town of a country."""
    cc, part, parts = a; t = pq.read_table(f"{WORK}/towns/{cc}.parquet").to_pydict(); n = 2**ZOOM; out = collections.defaultdict(list)
    def mercator(c):
        s = np.sin(np.radians(np.clip(c[:, 1], -85.05, 85.05)))
        return np.c_[(c[:, 0] + 180) / 360 * n, (0.5 - np.log((1 + s) / (1 - s)) / (4 * np.pi)) * n]
    for i in range(part, len(t["g"]), parts):
        g = shapely.transform(shapely.from_wkb(t["g"][i]), mercator); x0, y0, x1, y1 = shapely.bounds(g)
        if not x1 >= x0: continue
        size = 1
        while x0 // size != x1 // size or y0 // size != y1 // size: size *= 2
        cut(g, int(x0 // size) * size, int(y0 // size) * size, size, lambda x, y, b: out[x, y].append((cc, i, b)))
    return dict(out)


def encode_job(a):
    """One gzipped vector tile per entry."""
    done = []
    for tid, towns in a:
        values, layer = {}, block(1, b"towns")
        for props, geom in towns:
            tags = b"".join(one(k) + one(values.setdefault(v, len(values))) for k, v in enumerate(props) if v is not None)
            layer += block(2, block(2, tags) + one(3 << 3) + one(3) + block(4, geom))
        layer += b"".join(block(3, k.encode()) for k in FIELDS)
        layer += b"".join(block(4, block(1, v.encode()) if isinstance(v, str) else one(4 << 3) + one(v)) for v in values)
        done.append((tid, gzip.compress(block(3, one(15 << 3) + one(2) + layer + one(5 << 3) + one(EXTENT)), 9, mtime=0)))
    return done


def notice(only=None):
    """Licence, credits and the exact input files. Travels inside the files we publish."""
    files = [l.split() for l in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "sources.txt")) if l.strip() and l[0] != "#"]
    files = [f for f in files if only is None or f[0] in only]
    def entry(a):
        with open(f"{RAW}/{a[0]}", "rb") as f:
            return {"file": a[0], "url": a[1], "modified": time.strftime("%Y-%m-%d", time.gmtime(os.path.getmtime(f.name))), "sha256": hashlib.file_digest(f, "sha256").hexdigest()}
    with concurrent.futures.ThreadPoolExecutor(6) as pool: sources = list(pool.map(entry, files))
    also = "As part of this file these borders are also offered under the Open Database License 1.0."
    year = next((f["modified"][:4] for f in sources if f["file"] == "bua.zip"), None)
    return {
        "attribution": "© OpenStreetMap contributors",
        "description": "PK Spot town borders. This file is a collection of data from several sources. Each part keeps its own licence.",
        "built": time.strftime("%Y-%m-%d", time.gmtime()),
        "licenses": [
            "Borders with s = osm: derived from OpenStreetMap. © OpenStreetMap contributors. Available under the Open Database License 1.0, "
            f"https://opendatacommons.org/licenses/odbl/1-0/. Changed by PK Spot: selected by administrative level, simplified to {TOLERANCE_M} m, cut at the coastline, cut into tiles.",
            "Fields id, n, e and r: GeoNames, https://www.geonames.org/, licensed under CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Selected and matched "
            'to the borders by PK Spot. Provided "as is" without warranty or any representation of accuracy, timeliness or completeness.',
            f"Borders with s = os: Contains Ordnance Survey data © Crown copyright and database right {year}. Open Government Licence v3.0, "
            f"https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/. Simplified by PK Spot. {also}",
            f"Borders with s = census: U.S. Census Bureau, TIGER/Line Shapefiles 2025. Simplified by PK Spot. {also}",
            "Borders with s = abs: Australian Bureau of Statistics, Urban Centres and Localities 2021, licensed under CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Simplified by PK Spot.",
        ],
        "build_script": "https://github.com/lukasbuehler/pkspot, folder geo/build",
        "sources": sources,
    }


# ---------------------------------------------------------------- 5. countries

# Points per country: as many as a map that shows the whole country can use.
POINTS = 5000
# The app draws the coarse border up to this length (EXACT_BORDER_MIN_PX), and up to twice of it on the overview. Its
# lines are as exact as the pixels, whether the country is large or has many fjords.
COARSE_PX = 1000
# The view of a country holds its main part, what lies this close from island to island, and parts of at least half its
# size. So France is not shown with Réunion, but Malaysia has both halves.
CLOSE_M = 350_000
EARTH_M = 6378137


def drawn(shape, tolerance=60):
    """The answer of the Worker for one country, from a shape in Web Mercator metres."""
    shape = shapely.get_parts(shape)
    rings, of = shapely.get_rings(shape[shapely.get_type_id(shape) == 3], return_index=True); hole = np.r_[False, of[1:] == of[:-1]]
    # Holes run the other way round.
    rings = np.where(hole, shapely.orient_polygons(shapely.polygons(rings)), shapely.orient_polygons(shapely.polygons(rings), exterior_cw=True))
    while True:
        # Islands and enclaves that would only be a speck at this size go first.
        size = shapely.area(rings); keep = (size >= (5 * tolerance) ** 2) | (size == size.max()); rings, hole = rings[keep], hole[keep]
        rings = shapely.simplify(rings, tolerance)
        if shapely.get_num_coordinates(rings).sum() <= POINTS: break
        tolerance *= 1.4
    degrees = lambda c: np.c_[np.degrees(np.arctan(np.sinh(c[:, 1] / EARTH_M))), np.degrees(c[:, 0] / EARTH_M)]

    parts = rings[~hole]
    # Fiji and the Aleutian Islands lie on both sides of the date line. Their parts go next to the largest one.
    x = shapely.get_x(shapely.centroid(parts)); home = x[shapely.area(parts).argmax()]; world = 2 * np.pi * EARTH_M
    parts = np.array([shapely.affinity.translate(p, xoff=world * np.round((home - v) / world)) for p, v in zip(parts, x)])
    size = shapely.area(parts); scale = np.cos(np.radians(degrees(shapely.get_coordinates(shapely.centroid(parts)))[:, 0]))
    view = size * scale**2 >= (size * scale**2).max() / 2
    while True:
        near = view | (shapely.distance(parts, shapely.union_all(parts[view])) * scale <= CLOSE_M)
        if (near == view).all(): break
        view = near
    south, west, north, east = (round(float(v), 4) for v in degrees(shapely.total_bounds(parts[view]).reshape(2, 2)).reshape(-1))
    west, east = ((round((v + 180) % 360 - 180, 4) if abs(v) > 180 else v) for v in (west, east))
    paths = [np.round(degrees(shapely.get_coordinates(r)), 4).reshape(-1).tolist() for r in rings]
    return {"outline": {"box": {"north": north, "south": south, "east": east, "west": west}, "paths": paths, "sources": ["osm"]}}


def drawn_small(shape, within, box):
    """The same for an overview, where the box is COARSE_PX long at most. "within" is the country with its waters."""
    y = lambda lat: np.arctanh(np.sin(np.radians(lat))) * EARTH_M
    pixel = max((box["east"] - box["west"]) % 360 / 360 * 2 * np.pi * EARTH_M, y(box["north"]) - y(box["south"])) / COARSE_PX
    # Inlets and straits too narrow for this size close first. Simplified as they are, fjords turn into splinters.
    shape = shapely.make_valid(shapely.simplify(shape, pixel / 4))
    closed = shapely.buffer(shapely.buffer(shape, 2 * pixel, quad_segs=2), -2 * pixel, quad_segs=2)
    return drawn(shapely.union(shape, shapely.intersection(closed, within)), pixel)


def countries():
    """One line of JSON per country and size, so that the Worker can send a part of the file as it is."""
    def mercator(c):
        s = np.sin(np.radians(np.clip(c[:, 1], -85, 85)))
        return np.c_[np.radians(c[:, 0]), 0.5 * np.log((1 + s) / (1 - s))] * EARTH_M
    others = [uid for cut in CONTESTED.values() for uid in cut]
    rows = db().execute(f"""select "ISO3166-1:alpha2", type[1] || id, admin_level, ST_AsWKB(geometry)::BLOB from '{RAW}/boundaries.parquet' where geometry is not null
        and ((boundary = 'administrative' and admin_level = '2' and "ISO3166-1:alpha2" is not null) or type[1] || id in ({", ".join(f"'{v}'" for v in others)}))""").fetchall()
    shapes = shapely.transform(shapely.from_wkb([bytes(r[3]) for r in rows]), mercator)
    by_uid = {r[1]: k for k, r in enumerate(rows)}
    assert set(others) <= set(by_uid), f"no border for {set(others) - set(by_uid)}"
    codes = {r[0]: k for k, r in enumerate(rows) if r[2] == "2"}
    # Neighbours share their lines, so they are simplified together.
    shapes = shapely.make_valid(shapely.coverage_simplify(shapes, TOLERANCE_M))
    for cc, cut in CONTESTED.items():
        shapes[codes[cc]] = shapely.difference(shapes[codes[cc]], shapely.union_all(shapes[[by_uid[uid] for uid in cut]]))
    log("countries", len(codes))

    # Country borders reach far into the sea. This file is made for small scales and already in Web Mercator.
    land = shapely.make_valid(np.array([shape for _, shape in shapefile("land.zip", "*/simplified_land_polygons.shp")]))
    of, piece = shapely.STRtree(land).query(shapes, predicate="intersects")
    whole = shapely.covers(shapes[of], land[piece])

    def job(cc):
        mine = of == codes[cc]
        cut = shapely.intersection(shapes[codes[cc]], land[piece[mine & ~whole]])
        dry = shapely.union_all(np.r_[land[piece[mine & whole]], cut]) if mine.any() else shapes[codes[cc]]
        fine = drawn(dry); coarse = drawn_small(dry, shapes[codes[cc]], fine["outline"]["box"])
        # Small islands are missing in the coarse one, but the view stays the same.
        coarse["outline"]["box"] = fine["outline"]["box"]
        return [json.dumps(v, separators=(",", ":")).encode() + b"\n" for v in (fine, coarse)]

    index, body = {}, b""
    with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
        for cc, lines in zip(codes, pool.map(job, codes)):
            for name, line in zip((cc, f"{cc}.low"), lines):
                index[name] = [len(body), len(line)]; body += line
    about = notice(["boundaries.parquet", "land.zip"])
    about |= {
        "description": "PK Spot country borders. One line per country and size, as the Worker sends it.",
        "licenses": ["Derived from OpenStreetMap. © OpenStreetMap contributors. Available under the Open Database License 1.0, "
                     "https://opendatacommons.org/licenses/odbl/1-0/. Changed by PK Spot: disputed areas cut off, cut at the coastline, simplified."],
    }
    # Positions count from the end of this first line.
    with open(OUT, "wb") as f: f.write(json.dumps({**about, "index": index}, ensure_ascii=False, separators=(",", ":")).encode() + b"\n" + body)
    log(f"{OUT}: {len(codes)} countries, {os.path.getsize(OUT) / 1e6:.1f} MB")


def tiles():
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    # "State of Berlin" is Berlin.
    regions = {l.split("\t")[0]: re.sub("^(State|Region|Republic|County|City) of ", "", l.split("\t")[1]) for l in open(f"{RAW}/admin1CodesASCII.txt", encoding="utf-8")}
    props, jobs, merged = {}, [], collections.defaultdict(list)
    for f in sorted(os.listdir(f"{WORK}/towns")):
        cc = f[:-8]; t = pq.read_table(f"{WORK}/towns/{f}", columns=["id", "name", "en", "a1", "region", "rank", "source"]).to_pydict()
        for i in range(len(t["id"])):
            name, en = t["name"][i], t["en"][i]
            props[cc, i] = (t["id"][i], name, en if en != name else None, regions.get(t["a1"][i]), t["region"][i], cc, t["rank"][i], t["source"][i])
        parts = 1 + os.path.getsize(f"{WORK}/towns/{f}") // 12_000_000
        jobs += [(parts, (cc, k, parts)) for k in range(parts)]
    with mp.get_context("spawn").Pool(WORKERS, initializer=_init, initargs=(RAW, WORK, OUT)) as pool:
        for part in pool.imap_unordered(tile_job, [j for _, j in sorted(jobs, reverse=True)], chunksize=1):
            for (x, y), towns in part.items(): merged[zxy_to_tileid(ZOOM, x, y)] += towns
        log(f"{len(merged)} tiles cut")
        todo = [(tid, [(props[cc, i], b) for cc, i, b in sorted(merged[tid])]) for tid in sorted(merged)]
        rows = [r for chunk in pool.imap(encode_job, [todo[i : i + 500] for i in range(0, len(todo), 500)]) for r in chunk]
    with open(OUT, "wb") as f:
        wr = Writer(f)
        for tid, z in rows: wr.write_tile(tid, z)
        e7 = lambda v: int(v * 1e7)
        wr.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_zoom": ZOOM, "max_zoom": ZOOM, "min_lon_e7": e7(-180), "min_lat_e7": e7(-85), "max_lon_e7": e7(180),
                     "max_lat_e7": e7(85), "center_zoom": ZOOM, "center_lon_e7": 0, "center_lat_e7": 0},
                    {"name": "pkspot-geo towns", "vector_layers": [{"id": "towns", "fields": {k: "Number" if k in ("id", "k") else "String" for k in FIELDS}}],
                     **notice()})
    sizes = sorted(len(z) for _, z in rows)
    log(f"zoom {ZOOM}: {len(sizes)} tiles, median {sizes[len(sizes) // 2] / 1e3:.1f} kB, p99 {sizes[int(len(sizes) * .99)] / 1e3:.0f} kB, max {sizes[-1] / 1e3:.0f} kB, file {os.path.getsize(OUT) / 1e6:.1f} MB")


if __name__ == "__main__":
    os.makedirs(WORK, exist_ok=True)
    steps = {"borders": borders, "sea": sea, "geonames": geonames, "towns": towns, "tiles": tiles, "countries": countries}
    for name in sys.argv[4:]:
        steps[name]()
