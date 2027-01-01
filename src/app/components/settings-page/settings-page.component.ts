import { ExternalMediaPreferencesService } from "../../services/external-media-preferences.service";
import { AgeEligibilityService } from "../../services/age-eligibility.service";
import { adultActionsPausedText } from "../age-band-dialog/age-band-copy";
import {
  confirmDiscardChanges,
  type HasUnsavedChanges,
} from "../discard-changes-dialog/discard-changes-dialog.component";
import { MapPerformanceProfilerService } from "../../services/map-performance-profiler.service";
import { AdultVerificationDialogComponent } from "../adult-verification-dialog/adult-verification-dialog.component";
import { inject as injectFeatureTelemetry } from "@angular/core";
import { FeatureTelemetryService } from "../../services/feature-telemetry.service";
import {
  Component,
  OnInit,
  ViewChild,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  DestroyRef,
  ElementRef,
  Injector,
  PLATFORM_ID,
  afterNextRender,
  effect,
  inject,
  signal,
} from "@angular/core";
import { takeUntilDestroyed, toSignal } from "@angular/core/rxjs-interop";
import { isPlatformBrowser } from "@angular/common";
import { MatSnackBar } from "@angular/material/snack-bar";
import { ActivatedRoute, Router, RouterLink } from "@angular/router";
import { FormsModule } from "@angular/forms";
import { AuthenticationService } from "../../services/firebase/authentication.service";
import { ConsentService } from "../../services/consent.service";
import { EditProfileComponent } from "../edit-profile/edit-profile.component";
import { MatTooltip } from "@angular/material/tooltip";
import { MatInput } from "@angular/material/input";
import {
  MatFormField,
  MatLabel,
  MatSuffix,
  MatHint,
} from "@angular/material/form-field";
import { MatExpansionModule } from "@angular/material/expansion";
import { MatBadge } from "@angular/material/badge";
import { MatButtonModule } from "@angular/material/button";
import { MatIcon } from "@angular/material/icon";
import { MatProgressSpinner } from "@angular/material/progress-spinner";
import { MatDialog } from "@angular/material/dialog";
import { MetaTagService } from "../../services/meta-tag.service";
import { AppSettingsService } from "../../services/app-settings.service";
import { AccountPreferencesService } from "../../services/account-preferences.service";
import { MatSlideToggleModule } from "@angular/material/slide-toggle";
import { MatSelectModule } from "@angular/material/select";
import { MatButtonToggleModule } from "@angular/material/button-toggle";
import { LocaleCode } from "../../../db/models/Interfaces";
import { languageCodes } from "../../../scripts/Languages";
import { UiLanguageService } from "../../services/ui-language.service";
import { AgeAssuranceService } from "../../services/age-assurance.service";
import { ContributionStatusNoteComponent } from "../contribution-status-note/contribution-status-note.component";
import { version } from "../../../../package.json";
import { AppUpdateService } from "../../services/app-update.service";
import { Capacitor } from "@capacitor/core";
import { APP_LINKS } from "../../shared/app-links";
import crew from "../../../assets/data/crew.json";
import { hasGlobalPrivacyControl } from "../../startup/analytics-choice";
import { AnalyticsService } from "../../services/analytics.service";
import { UsersService } from "../../services/firebase/firestore/users.service";
import { UserAccountPrivacy } from "../../../db/schemas/UserSchema";
import {
  profileAccessFieldsForPrivacy,
  profileAccessNeedsUnification,
  unifiedProfilePrivacy,
} from "../../../db/utils/profile-access";
import {
  FirebaseAppCheckService,
  FirebaseAppCheckStatus,
} from "../../services/firebase/app-check.service";
import type {
  TemperatureUnitPreference,
} from "../../weather/weather-temperature";
import { AgeAssuranceStatusCardComponent } from "../age-assurance-status-card/age-assurance-status-card.component";
import { NotificationSettingsComponent } from "../notification-settings/notification-settings.component";
import { LocationAccessService } from "../../services/location-access.service";
import { LocationAccessDialogComponent } from "../location-access-dialog/location-access-dialog.component";

