import { describe, expect, it } from "vitest";
import { ExternalImage, StorageImage } from "../../../db/models/Media";
import { hostedMediaCredit } from "./media-credit";

const STORAGE_SRC =
  "https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/spot_pictures%2Fimported-photo.png?alt=media";

describe("hostedMediaCredit", () => {
  it("credits an imported photo that PK Spot hosts", () => {
    const photo = new StorageImage(
      STORAGE_SRC,
      "uploader",
      { title: "Scotland Parkour Map" },
      "other",
      false,
      false,
      "https://www.google.com/maps/d/viewer?mid=example",
      "Photo from Scotland Parkour Map. Used with permission.",
    );
    expect(hostedMediaCredit(photo)).toEqual({
      url: "https://www.google.com/maps/d/viewer?mid=example",
      label: "Scotland Parkour Map",
    });
  });

  it("prefers the author over the title", () => {
    const photo = new StorageImage(
      STORAGE_SRC, "uploader",
      { title: "Instagram post by @example", author: "Example (@example)" },
      "other", false, false, "https://www.instagram.com/p/ABC123/",
    );
    expect(hostedMediaCredit(photo)?.label).toBe("Example (@example)");
  });

  it("returns nothing for plain uploads and external media", () => {
    expect(hostedMediaCredit(new StorageImage(STORAGE_SRC, "user-1", undefined, "user"))).toBeNull();
    expect(
      hostedMediaCredit(new ExternalImage("https://cdn.example.com/a.jpg", undefined, { author: "A" }, "other", false, "https://example.com/a")),
    ).toBeNull();
  });

  it("ignores source links that are not http(s)", () => {
    const photo = new StorageImage(STORAGE_SRC, "uploader", { title: "Map" }, "other", false, false, "javascript:alert(1)");
    expect(hostedMediaCredit(photo)).toEqual({ url: null, label: "Map" });
  });
});
