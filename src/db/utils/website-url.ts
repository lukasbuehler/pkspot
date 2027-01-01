const MAX_URL_LENGTH = 300;

/**
 * A stored website as a link that is safe to open, or null. Stored values may
 * lack a scheme, and nothing on the server checks them, so anything but a
 * public http(s) address without credentials is refused.
 */
export function websiteUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (!input || input.length > MAX_URL_LENGTH || /\s/u.test(input)) return null;
  // "example.org:8080" is a host with a port, "mailto:someone" is a scheme.
  const hasScheme = /^[a-z][a-z0-9+.-]*:(?!\d+(?:[/?#]|$))/iu.test(input);
  let url: URL;
  try {
    url = new URL(hasScheme ? input : `https://${input}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes(".") || url.hostname.endsWith(".")) return null;
  return url.href;
}
