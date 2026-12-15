import { AgeVerificationProvider } from "../../environments/age-verification";
import { normalizeUiLocale } from "../config/ui-locales";
import { hasApprovedOneIdAdultPolicy } from "../../db/utils/external-age-policy";
import { FeatureTelemetryService } from "./feature-telemetry.service";
import { AgeEligibilityService } from "./age-eligibility.service";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { Injectable, Injector, inject, signal, LOCALE_ID } from "@angular/core";
import { isPlatformBrowser } from "@angular/common";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { nativeAgeAssurancePlugin } from "./native-age-assurance-plugin";
import { PLATFORM_ID } from "@angular/core";
import {
  AgeParticipationState,
  AgeAssuranceConfidence,
  AgeEvidenceStrength,
  PkSpotAgeBand,
} from "../../db/schemas/UserSchema";
import {
  PlatformAgeSignal,
  isAgeParticipationAllowed,
} from "./age-policy";
import { AuthenticationService } from "./firebase/authentication.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";
import { environment } from "../../environments/environment.default";
import {
  ageBandForRange,
  suggestedAgeBand,
} from "../../db/utils/age-eligibility";
import {
  DeviceAppleAgeRange,
  writeDeviceAppleAgeRange,
} from "./device-age-range";

/**
 * The current significant change (Texas Bus. & Com. Code s. 121.053). Change
 * the id only for a new significant change: Apple then asks parents again.
 */
const SIGNIFICANT_CHANGE_UPDATE_ID = "2026-12-age-ranges-terms-8";

interface AgeAssurancePlugin {
  getAgeSignal(): Promise<PlatformAgeSignal>;
  getAppleAttestKey(input: { uid: string }): Promise<{ keyId: string }>;
  getBoundAppleAgeSignal(input: { uid: string; challengeId: string; challengeNonce: string; keyRegistered: boolean }): Promise<{
    signal: PlatformAgeSignal; keyId: string; payload: string; proof: string;
    /** StoreKit's signed app transaction, only for an Apple range under 18. */
    appTransaction?: string;
  }>;
  getBoundAgeSignal(input: {
    uid: string;
    challengeId: string;
    challengeNonce: string;
  }): Promise<{
    signal: PlatformAgeSignal;
    integrityToken: string;
  }>;
  openVerificationBrowser(input: {url: string}): Promise<void>;
  requestSignificantChangeApproval(input: {
    updateId: string;
    description: string;
    askAgain?: boolean;
  }): Promise<{ status: string }>;
  openPlayStoreListing(): Promise<void>;
}

interface UpdateAgePolicyV2Request {
  signal: Record<string, unknown>;
}

interface BeginAgeAssuranceResponse {
  challenge_id: string;
  challenge_nonce: string;
  platform: "android";
}

interface UpdateAgePolicyV3Request {
  challenge_id: string;
  challenge_nonce: string;
  integrity_token: string;
  signal: Record<string, unknown>;
  install_id?: string;
}

interface UpdateAgePolicyResponse {
  ok: true;
  participation_state: AgeParticipationState;
  adult_eligibility: "verified" | "not_verified";
  evidence_strength?: AgeEvidenceStrength;
  age_band?: PkSpotAgeBand;
  confidence?: AgeAssuranceConfidence;
  evaluated_at?: string;
  verified_at?: string;
}

export interface ExternalAgeVerificationAvailability {
  providers: Array<{
    provider: "oneid";
    available: boolean;
    method: "age_check";
  }>;
}

export interface ExternalAgeVerificationAttempt {
  attempt_id: string;
  provider: "oneid";
  verification_url: string;
}

export type ExternalVerificationStatus = "sandbox_verified" | "sandbox_not_verified" | "idle" | "pending" | "processing" | "verified" | "not_verified" | "cancelled" | "expired" | "failed";

/** A lost response does not imply the server stopped. Recover through the status endpoint. */
export async function externalVerificationRequest<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("Verification request timed out"), {code: "deadline-exceeded"})), 20_000);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