import { LocalLegendSettingsComponent } from "../local-legend-settings/local-legend-settings.component";
import { DataExportCardComponent } from "../data-export-card/data-export-card.component";
import { BlockedUsersSettingsComponent } from "../blocked-users-settings/blocked-users-settings.component";
@Component({
  selector: "app-settings-page",
  templateUrl: "./settings-page.component.html",
  styleUrls: ["./settings-page.component.scss"],
  imports: [
    DataExportCardComponent,
    LocalLegendSettingsComponent,
    BlockedUsersSettingsComponent,
    MatButtonModule,
    MatIcon,
    MatBadge,
    EditProfileComponent,
    MatFormField,
    MatLabel,
    MatInput,
    MatSuffix,
    MatTooltip,
    MatHint,
    FormsModule,
    MatProgressSpinner,
    MatSlideToggleModule,
    MatSelectModule,
    MatButtonToggleModule,
    MatExpansionModule,
    RouterLink,
    ContributionStatusNoteComponent,
    AgeAssuranceStatusCardComponent,
    NotificationSettingsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    ngSkipHydration: "true",
    "(window:beforeunload)": "onBeforeUnload($event)",
  },
})
export class SettingsPageComponent implements OnInit, HasUnsavedChanges {
  private readonly featureTelemetry = injectFeatureTelemetry(FeatureTelemetryService);

  readonly mapProfiler = injectFeatureTelemetry(MapPerformanceProfilerService);
  readonly appVersion = version;
  /** Native apps: offers the update when the store has a newer build. */
  readonly appUpdate = injectFeatureTelemetry(AppUpdateService);
  readonly externalMedia = injectFeatureTelemetry(ExternalMediaPreferencesService);
  /** Device opt-in to analytics that remember this device; off by default. */
  readonly persistentAnalytics = injectFeatureTelemetry(AnalyticsService).persistentAnalytics;
  /** The visitor's choice to run without any analytics on this device. */
  readonly analyticsSwitchedOff = injectFeatureTelemetry(AnalyticsService).switchedOff;
  readonly globalPrivacyControl = hasGlobalPrivacyControl();
  readonly ageEligibility = injectFeatureTelemetry(AgeEligibilityService);
  private readonly isBrowser = isPlatformBrowser(injectFeatureTelemetry(PLATFORM_ID));
  private readonly changeDetector = injectFeatureTelemetry(ChangeDetectorRef);
  private readonly destroyRef = injectFeatureTelemetry(DestroyRef);
  private readonly auth = injectFeatureTelemetry(AuthenticationService);
  private readonly authUser = toSignal(this.auth.authState$, {
    initialValue: null,
  });

  private readonly hasConsent = injectFeatureTelemetry(ConsentService).hasConsent;

  // authState$ starts with null before Firebase restores the session, so only
  // redirect once the first auth state is known. Before consent, a stored
  // session is pending rather than signed out. SSR never sees the session, so
  // a server redirect would strand signed-in users on the sign-in page.
  private readonly redirectSignedOutVisitor = effect(() => {
    if (!this.isBrowser || !this.hasConsent()) return;
    if (!this.auth.initialAuthStateResolved()) return;
    if (!this.authUser()?.uid) void this.router.navigate(["/account"]);
  });

  async copyMapDiagnostics(): Promise<void> {
    try {
      await navigator.clipboard.writeText(this.mapProfiler.exportCapture());
      this._snackbar.open("Map diagnostics copied", undefined, { duration: 3000 });
    } catch {
      this._snackbar.open("Could not copy diagnostics. Please try again.", undefined, { duration: 5000 });
    }
  }

