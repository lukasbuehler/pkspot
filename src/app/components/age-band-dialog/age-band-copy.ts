import type { DeclaredAgeBand } from "../../../db/schemas/UserSchema";
import type { AdultFeatureGate } from "../../services/age-eligibility.service";

/** A band choice, including the sign-up-only "under 13" answer. */
export type AgeBandChoice = DeclaredAgeBand | "under_13";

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
      return $localize`:@@age_gate.available:18+ features such as a public profile and community events are available.`;
    case "no_declaration":
      return $localize`:@@age_gate.no_declaration:Add your age range to use 18+ features such as a public profile and community events.`;
    case "minor":
      return $localize`:@@age_gate.minor:18+ features such as a public profile and community events are not available for your age range.`;
    case "app_required":
      return $localize`:@@age_gate.app_required:Open the PK Spot app once to confirm your region, or verify your age with Apple or Google.`;
    case "region":
      return $localize`:@@age_gate.region:18+ features are not available in your current region without age verification.`;
    case "platform":
      return $localize`:@@age_gate.platform:Your app store reports an age law that applies to you. Share your age with Apple or Google to use 18+ features.`;
    case "unavailable":
      return $localize`:@@age_gate.unavailable:18+ features need an age verified by Apple or Google.`;
  }
}
