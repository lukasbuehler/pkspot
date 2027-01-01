import { describe, expect, it } from "vitest";
import { websiteUrl } from "./website-url";

describe("websiteUrl", () => {
  it("adds a missing scheme and keeps paths, ports and http", () => {
    expect(websiteUrl("gym.example")).toBe("https://gym.example/");
    expect(websiteUrl(" www.gym.example/kurse?tag=1 ")).toBe("https://www.gym.example/kurse?tag=1");
    expect(websiteUrl("gym.example:8080/a")).toBe("https://gym.example:8080/a");
    expect(websiteUrl("//gym.example/a")).toBe("https://gym.example/a");
    expect(websiteUrl("http://gym.example/a")).toBe("http://gym.example/a");
  });

  it.each([
    "javascript:alert(1)",
    "JavaScript://gym.example/%0aalert(1)",
    "data:text/html,hi",
    "mailto:info@gym.example",
    "ftp://gym.example",
    "https://user:pass@gym.example",
    "info@gym.example",
    "localhost",
    "https://",
    "two words.example",
    "",
    `https://gym.example/${"a".repeat(300)}`,
    undefined,
    null,
    42,
  ])("refuses %s", (value) => {
    expect(websiteUrl(value)).toBeNull();
  });
});
