export interface SpotRatingSummary {
  /** Average from 1 to 5, or 0 when nobody has rated the Spot. */
  rating: number;
  num_reviews: number;
  rating_histogram: Record<1 | 2 | 3 | 4 | 5, number>;
}

const isStarRating = (value: unknown): value is 1 | 2 | 3 | 4 | 5 =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5;

/**
 * Aggregates the reviews of one Spot. Only valid star ratings count, so a
 * document without one can neither add to the average nor to `num_reviews`.
 * Without any rating the average is 0 ("no rating" in `SpotSchema`): dividing
 * by zero stored NaN on the Spot after its last review was deleted.
 */
export function summarizeSpotRatings(
  reviews: readonly {rating?: unknown}[],
): SpotRatingSummary {
  const histogram: SpotRatingSummary["rating_histogram"] = {1: 0, 2: 0, 3: 0, 4: 0, 5: 0};
  let sum = 0;
  let count = 0;
  for (const {rating} of reviews) {
    if (!isStarRating(rating)) continue;
    histogram[rating] += 1;
    sum += rating;
    count += 1;
  }
  return {
    rating: count > 0 ? sum / count : 0,
    num_reviews: count,
    rating_histogram: histogram,
  };
}
