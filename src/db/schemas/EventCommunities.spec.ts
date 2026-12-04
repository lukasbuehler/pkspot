import {
  communityKeyFallbackName,
  countryCodeFromCommunityKeys,
  deriveEventCommunityKeys,
  eventDiscoveryCommunityKeys,
  isCommunityKey,
} from "./EventCommunities";

const zurich = {
  communityKey: "locality:ch:zh:zuerich",
  center: { lat: 47.3769, lng: 8.5417 },
  radiusM: 8_000,
};
const winterthur = {
  communityKey: "locality:ch:zh:winterthur",
  center: { lat: 47.4988, lng: 8.7237 },
  radiusM: 6_000,
};

describe("deriveEventCommunityKeys", () => {
  it("adds the country and the locality whose area contains the event", () => {
    expect(
      deriveEventCommunityKeys({
        countryCode: "CH",
        location: { lat: 47.38, lng: 8.53 },
        localityAreas: [zurich, winterthur],
      }),
    ).toEqual(["country:ch", "locality:ch:zh:zuerich"]);
  });

  it("prefers the communities of linked Spots over overlapping areas", () => {
    expect(
      deriveEventCommunityKeys({
        spotCommunityKeys: ["country:ch", "locality:ch:zh:winterthur"],
        location: { lat: 47.38, lng: 8.53 },
        localityAreas: [zurich],
      }),
    ).toEqual(["country:ch", "locality:ch:zh:winterthur"]);
  });

  it("keeps organizer picks and resolves merged communities", () => {
    expect(
      deriveEventCommunityKeys({
        communityKeys: ["locality:ch:zh:oerlikon", "not a key"],
        resolve: (key) =>
          key === "locality:ch:zh:oerlikon" ? "locality:ch:zh:zuerich" : key,
      }),
    ).toEqual(["locality:ch:zh:zuerich"]);
  });

  it("adds nothing for an event without a place", () => {
    expect(deriveEventCommunityKeys({ localityAreas: [zurich] })).toEqual([]);
  });
});

describe("eventDiscoveryCommunityKeys", () => {
  it("lists picked keys first and removes duplicates", () => {
    expect(
      eventDiscoveryCommunityKeys({
        community_keys: ["country:ch"],
        resolved_community_keys: ["country:ch", "locality:ch:zh:zuerich"],
      }),
    ).toEqual(["country:ch", "locality:ch:zh:zuerich"]);
    expect(eventDiscoveryCommunityKeys({})).toBeUndefined();
  });
});

describe("community key helpers", () => {
  it("validates keys", () => {
    expect(isCommunityKey("country:ch")).toBe(true);
    expect(isCommunityKey("locality:cz:jihomoravsky-kraj:brno-mesto")).toBe(true);
    expect(isCommunityKey("locality:au:sydney")).toBe(true);
    expect(isCommunityKey("country:CH")).toBe(false);
    expect(isCommunityKey("locality:ch:a:b:c")).toBe(false);
    expect(isCommunityKey("series:tour")).toBe(false);
  });

  it("names a community from its key until the page loads", () => {
    expect(communityKeyFallbackName("locality:ch:zh:zuerich")).toBe("Zuerich");
    expect(communityKeyFallbackName("locality:us:ca:san-francisco")).toBe("San Francisco");
    expect(communityKeyFallbackName("country:ch")).toBe("CH");
  });

  it("reads the country of country and locality keys", () => {
    expect(countryCodeFromCommunityKeys(["locality:ch:zh:zuerich"])).toBe("CH");
    expect(countryCodeFromCommunityKeys([])).toBeUndefined();
  });
});
