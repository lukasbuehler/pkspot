import { isPlatformBrowser } from "@angular/common";
import {
  Injectable,
  PLATFORM_ID,
  computed,
  inject,
  signal,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import type {
  DeclaredAgeBand,
  UserAgeDeclarationSchema,
  UserAgeEligibilitySchema,
  UserSchema,
} from "../../db/schemas/UserSchema";
import {
  AgeEligibilityDecision,
  hasAdultFeatureEligibility,
  hasVerifiedAdultAgePolicy,
} from "../../db/utils/age-eligibility";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { AnalyticsService } from "./analytics.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";

interface EligibilityResponse {
  self_declaration_enabled: boolean;
  eligibility: AgeEligibilityDecision;
}

export type SetAgeDeclarationResult =
  | (EligibilityResponse & {
      ok: true;
      change: "initial" | "up" | "down" | "same";
      declaration: { band: DeclaredAgeBand; declared_at_raw_ms: number };
    })
  | { ok: false; reason: "cooldown"; retry_at_ms: number };

const AUTO_REFRESH_MS = 30 * 60 * 1000;

/** Why a gated 18+ feature is unavailable, for one explanation in the UI. */
export type AdultFeatureGate =
  | "available"
  | "no_declaration"
  | "minor"
  | "app_required"
  | "region"
  | "platform"
  | "unavailable";

/**
 * Self-declared age bands and the server's 18+ decision for the signed-in
 * user. Functions decide; this service sends evidence, keeps the latest
 * answer and explains it. Nothing here grants access on its own.
 */
@Injectable({ providedIn: "root" })
export class AgeEligibilityService {
  private readonly functions = inject(FunctionsAdapterService);
  private readonly auth = inject(AuthenticationService);
  private readonly regionSignals = inject(AgeRegionSignalsService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly analytics = inject(AnalyticsService);

  /** The auth service re-emits the same object, so every emission counts. */
  private readonly authState = toSignal(this.auth.authState$, {
    initialValue: this.auth.authState$.value,
    equal: () => false,
  });
  private readonly response = signal<
    (EligibilityResponse & { uid: string }) | null
  >(null);
  private refreshInFlight: { uid: string; promise: Promise<void> } | null =
    null;
  private lastRefresh: { uid: string; atMs: number } | null = null;
  /** The server reported the switch on during this app session. */
  private enabledForSession = false;

  private readonly userData = computed((): UserSchema | undefined => {
    const state = this.authState();
    return state?.uid ? (state.data?.data ?? undefined) : undefined;
  });

  /** Whether self-declared access is switched on server-side. */
  readonly selfDeclarationEnabled = computed(() => {
    const response = this.response();
    return !!response && response.uid === this.authState()?.uid
      ? response.self_declaration_enabled
      : false;
  });

  readonly declaration = computed(
    (): UserAgeDeclarationSchema | undefined => this.userData()?.age_declaration,
  );

  /**
   * Declared 13–15. Consent-based processing (the persistent analytics
   * opt-in) is not offered, which covers every EU consent age (13–16).
   */
  readonly youngTeen = computed(() => this.declaration()?.band === "13_to_15");

  /** Latest decision: the newest refresh answer, else the stored one. */
  readonly eligibility = computed(
    (): Pick<
      UserAgeEligibilitySchema,
      "adult_features" | "basis" | "reason" | "suspended_by" | "self_declaration_established"
    > | undefined => {
      const response = this.response();
      if (response && response.uid === this.authState()?.uid) {
        return response.eligibility;
      }
      return this.userData()?.age_eligibility;
    },
  );

  /** The one 18+ check for the UI; mirrors Functions. */
  readonly hasAdultFeatures = computed(() => {
    const user = this.userData();
    if (!user) return false;
    return hasAdultFeatureEligibility(
      { ...user, age_eligibility: this.eligibility() as UserAgeEligibilitySchema },
      { selfDeclarationEnabled: this.selfDeclarationEnabled() },
    );
  });

  readonly gate = computed((): AdultFeatureGate => {
    if (this.hasAdultFeatures()) return "available";
    if (!this.userData() || !this.selfDeclarationEnabled()) return "unavailable";
    if (!this.declaration()) return "no_declaration";
    switch (this.eligibility()?.reason) {
      case "minor":
        return "minor";
      case "platform_requirement":
        return "platform";
      case "region_requires_verification":
        return "region";
      case "app_required":
      case "location_signal_missing":
        return "app_required";
      default:
        return this.declaration()?.band === "18_plus" ? "app_required" : "minor";
    }
  });

  /**
   * Automatic refresh on app open, sign-in or web session start. Profile
   * updates re-emit the auth state, so this skips a recent refresh.
   */
  refreshIfStale(): Promise<void> {
    const uid = this.auth.user.uid;
    const last = this.lastRefresh;
    if (uid && last?.uid === uid && Date.now() - last.atMs < AUTO_REFRESH_MS) {
      return Promise.resolve();
    }
    return this.refresh();
  }

  /**
   * Sends fresh location evidence. Call on app open and on web session start;
   * concurrent calls share one request. Failures leave the stored decision.
   */
  refresh(): Promise<void> {
    const uid = this.auth.user.uid;
    if (!uid || !isPlatformBrowser(this.platformId)) return Promise.resolve();
    this.withdrawConsentForYoungTeen(this.declaration()?.band);
    if (this.refreshInFlight?.uid === uid) return this.refreshInFlight.promise;
    this.lastRefresh = { uid, atMs: Date.now() };
    const promise = (async () => {
      try {
        // Location evidence is collected only once the server says
        // self-declared access is on; until then an empty call reports that.
        let result = this.enabledForSession
          ? undefined
          : await this.callRefresh({});
        if (!result || result.self_declaration_enabled) {
          this.enabledForSession = true;
          result = await this.callRefresh(await this.regionSignals.collect());
        }
        if (this.auth.user.uid === uid) this.response.set({ ...result, uid });
      } catch (error) {
        console.warn("[AgeEligibility] Refresh failed", error);
      } finally {
        if (this.refreshInFlight?.uid === uid) this.refreshInFlight = null;
      }
    })();
    this.refreshInFlight = { uid, promise };
    return promise;
  }

  private callRefresh(payload: object): Promise<EligibilityResponse> {
    return this.functions.callAuthenticatedAppChecked<
      object,
      EligibilityResponse
    >("refreshAgeEligibility", payload);
  }

  /**
   * Records a band after the person confirmed it. An upward change inside
   * the cooldown resolves with `ok: false` and the time to try again.
   */
  async declare(band: DeclaredAgeBand): Promise<SetAgeDeclarationResult> {
    const uid = this.auth.user.uid;
    if (!uid) throw new Error("Sign in first.");
    const result = await this.functions.callAuthenticatedAppChecked<
      { band: DeclaredAgeBand; confirmed: true },
      SetAgeDeclarationResult
    >("setAgeDeclaration", { band, confirmed: true });
    if (result.ok) this.withdrawConsentForYoungTeen(result.declaration.band);
    if (result.ok && this.auth.user.uid === uid) {
      this.response.set({
        uid,
        self_declaration_enabled: result.self_declaration_enabled,
        eligibility: result.eligibility,
      });
      // A new or higher band may be accepted right away with fresh signals.
      if (result.change !== "down") void this.refresh();
    }
    return result;
  }

  /** The persistent analytics opt-in is per device; withdraw it here. */
  private withdrawConsentForYoungTeen(band: DeclaredAgeBand | undefined): void {
    if (band === "13_to_15" && this.analytics.persistentAnalytics()) {
      this.analytics.setPersistentAnalytics(false);
    }
  }

  /**
   * Payload addition for a protected action: a self-declared adult sends a
   * fresh signed IP region; verified adults send nothing extra.
   */
  async actionEvidence(): Promise<{ ipToken?: string }> {
    const user = this.userData();
    if (
      !user ||
      !this.selfDeclarationEnabled() ||
      hasVerifiedAdultAgePolicy(user.age_policy)
    ) {
      return {};
    }
    const ipToken = await this.regionSignals.ipToken();
    return ipToken ? { ipToken } : {};
  }
}
