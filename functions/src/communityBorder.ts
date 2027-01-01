import type { CommunityBorderSchema } from "../../src/db/schemas/CommunityPageSchema";
import { encodeRing } from "../../src/db/utils/community-border";
import { geoServerKey } from "./secrets";

export const isEmulatorEnvironment =
  process.env.FUNCTIONS_EMULATOR === "true" ||
  !!process.env.FIRESTORE_EMULATOR_HOST;

/**
 * For Functions that can build many community pages at once. Without the key,
 * the Worker answers only some requests per minute.
 */
export const communityBorderSecrets = isEmulatorEnvironment ? [] : [geoServerKey];

/** Our own borders, see geo/. */
const OUTLINE_URL = "https://geo.pkspot.app/v1/outline";
/** After a failure, a full rebuild must not wait for every single page. */
const PAUSE_MS = 60_000;
let pausedUntil = 0;

/** The answer of `GET /v1/outline`, see geo/src/outline.ts. */
interface OutlineResponse {
  outline: {
    box: CommunityBorderSchema["box"];
    paths: number[][];
    sources: CommunityBorderSchema["sources"];
  } | null;
}

/**
 * The coarse border for a community page. Undefined leaves the page as it is.
 * When the border cannot be loaded, the next rebuild tries again. Until then the
 * page has none: the one it had belongs to other towns.
 */
export const loadCommunityBorder = async (
  query: string | null,
  existing: CommunityBorderSchema | null | undefined,
  { serverKey = process.env.GEO_SERVER_KEY, url = OUTLINE_URL } = {}
): Promise<CommunityBorderSchema | null | undefined> => {
  if (isEmulatorEnvironment) return undefined;
  if (!query) return null;
  if (existing?.query === query) return undefined;
  const unknown = existing ? null : undefined;
  if (Date.now() < pausedUntil) return unknown;
  try {
    const response = await fetch(`${url}?${query}&detail=low`, {
      headers: serverKey ? { authorization: `Bearer ${serverKey}` } : {},
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { outline } = (await response.json()) as OutlineResponse;
    return (
      outline && {
        box: outline.box,
        rings: outline.paths.map(encodeRing),
        sources: outline.sources,
        query,
      }
    );
  } catch (err) {
    pausedUntil = Date.now() + PAUSE_MS;
    console.warn("Community border failed", err instanceof Error ? err.message : "unknown");
    return unknown;
  }
};
