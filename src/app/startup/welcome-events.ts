/**
 * Anonymous counts of what visitors do in the welcome dialog before they
 * agree. They carry a size class instead of the exact viewport and never any
 * free text, so they stay as anonymous as the page view they accompany.
 */
export const WELCOME_EVENT_NAMES = [
  "welcome_dialog_shown",
  "welcome_dialog_read_on",
  "welcome_dialog_link_opened",
] as const;

export type WelcomeSizeClass = "landscape_short" | "phone_short" | "phone_tall" | "large";
export type WelcomeLink = "terms" | "privacy" | "about";

export interface WelcomeEventProperties {
  /** Raised when the dialog's content or layout changes, to compare versions. */
  dialog_version: number;
  size_class: WelcomeSizeClass;
  /** Whether part of the text was cut off and needed scrolling at first. */
  overflowed: boolean;
  link?: WelcomeLink;
}

/** How somebody agreed. Both ways accept the terms. */
export interface WelcomeChoice {
  /** False: agreed without analytics, which then stop in this browser. */
  analytics: boolean;
  properties: Pick<WelcomeEventProperties, "dialog_version" | "size_class">;
  /**
   * Chosen before analytics had started. After "without analytics" the earlier
   * events are then never sent, so this count stands for the shown dialog too.
   */
  early?: boolean;
}

export interface WelcomeEvent {
  name: (typeof WELCOME_EVENT_NAMES)[number];
  properties: WelcomeEventProperties;
  /** When it happened. Analytics may only start seconds later. */
  timestamp: Date;
}

export const WELCOME_DIALOG_VERSION = 2;

export function welcomeSizeClass(width: number, height: number): WelcomeSizeClass {
  if (height < 500) return "landscape_short";
  if (width >= 600) return "large";
  return height < 700 ? "phone_short" : "phone_tall";
}
