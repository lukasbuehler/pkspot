const EMBED_CTA_UTM_PARAMETERS: Record<string, string> = {
  utm_source: "pkspot_embed",
  utm_medium: "embed_cta",
  utm_campaign: "open_on_pkspot",
  utm_content: "bottom_banner",
};

const MAP_EMBED_PARAMETERS = [
  "community",
  "organization",
  "area",
  "showSatelliteToggle",
  "showGeolocation",
];

interface BuildUnembeddedUrlOptions {
  includeEmbedCtaUtm?: boolean;
}

export function buildUnembeddedUrlFromHref(
  href: string,
  options: BuildUnembeddedUrlOptions = {},
): string {
  const url = new URL(href, "https://pkspot.app");
  const includeEmbedCtaUtm = options.includeEmbedCtaUtm ?? true;

  // First, because the rewrites below add to or replace the end of the path.
  url.pathname = url.pathname.replace(/\/+$/, "");

  const isEmbeddedMap = /\/embedded\/map$/.test(url.pathname);
  url.pathname = url.pathname.replace(/\/embedded(?=\/|$)/, "") || "/";

  if (/\/results$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/results$/, "map");
    url.searchParams.delete("refs");
    url.searchParams.delete("showMap");
  }
  if (isEmbeddedMap) {
    // The embedded map's own settings, and the page that shows the same thing.
    const community = url.searchParams.get("community")?.trim();
    const organization = url.searchParams.get("organization")?.trim();
    if (community) {
      url.pathname += `/communities/${encodeURIComponent(community)}`;
    } else if (organization) {
      url.pathname = url.pathname.replace(/map$/, `organizations/${encodeURIComponent(organization)}`);
    }
    for (const key of MAP_EMBED_PARAMETERS) url.searchParams.delete(key);
  }

  // Settings that only mean something inside a frame.
  for (const key of [...url.searchParams.keys()]) {
    if (["showheader", "theme", "safe-area"].includes(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }

  if (includeEmbedCtaUtm) {
    for (const [key, value] of Object.entries(EMBED_CTA_UTM_PARAMETERS)) {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}