export type AgeAssuranceCheckStatus =
  | "idle"
  | "checking"
  | "verified"
  | "self_declared"
  | "guardian_managed"
  | "not_verified"
  | "not_shared"
  | "verification_required"
  | "unavailable"
  | "error";

export interface AgeAssuranceCheckState {
  status: AgeAssuranceCheckStatus;
  uid?: string;
  platform?: "android" | "ios";
  checkedAt?: string;
  errorCode?: number | string;
}

interface SyncedAgePolicy {
  signal: PlatformAgeSignal;
  response: UpdateAgePolicyResponse;
}

interface NativeSyncInFlight {
  uid: string;
  generation: number;
  promise: Promise<AgeAssuranceCheckState>;
}

const NativeAgeAssurance = nativeAgeAssurancePlugin as AgeAssurancePlugin;

@Injectable({
  providedIn: "root",
})
export class AgeAssuranceService {
  private readonly telemetry = inject(FeatureTelemetryService);
  private readonly _injector = inject(Injector);

  static readonly mockPolicyStateStorageKey = "pkspot.mockAgePolicyState.v1";

  private _functionsAdapter = inject(FunctionsAdapterService);
  private _authService = inject(AuthenticationService);
  private _platformId = inject(PLATFORM_ID);
  private readonly uiLocale = inject(LOCALE_ID);
  private _lastSyncedUid: string | null = null;
  private _syncGeneration = 0;
  private _syncInFlight: NativeSyncInFlight | null = null;
  private _resumeRecheck = false;
  private _lastResumeRecheckMs = 0;
  private readonly _checkState = signal<AgeAssuranceCheckState>({
    status: "idle",
  });

  readonly checkState = this._checkState.asReadonly();

  isProviderEnabled(provider: AgeVerificationProvider): boolean {
    return environment.features.ageVerification[provider];
  }

  async syncNativeAgePolicyForCurrentUser(): Promise<AgeAssuranceCheckState> {
    this._startAndroidResumeRecheck();
    if (!(await this._androidSilentCheckAllowed())) return this._checkState();
    return this._syncNativeAgePolicyForCurrentUser(false);
  }

  /**
   * Google shows its "share your age range?" sheet whenever the app asks and
   * the person has not shared yet. The app therefore asks on its own only
   * when the sheet cannot appear or the law requires the answer: the
   * account already shared a Play age range, or Play says sharing is
   * mandatory for this user. Everyone else is asked only when they tap a
   * button (the age question, Check again, the 18+ confirmation).
   */
  private async _androidSilentCheckAllowed(): Promise<boolean> {
    if (!Capacitor.isNativePlatform() || Capacitor.getPlatform() !== "android") return true;
    if (this._authService.user.data?.data?.age_policy?.source === "android_play_age_signals") return true;
    try {
      return await this._injector.get(AgeRegionSignalsService).googleAgeSharingRequired();
    } catch {
      return false;
    }
  }

  /**
   * A parent can withdraw approval at any time, so on Android the Play age
   * signal is read again when the app resumes, at most hourly, under the
   * same rule as the check at sign-in (see `_androidSilentCheckAllowed`).
   */
  private _startAndroidResumeRecheck(): void {
    if (
      this._resumeRecheck ||
      !Capacitor.isNativePlatform() ||
      Capacitor.getPlatform() !== "android"
    ) {
      return;
    }
    this._resumeRecheck = true;
    void App.addListener("appStateChange", ({ isActive }) => {
      const now = Date.now();
      if (!isActive || now - this._lastResumeRecheckMs < 60 * 60 * 1000) return;
      this._lastResumeRecheckMs = now;
      void this._androidSilentCheckAllowed().then((allowed) => {
        if (allowed) void this.recheckNativeAgePolicyForCurrentUser();
      });
    }).catch(() => (this._resumeRecheck = false));
  }

  async recheckNativeAgePolicyForCurrentUser(): Promise<AgeAssuranceCheckState> {
    return this._syncNativeAgePolicyForCurrentUser(true);
  }

