import type { DeclaredAgeBand } from "../../../db/schemas/UserSchema";
import type { AdultFeatureGate } from "../../services/age-eligibility.service";

/** A band choice; "under 13" blocks sign-up and suspends an account. */
export type AgeBandChoice = DeclaredAgeBand;

export interface AgeBandOption {
  value: AgeBandChoice;
  label: string;
}

/** Choices in age order. No answer is preselected anywhere. */
export function ageBandOptions(): AgeBandOption[] {
  return [
    { value: "under_13", label: $localize`:@@age_band.under_13:Under 13` },
    { value: "13_to_15", label: $localize`:@@age_band.13_to_15:13 to 15` },
    { value: "16_to_17", label: $localize`:@@age_band.16_to_17:16 or 17` },
    { value: "18_plus", label: $localize`:@@age_band.18_plus:18 or older` },
  ];
}

export function ageBandLabel(band: AgeBandChoice | undefined): string {
  return (
    ageBandOptions().find((option) => option.value === band)?.label ??
    $localize`:@@age_band.not_set:Not set`
  );
}

/** One sentence explaining whether 18+ features are available, and why not. */
export function adultFeatureGateText(gate: AdultFeatureGate): string {
  switch (gate) {
    case "available":
      return $localize`:@@age_gate.available:18+ features such as a public profile and the leaderboard are available.`;
    case "no_declaration":
      return $localize`:@@age_gate.no_declaration:Add your age range to use 18+ features such as a public profile and the leaderboard.`;
    case "minor":
      return $localize`:@@age_gate.minor:18+ features such as a public profile and the leaderboard are not available for your age range.`;
    case "app_required":
      return $localize`:@@age_gate.app_required:Open the PK Spot app once to confirm your region, or verify your age with Apple or Google.`;
    case "paused":
      return adultActionsPausedText();
    case "region":
      return $localize`:@@age_gate.region:18+ features are not available in your current region without age verification.`;
    case "residence":
      // One message for both causes of a residence lock: the app store
      // country, or an age law Apple or Google reports for the account.
      return $localize`:@@age_gate.residence:Where you live, 18+ features need a verified age, so a self-declared age is not enough. Your app store country, or an age-law notice from your app store, tells us this. A public profile is made private, and public community events are no longer listed; you can still cancel them. Verify your age with Apple or Google to use 18+ features again.`;
    case "platform":
      return $localize`:@@age_gate.platform:Your app store reports an age law that applies to you. Share your age with Apple or Google to use 18+ features.`;
    case "unavailable":
      return $localize`:@@age_gate.unavailable:18+ features need an age verified by Apple or Google.`;
  }
}

/** Heading of the notice shown where a paused 18+ action starts. */
export function adultActionsPausedTitle(): string {
  return $localize`:@@age_pause.title:New 18+ actions are paused`;
}

/**
 * Why new 18+ actions are paused (a restricted IP or GPS region, usually
 * travel) and what still works. Shown with a way to verify and to contact
 * support.
 */
export function adultActionsPausedText(): string {
  return $localize`:@@age_pause.text:You are in a region that requires a verified age for new 18+ actions, such as making your profile public or joining the leaderboard. What you already shared stays as it is, and you can still make it private or cancel it. Verify your age with Apple or Google, or try again from a region that allows a self-declared age. If this looks wrong, contact support.`;
}

/**
 * Advance notice that 18+ features where the person lives will need a
 * verified age from `date` (already formatted for the locale).
 */
export function upcomingVerificationText(date: string): string {
  return $localize`:@@age_upcoming.text:From ${date}:date:, 18+ features where you live need a verified age. Verify now to keep your public profile and events.`;
}

/**
 * A country's name in the app language, such as "Australia" for `AU`, or
 * the code when the browser cannot name it.
 */
export function regionName(code: string, locale: string): string {
  const country = code.split("-")[0];
  if (!country) return "";
  try {
    return new Intl.DisplayNames([locale], { type: "region" }).of(country) ?? country;
  } catch {
    return country;
  }
}
