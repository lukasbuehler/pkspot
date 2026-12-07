import { describe, expect, it } from "vitest";
import { loggableHref } from "./loggable-href";

describe("loggableHref", () => {
  it("drops the query and fragment, which can hold a signed credential", () => {
    expect(
      loggableHref("https://storage.googleapis.com/b/user_data_exports/u/x.zip?X-Goog-Signature=abc#top"),
    ).toBe("https://storage.googleapis.com/b/user_data_exports/u/x.zip");
    expect(loggableHref("/de/settings#account")).toBe("/de/settings");
  });

  it("keeps plain paths and ignores missing links", () => {
    expect(loggableHref("/de/map/spots/x")).toBe("/de/map/spots/x");
    expect(loggableHref(null)).toBeUndefined();
    expect(loggableHref("")).toBeUndefined();
  });
});