  /**
   * Signed out on iPhone: asks Apple for the age range and keeps only the
   * resulting band on this device. Nothing is sent to PK Spot.
   */
  async requestDeviceAppleAgeRange(): Promise<DeviceAppleAgeRange | undefined> {
    if (!isPlatformBrowser(this._platformId) || Capacitor.getPlatform() !== "ios") {
      return undefined;
    }
    const signal = await NativeAgeAssurance.getAgeSignal();
    if (signal.response !== "shared" && signal.response !== "declined") {
      return undefined;
    }
    const band = suggestedAgeBand({
      age_band: ageBandForRange(
        signal.ageLower ?? undefined,
        signal.ageUpper ?? undefined,
      ),
    });
    const result: DeviceAppleAgeRange = {
      ...(band ? { band } : {}),
      ...(signal.response === "declined" ? { declined: true as const } : {}),
      checked_at_ms: Date.now(),
    };
    writeDeviceAppleAgeRange(result);
    return result;
  }

  /**
   * iPhone: asks for what Apple requires for this release's significant
   * change (age ranges, region checks, new Terms): a parent's approval for a
   * supervised child, or a one-time notice for an adult. The native side
   * asks once per update and does nothing where Apple requires neither.
   * Android needs no code: the change is declared in Play Console.
   */
  /**
   * `askAgain`: the person tapped "Ask a parent again". The iPhone keeps a
   * parent's answer per update and asks only once, so a declined or
   * unanswered request is dropped and Apple asks the parent again.
   */
  async requestSignificantChangeApproval(
    options: { askAgain?: boolean } = {},
  ): Promise<string | undefined> {
    if (!isPlatformBrowser(this._platformId) || Capacitor.getPlatform() !== "ios") {
      return undefined;
    }
    try {
      const { status } = await NativeAgeAssurance.requestSignificantChangeApproval({
        updateId: SIGNIFICANT_CHANGE_UPDATE_ID,
        ...(options.askAgain ? { askAgain: true } : {}),
        // The one text a parent reads before approving or declining, and the
        // text a person sees who acknowledges the update themselves. It names
        // what changed and which data is new, and it must match what ships.
        description: $localize`:@@age.significant_change.description:PK Spot now uses age ranges. It asks each account for an age range (no birth date) and also uses the age range that Apple shares. The lower one applies. Following other members is for ages 16 and up. Public profiles and named leaderboard entries are for ages 18 and up. New data: for accounts under 18, PK Spot keeps a one-way code for this copy of the app, so it can restrict the account if a parent withdraws approval. For ages 18 and up, it checks the approximate region before it opens those features. PK Spot is run by Lukas Bühler and is planned to move to his own company on 1 January 2027 at the earliest. The Terms of Service and Privacy Policy were updated.`,
      });
      // iPhone does not re-send its age signal on its own. A parent's answer
      // the server has not seen yet is sent now, so an approval unblocks.
      const stored =
        this._authService.user.data?.data?.age_policy?.assurance
          ?.significant_change_status;
      if (
        (status === "approved" || status === "declined") &&
        this._authService.user.uid &&
        stored !== status
      ) {
        void this.recheckNativeAgePolicyForCurrentUser();
      }
      return status;
    } catch (error) {
      console.warn("[AgeAssurance] Significant change request failed", error);
      return undefined;
    }
  }

  async openPlayStoreListing(): Promise<void> {
    if (
      !this.isProviderEnabled("google_play") ||
      !Capacitor.isNativePlatform() ||
      Capacitor.getPlatform() !== "android"
    ) {
      return;
    }
    await NativeAgeAssurance.openPlayStoreListing();
  }

  async openOneIdBrowser(url: string): Promise<void> {
    if (!this.isProviderEnabled("oneid")) return;
    return this.telemetry.run("age_verification", "open_provider", () => externalVerificationRequest(
      NativeAgeAssurance.openVerificationBrowser({url})));
  }

  async externalVerificationAvailability(): Promise<ExternalAgeVerificationAvailability> {
    if (!this.isProviderEnabled("oneid")) return { providers: [] };
    return this.telemetry.run("age_verification", "availability", () => externalVerificationRequest(
      this._functionsAdapter.callAuthenticatedAppChecked<Record<string, never>, ExternalAgeVerificationAvailability>("externalAgeVerificationAvailability", {})), false);
  }

