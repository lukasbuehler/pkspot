import { AgeParticipationState } from "../../db/schemas/UserSchema";

export type PlatformAgeSignal = {
  platform: "android" | "ios";
  available: boolean;
  source: "android_play_age_signals" | "ios_declared_age_range";
  userStatus?: string;
  ageLower?: number | null;
  ageUpper?: number | null;
  installId?: string | null;
  mostRecentApprovalDate?: string | null;
  isEligibleForAgeFeatures?: boolean;
  response?: "shared" | "declined" | "unavailable";
  ageSignalsStatus?: "shared" | "not_shared" | "verification_required";
  ageRangeSource?: "tier_a" | "tier_b" | "tier_c" | "tier_d" | "unknown";
  ageRangeDeclaration?: string;
  significantChangeStatus?: "approved" | "pending" | "declined" | "unknown";
  requiredRegulatoryFeatures?: string[];
  errorCode?: number | string;
  errorMessage?: string;
};

export function isAgeParticipationAllowed(
  state?: AgeParticipationState
): boolean {
  return (
    !state || state === "allowed" || state === "platform_signal_unavailable"
  );
}
