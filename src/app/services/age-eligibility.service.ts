import { isPlatformBrowser } from "@angular/common";
import {
  Injectable,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from "@angular/core";
import { toObservable, toSignal } from "@angular/core/rxjs-interop";
import { App } from "@capacitor/app";
import {
  catchError,
  filter,
  firstValueFrom,
  map,
  of,
  shareReplay,
  switchMap,
  timeout,
} from "rxjs";
import type { AgeRegionSchema } from "../../db/schemas/AgeRegionSchema";
import type {
  AgeHoldReason,
  DeclaredAgeBand,
  UserAgeSchema,
  UserSchema,
} from "../../db/schemas/UserSchema";
import {
  bandLowerAge,
  checkedAgeEvidence,
  consentAgeAllowed,
  accountAgeBand,
  followsAllowed,
  storeAgeBand,
  hasAdultFeatureEligibility,
  hasVerifiedAdultAgePolicy,
  isAdultActionPause,
  minimumAccountAgeRule,
  suggestedAgeBand,
  type HoldCorrectionReason,
} from "../../db/utils/age-eligibility";
import { AgeRegionSignalsService } from "./age-region-signals.service";
import { AnalyticsService } from "./analytics.service";
import { AuthenticationService } from "./firebase/authentication.service";
import { FirestoreAdapterService } from "./firebase/firestore-adapter.service";
import { FunctionsAdapterService } from "./firebase/functions-adapter.service";
import { readDeviceAppleAgeRange } from "./device-age-range";
import { PlatformService } from "./platform.service";
import { isLocalScreenshotRun } from "../shared/local-screenshot-run";

/** How long a refresh waits for the first `user_age` snapshot. */
const RECORD_WAIT_MS = 10_000;

interface RefreshResponse {
  self_declaration_enabled: boolean;
  /**
   * Calls without evidence only: some region has a minimum account age, so
   * a range from 13 to 17 is checked against where the person lives.
   */
  minimum_account_age_rules?: boolean;
  /**
   * Native refreshes only: when the app store country will require verified
   * ages soon, its start date; `null` when the store was checked and nothing
   * is coming; absent when the store country was not checked.
   */
  upcoming_verification?: { from_raw_ms: number } | null;
}

/** Per-device key for the advance notice date; see `upcomingVerificationMs`. */
const UPCOMING_VERIFICATION_KEY = "pkspot.ageUpcomingVerification";

function readUpcomingVerification(uid: string): number | undefined {
  try {
    const raw = globalThis.localStorage?.getItem(
      `${UPCOMING_VERIFICATION_KEY}.${uid}`,
    );
    const value = raw ? Number(raw) : NaN;
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function writeUpcomingVerification(uid: string, value: number | null): void {
  try {
    const key = `${UPCOMING_VERIFICATION_KEY}.${uid}`;
    if (value === null) globalThis.localStorage?.removeItem(key);
    else globalThis.localStorage?.setItem(key, String(value));
  } catch {
    // Storage may be blocked; the notice then lasts for this session only.
  }
}

/** Why an account is held as under 13, for the notice. */
export type AgeHold =
  | { kind: "declared" }
  | { kind: "platform"; store: "apple" | "google" }
  /** Below the minimum account age where the person lives. */
  | { kind: "regional"; region: string; minimumAge: number };

/** A minimum account age stricter than the general 13+ rule. */
export interface MinimumAccountAge {
  /** The lowest band allowed to hold an account there. */
  band: DeclaredAgeBand;
  /** The `age_regions` entry, such as `AU`. */
  region: string;
  /** The youngest age that band holds, for "aged 16 and over". */
  age: number;
}

export type SetAgeDeclarationResult =
  | (RefreshResponse & {
      ok: true;
      change: "initial" | "up" | "down" | "same";
      declaration: { band: DeclaredAgeBand; declared_at_raw_ms: number };
      /**
       * Set when the range put the account on hold (under 13, or below the
       * minimum account age a stored region check found): deleted then.
       */
      deletion_due_raw_ms?: number;
      hold_reason?: AgeHoldReason;
    })
  | { ok: false; reason: "cooldown"; retry_at_ms: number }
  | { ok: false; reason: "locked" };

/** Result of undoing a declared under 13 with fresh store evidence. */
export type HoldCorrectionResult =
  | { ok: true; band: Exclude<DeclaredAgeBand, "under_13"> }
  | { ok: false; reason: HoldCorrectionReason };

/** The age record a local screenshot run provides for its synthetic user. */
function screenshotAgeRecord(): UserAgeSchema | undefined {
  if (!isLocalScreenshotRun()) return undefined;
  return (
    globalThis as typeof globalThis & {
      __PKSPOT_SCREENSHOT_USER_AGE__?: UserAgeSchema;
    }
  ).__PKSPOT_SCREENSHOT_USER_AGE__;
}

/** Why a gated 18+ feature is unavailable, for one explanation in the UI. */
export type AdultFeatureGate =
  | "available"
  /** Existing 18+ content stays; new 18+ actions wait (travel, VPN). */
  | "paused"
  | "no_declaration"
  | "minor"
  | "app_required"
  | "region"
  /**
   * Residence lock: the app store country, or an age law Apple or Google
   * reports for the account, requires verified ages: 18+ is locked.
   */
  | "residence"
  | "platform"
  | "unavailable";

/**
 * Self-declared age bands and the server's 18+ decision for the signed-in
 * user. Functions decide and store the range and decision in the owner-only
 * `user_age/{uid}` document; this service sends evidence, reads that
 * document and explains it. Nothing here grants access on its own.
 */
@Injectable({ providedIn: "root" })
export class AgeEligibilityService {
  private readonly functions = inject(FunctionsAdapterService);
  private readonly firestore = inject(FirestoreAdapterService);
  private readonly auth = inject(AuthenticationService);
  private readonly regionSignals = inject(AgeRegionSignalsService);
  private readonly platform = inject(PlatformService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly analytics = inject(AnalyticsService);
  private readonly browser = isPlatformBrowser(this.platformId);

  /** The auth service re-emits the same object, so every emission counts. */
  private readonly authState = toSignal(this.auth.authState$, {
    initialValue: this.auth.authState$.value,
    equal: () => false,
  });
  private readonly uid = computed(() => this.authState()?.uid ?? null);
  readonly signedIn = computed(() => !!this.uid());
  private readonly enabled = signal<{ uid: string; value: boolean } | null>(
    null,
  );
  private refreshInFlight: { uid: string; promise: Promise<void> } | null =
    null;
  private signedInUid: string | null = null;
  private resumeListener = false;

  private readonly userData = computed((): UserSchema | undefined => {
    const state = this.authState();
    return state?.uid ? (state.data?.data ?? undefined) : undefined;
  });

  /** `user_age/{uid}` for the signed-in user; replays the latest read. */
  private readonly ageRecord$ = toObservable(this.uid).pipe(
      switchMap((uid) =>
        uid && this.browser
          ? screenshotAgeRecord()
            ? of({ uid, data: screenshotAgeRecord() ?? null })
            : this.firestore
                .documentSnapshots<UserAgeSchema>(`user_age/${uid}`)
                .pipe(
                  map((data) => ({ uid, data })),
                  // A failed read is unknown, not "no range": nothing is
                  // prompted or withdrawn on it.
                  catchError(() => of(null)),
                )
          : of(null),
    ),
    shareReplay({ bufferSize: 1, refCount: true }),
  );
  private readonly ageRecord = toSignal(this.ageRecord$, {
    initialValue: null,
  });
  private readonly record = computed((): UserAgeSchema | undefined => {
    const record = this.ageRecord();
    return record && record.uid === this.uid()
      ? (record.data ?? undefined)
      : undefined;
  });
  /** The signed-in user's age record has been read (it may not exist). */
  readonly recordLoaded = computed(() => {
    const record = this.ageRecord();
    return !!record && record.uid === this.uid();
  });
  /**
   * Set by sign-up, which asks for the range itself; stays set for the
   * session when the person skips saving it there.
   */
  readonly declarationPromptPaused = signal(false);

  /** Whether self-declared access is switched on server-side. */
  readonly selfDeclarationEnabled = computed(() => {
    const enabled = this.enabled();
    return !!enabled && enabled.uid === this.uid() && enabled.value;
  });

  readonly declaration = computed(() => this.record()?.age_declaration);

  /**
   * Consent-based features (persistent analytics, Local Legend) need a
   * declared 16 or older; an account without a range counts as younger.
   */
  readonly consentFeaturesAllowed = computed(() =>
    consentAgeAllowed(this.declaration()?.band, this.userData()?.age_policy),
  );

  /**
   * Following and being followed are for people aged 16 and over: off when
   * the declared range, or an Apple or Google range, is under 16. The
   * Firestore rules enforce it; this only hides what cannot work.
   */
  readonly followsAllowed = computed(() =>
    followsAllowed(this.declaration()?.band, this.userData()?.age_policy),
  );

  /**
   * Why following is off: the chosen range is under 16 (`declared`), or
   * Apple or Google report a range under 16 for an account that chose an
   * older one or none (`store`). Undefined while following is allowed.
   */
  readonly followsOff = computed((): "declared" | "store" | undefined => {
    if (this.followsAllowed()) return undefined;
    return followsAllowed(this.declaration()?.band, undefined)
      ? "store"
      : "declared";
  });

  /** The person follows someone or has followers (the server's counts). */
  readonly hasFollows = computed(() => {
    const user = this.userData();
    return (user?.follower_count ?? 0) > 0 || (user?.following_count ?? 0) > 0;
  });

  /** Signed in and no range declared yet: the app asks for one. */
  readonly needsDeclaration = computed(
    () =>
      this.browser &&
      !!this.uid() &&
      this.recordLoaded() &&
      !this.declaration() &&
      !this.declarationPromptPaused(),
  );

  /** The band Apple or Google reported for this account, if any. */
  readonly storeBand = computed(() => storeAgeBand(this.userData()?.age_policy));

  /**
   * The range PK Spot assumes the person is in: the lower of the declared
   * band and the Apple or Google band, the same rule the server uses. Every
   * screen shows this one; the declared band appears only where it differs.
   */
  readonly effectiveBand = computed(() =>
    accountAgeBand(this.declaration()?.band, this.userData()?.age_policy),
  );

  /**
   * Apple or Google report that a parent has not approved this update yet,
   * so public contributions wait for that approval.
   */
  readonly waitsForParent = computed(
    () => this.userData()?.age_policy?.participation_state === "needs_parental_consent",
  );

  /**
   * The store that reported that a parent or guardian withdrew their
   * approval for PK Spot, while that restriction stands. It is a different
   * case from an update that still waits for a first approval: nothing can
   * be asked again from here, and the next age check through the same store
   * ends it.
   */
  readonly parentWithdrew = computed((): "apple" | "google" | undefined => {
    const policy = this.userData()?.age_policy;
    if (policy?.participation_state !== "needs_parental_consent") return undefined;
    const platform = policy.consent_revocation?.platform;
    if (platform === "ios") return "apple";
    return platform === "android" ? "google" : undefined;
  });

  /**
   * The age range a checked Apple, Google or OneID result shows for this
   * account, whenever it was read. The server lets the chosen range move up
   * to it without the 7-day wait once the result is newer than the choice.
   */
  readonly checkedBand = computed(() => {
    const evidence = checkedAgeEvidence(this.userData()?.age_policy, 0, Date.now());
    return evidence.ok ? evidence.band : undefined;
  });

  /** Which store reported the age range: "apple", "google" or undefined. */
  readonly storeSource = computed((): "apple" | "google" | undefined => {
    const source = this.userData()?.age_policy?.source;
    if (source === "ios_declared_age_range") return "apple";
    if (source === "android_play_age_signals") return "google";
    return undefined;
  });

  /** An Apple age range is already stored for this account. */
  readonly hasAppleAgeResult = computed(
    () => this.userData()?.age_policy?.source === "ios_declared_age_range",
  );

  /**
   * The range a platform age signal points to, offered for confirmation:
   * the account's, else Apple's answer kept on this device while signed out.
   */
  readonly suggestedBand = computed(
    () =>
      suggestedAgeBand(this.userData()?.age_policy) ??
      (this.browser && this.uid() ? readDeviceAppleAgeRange()?.band : undefined),
  );

  /**
   * The account is held (under 13 declared or reported by Apple or Google,
   * or below the minimum account age where the person lives): suspended
   * until deleted at this time.
   */
  readonly deletionDueMs = computed(() => this.record()?.deletion_due_raw_ms);

  /**
   * Why the account is held: Apple or Google (lifted when their signal
   * changes), the minimum account age where the person lives (lifted when a
   * later check finds none), or the person's own answer (only fresh, checked
   * evidence undoes it). Older holds are declared.
   */
  readonly hold = computed((): AgeHold | undefined => {
    const record = this.record();
    if (record?.deletion_due_raw_ms === undefined) return undefined;
    if (record.deletion_reason === "regional_minimum_age") {
      const band = record.minimum_age_check?.minimum_band ?? "16_to_17";
      return {
        kind: "regional",
        region: record.minimum_age_check?.region ?? "",
        minimumAge: bandLowerAge(band),
      };
    }
    if (record.deletion_reason !== "platform_under_13") return { kind: "declared" };
    const source = this.userData()?.age_policy?.source;
    return {
      kind: "platform",
      store: source === "ios_declared_age_range" ? "apple" : "google",
    };
  });

  /**
   * The account a hold notice was shown for in this session, so a notice
   * the age dialog already showed is not opened a second time.
   */
  readonly holdNoticeShownFor = signal<string | null>(null);

  /** Called by the age dialog when it shows a hold notice. */
  noteHoldNoticeShown(): void {
    this.holdNoticeShownFor.set(this.uid());
  }

  /** The stored decision, used to explain a gate. */
  readonly eligibility = computed(() => this.record()?.age_eligibility);

  /** The one 18+ check for the UI; the same rule Functions apply. */
  readonly hasAdultFeatures = computed(() =>
    hasAdultFeatureEligibility(this.userData()),
  );

  /**
   * New 18+ actions are paused: the IP or GPS region requires verified ages
   * but the store country does not, which usually means travel. Existing
   * public content stays; turning the profile public, publishing community
   * events or sessions and newly showing attendance wait until the person
   * verifies or is back in an allowed region. The server enforces the same.
   */
  readonly adultActionsPaused = computed(
    () =>
      this.hasAdultFeatures() &&
      !hasVerifiedAdultAgePolicy(this.userData()?.age_policy) &&
      isAdultActionPause(this.eligibility()),
  );

  /**
   * The date from which the app store country requires verified ages, when
   * that is soon and this account relies on a self-declared age. The server
   * returns it on a native refresh and stores nothing that would reveal the
   * country, so it is kept on this device only.
   */
  private readonly upcomingVerification = signal<{
    uid: string;
    fromMs: number;
  } | null>(null);

  readonly upcomingVerificationMs = computed((): number | undefined => {
    const upcoming = this.upcomingVerification();
    if (!upcoming || upcoming.uid !== this.uid()) return undefined;
    if (!this.hasAdultFeatures()) return undefined;
    if (hasVerifiedAdultAgePolicy(this.userData()?.age_policy)) return undefined;
    return upcoming.fromMs > Date.now() ? upcoming.fromMs : undefined;
  });

  readonly gate = computed((): AdultFeatureGate => {
    if (this.hasAdultFeatures()) {
      return this.adultActionsPaused() ? "paused" : "available";
    }
    if (!this.userData()) return "unavailable";
    if (!this.declaration()) return "no_declaration";
    if (this.declaration()?.band !== "18_plus") return "minor";
    if (!this.selfDeclarationEnabled()) return "unavailable";
    // A lock has one explanation, whether the store country or a platform
    // age-law signal caused it.
    if (this.eligibility()?.adult_features === "suspended") return "residence";
    switch (this.eligibility()?.reason) {
      case "minor":
        return "minor";
      case "platform_requirement":
        return "platform";
      case "region_requires_verification":
        return "region";
      case "residence_requires_verification":
        return "residence";
      case "app_required":
      case "location_signal_missing":
        return "app_required";
      default:
        return this.declaration()?.band === "18_plus"
          ? "app_required"
          : "minor";
    }
  });

  constructor() {
    // The analytics opt-in is per device, so it is withdrawn wherever the
    // stored range is under 16 or missing, including a range set elsewhere.
    effect(() => {
      if (
        this.recordLoaded() &&
        !this.consentFeaturesAllowed() &&
        untracked(this.analytics.persistentAnalytics)
      ) {
        untracked(() => this.analytics.setPersistentAnalytics(false));
      }
    });
  }

  /**
   * Refresh on sign-in or web session start, and on every native app
   * resume. Profile updates re-emit the auth state; they do not refresh.
   */
  refreshOnSignIn(): void {
    const uid = this.auth.user.uid ?? null;
    if (uid === this.signedInUid) return;
    this.signedInUid = uid;
    if (!uid) return;
    const stored = this.browser ? readUpcomingVerification(uid) : undefined;
    this.upcomingVerification.set(
      stored !== undefined ? { uid, fromMs: stored } : null,
    );
    void this.refresh();
    if (this.browser && this.platform.isNative() && !this.resumeListener) {
      this.resumeListener = true;
      void App.addListener("appStateChange", ({ isActive }) => {
        if (isActive) void this.refresh();
      }).catch(() => (this.resumeListener = false));
    }
  }

  /**
   * Asks the server whether self-declared access is on, and only then, for a
   * declared 18+ range, sends fresh location evidence. Concurrent calls share
   * one request. Failures leave the stored decision.
   * @param savedBand A range just saved, newer than the stored snapshot.
   */
  refresh(savedBand?: DeclaredAgeBand): Promise<void> {
    const uid = this.auth.user.uid;
    if (!uid || !this.browser) return Promise.resolve();
    const inFlight = this.refreshInFlight;
    if (inFlight?.uid === uid) {
      // The running refresh may have read the range before this save.
      return savedBand
        ? inFlight.promise.then(() => this.refresh(savedBand))
        : inFlight.promise;
    }
    const promise = (async () => {
      try {
        const probe = await this.callRefresh({});
        this.setEnabled(uid, probe.self_declaration_enabled);
        // Region evidence matters for 18+ features with a declared 18+
        // range while the switch is on. A range from 13 to 17 sends it only
        // for the minimum account age: while some region has one, or while
        // the account is held under one, so moving away or the rule's end
        // lifts the hold. Otherwise nothing about where a 13 to 17 account
        // is gets collected. The range is unknown until the first snapshot
        // of the record arrives.
        const stored = await this.storedRecord(uid);
        const band = savedBand ?? stored?.age_declaration?.band;
        const needsEvidence =
          band === "18_plus"
            ? probe.self_declaration_enabled
            : band !== undefined &&
              band !== "under_13" &&
              (probe.minimum_account_age_rules === true ||
                stored?.minimum_age_check?.minimum_band !== undefined);
        if (!needsEvidence || this.auth.user.uid !== uid) return;
        const result = await this.callRefresh(
          await this.regionSignals.collect(),
        );
        this.setEnabled(uid, result.self_declaration_enabled);
        this.setUpcomingVerification(uid, result.upcoming_verification);
      } catch (error) {
        console.warn("[AgeEligibility] Refresh failed", error);
      } finally {
        if (this.refreshInFlight?.uid === uid) this.refreshInFlight = null;
      }
    })();
    this.refreshInFlight = { uid, promise };
    return promise;
  }

  /**
   * `user_age/{uid}` once it has been read; undefined when it does not
   * exist or the read does not arrive in time.
   */
  private storedRecord(uid: string): Promise<UserAgeSchema | undefined> {
    return firstValueFrom(
      this.ageRecord$.pipe(
        filter((record) => record?.uid === uid),
        map((record) => record?.data ?? undefined),
        timeout({ first: RECORD_WAIT_MS, with: () => of(undefined) }),
      ),
    );
  }

  private setEnabled(uid: string, value: boolean): void {
    if (this.auth.user.uid === uid) this.enabled.set({ uid, value });
  }

  private setUpcomingVerification(
    uid: string,
    value: RefreshResponse["upcoming_verification"],
  ): void {
    // Absent: the store country was not checked, so the last answer stays.
    if (value === undefined || this.auth.user.uid !== uid) return;
    const fromMs = value?.from_raw_ms ?? null;
    writeUpcomingVerification(uid, fromMs);
    this.upcomingVerification.set(fromMs === null ? null : { uid, fromMs });
  }

  private callRefresh(payload: object): Promise<RefreshResponse> {
    return this.functions.callAuthenticatedAppChecked<object, RefreshResponse>(
      "refreshAgeEligibility",
      payload,
    );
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
    if (result.ok) {
      this.setEnabled(uid, result.self_declaration_enabled);
      // A new or higher band may be accepted right away with fresh signals,
      // and a range under 18 is checked against the minimum account age.
      if (result.change !== "down" || result.declaration.band !== "18_plus") {
        void this.refresh(result.declaration.band);
      }
    }
    return result;
  }

  /**
   * Undoes a declared under 13 during its 30 days. Call it right after a
   * fresh Apple or Google reading on this device; the server accepts only a
   * parent-set or checked range of 13 or older, never a chosen one.
   */
  async confirmAgeAfterHold(): Promise<HoldCorrectionResult> {
    if (!this.auth.user.uid) throw new Error("Sign in first.");
    return this.functions.callAuthenticatedAppChecked<object, HoldCorrectionResult>(
      "confirmAgeAfterHold",
      {},
    );
  }

  /**
   * The minimum account age where the person is, or undefined where only
   * the general 13+ rule applies or nothing is known. The account's stored
   * check comes first (the server's answer). Without one, and only while
   * some region has such a rule, the store country in the app, else the IP
   * country, is compared with the public `age_regions` list as for a new
   * account. It warns before a range is
   * saved and refuses sign-up; the server decides after sign-up.
   */
  async minimumAccountAgeHere(): Promise<MinimumAccountAge | undefined> {
    const stored = this.uid() ? this.record()?.minimum_age_check : undefined;
    if (stored) {
      return stored.minimum_band && stored.region
        ? {
            band: stored.minimum_band,
            region: stored.region,
            age: bandLowerAge(stored.minimum_band),
          }
        : undefined;
    }
    if (!this.browser) return undefined;
    const entries = (
      await this.firestore
        .getCollection<AgeRegionSchema>("age_regions")
        .catch((): AgeRegionSchema[] => [])
    ).filter(
      (entry) => typeof entry?.code === "string" && typeof entry.status === "string",
    );
    // Where the person is only matters while some region has such a rule.
    if (!entries.some((entry) => entry.minimum_account_age !== undefined)) {
      return undefined;
    }
    const region = await this.regionSignals.residenceRegion();
    if (!region) return undefined;
    const nowMs = Date.now();
    const rule = minimumAccountAgeRule(entries, region, nowMs, nowMs);
    return rule ? { ...rule, age: bandLowerAge(rule.band) } : undefined;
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