  async externalVerificationStatus(): Promise<ExternalVerificationStatus> {
    if (!this.isProviderEnabled("oneid")) return "idle";
    return this.telemetry.run("age_verification", "status", async () => {
      const result = await externalVerificationRequest(this._functionsAdapter.callAuthenticatedAppChecked<Record<string, never>, {status: ExternalVerificationStatus}>("externalAgeVerificationStatus", {}));
      return result.status;
    }, false);
  }

  async beginOneIdAgeVerification(): Promise<ExternalAgeVerificationAttempt> {
    if (!this.isProviderEnabled("oneid")) throw new Error("OneID verification is disabled in this build");
    return this.telemetry.run("age_verification", "beginOneIdAgeVerification", () => externalVerificationRequest(
      this._functionsAdapter.callAuthenticatedAppChecked<{provider: "oneid"; locale: string}, ExternalAgeVerificationAttempt>("beginExternalAgeVerification", {provider: "oneid", locale: normalizeUiLocale(this.uiLocale)})));
  }

  private async _syncNativeAgePolicyForCurrentUser(
    force: boolean,
  ): Promise<AgeAssuranceCheckState> {
    const uid = this._authService.user.uid;
    if (!uid) {
      this._invalidateSyncInFlight();
      this._lastSyncedUid = null;
      if (this._checkState().uid !== undefined) {
        this._checkState.set({ status: "idle" });
      }
      return this._checkState();
    }
    if (!Capacitor.isNativePlatform()) {
      return this._checkState();
    }

    const platform = Capacitor.getPlatform();
    if (platform !== "android" && platform !== "ios") {
      return this._checkState();
    }

    if (!this.isProviderEnabled(platform === "android" ? "google_play" : "apple")) {
      return this._checkState();
    }

    if (this._checkState().uid !== uid) {
      this._invalidateSyncInFlight();
      this._lastSyncedUid = null;
      this._checkState.set({ status: "idle", uid, platform });
    }

    if (!force && this._lastSyncedUid === uid) {
      return this._checkState();
    }

    if (this._syncInFlight?.uid === uid) {
      return this._syncInFlight.promise;
    }

    // Apple's Declared Age Range API may present system UI. Never invoke it
    // from automatic startup synchronization; iOS requests must follow a
    // user-initiated explanation and confirmation in account settings.
    if (!force && platform === "ios") {
      return this._checkState();
    }

    this._checkState.set({ status: "checking", uid, platform });
    const generation = this._syncGeneration;
    const promise = this.telemetry.run("age_verification", "native_sync", () => this._performNativeSync(uid, platform));
    this._syncInFlight = { uid, generation, promise };
    try {
      const state = await promise;
      if (!this._isCurrentSync(uid, generation)) {
        return this._checkState();
      }
      this._checkState.set(state);
      if (state.status !== "error") {
        this._lastSyncedUid = uid;
      }
      return state;
    } catch (error) {
      if (!this._isCurrentSync(uid, generation)) {
        return this._checkState();
      }
      console.warn("[AgeAssurance] Failed to sync native age policy", error);
      const errorStatus = (error as { status?: unknown } | null)?.status;
      const state: AgeAssuranceCheckState = {
        status: "error",
        uid,
        platform,
        ...(typeof errorStatus === "string" ? { errorCode: errorStatus } : {}),
      };
      this._checkState.set(state);
      return state;
    } finally {
      if (this._isCurrentSync(uid, generation)) {
        this._syncInFlight = null;
      }
    }
  }

  private _invalidateSyncInFlight(): void {
    this._syncGeneration += 1;
    this._syncInFlight = null;
  }

  private _isCurrentSync(uid: string, generation: number): boolean {
    return (
      this._syncGeneration === generation &&
      this._authService.user.uid === uid
    );
  }

