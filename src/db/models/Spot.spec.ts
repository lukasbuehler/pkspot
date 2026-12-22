import { GeoPoint } from "firebase/firestore";
import { describe, expect, it } from "vitest";
import type { SpotId, SpotSchema } from "../schemas/SpotSchema";
import { Spot } from "./Spot";

const schema = (references?: SpotSchema["external_references"]) => ({
  name: { en: "Test wall" },
  location: new GeoPoint(47, 8),
  address: null,
  external_references: references,
}) as SpotSchema;

describe("Spot website", () => {
  it("offers a safe link and keeps the stored value in data()", () => {
    const spot = new Spot(
      "test" as SpotId,
      schema({ google_maps_place_id: "place", website_url: "gym.example" }),
      "en",
    );
    expect(spot.websiteUrl()).toBe("https://gym.example/");
    expect(spot.data().external_references).toEqual({
      google_maps_place_id: "place",
      website_url: "gym.example",
    });
  });

  it("follows live updates and has no link for unsafe or missing websites", () => {
    const spot = new Spot("test" as SpotId, schema({ website_url: "javascript:alert(1)" }), "en");
    expect(spot.websiteUrl()).toBeNull();
    spot.applyFromSchema(schema({ website_url: "https://gym.example/a" }));
    expect(spot.websiteUrl()).toBe("https://gym.example/a");
    spot.applyFromSchema(schema());
    expect(spot.websiteUrl()).toBeNull();
    expect(spot.data().external_references).toBeUndefined();
  });
});
