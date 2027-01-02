"""Which border counts as "the town" in each country. The only hand-kept data of the build.

Where the levels come from:
1. The level that the OpenStreetMap wiki calls municipality, city or town
   (https://wiki.openstreetmap.org/wiki/Tag:boundary=administrative).
2. Further levels where that one leaves towns without a border, and another
   level where the borders of the first do not carry the names of the towns.
   levels.py measures both with GeoNames. Its result is in the comments: the
   share of people in towns whose border has the name of their town.
3. Never parts of a town, even if GeoNames knows them: a city is one town.
Run levels.py after a change here.
"""

import re

# Ranks: the lowest rank that contains a point wins. From LAST_RESORT on, a
# border is only used when no better town lies within a short distance.
LAST_RESORT = 10

# OpenStreetMap admin_level per country, first choice first.
TOWN_LEVELS = {
    # The wiki's municipality level, alone or with levels that fill its gaps.
    "AR": [8, 7, 5],  # 97 %, village, city or town, then municipio, then partido
    "AT": [8, 6, 4],  # 91 %, municipality, then cities that are a district (6) or a state (Vienna)
    "BE": [8],        # 67 %, municipality. Level 9 has 98 %, but holds parts of towns (deelgemeenten)
    "BR": [8],        # 97 %, municipality
    "CA": [8, 6],     # 82 %, lower-tier, then single-tier municipality
    "CH": [8],        # 92 %, municipality
    "CL": [8],        # 99 %, comuna
    "CO": [6],        # 77 %, municipality
    "CZ": [8, 4],     # 86 %, municipality, then Prague, which is a region
    "DE": [8, 6, 4],  # 95 %, municipality, then cities that are a district (6) or a state (Berlin)
    "DK": [7],        # 65 %, municipality
    "DZ": [8],        # 81 %, commune
    "ES": [8],        # 95 %, municipality
    "FI": [8],        # 84 %, municipality
    "FR": [8],        # 89 %, commune
    "GR": [7],        # 64 %, municipality
    "IL": [8],        # 92 %, city or local council
    "IN": [8, 5],     # 47 %, municipal corporation, then district
    "IS": [6],        # 82 %, municipality
    "IT": [8],        # 89 %, comune
    "JP": [7],        # 86 %, city, town or village
    "LI": [8],        # 90 %, municipality
    "LU": [8],        # 71 %, commune
    "LV": [7, 5],     # 95 %, town, then municipality
    "NO": [7],        # 80 %, municipality
    "PL": [8, 7],     # 89 %, city, town or village, then municipality
    "PT": [7],        # 48 %, municipality
    "RE": [8],        # 95 %, commune
    "SE": [7],        # 79 %, municipality
    "SK": [8, 5],     # 93 %, municipality, then Bratislava and Košice
    # The wiki has a level for settlements, and it fits clearly better than the municipality.
    "HR": [8],        # 99 %, settlement. Municipality (7): 50 %
    "MX": [8, 6],     # 74 %, city or town, then municipality. Municipality alone: 68 %
    "NL": [10],       # 96 %, settlement. Municipality (8): 67 %
    "RS": [7, 9],     # 80 %, city, then settlement. City alone: 64 %
    "UA": [9, 8, 7],  # settlement, then local council, then community
    # The wiki names no municipality, or another level fits clearly better.
    "AE": [6, 4],     # 79 %, city, then emirate. Emirate alone: 71 %
    "BN": [7, 8],     # municipality of the capital, then village
    "IE": [7],        # 41 %, city or county with a city. Most towns have no border, see EXTRA_LEVELS
    "IQ": [5, 6],     # Baghdad, then district
    "KR": [6],        # city or county. The metropolitan cities are in WHOLE_CITIES
    "MY": [7, 6, 4],  # 35 %, subdistrict, then district, then Kuala Lumpur
    "PE": [6],        # 73 %, province. District (8): 51 %, it cuts Lima into 43 parts
    "RU": [8, 6],     # urban or rural municipality, then urban okrug or district
    "TH": [7, 6],     # city municipality, then district
    "TR": [4],        # 60 %, province, named after its city. District (6): 45 %, it cuts the cities apart
    "TW": [8, 4],     # 88 %, city or township of a county, then municipality
    "VN": [4],        # 42 %, city or province. Commune and ward (6): under 1 %
    # Municipal borders do not describe towns here, see EXTRA_LAYERS.
    "AU": [],         # only the urban centres of the ABS, 92 %. Never add a border from OpenStreetMap here (licence)
    "GB": [],         # districts (8) have 20 %, parishes (10) 23 %
    "US": [8],        # 72 %, municipality. The Census places have 89 %
    # No Spots there yet. Levels as levels.py measures them, or as the wiki names the municipality.
    # Left out: countries where no level carries the names of towns. A Spot there gets its country only.
    "AD": [7],        # 65 %
    "AL": [8, 7],     # 95 %
    "AS": [8],        # 65 %
    "BA": [9, 6],     # 84 %
    "BG": [8, 5],     # 99 %
    "BJ": [6],        # 84 %
    "BY": [8, 6, 4],  # 95 %
    "BZ": [8, 9, 7],  # 73 %
    "CK": [8],        # 100 %
    "CN": [5, 4],     # 75 %
    "CR": [6],        # 100 %
    "CU": [8, 4],     # 87 %
    "CY": [8, 6],     # 89 %
    "DO": [6],        # 96 %
    "EC": [6],        # 97 %
    "EE": [7],        # 100 %
    "FK": [10],       # 100 %
    "FO": [9],        # 83 %
    "GE": [8, 6, 4],  # 88 %
    "GF": [8],        # 98 %
    "GG": [8],        # 66 %
    "GP": [8],        # 100 %
    "GT": [6],        # 97 %
    "GY": [6],        # 92 %
    "HK": [4],        # one town, see WHOLE_CITIES
    "HN": [7, 6],     # 89 %
    "HU": [8],        # 100 %
    "ID": [5],        # 67 %
    "IM": [8],        # 100 %
    "IR": [8, 7],     # 76 %
    "JE": [8],        # 100 %
    "LT": [8],        # 99 %
    "MA": [8],        # 70 %
    "MC": [8],        # 100 %
    "MD": [9, 8],     # 94 %
    "ME": [8, 6],     # 87 %
    "MK": [8],        # 90 %
    "MO": [6],        # one town, see WHOLE_CITIES
    "MP": [8, 6],     # 95 %
    "MQ": [8],        # 100 %
    "MT": [8],        # 87 %
    "MV": [8, 4],     # 63 %
    "MW": [5, 4],     # 88 %
    "NC": [8],        # 89 %
    "NI": [6],        # 98 %
    "NP": [7],        # 88 %
    "NZ": [6],        # 97 %
    "PH": [6],        # 66 %
    "PM": [8],        # 84 %
    "PR": [6],        # 83 %
    "PY": [8, 4],     # 84 %
    "RO": [8, 4],     # 89 %
    "RW": [8, 4],     # 66 %
    "SG": [5],        # one town, see WHOLE_CITIES
    "SI": [10, 8],    # 87 %
    "SM": [8],        # 100 %
    "SV": [6],        # 96 %
    "TG": [8, 6],     # 72 %
    "TM": [8, 6, 5],  # 61 %
    "TV": [8],        # 100 %
    "UY": [8],        # 97 %
    "XK": [9, 6],     # 95 %
    "ZA": [6],        # 79 %, municipality, often named after a person
    "ZW": [8, 6],     # 79 %
}

