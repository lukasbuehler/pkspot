import { describe, expect, it } from "vitest";
import { welcomeSizeClass } from "./welcome-events";

describe("welcomeSizeClass", () => {
  it.each([
    [844, 390, "landscape_short"],
    [390, 664, "phone_short"],
    [412, 785, "phone_tall"],
    [1440, 900, "large"],
  ] as const)("puts %sx%s in %s", (width, height, expected) => {
    expect(welcomeSizeClass(width, height)).toBe(expected);
  });
});
