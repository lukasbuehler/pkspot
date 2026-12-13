import { describe, expect, it } from "vitest";
import { appUpdateLevel, parseBuildNumber } from "./app-update-policy";

describe("appUpdateLevel", () => {
  const policy = { latest_build: 25, recommended_build: 23, minimum_build: 21 };

  it("says nothing on the latest build or newer", () => {
    expect(appUpdateLevel(25, policy, "available")).toBe("current");
    expect(appUpdateLevel(26, policy, "available")).toBe("current");
  });

  it("only mentions a newer build quietly", () => {
    expect(appUpdateLevel(24, policy, "available")).toBe("available");
    expect(appUpdateLevel(23, policy, "unknown")).toBe("available");
  });

  it("asks once below the recommended build", () => {
    expect(appUpdateLevel(22, policy, "available")).toBe("recommended");
  });

  it("stops the app below the minimum when the store has the update", () => {
    expect(appUpdateLevel(20, policy, "available")).toBe("required");
  });

  it("never blocks when the store cannot confirm an update", () => {
    expect(appUpdateLevel(20, policy, "unknown")).toBe("recommended");
  });

  it("says nothing while Play has no update for this device yet", () => {
    expect(appUpdateLevel(20, policy, "unavailable")).toBe("current");
  });

  it("ignores a missing policy, an unknown build and invalid numbers", () => {
    expect(appUpdateLevel(20, null, "available")).toBe("current");
    expect(appUpdateLevel(undefined, policy, "available")).toBe("current");
    expect(
      appUpdateLevel(20, { minimum_build: "30", latest_build: 0 } as never, "available"),
    ).toBe("current");
  });

  it("works with only some of the fields set", () => {
    expect(appUpdateLevel(20, { latest_build: 21 }, "available")).toBe("available");
    expect(appUpdateLevel(20, { minimum_build: 21 }, "available")).toBe("required");
  });
});

describe("parseBuildNumber", () => {
  it("reads native build strings", () => {
    expect(parseBuildNumber("21")).toBe(21);
    expect(parseBuildNumber(" 21 ")).toBe(21);
  });

  it("rejects anything that is not a whole positive number", () => {
    expect(parseBuildNumber("1.3")).toBeUndefined();
    expect(parseBuildNumber("")).toBeUndefined();
    expect(parseBuildNumber(undefined)).toBeUndefined();
    expect(parseBuildNumber("0")).toBeUndefined();
  });
});