  private async _performNativeSync(
    uid: string,
    platform: "android" | "ios",
  ): Promise<AgeAssuranceCheckState> {
    const synced =
      platform === "android"
        ? await this._syncRequestBoundAndroidPolicy(uid)
        : await this._syncRequestBoundApplePolicy(uid);
    return this._checkStateForResult(uid, platform, synced);
  }

  private async _syncRequestBoundApplePolicy(uid: string): Promise<SyncedAgePolicy> {
    const key = await NativeAgeAssurance.getAppleAttestKey({ uid });
    const challenge = await this._functionsAdapter.callAuthenticatedAppChecked<
      { key_id: string }, { challenge_id: string; challenge_nonce: string; key_registered: boolean }
    >("beginAppleAgeAssurance", { key_id: key.keyId });
    const bound = await NativeAgeAssurance.getBoundAppleAgeSignal({ uid,
      challengeId: challenge.challenge_id, challengeNonce: challenge.challenge_nonce,
      keyRegistered: challenge.key_registered });
    const response = await this._functionsAdapter.callAuthenticatedAppChecked<
      { key_id: string; payload: string; proof: string; app_transaction?: string }, UpdateAgePolicyResponse
    >("finishAppleAgeAssurance", { key_id: bound.keyId, payload: bound.payload, proof: bound.proof,
      // Lets the server match a parent's withdrawn approval to this account.
      ...(bound.appTransaction ? { app_transaction: bound.appTransaction } : {}) });
    return { signal: bound.signal, response };
  }

  private async _syncRequestBoundAndroidPolicy(
    uid: string,
  ): Promise<SyncedAgePolicy> {
    const challenge =
      await this._functionsAdapter.callAuthenticatedAppChecked<
        Record<string, never>,
        BeginAgeAssuranceResponse
      >("beginAgeAssuranceV3", {});
    const bound = await NativeAgeAssurance.getBoundAgeSignal({
      uid,
      challengeId: challenge.challenge_id,
      challengeNonce: challenge.challenge_nonce,
    });

    const response =
      await this._functionsAdapter.callAuthenticatedAppChecked<
        UpdateAgePolicyV3Request,
        UpdateAgePolicyResponse
      >("updateAgePolicyV3", {
        challenge_id: challenge.challenge_id,
        challenge_nonce: challenge.challenge_nonce,
        integrity_token: bound.integrityToken,
        signal: this._sanitizeSignalForFunction(bound.signal),
        // Play's install ID, present for supervised accounts: lets the server
        // match a parent's withdrawn approval to this account.
        ...(bound.signal.installId ? { install_id: bound.signal.installId } : {}),
      });
    return { signal: bound.signal, response };
  }

  private async _syncUnboundCompatibilityPolicy(
    signal: PlatformAgeSignal,
  ): Promise<SyncedAgePolicy> {
    const response =
      await this._functionsAdapter.callAuthenticatedAppChecked<
        UpdateAgePolicyV2Request,
        UpdateAgePolicyResponse
      >("updateAgePolicyV2", {
        signal: this._sanitizeSignalForFunction(signal),
      });
    return { signal, response };
  }

  canParticipatePublicly(): boolean {
    const mockState = this._getMockPolicyState();
    if (mockState) {
      return isAgeParticipationAllowed(mockState);
    }

    const state =
      this._authService.user.data?.data?.age_policy?.participation_state;
    return isAgeParticipationAllowed(state);
  }

  hasVerifiedAdultEligibility(): boolean {
    // A completed external fallback can supersede an earlier unavailable native check.
    if (hasApprovedOneIdAdultPolicy(this._authService.user.data?.data?.age_policy)) return true;
    const checkState = this._checkState();
    if (checkState.uid === this._authService.user.uid) {
      if (checkState.status === "verified") {
        return true;
      }
      if (
        checkState.status !== "idle" &&
        checkState.status !== "checking" &&
        checkState.status !== "error"
      ) {
        return false;
      }
    }

    const policy = this._authService.user.data?.data?.age_policy;
    const assurance = policy?.assurance;
    const strongEvidence =
      assurance?.evidence_strength === "independently_checked" ||
      assurance?.evidence_strength === "verified_identity";
    return policy?.adult_eligibility === "verified" &&
      policy.age_band === "18_plus" &&
      assurance?.status === "active" && typeof assurance.approval_basis === "string" &&
      (assurance.client_integrity === "play_integrity_request_bound" ||
        hasApprovedOneIdAdultPolicy(policy) ||
        (assurance.client_integrity === "apple_app_attest_request_bound" && strongEvidence));
  }