# Official files that come before the levels above: country -> layer. They only draw towns, so the
# open country between them goes to a town close by, or to the last resort levels.
EXTRA_LAYERS = {"AU": "ucl", "GB": "bua", "US": "usplace"}

# Further OpenStreetMap levels with a fixed rank: country -> {level: rank}.
EXTRA_LEVELS = {
    "GB": {8: LAST_RESORT, 6: LAST_RESORT + 1, 7: LAST_RESORT + 2},
    "IE": {6: LAST_RESORT},
    "US": {6: LAST_RESORT},
}

# Cities whose districts would otherwise count as towns: (country, level, border name) -> GeoNames id.
# Either the wiki calls that border a city, or levels.py finds more than 1,500 people per km2 in it.
WHOLE_CITIES = {
    ("BR", 4, "Distrito Federal"): 3469058,  # Brasília
    ("CA", 6, "Edmonton"): 5946768,
    ("CA", 6, "Toronto"): 6167865,
    ("DZ", 4, ".*الجزائر.*"): 2507480,  # Algiers
    ("GB", 5, "Greater London"): 2643743,
    ("HK", 4, ".*"): 1819729,
    ("ID", 4, "Daerah Khusus Ibukota Jakarta"): 1642911,
    ("IN", 6, "Guwahati"): 1271476,
    ("IN", 6, "Kanpur"): 1267995,
    ("IN", 6, "Tiruchirappalli"): 1254388,
    ("IN", 7, "Bengaluru"): 1277333,
    ("JP", 7, ".*区"): 1850147,  # the special wards of Tokyo
    ("KR", 4, "대구광역시"): 1835329,  # Daegu
    ("KR", 4, "대전광역시"): 1835235,  # Daejeon
    ("KR", 4, "부산광역시"): 1838524,  # Busan
    ("KR", 4, "서울특별시"): 1835848,  # Seoul
    ("KR", 4, "울산광역시"): 1833747,  # Ulsan
    ("KR", 4, "인천광역시"): 1843564,  # Incheon
    ("MO", 6, ".*"): 1821274,  # Macao
    ("MX", 4, "Ciudad de México"): 3530597,
    ("RU", 4, "Москва"): 524901,
    ("RU", 4, "Санкт-Петербург"): 498817,
    ("SG", 5, ".*"): 1880252,  # Singapore
    ("TH", 4, "กรุงเทพมหานคร"): 1609350,  # Bangkok
    ("UA", 4, "Київ"): 703448,
    ("UA", 4, "Севастополь"): 694423,
}

