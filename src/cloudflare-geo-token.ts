import { signGeoRegionToken } from "./db/utils/geo-region-token";
import { normalizeIsoRegion } from "./db/utils/iso-region-codes";

/** Path of the signed IP-region endpoint on the front Worker. */
export const GEO_TOKEN_PATH = "/api/geo-token";

/** Cloudflare's per-request geolocation; absent outside the Workers runtime. */
interface CloudflareRequestGeo {
  country?: string;
  regionCode?: string;
}

/**
 * Returns a short-lived token naming the country and, where Cloudflare knows
 * it, the ISO 3166-2 subdivision of the requesting IP. Age eligibility uses
 * it as the server-observed region. No IP address or other request data is
 * put in the token or logged.
 *
 * Keep this module free of Angular: the front Worker loads it on cold start.
 */
export async function handleGeoTokenRequest(
  request: Request,
  secret: string | undefined,
  nowMs = Date.now(),
): Promise<Response> {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: "GET", "Cache-Control": "no-store" },
    });
  }
  if (!secret) {
    return json({ error: "unavailable" }, 503);
  }
  const geo = (request as Request & { cf?: CloudflareRequestGeo }).cf;
  // Tor (`T1`) and unknown (`XX`) are not ISO countries and normalize away.
  const region = normalizeIsoRegion(geo?.country, geo?.regionCode);
  if (!region) return json({ token: null }, 200);
  return json(
    {
      token: await signGeoRegionToken(region, secret, nowMs),
      country: region.country,
      ...(region.subdivision ? { subdivision: region.subdivision } : {}),
    },
    200,
  );
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