  readonly reviewPlatform = Capacitor.getPlatform();
  readonly appleReviewUrl = `${APP_LINKS.appleAppStoreUrl}?action=write-review`;
  readonly googleReviewUrl = APP_LINKS.googlePlayStoreUrl;
  readonly crew = crew;
  readonly appCheckStatus = this._appCheckService.status;
  readonly publicProfilePrivacyLabel =
    $localize`:@@settings.profileAccess.public:Public`;
  readonly privateProfilePrivacyLabel =
    $localize`:@@settings.profileAccess.private:Private`;
  @ViewChild("deleteAccountSection")
  deleteAccountSection?: ElementRef<HTMLElement>;
  private readonly _injector = inject(Injector);
  @ViewChild("editProfileComponent") editProfileComponent:
    | EditProfileComponent
    | undefined;

  constructor(
    public authService: AuthenticationService,
    private route: ActivatedRoute,
    private router: Router,
    private _snackbar: MatSnackBar,
    private _metaTagService: MetaTagService,
    public appSettings: AppSettingsService,
    public accountPreferences: AccountPreferencesService,
    private _uiLanguageService: UiLanguageService,
    public ageAssurance: AgeAssuranceService,
    private _analytics: AnalyticsService,
    private _usersService: UsersService,
    private _appCheckService: FirebaseAppCheckService,
    private _dialog: MatDialog,
    public locationAccess: LocationAccessService,
  ) {}

  setAnalytics(enabled: boolean): void {
    if (enabled) void this._analytics.switchOn();
    else void this._analytics.switchOff("analytics_switched_off");
  }

  setPersistentAnalytics(enabled: boolean): void {
    this._analytics.setPersistentAnalytics(enabled);
  }
  languageCodes = languageCodes;

  readonly dismissLabel = $localize`:@@common.dismiss:Dismiss`;

  menuPoints = [
    {
      id: "profile",
      name: $localize`Public profile`,
      icon: "person",
      description: $localize`:@@settings.menu.profile_summary:Display name, bio, photo and links`,
      hasChanges: false,
    },
    {
      id: "account",
      name: $localize`Account`,
      icon: "manage_accounts",
      description: $localize`:@@settings.menu.account_summary:Email, password, privacy and age check`,
      hasChanges: false,
    },
    {
      id: "general",
      name: $localize`General`,
      icon: "settings",
      description: $localize`:@@settings.menu.general_summary:Appearance, language, units, location and media`,
      hasChanges: false,
    },
    {
      id: "notifications",
      name: $localize`:@@settings.notifications.menu:Notifications`,
      icon: "notifications",
      description: $localize`:@@settings.menu.notifications_summary:What PK Spot may notify you about`,
      hasChanges: false,
    },
    {
      id: "about",
      name: $localize`About & Credits`,
      icon: "info",
      description: $localize`:@@settings.menu.about_summary:Version, licences and contributors`,
      hasChanges: false,
    },
  ];

  selectedPoint: string = "profile";
  /** Narrow layouts show either the section list or one open section. */
  readonly sectionOpen = signal(false);

  hasChanges: boolean = false;

  appCheckStatusLabel(status: FirebaseAppCheckStatus): string {
    switch (status.state) {
      case "ready":
        return $localize`:@@settings.app_check.status.ready:Verified`;
      case "failed":
        return $localize`:@@settings.app_check.status.failed:Failed`;
      case "initializing":
        return $localize`:@@settings.app_check.status.initializing:Checking`;
      case "skipped":
        return $localize`:@@settings.app_check.status.skipped:Skipped`;
      case "idle":
      default:
        return $localize`:@@settings.app_check.status.idle:Not checked`;
    }
  }

  appCheckDetail(status: FirebaseAppCheckStatus): string {
    if (status.message) {
      return status.message;
    }

    if (status.state === "ready") {
      return $localize`:@@settings.app_check.detail.ready:App verification works on this device.`;
    }

    if (status.state === "failed") {
      return $localize`:@@settings.app_check.detail.failed:App Check is not enforced yet, so the app can continue loading while this is tested.`;
    }

    return $localize`:@@settings.app_check.detail.default:App Check status is shown here for release testing.`;
  }

