import type { DeclaredAgeBand } from "../../db/schemas/UserSchema";

/**
 * The answer to Apple's age range request made at launch while signed out.
 * It stays on this device: only the band (or that sharing was declined) and
 * when Apple was asked. Signing in runs the account's own check.
 */
export interface DeviceAppleAgeRange {
  band?: DeclaredAgeBand;
  declined?: true;
  checked_at_ms: number;
}

export const DEVICE_APPLE_AGE_RANGE_STORAGE_KEY =
  "pkspot.deviceAppleAgeRange.v1";

export function readDeviceAppleAgeRange(): DeviceAppleAgeRange | undefined {
  try {
    const raw = localStorage.getItem(DEVICE_APPLE_AGE_RANGE_STORAGE_KEY);
    const value = raw ? (JSON.parse(raw) as DeviceAppleAgeRange) : undefined;
    return typeof value?.checked_at_ms === "number" ? value : undefined;
  } catch {
    return undefined;
  }
}

export function writeDeviceAppleAgeRange(value: DeviceAppleAgeRange): void {
  try {
    localStorage.setItem(
      DEVICE_APPLE_AGE_RANGE_STORAGE_KEY,
      JSON.stringify(value),
    );
  } catch {
    // Storage may be unavailable; Apple is asked again at the next launch.
  }
}
