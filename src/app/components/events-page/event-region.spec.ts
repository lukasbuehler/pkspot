import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EVENT_REGION_LABELS } from "../../../db/schemas/EventGeography";
import type { EventRegionKey } from "../../../db/schemas/EventSchema";
import { eventCountry, eventRegion, eventRegionColor, eventRemoteness } from "./event-region";

const event = { countryCode: undefined, communityKeys: [], regionKeys: [] };

describe("event region", () => {
  it("prefers the stored region and falls back to the country", () => {
    expect(eventRegion({ ...event, countryCode: "CH", regionKeys: ["asia"] })).toBe("asia");
    expect(eventRegion({ ...event, countryCode: "ca" })).toBe("north-america");
    expect(eventRegion({ ...event, communityKeys: ["country:au"] })).toBe("oceania");
    expect(eventCountry({ ...event, communityKeys: ["country:au"] })).toBe("AU");
    expect(eventRegion(event)).toBeUndefined();
  });

  it("puts the person's country first, then their part of the world", () => {
    const from = (countryCode?: string) => eventRemoteness({ ...event, countryCode }, "CH");
    expect([from("CH"), from("ch"), from("DE"), from("JP"), from()]).toEqual([0, 0, 1, 2, 2]);
    expect(eventRemoteness({ ...event, regionKeys: ["europe"] }, "CH")).toBe(1);
    // Nobody is favoured while the country is unknown.
    expect(eventRemoteness({ ...event, countryCode: "JP" }, null)).toBe(0);
    expect(eventRemoteness({ ...event, countryCode: "JP" }, "??")).toBe(0);
  });

  it("has a theme colour for every region and the primary colour for none", () => {
    const styles = readFileSync("src/theming/_app-colors.scss", "utf8");
    for (const region of Object.keys(EVENT_REGION_LABELS) as EventRegionKey[]) {
      expect(eventRegionColor(region)).toBe(`var(--event-region-${region})`);
      expect(styles).toContain(`--event-region-${region}: #`);
    }
    expect(eventRegionColor(undefined)).toBe("var(--mat-sys-primary)");
  });
});
