import type { DocumentReference, Timestamp } from "firebase/firestore";

export interface UserSocialCustomLinkSchema {
  name: string;
  url: string;
}

export interface UserSocialsSchema {
  instagram_handle?: string;
  youtube_handle?: string;
  tiktok_handle?: string;
  discord_url?: string;
  other?: UserSocialCustomLinkSchema[];
}

export type UserAccountPrivacy = "public" | "private";
export type UserProfileVisibility = "public" | "followers" | "mutuals";
export type UserProfileAccessLevel = "limited" | "full";
export type UserModerationStatus =
  | "active"
  | "profile_restricted"
  | "contribution_restricted"
  | "suspended";

export interface UserModerationStateSchema {
  status: UserModerationStatus;
  case_id?: string;
  applied_at?: Timestamp | Date;
  applied_by?: {
    uid: string;
    display_name?: string;
  };
}

export type AgeParticipationState =
  | "allowed"
  | "read_only_age_restricted"
  | "needs_age_signal"
  | "needs_parental_consent"
  | "age_signal_declined_required"
  | "platform_signal_unavailable";

export type AgeEvidenceStrength =
  | "unknown"
  | "self_declared"
  | "guardian_managed"
  | "independently_checked"
  | "verified_identity";

export type PkSpotAgeBand =
  | "unknown"
  | "under_13"
  | "13_to_15"
  | "16_to_17"
  | "18_plus"
  /**
   * A platform range that only places the person under 18 (for example
   * 13–17). Treated as the most restrictive minor band, never as 16–17.
   */
  | "under_18"
  | "mixed_or_custom";

export type AgeAssuranceConfidence =
  | "none"
  | "declared"
  | "corroborated"
  | "verified"
  | "strongly_verified";

export type AgeAssuranceMethodCategory =
  | "platform_age_signal"
  | "self_declaration"
  | "guardian_assertion"
  | "age_estimation"
  | "mobile_network"
  | "financial_attribute"
  | "external_verification"
  | "digital_identity"
  | "government_id"
  | "email_estimation"
  | "unknown";

/**
 * Age bands a person can declare. Under 13 blocks sign-up; an existing
 * account that declares it is suspended and deleted after a grace period.
 */
export type DeclaredAgeBand = "under_13" | "13_to_15" | "16_to_17" | "18_plus";

/**
 * Why an account is suspended and due for deletion: it declared under 13,
 * Apple or Google report under 13, or it is below the minimum account age
 * where the person lives (`age_regions` `minimum_account_age`).
 */
export type AgeHoldReason =
  | "declared_under_13"
  | "platform_under_13"
  | "regional_minimum_age";

/**
 * Server-owned self-declared age band. No birth date is collected. A
 * declaration is never relabelled as verified; see `age_eligibility`.
 */
export interface UserAgeDeclarationSchema {
  band: DeclaredAgeBand;
  source: "pkspot_self_declaration";
  declared_at?: Timestamp | Date;
  declared_at_raw_ms: number;
  version: 1;
  /**
   * The range matches the one Apple or Google reported, so the person
   * confirmed the store's range. Kept instead of the store's own data.
   */
  matches_store?: true;
  /**
   * The range was raised before the 7-day wait ended, because a checked
   * Apple, Google or OneID result taken after the lower choice showed it.
   */
  raised_on?: "checked_evidence";
}

/**
 * `user_age/{uid}`: the self-declared range and the 18+ decision. Owner and
 * admins read it; only Functions write it.
 */