  /**
   * The 18+ check for features (public profile, community events and
   * sessions): the shared rule Functions apply, covering verified evidence
   * and server-accepted self-declarations.
   */
  hasAdultFeatureEligibility(): boolean {
    // Resolved on use: the self-declared path is separate from the platform
    // assurance flows this service owns.
    return this._injector.get(AgeEligibilityService).hasAdultFeatures();
  }

  adultEvidenceStrength(): AgeEvidenceStrength {
    return (
      this._authService.user.data?.data?.age_policy?.assurance
        ?.evidence_strength ?? "unknown"
    );
  }

  getRestrictionMessage(): string {
    return $localize`Public contributions are unavailable for this account right now. You can still browse spots and manage private saved or visited spots.`;
  }

  getContributionStatusMessage(): string {
    return $localize`Public contributions are unavailable for this account right now. You can still browse spots and manage private saved or visited spots. Depending on the app store age-safety signal, parent or guardian consent may be needed before public contributions are available.`;
  }

  private _checkStateForResult(
    uid: string,
    platform: "android" | "ios",
    { signal, response }: SyncedAgePolicy,
  ): AgeAssuranceCheckState {
    const checkedAt = response.evaluated_at ?? new Date().toISOString();
    const base = { uid, platform, checkedAt } as const;

    if (response.adult_eligibility === "verified") {
      return { ...base, status: "verified" };
    }
    if (signal.ageSignalsStatus === "verification_required") {
      return { ...base, status: "verification_required" };
    }
    if (
      signal.ageSignalsStatus === "not_shared" ||
      signal.response === "declined"
    ) {
      return { ...base, status: "not_shared" };
    }
    if (!signal.available || signal.response === "unavailable") {
      return {
        ...base,
        status: "unavailable",
        ...(signal.errorCode !== undefined
          ? { errorCode: signal.errorCode }
          : {}),
      };
    }
    if (signal.ageRangeSource === "tier_a") {
      return { ...base, status: "self_declared" };
    }
    if (signal.ageRangeSource === "tier_b") {
      return { ...base, status: "guardian_managed" };
    }
    return { ...base, status: "not_verified" };
  }

  private _sanitizeSignalForFunction(
    signal: PlatformAgeSignal,
  ): Record<string, unknown> {
    return {
      platform: signal.platform,
      source: signal.source,
      available: signal.available,
      userStatus: signal.userStatus,
      ageLower: signal.ageLower,
      ageUpper: signal.ageUpper,
      isEligibleForAgeFeatures: signal.isEligibleForAgeFeatures,
      response: signal.response,
      ageSignalsStatus: signal.ageSignalsStatus,
      ageRangeSource: signal.ageRangeSource,
      ageRangeDeclaration: signal.ageRangeDeclaration,
      significantChangeStatus: signal.significantChangeStatus,
      requiredRegulatoryFeatures: signal.requiredRegulatoryFeatures,
      errorCode: signal.errorCode,
    };
  }

  private _getMockPolicyState(): AgeParticipationState | null {
    if (environment.production || !isPlatformBrowser(this._platformId)) {
      return null;
    }

    const raw = localStorage.getItem(
      AgeAssuranceService.mockPolicyStateStorageKey,
    );
    if (!raw) {
      return null;
    }

    const allowedStates: AgeParticipationState[] = [
      "allowed",
      "read_only_age_restricted",
      "needs_age_signal",
      "needs_parental_consent",
      "age_signal_declined_required",
      "platform_signal_unavailable",
    ];
    return allowedStates.includes(raw as AgeParticipationState)
      ? (raw as AgeParticipationState)
      : null;
  }
}
