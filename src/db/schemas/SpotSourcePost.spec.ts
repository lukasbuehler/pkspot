import { describe, expect, it } from "vitest";
import { parseSpotSourcePosts } from "./SpotSourcePost";

describe("parseSpotSourcePosts", () => {
  it("keeps Instagram posts and reels with a canonical URL", () => {
    expect(
      parseSpotSourcePosts([
        { platform: "instagram", url: "https://instagram.com/p/ABC123/?igsh=x", role: "import_source", account: "maps_by_someone" },
        { platform: "instagram", url: "https://www.instagram.com/someone/reel/DEF456", role: "related" },
      ]),
    ).toEqual([
      { platform: "instagram", url: "https://www.instagram.com/p/ABC123/", role: "import_source", account: "maps_by_someone", kind: "post" },
      { platform: "instagram", url: "https://www.instagram.com/reel/DEF456/", role: "related", account: null, kind: "reel" },
    ]);
  });

  it("drops unsafe, unknown and duplicate entries", () => {
    expect(
      parseSpotSourcePosts([
        { platform: "instagram", url: "javascript:alert(1)", role: "related" },
        { platform: "instagram", url: "http://www.instagram.com/p/ABC123/", role: "related" },
        { platform: "instagram", url: "https://evil.example/p/ABC123/", role: "related" },
        { platform: "instagram", url: "https://www.instagram.com/someone/", role: "related" },
        { platform: "tiktok", url: "https://www.instagram.com/p/ABC123/", role: "related" },
        { platform: "instagram", url: "https://www.instagram.com/p/ABC123/", role: "owner" },
        { platform: "instagram", url: "https://www.instagram.com/p/ABC123/", role: "related", account: "bad handle!" },
        { platform: "instagram", url: "https://www.instagram.com/p/ABC123", role: "import_source" },
        null,
      ]),
    ).toEqual([
      { platform: "instagram", url: "https://www.instagram.com/p/ABC123/", role: "related", account: null, kind: "post" },
    ]);
    expect(parseSpotSourcePosts(undefined)).toEqual([]);
    expect(parseSpotSourcePosts({ url: "x" })).toEqual([]);
  });
});