  locationAccessLabel(): string {
    switch (this.locationAccess.mode()) {
      case "on":
        return $localize`:@@locationAccess.status.on:On while using the app`;
      case "temporary":
        return $localize`:@@locationAccess.status.temporary:On temporarily`;
      default:
        return $localize`:@@locationAccess.status.off:Off`;
    }
  }

  manageLocationAccess(): void {
    this._dialog.open(LocationAccessDialogComponent, {
      maxWidth: "min(420px, 92vw)",
      panelClass: "reading-width-dialog",
    });
  }

  async disableLocationAccess(): Promise<void> {
    await this.locationAccess.disable();
  }

  emailAddress?: string;
  newEmailAddress: string = "";
  emailChangePassword: string = "";
  isChangingEmail: boolean = false;

  currentPassword: string = "";
  newPassword: string = "";
  confirmNewPassword: string = "";
  isChangingPassword: boolean = false;

  trackOutboundLinkClick(
    linkType: string,
    url: string,
    ctaLabel: string,
  ): void {
    this._analytics.trackOutboundLinkClick(
      "settings_page",
      linkType,
      url,
      ctaLabel,
    );
  }

  deleteAccountPassword: string = "";
  isDeletingAccount: boolean = false;
  showDeleteConfirmation: boolean = false;

  isEmailExpanded: boolean = false;
  isPasswordExpanded: boolean = false;

  profilePrivacy: UserAccountPrivacy = "private";
  publicSearch = false;
  savedProfilePrivacy: UserAccountPrivacy = "private";
  savedPublicSearch = false;
  /** "Show me on the leaderboard"; off unless switched on. */
  leaderboardOptIn = false;
  savedLeaderboardOptIn = false;
  profileAccessNeedsNormalization = false;
  isSavingProfileAccess: boolean = false;

  get hasProfileAccessChanges(): boolean {
    return (
      this.profilePrivacy !== this.savedProfilePrivacy ||
      this.publicSearch !== this.savedPublicSearch ||
      this.leaderboardOptIn !== this.savedLeaderboardOptIn ||
      this.profileAccessNeedsNormalization
    );
  }

  /**
   * New 18+ actions are paused (restricted IP or GPS region, usually
   * travel): a profile that is already public stays public and editable,
   * but a private one cannot be made public, and search discovery cannot be
   * newly turned on. Going private always works.
   */
  get adultActionsPaused(): boolean {
    return this.ageEligibility.adultActionsPaused();
  }

  readonly adultActionsPausedText = adultActionsPausedText();

  get canSelectPublicProfile(): boolean {
    if (!this.ageAssurance.hasAdultFeatureEligibility()) return false;
    return (
      !this.adultActionsPaused ||
      this.authService.user.data?.data?.public_profile_enabled === true
    );
  }

  get canEnablePublicSearch(): boolean {
    return (
      this.canSelectPublicProfile &&
      this.profilePrivacy === "public" &&
      (!this.adultActionsPaused ||
        this.authService.user.data?.data?.public_search === true)
    );
  }

  get isOAuthUser(): boolean {
    const providerId = this.authService.user.providerId;
    // If providerId is missing or is 'password', it's not an OAuth user
    if (!providerId || providerId === "password") {
      return false;
    }
    // Otherwise (google.com, apple.com, etc.), it is an OAuth user
    return true;
  }

  get providerDisplayName(): string {
    const providerId = this.authService.user.providerId;
    if (providerId === "google.com") return "Google";
    if (providerId === "apple.com") return "Apple";
    return "";
  }