# Local name of a whole city whose border has another name. Must be one of the spellings in GeoNames.
LOCAL_NAMES = {1850147: ["東京"]}

# Land that OpenStreetMap draws as part of a country, but the United Nations do not count to it:
# country -> borders that are cut off its outline.
CONTESTED = {
    "IL": ["r16119376"],  # Golan Heights
    "MA": ["r2559126"],   # Western Sahara
    "RU": ["r60199"],     # Crimea, which the outlines of Russia and Ukraine both contain
}

# Countries whose borders carry names that are not the town's: in the north of Cyprus one that only one side uses, in
# Iceland and South Africa that of the municipality ("Akureyrarbær", "eThekwini"). GeoNames has Akureyri and Durban.
GEONAMES_SPELLING = {"CY", "IS", "ZA"}

# Australia's regions, by the first digit of the code of an urban centre.
AU_STATES = dict(zip("12345678", ("NSW", "VIC", "QLD", "SA", "WA", "TAS", "NT", "ACT")))

# Level that holds the region (state, canton, province). Everywhere else: 4.
REGION_LEVEL = {"PT": 6, "LU": 6, "LI": 6, "IE": 5, "IS": 5, "LV": 5}

# "Casteddu" and "Cagliari", but not "東京".
LATIN = re.compile("[A-Za-zÀ-ɏḀ-ỿ]")

_LEAD = re.compile(
    r"^(Municipality of |Gmina |Province of |Partido de |Departamento (de )?|Municipio de |Grad |Град |Δήμος |городской округ |"
    r"городское поселение |Royal Borough of |London Borough of |City of |Горад |Ville de )"
)
_TAIL = re.compile(
    r"( \([A-Z]{2,3}\)| \([A-Z][a-z][A-Za-z -]+\.?\)| [Ss]tad| Urban Okrug| Municipal Okrug| Municipality| City District|"
    r" Regionskommune| [Kk]ommune?| City Council| Municipal Corporation| район|市|-shi)$"
)
# Words that are part of a name elsewhere ("Ciudad de México", "Kansas City").
_LEADS = {
    "AR": re.compile("^Ciudad de "),
    "CA": re.compile("^(District|Town|Township|Village|Summer Village|Hamlet|Community|Rural Municipality|Paroisse) (of|de) "),
    "ID": re.compile("^(Kota|Kabupaten) "),
    "US": re.compile("^(Town|Village|Borough) of "),
    "VN": re.compile("^(Thành phố|Tỉnh) "),
    "XK": re.compile("^Komuna e "),
}
_TAILS = {
    "AU": re.compile(r"( \(L\)| \((NSW|Vic\.?|Qld|SA|WA|Tas\.?|NT|ACT)\))+$"),  # (L) marks a small place
    "CA": re.compile(" Regional$"),
    "EE": re.compile(" (linn|vald)$"),
    "NZ": re.compile(" (City|District)$"),
    "ZA": re.compile(" (Metropolitan|District)$"),
}


def clean(country: str, name: str | None) -> list[str]:
    """Spellings of a border name without words such as "Kommune", best guess first."""
    if not name:
        return []
    base = _TAIL.sub("", _LEAD.sub("", name)).strip()
    if country in _LEADS: base = _LEADS[country].sub("", base)
    if country in _TAILS: base = _TAILS[country].sub("", base)
    # GeoNames says "Township of Scio".
    if country == "US": base = re.sub("^(Charter )?Township of (.+)$", r"\2 Township", base)
    out = [base]
    # Swedish and Danish municipalities use the genitive: "Tjörns kommun", "Göteborgs stad".
    if country in ("SE", "DK") and base.endswith("s") and re.search("(kommune?| stad)$", name.lower()):
        out.insert(0, base[:-1])
    for sep in (" - ", "/", " / "):
        if sep in base:
            out += [part.strip() for part in base.split(sep)]
    return list(dict.fromkeys([*out, name]))
