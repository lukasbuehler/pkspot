/**
 * The visitor's choice to run PK Spot without analytics, kept per browser.
 * Shared by the early welcome view, which loads before the analytics service.
 */
export const ANALYTICS_OFF_STORAGE_KEY = "pkspot_analytics_off_v1";

export function hasGlobalPrivacyControl(): boolean {
  return typeof navigator !== "undefined" &&
    (navigator as Navigator & { readonly globalPrivacyControl?: boolean })
      .globalPrivacyControl === true;
}

export function readAnalyticsOff(): boolean {
  try {
    return typeof localStorage !== "undefined" &&
      localStorage.getItem(ANALYTICS_OFF_STORAGE_KEY) === "off";
  } catch {
    return false;
  }
}

export function rememberAnalyticsOff(off: boolean): void {
  try {
    if (off) localStorage.setItem(ANALYTICS_OFF_STORAGE_KEY, "off");
    else localStorage.removeItem(ANALYTICS_OFF_STORAGE_KEY);
  } catch {
    // Without storage the choice lasts for this page load only.
  }
}

/** Without running analytics there is nothing to switch off. */
export function canChooseAnalytics(): boolean {
  return !hasGlobalPrivacyControl() && !readAnalyticsOff();
}
