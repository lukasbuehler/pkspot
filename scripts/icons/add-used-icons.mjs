/** Adds every icon the app uses to the lists the icon fonts are built from. */
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ICON_LISTS, unlistedIcons } from "./used-icons.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const unlisted = unlistedIcons(root);

for (const [list, icons] of Object.entries(unlisted)) {
  for (const [name, places] of Object.entries(icons)) {
    appendFileSync(join(root, ICON_LISTS[list]), `${name}\n`);
    console.log(`Added ${name} to the ${list} icons (${places[0]})`);
  }
}
