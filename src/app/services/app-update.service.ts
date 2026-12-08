import { Injectable, PLATFORM_ID, computed, inject, signal } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { MatDialog } from "@angular/material/dialog";
import { MatSnackBar } from "@angular/material/snack-bar";
import { App } from "@capacitor/app";
import { registerPlugin } from "@capacitor/core";
import { APP_LINKS } from "../shared/app-links";
import {
  AppUpdateLevel,
  AppUpdatePlatform,
  AppVersionPolicySchema,
  StoreUpdateAvailability,
  appUpdateLevel,
  parseBuildNumber,
} from "../shared/app-update-policy";
import { FirestoreAdapterService } from "./firebase/firestore-adapter.service";
import { PlatformService } from "./platform.service";

interface NativeAppUpdatePlugin {
  getUpdateInfo(): Promise<{ available: boolean; inProgress: boolean; immediateAllowed: boolean }>;
  startImmediateUpdate(): Promise<{ started: boolean }>;
  openStoreListing(): Promise<void>;
}

/** Android only; iOS opens the App Store page instead. */
const NativeAppUpdate = registerPlugin<NativeAppUpdatePlugin>("AppUpdate");

/** The minimum build the last successful check found this build below. */
export const UPDATE_REQUIRED_BELOW_KEY = "pkspot_update_required_below";
/** The recommended build whose dialog was shown, so it is asked once. */
export const UPDATE_PROMPTED_KEY = "pkspot_update_prompted_build";
/** The latest build whose quiet notice was shown. */
export const UPDATE_NOTICED_KEY = "pkspot_update_noticed_build";

const RESUME_CHECK_INTERVAL_MS = 60 * 60 * 1000;

export interface AppUpdateState {
  level: AppUpdateLevel;
  /** Installed build, when the native app reported one. */
  build?: number;
  policy?: AppVersionPolicySchema;
}

/**
 * Tells the Android and iOS apps when a newer build exists, asks once when an
 * important fix is missing, and stops a build below `minimum_build`. The web
 * app loads the newest version on every reload and never checks.
 */
@Injectable({ providedIn: "root" })
export class AppUpdateService {
  private readonly platform = inject(PlatformService);
  private readonly firestore = inject(FirestoreAdapterService);
  private readonly dialog = inject(MatDialog);
  private readonly snackBar = inject(MatSnackBar);
  private readonly browser = isPlatformBrowser(inject(PLATFORM_ID));

  private readonly _state = signal<AppUpdateState>({ level: "current" });
  readonly state = this._state.asReadonly();
  readonly level = computed(() => this._state().level);
  readonly required = computed(() => this._state().level === "required");
  /** Newer build in the store at any level; Settings offers the update. */
  readonly updateAvailable = computed(() => this._state().level !== "current");

  private started = false;
  private lastCheckMs = 0;
  private checking?: Promise<void>;

  private get appPlatform(): AppUpdatePlatform | null {
    if (!this.browser || !this.platform.isNative()) return null;
    const platform = this.platform.getPlatform();
    return platform === "android" || platform === "ios" ? platform : null;
  }

  /** Checks now and whenever the app comes back after an hour away. */
  start(): void {
    if (this.started || !this.appPlatform) return;
    this.started = true;
    void this.check();
    void App.addListener("appStateChange", ({ isActive }) => {
      if (!isActive || Date.now() - this.lastCheckMs < RESUME_CHECK_INTERVAL_MS) return;
      void this.check();
    }).catch(() => undefined);
  }

  check(): Promise<void> {
    this.checking ??= this.runCheck().finally(() => (this.checking = undefined));
    return this.checking;
  }

  private async runCheck(): Promise<void> {
    const platform = this.appPlatform;
    if (!platform) return;
    this.lastCheckMs = Date.now();
    const build = parseBuildNumber((await App.getInfo().catch(() => undefined))?.build);
    if (build === undefined) return;

    // A build that was required to update stays stopped offline, so going
    // without a connection does not get around it.
    const requiredBelow = Number(readStorage(UPDATE_REQUIRED_BELOW_KEY));
    const wasRequired = Number.isInteger(requiredBelow) && build < requiredBelow;
    if (wasRequired) {
      this._state.set({ level: "required", build, policy: { minimum_build: requiredBelow } });
    }

    let policy: AppVersionPolicySchema | null;
    try {
      policy = await this.firestore.getDocument<AppVersionPolicySchema>(`app_versions/${platform}`);
    } catch (error) {
      console.warn("[AppUpdate] Version policy could not be read", error);
      return;
    }
    const store = await this.storeAvailability(platform);
    let level = appUpdateLevel(build, policy, store);
    // Play could not be asked (offline): a block it confirmed before stands
    // while the policy still requires it.
    const minimum = policy?.minimum_build;
    if (level === "recommended" && store === "unknown" && wasRequired && !!minimum && build < minimum) {
      level = "required";
    }
    this._state.set({ level, build, policy: policy ?? undefined });

    if (level === "required" && minimum) {
      writeStorage(UPDATE_REQUIRED_BELOW_KEY, String(minimum));
    } else {
      removeStorage(UPDATE_REQUIRED_BELOW_KEY);
    }
    if (level !== "required") this.present(level, policy);
  }

  private async storeAvailability(platform: AppUpdatePlatform): Promise<StoreUpdateAvailability> {
    if (platform === "ios") return "available";
    try {
      const info = await NativeAppUpdate.getUpdateInfo();
      return info.available || info.inProgress ? "available" : "unavailable";
    } catch {
      // Not installed from Play (a debug or sideloaded build) or offline.
      return "unknown";
    }
  }

  /** Asks once per recommended build; mentions a newer build once, quietly. */
  private present(level: AppUpdateLevel, policy: AppVersionPolicySchema | null): void {
    if (level === "recommended" && policy?.recommended_build) {
      const key = String(policy.recommended_build);
      if (readStorage(UPDATE_PROMPTED_KEY) === key) return;
      writeStorage(UPDATE_PROMPTED_KEY, key);
      void import("../components/app-update-dialog/app-update-dialog.component").then(
        ({ AppUpdateDialogComponent }) => {
          this.dialog
            .open(AppUpdateDialogComponent, { autoFocus: "dialog", maxWidth: "420px" })
            .afterClosed()
            .subscribe((update) => {
              if (update) void this.update();
            });
        },
      );
      return;
    }
    if (level === "available" && policy?.latest_build) {
      const key = String(policy.latest_build);
      if (readStorage(UPDATE_NOTICED_KEY) === key) return;
      writeStorage(UPDATE_NOTICED_KEY, key);
      this.snackBar
        .open(
          $localize`:@@app_update.available_notice:A new version of PK Spot is available.`,
          $localize`:@@app_update.update_action:Update`,
          { duration: 8000 },
        )
        .onAction()
        .subscribe(() => void this.update());
    }
  }

  /**
   * Android runs Google Play's update inside the app when it can, otherwise
   * opens the Play Store; iOS opens the App Store page.
   */
  async update(): Promise<void> {
    const platform = this.appPlatform;
    if (platform === "ios") {
      window.open(APP_LINKS.appleAppStoreUrl, "_blank");
      return;
    }
    if (platform !== "android") return;
    try {
      const { started } = await NativeAppUpdate.startImmediateUpdate();
      if (started) return;
    } catch (error) {
      console.warn("[AppUpdate] In-app update failed, opening Google Play", error);
    }
    await NativeAppUpdate.openStoreListing().catch(() =>
      window.open(APP_LINKS.googlePlayStoreUrl, "_blank"),
    );
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the notice may show again, which is harmless.
  }
}

function removeStorage(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
}
