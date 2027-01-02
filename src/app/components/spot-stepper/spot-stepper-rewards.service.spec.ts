import { LOCALE_ID } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { firstValueFrom, filter, map, of } from "rxjs";
import { describe, expect, it } from "vitest";
import { getSpotCommunityCandidates } from "../../../scripts/CommunityHelpers";
import { FirestoreAdapterService } from "../../services/firebase/firestore-adapter.service";
import { SpotStepperRewardsService } from "./spot-stepper-rewards.service";

const country = { code: "GB", name: "United Kingdom" };
const spot = { address: { locality: "Croydon", region: { name: "England" }, country } };
const keys = Object.fromEntries(getSpotCommunityCandidates(spot as never).map(({ scope, communityKey }) => [scope, communityKey]));
const london = "locality:gb:england:london";
const page = (communityKey: string, displayName: string, totalSpots: number) => ({
  communityKey, displayName, published: true, counts: { totalSpots }, spots: [], geography: {}, canonicalPath: `/${displayName}`,
});

describe("SpotStepperRewardsService", () => {
  const areaOf = (documents: Record<string, object>) => {
    TestBed.configureTestingModule({
      providers: [
        { provide: LOCALE_ID, useValue: "en" },
        { provide: FirestoreAdapterService, useValue: { documentSnapshots: (path: string) => of(documents[path] ?? null) } },
      ],
    });
    return firstValueFrom(
      TestBed.inject(SpotStepperRewardsService).rewards$("new", null).pipe(map(({ area }) => area), filter((area) => !!area)),
    );
  };
  const merge = (target_community_key: string) => ({ status: "active", target_community_key });

  it("names the town that a merged town counts for", async () => {
    const area = await areaOf({
      "spots/new": spot,
      [`community_merges/${keys["locality"]}`]: merge(london),
      [`community_pages/${london}`]: page(london, "London", 509),
    });
    expect(area).toMatchObject({ place: "London", totalSpots: 509, path: "/London" });
  });

  it("still shows the country when two merges point at each other", async () => {
    const area = await areaOf({
      "spots/new": spot,
      [`community_merges/${keys["locality"]}`]: merge(london),
      [`community_merges/${london}`]: merge(keys["locality"]),
      [`community_pages/${keys["country"]}`]: page(keys["country"], "United Kingdom", 900),
    });
    expect(area).toMatchObject({ place: "United Kingdom", totalSpots: 900 });
  });
});
