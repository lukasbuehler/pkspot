// Rebuilds assets/world/natural-earth-50m.json.gz, the land, lake and border
// outlines behind the App Store header and Play feature graphic. Natural Earth
// is public domain (https://www.naturalearthdata.com/about/terms-of-use/), so
// the art needs no map credit. Run it only to change the data or its version.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const version = "v5.1.2";
const layers = {
  land: "ne_50m_land",
  lakes: "ne_50m_lakes",
  borders: "ne_50m_admin_0_boundary_lines_land",
};
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.join(scriptDir, "assets/world/natural-earth-50m.json.gz");

// Two decimals (about 1 km) is finer than a pixel of the 8064 px wide world.
const round = (value) => Math.round(value * 100) / 100;

async function load(name) {
  const url = `https://cdn.jsdelivr.net/gh/nvkelso/natural-earth-vector@${version}/geojson/${name}.geojson`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const geojson = await response.json();
  const paths = [];
  for (const { geometry } of geojson.features) {
    if (!geometry) continue;
    const parts = {
      Polygon: () => geometry.coordinates,
      MultiPolygon: () => geometry.coordinates.flat(),
      LineString: () => [geometry.coordinates],
      MultiLineString: () => geometry.coordinates,
    }[geometry.type]?.() ?? [];
    for (const part of parts) {
      const flat = [];
      for (const [lng, lat] of part) {
        const x = round(lng), y = round(lat);
        if (flat.length && flat.at(-2) === x && flat.at(-1) === y) continue;
        flat.push(x, y);
      }
      if (flat.length >= 4) paths.push(flat);
    }
  }
  return paths;
}

const data = { source: `Natural Earth 1:50m ${version}, public domain` };
for (const [key, name] of Object.entries(layers)) data[key] = await load(name);
await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, gzipSync(JSON.stringify(data), { level: 9 }));
console.log(`[natural-earth] wrote ${path.relative(process.cwd(), outputPath)}`,
  Object.fromEntries(Object.entries(layers).map(([key]) => [key, data[key].length])));
