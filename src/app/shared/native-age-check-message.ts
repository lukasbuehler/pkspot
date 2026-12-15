import type { AgeAssuranceCheckState } from "../services/age-assurance.service";

/**
 * What the last native age check found, for the settings card and the
 * verification dialog. Null while idle: the card then describes stored evidence.
 */
export function nativeAgeCheckMessage(
  state: AgeAssuranceCheckState,
  isAndroidApp: boolean,
): string | null {
  const isGooglePlay =
    state.platform === "android" ||
    (state.platform === undefined && isAndroidApp);
  switch (state.status) {
    case "checking":
      return isGooglePlay
        ? $localize`Checking the age signal with Google Play…`
        : $localize`Checking the mobile platform age signal…`;
    case "verified":
      return isGooglePlay
        ? $localize`Google Play supplied an independently checked 18+ result. Adult eligibility is active.`
        : $localize`The mobile platform supplied an independently checked 18+ result. Adult eligibility is active.`;
    case "self_declared":
      return isGooglePlay
        ? $localize`Google Play shared an 18+ range based on an age entered on the Google Account. Because it was not independently checked, it does not confirm adult eligibility.`
        : $localize`The mobile platform shared an 18+ range based on an age entered for the platform account. Because it was not independently checked, it does not confirm adult eligibility.`;
    case "guardian_managed":
      return isGooglePlay
        ? $localize`Google Play reports a guardian-managed age range. A parent can manage age sharing in Family Link.`
        : $localize`The mobile platform reports a guardian-managed age range.`;
    case "not_verified":
      return isGooglePlay
        ? $localize`Google Play shared an age result, but it does not establish independently checked 18+ eligibility.`
        : $localize`The mobile platform shared an age result, but it does not establish independently checked 18+ eligibility.`;
    case "not_shared":
      return isGooglePlay
        ? $localize`Google Play is not sharing an age range with PK Spot. Enable “Share age range” for PK Spot in Google Play, then check again.`
        : $localize`The mobile platform is not sharing an age range with PK Spot. You can choose to check again.`;
    case "verification_required":
      return isGooglePlay
        ? $localize`Google Play requires you to confirm your age or set up supervision. Open Google Play, complete its instructions, then check again.`
        : $localize`The mobile platform requires you to confirm your age or set up supervision. Complete its instructions, then check again.`;
    case "unavailable":
      return isGooglePlay
        ? $localize`The age signal is currently unavailable. Make sure PK Spot was installed from Google Play and that the Play Store is up to date, then try again.`
        : $localize`The mobile platform age signal is currently unavailable. Please try again later.`;
    case "error":
      if (isGooglePlay && state.errorCode === "PERMISSION_DENIED") {
        // Play Integrity does not recognise sideloaded or debug builds.
        return $localize`:@@age_check.play_unrecognized:Google Play does not recognise this copy of PK Spot, so it cannot check your age here. Age checks work only in PK Spot installed from Google Play.`;
      }
      return isGooglePlay
        ? $localize`PK Spot could not securely check the Google Play age signal. Please try again.`
        : $localize`PK Spot could not securely check the mobile platform age signal. Please try again.`;
      case "idle":
        return null;
  }
}
