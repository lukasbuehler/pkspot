// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFrontWorker } from "./cloudflare-front-worker";
import { GEO_TOKEN_PATH, handleGeoTokenRequest } from "./cloudflare-geo-token";
import {
  GEO_REGION_TOKEN_TTL_MS,
  readGeoRegionToken,
  signGeoRegionToken,
  verifyGeoRegionToken,
} from "./db/utils/geo-region-token";

const SECRET = "test-secret-with-enough-entropy";
const NOW = Date.UTC(2026, 10, 23, 12);

const requestWithGeo = (
  cf: { country?: string; regionCode?: string } | undefined,
  method = "GET",
): Request => {
  const request = new Request(`https://pkspot.app${GEO_TOKEN_PATH}`, { method });
  if (cf) Object.defineProperty(request, "cf", { value: cf });
  return request;
};

describe("geo region token", () => {
  it("lets the app read the country without the secret, for a warning only", async () => {
    const token = await signGeoRegionToken({ country: "AU" }, SECRET, NOW);
    expect(readGeoRegionToken(token)).toEqual({ country: "AU" });
    expect(readGeoRegionToken("not a token")).toBeUndefined();
    expect(readGeoRegionToken(undefined)).toBeUndefined();
  });

  it("round-trips a country and subdivision", async () => {
    const token = await signGeoRegionToken(
      { country: "US", subdivision: "US-CA" },
      SECRET,
      NOW,
    );
    await expect(verifyGeoRegionToken(token, SECRET, NOW + 1000)).resolves
      .toEqual({ country: "US", subdivision: "US-CA" });
  });

  it("rejects another secret, tampering, expiry and future tokens", async () => {
    const token = await signGeoRegionToken({ country: "CH" }, SECRET, NOW);
    const [body, signature] = token.split(".");
    const forgedBody = btoa(JSON.stringify({
      v: 1, country: "US", iat: NOW, exp: NOW + 1000,
    })).replace(/=+$/u, "");

    await expect(verifyGeoRegionToken(token, "other", NOW)).resolves
      .toBeUndefined();
    await expect(
      verifyGeoRegionToken(`${forgedBody}.${signature}`, SECRET, NOW),
    ).resolves.toBeUndefined();
    await expect(
      verifyGeoRegionToken(`${body}.${signature}.x`, SECRET, NOW),
    ).resolves.toBeUndefined();
    await expect(
      verifyGeoRegionToken(token, SECRET, NOW + GEO_REGION_TOKEN_TTL_MS),
    ).resolves.toBeUndefined();
    const future = await signGeoRegionToken(
      { country: "CH" },
      SECRET,
      NOW + 5 * 60 * 1000,
    );
    await expect(verifyGeoRegionToken(future, SECRET, NOW)).resolves
      .toBeUndefined();
  });

  it.each([undefined, null, 42, "", "a.b", "x".repeat(600)])(
    "returns undefined for malformed input %#",
    async (input) => {
      await expect(verifyGeoRegionToken(input, SECRET, NOW)).resolves
        .toBeUndefined();
    },
  );

  it("refuses to verify without a secret", async () => {
    const token = await signGeoRegionToken({ country: "CH" }, SECRET, NOW);
    await expect(verifyGeoRegionToken(token, "", NOW)).resolves.toBeUndefined();
  });
});

describe("geo token endpoint", () => {
  it("signs the Cloudflare country and ISO subdivision", async () => {
    const response = await handleGeoTokenRequest(
      requestWithGeo({ country: "US", regionCode: "TX" }),
      SECRET,
      NOW,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const body = await response.json() as { token: string; subdivision: string };
    expect(body.subdivision).toBe("US-TX");
    await expect(verifyGeoRegionToken(body.token, SECRET, NOW)).resolves
      .toEqual({ country: "US", subdivision: "US-TX" });
  });

  it.each([
    ["Tor", { country: "T1" }],
    ["unknown", { country: "XX" }],
    ["no geolocation", undefined],
  ])("returns no token for %s", async (_name, cf) => {
    const response = await handleGeoTokenRequest(requestWithGeo(cf), SECRET, NOW);
    await expect(response.json()).resolves.toEqual({ token: null });
  });

  it("is unavailable without the secret and only answers GET", async () => {
    expect((await handleGeoTokenRequest(requestWithGeo({ country: "CH" }), undefined))
      .status).toBe(503);
    expect((await handleGeoTokenRequest(requestWithGeo({ country: "CH" }, "POST"), SECRET))
      .status).toBe(405);
  });

  it("is answered by the front Worker without reaching the renderer", async () => {
    let rendered = false;
    const worker = createFrontWorker("build");
    const response = await worker.fetch(requestWithGeo({ country: "CH" }), {
      ASSETS: { fetch: async () => new Response("asset") },
      SSR: {
        fetch: async () => {
          rendered = true;
          return new Response("page");
        },
      },
      PKSPOT_GEO_TOKEN_SECRET: SECRET,
    });
    expect(rendered).toBe(false);
    const body = await response.json() as { country: string };
    expect(body.country).toBe("CH");
  });
});
