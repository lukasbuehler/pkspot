// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  outdatedSpotEditFields,
  type ComparableSpotEdit,
} from "../functions/src/spotEditConflicts";

const applied = (data: Record<string, unknown>): ComparableSpotEdit => ({ approved: true, data });
const photo = (src: string) => ({ src, type: "image" });

describe("outdated Spot edits", () => {
  it("names only the fields that changed since", () => {
    const edit = { data: { name: { en: "A" }, type: "park", source: "pkspot" } };
    expect(
      outdatedSpotEditFields(edit, [applied({ name: { en: "B" }, access: "public", source: "x" })], {
        name: { en: "B" },
        access: "public",
      }),
    ).toEqual(["name.en"]);
    expect(outdatedSpotEditFields(edit, [], { name: { en: "B" } })).toEqual([]);
  });

  it("accepts a value that the Spot already has", () => {
    const edit = { data: { name: { en: "B", de: "C" } } };
    expect(
      outdatedSpotEditFields(edit, [applied({ name: { de: "C", en: "B" } })], {
        name: { de: "C", en: "B" },
      }),
    ).toEqual([]);
  });

  it("compares amenities one by one", () => {
    const edit = { data: { amenities: { covered: true, lighting: true } } };
    expect(
      outdatedSpotEditFields(edit, [applied({ amenities: { lighting: false, indoor: true } })], {
        amenities: { covered: false, lighting: false, indoor: true },
      }),
    ).toEqual(["amenities.lighting"]);
  });

  it("compares names one language at a time", () => {
    const newer = applied({ name: { de: "Neu" } });
    const spot = { name: { en: "Old", de: "Neu" } };
    expect(outdatedSpotEditFields({ data: { name: { en: "New" } } }, [newer], spot)).toEqual([]);
    expect(outdatedSpotEditFields({ data: { name: { de: "Alt" } } }, [newer], spot)).toEqual([
      "name.de",
    ]);
  });

  it("treats both spellings of the location as one field", () => {
    const newer = applied({ location: { latitude: 2, longitude: 2 } });
    const spot = { location: { latitude: 2, longitude: 2 }, location_raw: { lat: 2, lng: 2 } };
    expect(outdatedSpotEditFields({ data: { location_raw: { lat: 1, lng: 1 } } }, [newer], spot))
      .toEqual(["location"]);
    expect(outdatedSpotEditFields({ data: { location_raw: { lat: 2, lng: 2 } } }, [newer], spot))
      .toEqual([]);
  });

  it("always lets an edit add photos", () => {
    expect(
      outdatedSpotEditFields(
        { modification_type: "APPEND", data: { media: [photo("new")] } },
        [applied({ media: [photo("other")] })],
        { media: [photo("other")] },
      ),
    ).toEqual([]);
  });

  it("stops a photo list that would drop or bring back a photo", () => {
    const edit: ComparableSpotEdit = {
      modification_type: "OVERWRITE",
      data: { media: [photo("b"), photo("a")] },
      prevData: { media: [photo("a"), photo("b")] },
    };
    // Reordering what the author saw is fine.
    expect(outdatedSpotEditFields(edit, [], { media: [photo("a"), photo("b")] })).toEqual([]);
    // Somebody added c, or b was removed, without an edit.
    expect(outdatedSpotEditFields(edit, [], { media: [photo("a"), photo("b"), photo("c")] }))
      .toEqual(["media"]);
    expect(outdatedSpotEditFields(edit, [], { media: [photo("a")] })).toEqual(["media"]);
  });
});