export interface UserAgeSchema {
  age_declaration?: UserAgeDeclarationSchema;
  age_eligibility?: UserAgeEligibilitySchema;
  /**
   * Set while the account is held: it declared under 13, Apple or Google
   * reported under 13, or it is below the minimum account age where the
   * person lives. It is suspended and deleted at this time.
   */
  deletion_due_raw_ms?: number;
  /** Why `deletion_due_raw_ms` is set. Missing on older holds: declared. */
  deletion_reason?: AgeHoldReason;
  /**
   * When the hold suspended the account, and the moderation status it
   * replaced. Lifting the hold (a corrected store signal, or evidence that
   * undoes a declared under 13) restores that status, unless moderation
   * changed the account since. Older declared holds lack both.
   */
  held_at_raw_ms?: number;
  held_from_moderation_status?: UserModerationStatus;
  /**
   * The one deletion reminder email was handled: the provider accepted it,
   * or the account has no verified address. Unset while it still has to be
   * sent, so a failed attempt is tried again the next day.
   */
  deletion_reminder_sent_raw_ms?: number;
  /**
   * Set by the daily job, in a transaction, when it starts deleting the
   * account after its 30 days. From then on the hold cannot be lifted or
   * undone, so recovery and deletion exclude each other.
   */
  deletion_started_raw_ms?: number;
  /**
   * A declared under 13 or a minimum-age hold undone with fresh, checked
   * Apple, Google or OneID evidence during its 30 days. Kept as a note while
   * the account exists.
   */
  hold_correction?: {
    reason: AgeHoldReason;
    declared_at_raw_ms?: number;
    corrected_at_raw_ms: number;
    evidence: string;
  };
  /**
   * The last minimum-account-age check. `app_store`: the store country at
   * an app open, which stands for where the person lives and always wins.
   * `ip`: the IP country, only for accounts never checked in the app.
   * `minimum_band` is the lowest band allowed to hold an account there and
   * `region` the `age_regions` entry that set it; both are absent where only
   * the general 13+ rule applies, so for most people no region is kept.
   * Rewritten only when the result changes.
   */
  minimum_age_check?: {
    source: "app_store" | "ip";
    minimum_band?: DeclaredAgeBand;
    region?: string;
    checked_at_raw_ms: number;
  };
  // There is deliberately no store country here. Google Play Billing asks
  // apps not to cache or store it (Apple's storefront is treated the same):
  // it is used only during the evaluation that receives it, and only the
  // decision is stored (`age_eligibility.signals.store` keeps the state,
  // never the country). The one exception is a minimum account age that
  // applies: `minimum_age_check.region` names its rule, because a
  // suspension must say which law caused it, and it is rewritten at every
  // app open that sees a different result.
}

/** State of one location signal at the last evaluation. */
export type AgeLocationSignalState = "clear" | "restricted" | "missing";

/** Why 18+ features are or are not available; stable codes for UI copy. */
export type AgeEligibilityReason =
  | "verified_adult"
  | "self_declared_adult"
  | "minor"
  /**
   * Apple or Google reports an age law for this account. With an
   * established self-declaration this is a residence lock (`suspended`).
   */
  | "platform_requirement"
  /** IP or GPS region restricted: new 18+ actions are paused. */
  | "region_requires_verification"
  /**
   * Residence lock: the app store country requires verified ages, or a lock
   * an earlier native refresh decided is kept.
   */
  | "residence_requires_verification"
  | "location_signal_missing"
  | "app_required"
  | "no_declaration";

/**
 * Server-owned decision for every 18+ feature (public profile, community
 * events). It has no time-based expiry: it changes when a signal, the
 * declaration, a platform signal or the `age_regions` restrict list changes.
 */
