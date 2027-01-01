import { describe, expect, it } from "vitest";
import type { CommunityPageSchema } from "../../db/schemas/CommunityPageSchema";
import { communityCopy } from "./community-copy";

const town = (counts: Partial<CommunityPageSchema["counts"]>) =>
  ({
    communityKey: "locality:gb:london",
    scope: "locality",
    displayName: "London",
    geography: { countryCode: "GB", countryName: "United Kingdom", localityName: "London" },
    counts: { totalSpots: 1592, topRated: 0, dry: 0, ...counts },
  }) as CommunityPageSchema;

describe("communityCopy", () => {
  it("names in the intro what the place has", () => {
    const intro = (counts: Partial<CommunityPageSchema["counts"]>) =>
      communityCopy(town(counts), "en").intro;

    expect(intro({ gyms: 1, parks: 5 })).toBe(
      "There are 1,592 parkour Spots in London, including 1 parkour gym and 5 parkour parks.",
    );
    expect(intro({ gyms: 2, parks: 0 })).toBe(
      "There are 1,592 parkour Spots in London, including 2 parkour gyms.",
    );
    expect(intro({ parks: 1 })).toBe(
      "There are 1,592 parkour Spots in London, including 1 parkour park.",
    );
    expect(intro({})).toBe("There are 1,592 parkour Spots in London.");
    expect(intro({ totalSpots: 1 })).toBe("There is one parkour Spot in London.");
  });

  it("names at most two kinds of places besides Spots in the title, and events only when there are any", () => {
    const title = (counts: Partial<CommunityPageSchema["counts"]>, hasUpcomingEvents = false) =>
      communityCopy(town(counts), "en", { hasUpcomingEvents }).title;

    expect(title({})).toBe("Parkour in London, United Kingdom: Spots | PK Spot");
    expect(title({ gyms: 1, parks: 5 })).toBe(
      "Parkour in London, United Kingdom: Spots, gyms, parks | PK Spot",
    );
    expect(title({ gyms: 1, parks: 5 }, true)).toBe(
      "Parkour in London, United Kingdom: Spots, gyms, events | PK Spot",
    );
  });

  it("gives every page of the Spot list its own title and description", () => {
    const at = (page: number) =>
      communityCopy(town({ gyms: 1 }), "en", { directory: { page, page_count: 16 } });

    expect(at(1).title).toBe("Parkour in London, United Kingdom: Spots, gyms | PK Spot");
    expect(at(2).title).toBe("Parkour in London, United Kingdom: Spots, page 2 of 16 | PK Spot");
    expect(at(2).description).toBe("All parkour Spots in London from A to Z, page 2 of 16.");
    expect(at(1).description).toContain("including 1 parkour gym. Explore the map");
  });

  it("calls the communities of a country and the towns around a town by what they are", () => {
    const country = {
      ...town({}),
      scope: "country",
      displayName: "United Kingdom",
    } as CommunityPageSchema;

    expect(communityCopy(country, "en").communitiesHeading).toBe("Communities in the United Kingdom");
    expect(communityCopy(country, "en").allSpotsHeading).toBe("All Spots in the United Kingdom");
    expect(communityCopy(town({}), "en").communitiesHeading).toBe("Communities nearby");
  });
});
