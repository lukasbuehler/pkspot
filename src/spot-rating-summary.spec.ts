import { describe, expect, it } from "vitest";
import { summarizeSpotRatings } from "../functions/src/spotRatingSummary";

describe("Spot rating summary", () => {
  it("averages the ratings and counts them per star", () => {
    expect(summarizeSpotRatings([{ rating: 5 }, { rating: 4 }, { rating: 4 }, { rating: 1 }])).toEqual({
      rating: 3.5,
      num_reviews: 4,
      rating_histogram: { 1: 1, 2: 0, 3: 0, 4: 2, 5: 1 },
    });
  });

  it("stores 0 instead of NaN when no review is left", () => {
    expect(summarizeSpotRatings([])).toEqual({
      rating: 0,
      num_reviews: 0,
      rating_histogram: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    });
  });

  it("ignores documents without a valid star rating", () => {
    const invalid = [{}, { rating: 0 }, { rating: 6 }, { rating: 2.5 }, { rating: "5" }, { rating: Number.NaN }];
    expect(summarizeSpotRatings([{ rating: 3 }, ...invalid])).toEqual({
      rating: 3,
      num_reviews: 1,
      rating_histogram: { 1: 0, 2: 0, 3: 1, 4: 0, 5: 0 },
    });
  });
});