export interface UserAgeEligibilitySchema {
  /**
   * `paused`: a self-declared adult whose IP or GPS region is restricted but
   * whose store country is not (usually travel). Existing public content
   * stays and `users/{uid}.adult_features` stays set; only new 18+ actions
   * are refused until the person verifies or is back in an allowed region.
   * `suspended`: residence lock. The store country is restricted or Apple
   * or Google reports an age law for the account, so the self-declaration
   * does not count where the person lives: the flag is cleared, the profile
   * goes private and public community events are unlisted, as when the
   * release switch is turned off. Only a native refresh that sees the store
   * country clear (and no platform signal), or verified evidence, lifts it.
   */
  adult_features: "allowed" | "paused" | "suspended" | "not_allowed";
  basis: "verified" | "self_declared" | "none";
  reason: AgeEligibilityReason;
  /** True once a native evaluation accepted the self-declaration. */
  self_declaration_established: boolean;
  /**
   * Set on a pause that only a clean native refresh can lift: one caused by
   * GPS, which the web cannot see. An IP-only check never clears it.
   */
  requires_app_refresh?: boolean;
  /** Region from the last server-observed IP; kept when a check has none. */
  region?: { country: string; subdivision?: string };
  signals: {
    ip: AgeLocationSignalState;
    /**
     * State of the store country the last native refresh saw; web and
     * action checks carry it forward. The country itself is never stored.
     */
    store?: AgeLocationSignalState;
    gps?: AgeLocationSignalState;
    platform_requirement: boolean;
  };
  policy_version: number;
  evaluated_at?: Timestamp | Date;
  evaluated_at_raw_ms: number;
}

export interface UserAgePolicySchema {
  participation_state?: AgeParticipationState;
  /**
   * Platform says an age law applies to this user, so self-declaration is not
   * accepted: Play `MANDATORY_SHARING`, or Apple `isEligibleForAgeFeatures` /
   * `requiredRegulatoryFeatures`. Additive; older records omit it.
   */
  platform_age_requirement?:
    | "mandatory_sharing"
    | "regulatory_features"
    | "eligible_for_age_features";
  source?:
    | "android_play_age_signals"
    | "ios_declared_age_range"
    | "oneid_age_check"
    | "web_tos"
    | "manual";
  platform?: "android" | "ios" | "web";
  signal_updated_at?: Timestamp | Date;
  reason?: string;
  adult_eligibility?: "verified" | "not_verified";
  /** The only age data kept from an Apple or Google signal. */
  age_band?: PkSpotAgeBand;
  /**
   * OneID's own 18+ threshold (`{lower: 18}`) only. Raw Apple and Google
   * ranges are never stored (Texas Bus. & Com. Code s. 121.055); older
   * copies are deleted on the next store write and by a one-off cleanup.
   */
  age_range?: {
    lower?: number;
    upper?: number;
  };
  required_regulatory_features?: string[];
  /**
   * Apple or Google reported that a parent or guardian withdrew their
   * approval for PK Spot. Present while that restriction stands; the next
   * conclusive age check through the same store removes it. Server-written.
   */
  consent_revocation?: {
    platform?: "ios" | "android";
    source?: string;
    revoked_at?: Timestamp | Date;
    applied_at?: Timestamp | Date;
  };
  assurance?: {
    signal_version?: 1 | 2 | 3;
    policy_version?: 1;
    evidence_strength?: AgeEvidenceStrength;
    confidence?: AgeAssuranceConfidence;
    client_integrity?:
      | "unverified_client"
      | "firebase_app_check"
      | "play_integrity_request_bound"
      | "apple_app_attest_request_bound"
      | "server_to_server_oidc";
    app_id?: string;
    verification_id?: string;
    status?: "active" | "expired" | "invalidated" | "superseded";
    evaluated_at?: Timestamp | Date;
    verified_at?: Timestamp | Date;
    /** Legacy freshness field; current approvals remain active until invalidated. */
    valid_until?: Timestamp | Date;
    /** Retained for compatibility with previously expired assurance records. */
    previous_valid_until?: Timestamp | Date;
    status_changed_at?: Timestamp | Date;
    status_reason?: string;
    approval_basis?: string;
    previous_approval_basis?: string;
    method?: {
      provider?: "google_play" | "apple" | "oneid" | "external";
      category?: AgeAssuranceMethodCategory;
      provider_method?: string;
    };
    limitation?:
      | "legacy_client_asserted_policy"
      | "client_relay_not_cryptographically_bound"
      | "platform_account_or_device_may_be_shared";
    significant_change_status?:
      | "approved"
      | "pending"
      | "declined"
      | "unknown";
  };
}

