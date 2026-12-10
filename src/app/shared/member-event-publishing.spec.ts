import { describe, expect, it } from "vitest";
import { environment as defaults } from "../../environments/environment.default";
import { environment as production } from "../../environments/environment.production";
import { memberEventPublishing } from "./member-event-publishing";

describe("memberEventPublishing", () => {
  it("is off for the 1.3.0 builds", () => {
    expect(memberEventPublishing()).toBe(false);
    expect(defaults.features.memberEventPublishing).toBe(false);
    expect(production.features.memberEventPublishing).toBe(false);
  });
});
