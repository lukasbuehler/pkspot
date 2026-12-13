import * as admin from "firebase-admin";
import * as logger from "firebase-functions/logger";
import {onRequest} from "firebase-functions/v2/https";
import {
  applyRevocationToLinkedUsers,
  RevocationOutcome,
  storeIdentifierHash,
  validStoreIdentifier,
} from "./ageConsentRevocation";
import {AppleJwsError, AppleJwsOptions, verifyAppleJws} from "./appleJws";

const APPLE_BUNDLE_ID = "com.pkspot.app";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export type AppStoreNotificationResult =
  | {status: 200; handled: "ignored"; type: string}
  | {status: 200; handled: "unusable"; reason: string}
  | {status: 200; handled: "revocation"; outcome: RevocationOutcome}
  | {status: 400; handled: "rejected"; step: string};

/**
 * Handles one App Store Server Notification V2. Only `RESCIND_CONSENT` (a
 * parent withdrew the approval for a child's use of the app) changes data;
 * every other type is acknowledged and ignored. The notification and the app
 * transaction inside it are both verified as Apple-signed before anything is
 * read from them. Logs never hold the transaction ID or an account ID.
 * @param {FirebaseFirestore.Firestore} db Firestore.
 * @param {unknown} signedPayload `signedPayload` from the request body.
 * @param {AppleJwsOptions} jwsOptions Root and clock, for tests.
 * @return {Promise<AppStoreNotificationResult>} HTTP status and what was done.
 */
export const handleAppStoreNotification = async (
  db: admin.firestore.Firestore,
  signedPayload: unknown,
  jwsOptions: Pick<AppleJwsOptions, "root" | "nowMs"> = {}
): Promise<AppStoreNotificationResult> => {
  let notification: Record<string, unknown>;
  try {
    notification = verifyAppleJws(signedPayload, {
      ...jwsOptions,
      signedAtFields: ["signedDate"],
    });
  } catch (error) {
    const step = error instanceof AppleJwsError ? error.step : "unknown";
    logger.warn("App Store notification rejected", {step});
    return {status: 400, handled: "rejected", step};
  }

  const type = typeof notification["notificationType"] === "string" ?
    notification["notificationType"].slice(0, 60) :
    "unknown";
  if (type !== "RESCIND_CONSENT") {
    return {status: 200, handled: "ignored", type};
  }

  // A retry cannot repair any of these, so they are logged and acknowledged.
  const unusable = (
    reason: string,
    detail: Record<string, unknown> = {}
  ): AppStoreNotificationResult => {
    logger.warn("App Store consent revocation not usable", {reason, ...detail});
    return {status: 200, handled: "unusable", reason};
  };

  const appData = notification["appData"];
  if (!isRecord(appData)) return unusable("no_app_data");
  const environment = typeof appData["environment"] === "string" ?
    appData["environment"].slice(0, 20) :
    "unknown";
  if (appData["bundleId"] !== APPLE_BUNDLE_ID) {
    return unusable("other_bundle", {environment});
  }

  let appTransaction: Record<string, unknown>;
  try {
    appTransaction = verifyAppleJws(appData["signedAppTransactionInfo"], {
      ...jwsOptions,
      signedAtFields: ["receiptCreationDate"],
    });
  } catch (error) {
    return unusable("app_transaction_rejected", {
      environment,
      step: error instanceof AppleJwsError ? error.step : "unknown",
      // Field names only: shows what Apple sent when the layout differs.
      app_data_fields: Object.keys(appData).slice(0, 20),
    });
  }
  const appTransactionId = appTransaction["appTransactionId"];
  if (
    appTransaction["bundleId"] !== APPLE_BUNDLE_ID ||
    !validStoreIdentifier(appTransactionId)
  ) {
    return unusable("app_transaction_unusable", {
      environment,
      app_transaction_fields: Object.keys(appTransaction).slice(0, 30),
    });
  }

  const signedDate = notification["signedDate"];
  const revokedAtMs =
    typeof signedDate === "number" && Number.isFinite(signedDate) ?
      signedDate :
      jwsOptions.nowMs ?? Date.now();
  const outcome = await applyRevocationToLinkedUsers(db, {
    platform: "ios",
    idHash: storeIdentifierHash("ios", appTransactionId),
    revokedAtMs,
    source: "app_store_server_notification",
  });

  const uuid = notification["notificationUUID"];
  if (typeof uuid === "string" && /^[A-Za-z0-9-]{8,80}$/u.test(uuid)) {
    // An audit line per notice: counts only, no identifier and no account.
    await db.collection("age_consent_revocation_events").doc(`ios_${uuid}`).set({
      platform: "ios",
      source: "app_store_server_notification",
      environment,
      revoked_at: admin.firestore.Timestamp.fromMillis(revokedAtMs),
      received_at: admin.firestore.FieldValue.serverTimestamp(),
      ...outcome,
    });
  }
  logger.info("App Store consent revocation handled", {
    environment,
    ...outcome,
  });
  return {status: 200, handled: "revocation", outcome};
};

/**
 * The URL Apple posts App Store Server Notifications V2 to. Set it in App
 * Store Connect under App Information, for Sandbox and Production. Apple
 * retries on any answer other than 200, so only a failure on our side
 * answers 500.
 */
export const appStoreServerNotifications = onRequest(
  {cors: false, invoker: "public", maxInstances: 2, timeoutSeconds: 30},
  async (request, response) => {
    response.set("Cache-Control", "no-store");
    if (request.method !== "POST") {
      response.status(405).set("Allow", "POST").send("Method Not Allowed");
      return;
    }
    try {
      const body: unknown = request.body;
      const result = await handleAppStoreNotification(
        admin.firestore(),
        isRecord(body) ? body["signedPayload"] : undefined
      );
      response.status(result.status).send(result.status === 200 ? "OK" : "Bad Request");
    } catch (error) {
      logger.error("App Store notification failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      response.status(500).send("Internal Server Error");
    }
  }
);
