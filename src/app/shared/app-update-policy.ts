/**
 * Staff-set update policy per platform, in `app_versions/{android|ios}`.
 * Every value is a build number: Android's versionCode and iOS's
 * CFBundleVersion, which the two apps keep in step (1.3 is build 21).
 *
 * - `latest_build`: newest build live in the store. Set it once the release
 *   can be downloaded, not when it is submitted.
 * - `recommended_build`: builds below it miss an important fix and are asked
 *   once to update.
 * - `minimum_build`: builds below it stop until they update.
 */
export interface AppVersionPolicySchema {
  latest_build?: number;
  recommended_build?: number;
  minimum_build?: number;
}

export type AppUpdatePlatform = "android" | "ios";

/**
 * Whether the store can give this device a newer build right now.
 * Google Play answers per device, because a staged rollout reaches people at
 * different times. The App Store offers a release to everyone who updates by
 * hand, so iOS counts as "available" and trusts `latest_build`. "unknown"
 * means the store could not be asked (a build not installed from Play, or no
 * connection).
 */
export type StoreUpdateAvailability = "available" | "unavailable" | "unknown";

/**
 * - `current`: nothing to say.
 * - `available`: a newer build exists; shown quietly.
 * - `recommended`: an important fix is missing; asked once per recommended build.
 * - `required`: this build is no longer supported; the app stops until it updates.
 */
export type AppUpdateLevel = "current" | "available" | "recommended" | "required";

const buildNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : undefined;

/** Parses the native build string ("21"); undefined when it is not a number. */
export function parseBuildNumber(build: string | undefined | null): number | undefined {
  if (!build || !/^\d+$/.test(build.trim())) return undefined;
  return buildNumber(Number(build.trim()));
}

/**
 * The level for one installed build. A mistake must never lock people out,
 * so the app blocks only when the store confirms an update is there to get:
 * below the minimum with an unconfirmed store is asked like a recommendation.
 */
export function appUpdateLevel(
  build: number | undefined,
  policy: AppVersionPolicySchema | null | undefined,
  store: StoreUpdateAvailability,
): AppUpdateLevel {
  if (build === undefined || !policy || store === "unavailable") return "current";
  const minimum = buildNumber(policy.minimum_build);
  const recommended = buildNumber(policy.recommended_build);
  const latest = buildNumber(policy.latest_build);
  if (minimum !== undefined && build < minimum) {
    return store === "available" ? "required" : "recommended";
  }
  if (recommended !== undefined && build < recommended) return "recommended";
  if (latest !== undefined && build < latest) return "available";
  return "current";
}
