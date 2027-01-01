#!/usr/bin/env bash
# Downloads the public files (about 4 GB, only what is missing) and builds build/towns.pmtiles and build/countries.json.
# For an upload, give both their dated names: build.sh towns-DATE.pmtiles countries-DATE.json
# Needs uv, curl and unzip, and about 10 GB of free disk. Delete build/raw and build/work afterwards.
set -euo pipefail
cd "$(dirname "$0")"
RAW=${GEO_RAW:-raw} WORK=${GEO_WORK:-work}
mkdir -p "$RAW/places" "$WORK"

# -R keeps the date of the file. The build writes it into the town file, with a checksum.
fetch() { [ -s "$RAW/$1" ] || { curl -fsSLR --retry 3 -o "$RAW/$1.part" "$2" && mv "$RAW/$1.part" "$RAW/$1"; }; }
export -f fetch; export RAW
grep -v '^#' sources.txt | xargs -P 6 -L 1 bash -c 'fetch "$0" "$1"'
[ -s "$RAW/bua.gpkg" ] || unzip -p "$RAW/bua.zip" '*.gpkg' > "$RAW/bua.gpkg"

OUT=${1:-towns.pmtiles} COUNTRIES=${2:-countries.json}
[ -x "$WORK/venv/bin/python" ] || { uv venv -q "$WORK/venv" && uv pip install -q -p "$WORK/venv/bin/python" -r requirements.txt; }
run() { "$WORK/venv/bin/python" -I build.py "$RAW" "$WORK" "$OUT" "$@"; }
run borders & a=$!
run geonames & b=$!
run sea & c=$!
wait "$a"; wait "$b"; wait "$c"
run towns tiles & d=$!
"$WORK/venv/bin/python" -I build.py "$RAW" "$WORK" "$COUNTRIES" countries
wait "$d"
