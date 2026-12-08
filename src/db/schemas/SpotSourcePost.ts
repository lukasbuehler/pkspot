/**
 * A public social media post about a Spot, stored on `spots/{id}.source_posts`.
 *
 * Only admin import tooling writes this field. Client edits cannot: it is in
 * the protected Spot edit fields on both the client and the server.
 */
export interface SpotSourcePostSchema {
  platform: "instagram";
  /** Canonical post URL, for example `https://www.instagram.com/p/<code>/`. */
  url: string;
  /**
   * `import_source`: posted by the source this Spot was imported from. The app
   * shows it next to the import credit.
   * `related`: any other post about the Spot, shown less prominently.
   */
  role: "import_source" | "related";
  /** The import that added this entry, so an import can be removed cleanly. */
  import_id?: string;
  /** Account handle without the leading `@`. */
  account?: string;
  kind?: "post" | "reel";
}

export interface SpotSourcePost {
  platform: "instagram";
  url: string;
  role: SpotSourcePostSchema["role"];
  account: string | null;
  kind: "post" | "reel";
}

const MAX_SOURCE_POSTS = 20;
const INSTAGRAM_HOSTS = new Set(["instagram.com", "www.instagram.com"]);
const INSTAGRAM_POST_PATH =
  /^\/(?:[A-Za-z0-9._]{1,30}\/)?(p|reel|tv)\/([A-Za-z0-9_-]{5,64})\/?$/;
const ACCOUNT = /^[A-Za-z0-9._]{1,30}$/;

/**
 * Turns stored `source_posts` into safe display entries. Unknown platforms,
 * non-https links and anything but an Instagram post path are dropped, so a
 * bad document can never render an arbitrary link.
 */
export function parseSpotSourcePosts(raw: unknown): SpotSourcePost[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const posts: SpotSourcePost[] = [];
  for (const entry of raw) {
    if (posts.length >= MAX_SOURCE_POSTS) break;
    if (!entry || typeof entry !== "object") continue;
    const value = entry as Partial<SpotSourcePostSchema>;
    if (value.platform !== "instagram" || typeof value.url !== "string") continue;
    if (value.role !== "import_source" && value.role !== "related") continue;
    let url: URL;
    try {
      url = new URL(value.url);
    } catch {
      continue;
    }
    if (url.protocol !== "https:" || !INSTAGRAM_HOSTS.has(url.hostname)) continue;
    const match = INSTAGRAM_POST_PATH.exec(url.pathname);
    if (!match) continue;
    const kind = match[1] === "p" ? "post" : "reel";
    const canonical = `https://www.instagram.com/${match[1]}/${match[2]}/`;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    const account =
      typeof value.account === "string" && ACCOUNT.test(value.account)
        ? value.account
        : null;
    posts.push({ platform: "instagram", url: canonical, role: value.role, account, kind });
  }
  return posts;
}
