/**
 * Where a clicked link goes, for diagnostic logs, without its query or
 * fragment. Signed download links (for example a data export) carry their
 * credential in the query string.
 */
export function loggableHref(href: string | null | undefined): string | undefined {
  if (!href) return undefined;
  const end = href.search(/[?#]/u);
  return end === -1 ? href : href.slice(0, end);
}
