import type { Detail } from "./outline";
import type { Environment } from "./worker";

/** Where the lines of each country start, and how long they are. See countries() in geo/build/build.py. */
interface CountryFile {
  start: number;
  index: Record<string, [offset: number, length: number]>;
}

/** The first line of the file, with its licence and index, is about 10 kB long. */
const FIRST_LINE = 65_536;
const files = new Map<string, CountryFile>();

async function read(env: Environment, offset: number, length: number): Promise<ArrayBuffer> {
  const object = await env.GEO.get(env.COUNTRIES_FILE, { range: { offset, length } });
  if (!object) throw new Error("country file missing");
  return object.arrayBuffer();
}

async function open(env: Environment): Promise<CountryFile> {
  const known = files.get(env.COUNTRIES_FILE);
  if (known) return known;
  const bytes = new Uint8Array(await read(env, 0, FIRST_LINE));
  const end = bytes.indexOf(10);
  if (end < 0) throw new Error("country file damaged");
  const { index } = JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))) as Pick<CountryFile, "index">;
  const file = { start: end + 1, index };
  files.set(env.COUNTRIES_FILE, file);
  return file;
}

/** The finished answer for a country, straight from the file. Null if it has no border. */
export async function countryOutline(env: Environment, country: string, detail: Detail): Promise<ArrayBuffer | null> {
  const { start, index } = await open(env);
  const line = index[detail === "low" ? `${country}.low` : country];
  return line ? read(env, start + line[0], line[1]) : null;
}