  ngOnInit(): void {
    // Account deletion may reauthenticate through a provider popup.
    this.authService.preparePopupSignIn();
    this._metaTagService.setStaticPageMetaTags(
      $localize`Settings`,
      $localize`Manage your profile and account settings.`
    );
    // Account settings are private; keep them out of search results.
    this._metaTagService.setRobotsContent("noindex,nofollow");

    let resumeVerification = this.route.snapshot.queryParamMap.get("oneid") === "return";
    this.emailAddress = this.authService?.user?.email || "";
    this.authService.authState$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((user) => {
        this.emailAddress = user?.email;
        if (user?.uid && resumeVerification) {
          resumeVerification = false;
          this._dialog.open(AdultVerificationDialogComponent);
        }
        this.syncProfileAccessSettings();
        // authState$ re-emits the same mutated user object when the profile
        // loads, so no signal changes. Mark the OnPush view for the new fields.
        this.changeDetector.markForCheck();
      });

    // `?delete=1` (from the under-13 notice) opens the account deletion
    // confirmation directly. Opening the section rewrites the URL without
    // the parameter, so a reload does not reopen it.
    this.route.queryParamMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        if (params.get("delete") !== "1") return;
        void this.openMenuPoint("account").then(() => this.openDeleteConfirmation());
      });

    // The component is reused between /settings/:tab URLs, so browser Back
    // and Forward only change the param; follow it instead of the snapshot.
    this.route.paramMap
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe((params) => {
        const tab = params.get("tab") || "";
        if (tab && (tab !== this.selectedPoint || !this.sectionOpen())) {
          void this.openMenuPoint(tab).then(() =>
            this.changeDetector.markForCheck(),
          );
        }
      });
  }

  /** Closing or reloading the tab with unsaved edits gets the browser's own prompt. */
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.menuPoints[0].hasChanges) event.preventDefault();
  }

  /**
   * Profile edits are drafts until saved. Leaving the profile section or the
   * page asks first, so edits are never lost silently.
   */
  async confirmLeave(): Promise<boolean> {
    if (!this.menuPoints[0].hasChanges) return true;
    const discard = await confirmDiscardChanges(this._dialog);
    if (discard) {
      // The profile form stays mounted while hidden, so restore its saved
      // values too; otherwise the discarded draft returns with the section.
      this.editProfileComponent?.discardChanges();
      this.menuPoints[0].hasChanges = false;
      this.updateChanges();
      this.changeDetector.markForCheck();
    }
    return discard;
  }

  async openMenuPoint(pointId: string) {
    // Check if this point id exists
    const point = this.menuPoints.find((menuPoint) => menuPoint.id === pointId);
    if (
      point &&
      pointId !== this.selectedPoint &&
      this.selectedPoint === "profile" &&
      !(await this.confirmLeave())
    ) {
      return;
    }
    if (point) {
      this.selectedPoint = pointId;
      this.sectionOpen.set(true);
      this.updateURL(pointId);

      this._metaTagService.setStaticPageMetaTags(
        $localize`Settings - ` + point.name,
        $localize`Manage your ${point.name} settings.`
      );
      this._metaTagService.setRobotsContent("noindex,nofollow");
    }
    // else do nothing
  }

  updateURL(selectedPoint: string) {
    this.router.navigate(["/settings", selectedPoint]);
  }

  get currentUiLocale(): LocaleCode {
    return this._uiLanguageService.currentUiLocale;
  }

  changeLanguage() {
    this._uiLanguageService.changeLanguage();
  }

  setTemperatureUnit(unit: TemperatureUnitPreference): void {
    void this.accountPreferences.setTemperatureUnit(unit).catch((error) => {
      console.error("Error saving temperature unit:", error);
      this._snackbar.open(
        $localize`:@@settings.temperature.save_error:Could not save temperature preference.`,
        "OK",
        { duration: 5000 },
      );
    });
  }

  syncProfileAccessSettings() {
    const userData = this.authService.user.data?.data;
    const fields = {
      account_privacy: userData?.account_privacy ?? "public",
      profile_visibility: userData?.profile_visibility ?? "public",
      public_profile_enabled: userData?.public_profile_enabled === true,
      public_search: userData?.public_search === true,
    } as const;
    const storedPrivacy = unifiedProfilePrivacy(
      fields.account_privacy,
      fields.profile_visibility,
      fields.public_profile_enabled,
    );
    this.profilePrivacy = this.canSelectPublicProfile ? storedPrivacy : "private";
    this.publicSearch = this.profilePrivacy === "public" && fields.public_search;
    this.profileAccessNeedsNormalization =
      storedPrivacy !== this.profilePrivacy ||
      profileAccessNeedsUnification(fields);
    this.savedProfilePrivacy = this.profilePrivacy;
    this.savedPublicSearch = this.publicSearch;
    this.leaderboardOptIn = userData?.leaderboard_opt_in === true;
    this.savedLeaderboardOptIn = this.leaderboardOptIn;
  }

  /** The leaderboard shows name and picture publicly: the same 18+ rule as a public profile. */
  get canJoinLeaderboard(): boolean {
    return this.canSelectPublicProfile || this.leaderboardOptIn;
  }

  setLeaderboardOptIn(enabled: boolean): void {
    this.leaderboardOptIn = enabled && this.canSelectPublicProfile;
  }

  setProfilePrivacy(privacy: UserAccountPrivacy): void {
    if (privacy === "public" && !this.canSelectPublicProfile) {
      return;
    }
    this.profilePrivacy = privacy;
    if (privacy === "private") {
      this.publicSearch = false;
    }
  }

  setPublicSearch(enabled: boolean): void {
    this.publicSearch = enabled && this.canEnablePublicSearch;
  }

  saveProfileAccessSettings() {
    const userId = this.authService.user.uid;
    if (!userId || !this.hasProfileAccessChanges) {
      return;
    }

    this.profilePrivacy = this.canSelectPublicProfile
      ? this.profilePrivacy
      : "private";
    const profileAccess = profileAccessFieldsForPrivacy(
      this.profilePrivacy,
      this.publicSearch,
    );
    this.isSavingProfileAccess = true;
    // Only a changed switch is written: the field is age-gated in the rules.
    const leaderboardChange =
      this.leaderboardOptIn !== this.savedLeaderboardOptIn
        ? { leaderboard_opt_in: this.leaderboardOptIn }
        : {};
    this._usersService
      .updateUser(userId, {
        ...profileAccess,
        ...leaderboardChange,
      })
      .then(() => {
        const currentUser = this.authService.user.data;
        const currentUserData = currentUser?.data;
        if (currentUserData) {
          Object.assign(currentUserData, profileAccess, leaderboardChange);
          currentUser.setUserData(currentUserData);
        }
        this.savedProfilePrivacy = this.profilePrivacy;
        this.savedPublicSearch = this.publicSearch;
        this.savedLeaderboardOptIn = this.leaderboardOptIn;
        this.profileAccessNeedsNormalization = false;
        this._snackbar.open($localize`Profile access saved`, "OK", {
          duration: 3000,
        });
        this.authService.refetchUserData();
      })
      .catch((error) => {
        console.error("Error saving profile access settings:", error);
        this._snackbar.open(
          $localize`Error saving profile access settings.`,
          "OK",
          { duration: 5000 }
        );
      })
      .finally(() => {
        this.isSavingProfileAccess = false;
      });
  }

  logOut() {
    this.authService
      .logUserOut()
      .then(() => {
        this._snackbar.open(
          $localize`You were successfully signed out!`,
          "OK",
          {
            duration: 2000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          }
        );
        this.router.navigate(["/account"]);
      })
      .catch(() => {
        this._snackbar.open(
          $localize`Error, there was a problem signing out!`,
          this.dismissLabel,
          {
            duration: 5000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          }
        );
      });
  }

  verifyUserEmailAddress() {
    if (this.authService?.user?.emailVerified === true) {
      return;
    }

    this.authService.resendVerificationEmail().then(
      () => {
        this._snackbar.open(
          $localize`:@@settings.verification_resent:Verification email sent again.`,
          this.dismissLabel,
          {
            duration: 3000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          }
        );
      },
      (err) => {
        console.error("There was an error sending the E-mail verification");
      }
    );
  }

  changeEmailAddress() {
    if (!this.newEmailAddress || !this.emailChangePassword) {
      this._snackbar.open($localize`Please fill in all fields`, "OK", {
        duration: 3000,
      });
      return;
    }

    this.isChangingEmail = true;
    this.authService
      .changeEmail(this.newEmailAddress, this.emailChangePassword)
      .then(() => {
        this._snackbar.open(
          $localize`Email changed successfully. Please verify your new email.`,
          "OK",
          { duration: 5000 }
        );
        this.newEmailAddress = "";
        this.emailChangePassword = "";
        this.isEmailExpanded = false;
      })
      .catch((err) => {
        console.error("Error changing email:", err);
        let message = $localize`Error changing email. Please check your password.`;
        if (err.code === "auth/wrong-password") {
          message = $localize`Incorrect password. Please try again.`;
        } else if (err.code === "auth/invalid-email") {
          message = $localize`Invalid email address.`;
        } else if (err.code === "auth/email-already-in-use") {
          message = $localize`This email is already in use.`;
        }
        this._snackbar.open(message, "OK", { duration: 5000 });
      })
      .finally(() => {
        this.isChangingEmail = false;
        // OnPush: the form state changed after an async call.
        this.changeDetector.markForCheck();
      });
  }

  changePassword() {
    if (
      !this.currentPassword ||
      !this.newPassword ||
      !this.confirmNewPassword
    ) {
      this._snackbar.open($localize`Please fill in all fields`, "OK", {
        duration: 3000,
      });
      return;
    }

    if (this.newPassword !== this.confirmNewPassword) {
      this._snackbar.open($localize`New passwords do not match`, "OK", {
        duration: 3000,
      });
      return;
    }

    if (this.newPassword.length < 6) {
      this._snackbar.open(
        $localize`Password must be at least 6 characters`,
        "OK",
        { duration: 3000 }
      );
      return;
    }

    this.isChangingPassword = true;
    this.authService
      .changePassword(this.currentPassword, this.newPassword)
      .then(() => {
        this._snackbar.open($localize`Password changed successfully`, "OK", {
          duration: 5000,
        });
        this.currentPassword = "";
        this.newPassword = "";
        this.confirmNewPassword = "";
        this.isPasswordExpanded = false;
      })
      .catch((err) => {
        console.error("Error changing password:", err);
        let message = $localize`Error changing password. Please try again.`;
        if (err.code === "auth/wrong-password") {
          message = $localize`Current password is incorrect.`;
        } else if (err.code === "auth/weak-password") {
          message = $localize`New password is too weak.`;
        }
        this._snackbar.open(message, "OK", { duration: 5000 });
      })
      .finally(() => {
        this.isChangingPassword = false;
        // OnPush: the form state changed after an async call.
        this.changeDetector.markForCheck();
      });
  }

  confirmDeleteAccount() {
    this.showDeleteConfirmation = true;
  }

  /** Shows the deletion confirmation and scrolls it into view. */
  openDeleteConfirmation(): void {
    this.showDeleteConfirmation = true;
    this.changeDetector.markForCheck();
    afterNextRender(
      () =>
        this.deleteAccountSection?.nativeElement.scrollIntoView({
          behavior: "smooth",
          block: "center",
        }),
      { injector: this._injector },
    );
  }

  cancelDeleteAccount() {
    this.showDeleteConfirmation = false;
    this.deleteAccountPassword = "";
  }

  // Helper to handle the actual deletion call
  private _performDelete(password?: string) {
    this.isDeletingAccount = true;
    this.authService
      .deleteAccount(password)
      .then(() => {
        this._snackbar.open(
          $localize`Your account has been deleted. Goodbye!`,
          "OK",
          { duration: 5000 }
        );
        this.router.navigate(["/"]);
      })
      .catch((err) => {
        console.error("Error deleting account:", err);
        let message = $localize`Error deleting account. Please try again.`;
        if (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential") {
          message = $localize`Incorrect password. Please try again.`;
        } else if (err.code === "auth/requires-recent-login") {
          message = $localize`Security check failed. Please sign in again and try deleting your account.`;
        }
        this._snackbar.open(message, "OK", { duration: 5000 });
      })
      .finally(() => {
        // Keep the confirmation open after a failure, so "try again" means
        // typing the password again, not reopening the form.
        this.isDeletingAccount = false;
        this.deleteAccountPassword = "";
        this.changeDetector.markForCheck();
      });
  }

  deleteAccount() {
    if (this.isOAuthUser) {
      // For OAuth, we need to reauthenticate with the provider
      const providerId = this.authService.user.providerId;
      if (!providerId) return;

      const originalUid = this.authService.user.uid;

      this.isDeletingAccount = true;
      this.authService
        .reauthenticateWithProvider(providerId)
        .then(async () => {
          // Check for UID mismatch using fresh SDK data
          const newUid = await this.authService.getCurrentUserUid();

          if (originalUid && newUid && originalUid !== newUid) {
            console.error(
              `UID Mismatch: Original ${originalUid} vs New ${newUid}`
            );
            this.isDeletingAccount = false;
            this.changeDetector.markForCheck();
            this._snackbar.open(
              $localize`Account mismatch. Please sign in to the correct account.`,
              "OK",
              { duration: 5000 }
            );
            return;
          }

          // Re-auth successful, proceed to delete without password
          this._performDelete();
        })
        .catch((err) => {
          console.error("Re-authentication failed:", err);
          try {
            console.error("Re-auth error details:", JSON.stringify(err));
          } catch (e) {
      this.featureTelemetry.failure("settings-page", "deleteAccount", e);
            console.error("Could not stringify error");
          }

          this.isDeletingAccount = false;
          this.changeDetector.markForCheck();
          this._snackbar.open(
            $localize`Re-authentication failed. Account not deleted.`,
            "OK",
            { duration: 5000 }
          );
        });
      return;
    }

    // Password-based user
    if (!this.deleteAccountPassword) {
      this._snackbar.open($localize`Please enter your password`, "OK", {
        duration: 3000,
      });
      return;
    }

    this._performDelete(this.deleteAccountPassword);
  }

  profileHasChanges(hasChanges: boolean) {
    this.menuPoints[0].hasChanges = hasChanges;
    this.updateChanges();
  }

  updateChanges() {
    for (let point of this.menuPoints) {
      if (point.hasChanges) {
        this.hasChanges = true;
        return;
      }
    }
    this.hasChanges = false;
  }

  saveAllChanges() {
    if (
      this.selectedPoint === "profile" &&
      !this.ageAssurance.canParticipatePublicly()
    ) {
      this._snackbar.open(
        this.ageAssurance.getRestrictionMessage(),
        $localize`Dismiss`,
        { duration: 6000 }
      );
      return;
    }

    // Save all changes in components
    this.editProfileComponent
      ?.saveAllChanges()
      ?.then(() => {
        this._snackbar.open($localize`:@@settings.profile_saved:Profile saved.`, this.dismissLabel, {
          duration: 3000,
          horizontalPosition: "center",
          verticalPosition: "bottom",
        });
        this.menuPoints[0].hasChanges = false;
        this.hasChanges = false;

        // refetch all the userdata since it has changed!
        this.authService.refetchUserData();
      })
      .catch((err) => {
        console.error("Saving settings failed!", err);
        this._snackbar.open(
          $localize`:@@settings.profile_save_failed:Your profile could not be saved. Please try again.`,
          this.dismissLabel,
          {
            duration: 5000,
            horizontalPosition: "center",
            verticalPosition: "bottom",
          }
        );
      });

    // Save all changes here
  }
}
