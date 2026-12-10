import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const dataPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "assets/world/natural-earth-50m.json.gz");

/** Web Mercator y of a latitude, in pixels of a world `worldWidth` wide (as Google Maps). */
export function mercatorY(lat, worldWidth) {
  const radians = (lat * Math.PI) / 180;
  return (0.5 - Math.log(Math.tan(Math.PI / 4 + radians / 2)) / (2 * Math.PI)) * worldWidth;
}

/**
 * Draws Natural Earth land, lakes and borders as a PNG in the same Web Mercator
 * projection Google Maps uses, so markers captured from the app's map line up.
 * The image is one world wide; `top` is the world y of its first row.
 */
export async function drawNaturalEarth(browser, { width, height, top, colors }) {
  const data = JSON.parse(gunzipSync(await readFile(dataPath)).toString("utf8"));
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  try {
    await page.setContent(`<style>html, body { margin: 0; }</style><canvas width="${width}" height="${height}" style="display: block"></canvas>`);
    await page.evaluate(({ data, width, height, top, colors }) => {
      const context = document.querySelector("canvas").getContext("2d");
      // Clamped where Web Mercator ends, like the app's map.
      const y = (lat) => {
        const radians = (Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180;
        return (0.5 - Math.log(Math.tan(Math.PI / 4 + radians / 2)) / (2 * Math.PI)) * width - top;
      };
      const trace = (paths, close) => {
        context.beginPath();
        for (const flat of paths) {
          context.moveTo(((flat[0] + 180) / 360) * width, y(flat[1]));
          for (let index = 2; index < flat.length; index += 2) {
            context.lineTo(((flat[index] + 180) / 360) * width, y(flat[index + 1]));
          }
          if (close) context.closePath();
        }
      };
      context.fillStyle = colors.water;
      context.fillRect(0, 0, width, height);
      trace(data.land, true);
      context.fillStyle = colors.land;
      context.fill("evenodd");
      trace(data.lakes, true);
      context.fillStyle = colors.water;
      context.fill("evenodd");
      trace(data.borders, false);
      context.strokeStyle = colors.borders;
      context.lineWidth = 2;
      context.stroke();
    }, { data, width, height, top, colors });
    return await page.screenshot({ type: "png" });
  } finally {
    await page.close();
  }
}
