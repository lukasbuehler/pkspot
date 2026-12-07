// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isAgeParticipationAllowed } from "./age-policy";

describe("age policy", () => {
  it("blocks backend participation states except allowed fallback states", () => {
    expect(isAgeParticipationAllowed(undefined)).toBe(true);
    expect(isAgeParticipationAllowed("allowed")).toBe(true);
    expect(isAgeParticipationAllowed("platform_signal_unavailable")).toBe(true);
    expect(isAgeParticipationAllowed("read_only_age_restricted")).toBe(false);
    expect(isAgeParticipationAllowed("needs_parental_consent")).toBe(false);
    expect(isAgeParticipationAllowed("age_signal_declined_required")).toBe(false);
    expect(isAgeParticipationAllowed("needs_age_signal")).toBe(false);
  });
});
