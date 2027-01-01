import * as admin from "firebase-admin";
import { onDocumentWritten } from "firebase-functions/v2/firestore";

import { summarizeSpotRatings } from "./spotRatingSummary";

export const computeRatingOnWrite = onDocumentWritten(
  "spots/{spotId}/reviews/{reviewId}",
  async (event) => {
    const db = admin.firestore();
    const spotRef = db.collection("spots").doc(event.params.spotId);

    // Two reviews at the same moment start two invocations. The transaction
    // keeps the one that read fewer reviews from writing last.
    await db.runTransaction(async (transaction) => {
      const [spot, reviews] = await Promise.all([
        transaction.get(spotRef),
        transaction.get(spotRef.collection("reviews")),
      ]);
      // Reviews can outlive a deleted Spot; there is nothing left to rate.
      if (!spot.exists) return;
      transaction.update(spotRef, {
        ...summarizeSpotRatings(reviews.docs.map((review) => review.data())),
      });
    });
  }
);
