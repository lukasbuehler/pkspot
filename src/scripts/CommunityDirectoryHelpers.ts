import type {
  CommunityDirectorySpotSchema,
  CommunitySpotDirectorySchema,
} from "../db/schemas/CommunityPageSchema";

export const COMMUNITY_DIRECTORY_PAGE_SIZE = 100;

/** The address of one page of the Spot list. The first one is the community page itself. */
export function communityDirectoryPath(canonicalPath: string, page: number): string {
  return page > 1 ? `${canonicalPath}/page/${page}` : canonicalPath;
}

/** The page number in a URL, or null when it is not one. */
export function parseDirectoryPage(value: string | null | undefined): number | null {
  return value && /^[1-9]\d{0,4}$/u.test(value) ? Number(value) : null;
}

const order = new Intl.Collator("en", {
  sensitivity: "base",
  numeric: true,
  ignorePunctuation: true,
});

/**
 * All Spots from A to Z, cut into pages. Spots with the same name keep their
 * order by ID, so a Spot only changes its page when Spots come or go.
 */
export function buildSpotDirectory(
  spots: readonly CommunityDirectorySpotSchema[],
): CommunitySpotDirectorySchema[] {
  const sorted = [...spots].sort(
    (left, right) =>
      order.compare(left.name, right.name) || (left.id < right.id ? -1 : 1),
  );
  const pageCount = Math.ceil(sorted.length / COMMUNITY_DIRECTORY_PAGE_SIZE);
  return Array.from({ length: pageCount }, (_, index) => ({
    page: index + 1,
    page_count: pageCount,
    total: sorted.length,
    spots: sorted.slice(
      index * COMMUNITY_DIRECTORY_PAGE_SIZE,
      (index + 1) * COMMUNITY_DIRECTORY_PAGE_SIZE,
    ),
  }));
}

/** The letter a name is listed under: "O" for "Österleden", "#" for "3 Brücken". */
export function directoryLetter(name: string): string {
  const first = name.match(/[\p{L}\p{N}]/u)?.[0] ?? "";
  if (!/\p{L}/u.test(first)) return "#";
  return first.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC").toUpperCase();
}
