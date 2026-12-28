import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EVENT_REGION_LABELS } from "../../../db/schemas/EventGeography";
import type { EventRegionKey } from "../../../db/schemas/EventSchema";
import { eventCountry, eventRegion, eventRegionColor } from "./event-region";

const event = { countryCode: undefined, communityKeys: [], regionKeys: [] };

describe("event region", () => {
  it("prefers the stored region and falls back to the country", () => {
    expect(eventRegion({ ...event, countryCode: "CH", regionKeys: ["asia"] })).toBe("asia");
    expect(eventRegion({ ...event, countryCode: "ca" })).toBe("north-america");
    expect(eventRegion({ ...event, communityKeys: ["country:au"] })).toBe("oceania");
    expect(eventCountry({ ...event, communityKeys: ["country:au"] })).toBe("AU");
    expect(eventRegion(event)).toBeUndefined();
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