export interface UserSchema {
  display_name?: string;
  biography?: string;
  home_spots?: string[];
  profile_picture?: string;
  follower_count?: number;
  following_count?: number;
  visited_spots_count?: number;
  spot_creates_count?: number; // Spots created by this user (set by Cloud Function)
  spot_edits_count?: number; // Total edits made by this user (set by Cloud Function)
  media_added_count?: number; // Media items added by this user (set by Cloud Function)
  signup_number?: number; // Permanent user signup number for early adopter badges (set by Cloud Function)
  is_admin?: boolean; // Admin-only moderation access (set manually/server-side)
  special_badges?: string[]; // Special badges granted by admin/events (e.g., 'beta_tester', 'swissjam_25')
  blocked_users?: string[]; // IDs of users blocked by this user
  pinned_badges?: string[]; // User's preferred display order for badges (max 5)
  start_date?: Timestamp;
  start_date_raw_ms?: number;
  nationality_code?: string;
  verified_email?: boolean;
  invite_code?: string;
  home_city?: string;
  socials?: UserSocialsSchema;
  age_policy?: UserAgePolicySchema;
  /**
   * Server-owned. Present only while 18+ features are open to this account.
   * The declared range and the decision behind it live in the owner-only
   * `user_age/{uid}` document, because this document can be read by others.
   */
  adult_features?: true;
  /** Server-owned moderation state; clients cannot set or clear it. */
  moderation_state?: UserModerationStateSchema;
  account_privacy?: UserAccountPrivacy;
  profile_visibility?: UserProfileVisibility;
  /**
   * Legacy-compatible projection of the unified profile privacy choice.
   * Current clients keep this aligned with account_privacy and
   * profile_visibility; it remains explicit for older clients and server rules.
   */
  public_profile_enabled?: boolean;
  /**
   * Explicit opt-in for sitemaps and the future public Typesense user index.
   * It is only effective while public_profile_enabled is also effective.
   */
  public_search?: boolean;
  /**
   * "Show me on the leaderboard". Off unless the person switches it on, and
   * only effective with adult_features; the server lists only these people
   * on `leaderboards/*`.
   */
  leaderboard_opt_in?: boolean;
  /**
   * Server-returned access marker used by viewer-specific profile responses.
   * It is not a client-writable field on the authoritative user document.
   */
  profile_access?: UserProfileAccessLevel;

  creationDate?: Timestamp;
  // NOTE: bookmarks, visited_spots, and settings are now in private_data subcollection
  // See PrivateUserDataSchema
}

export interface UserSettingsSchema {
  maps?: "googlemaps" | "applemaps" | "openstreetmap";
  useGeoURI?: boolean;
  temperature_unit?: "local" | "celsius" | "fahrenheit";
}

export interface UserReferenceSchema {
  uid: string;
  display_name?: string;
  profile_picture?: string;
  ref?: DocumentReference;
}

/**
 * Server-sanitized profile returned to another viewer. Limited profiles only
 * contain the stable identity and access fields needed to render a profile
 * shell and request a follow.
 */
export interface AccessibleUserProfileSchema extends UserSchema {
  profile_access: UserProfileAccessLevel;
}

/**
 * Adult, explicitly opted-in profile projection used by public SSR, sitemaps,
 * and the future Typesense user collection. Clients cannot write it directly.
 */
export interface PublicUserProfileSchema extends UserSchema {
  public_profile_enabled: true;
  public_search: boolean;
  profile_access: "full";
  profile_projection_version: 1;
}

export interface FollowingDataSchema {
  // UID is not needed as it is the identifier of the following
  display_name?: string;
  profile_picture?: string;

  start_following?: Timestamp;
  start_following_raw_ms?: number;
}

export interface FollowingSchema extends FollowingDataSchema {
  uid: string;
}

export interface FollowRequestDataSchema {
  display_name?: string;
  profile_picture?: string;
  requested_at?: Timestamp;
  requested_at_raw_ms?: number;
}

export interface FollowRequestSchema extends FollowRequestDataSchema {
  uid: string;
}
