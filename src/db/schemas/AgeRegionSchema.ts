/**
 * Restrict-list entry in `age_regions/{code}`.
 *
 * Self-declared 18+ is accepted everywhere by default. An entry records a
 * region where the law requires stronger age assurance, or keeps a reviewed
 * decision that self-declaration is sufficient there. The document ID is the
 * region code: ISO 3166-1 alpha-2 (`GB`) or ISO 3166-2 (`US-CA`). A
 * subdivision entry overrides its country entry, so `US` can be restricted
 * while a reviewed `US-OR` stays open, or the other way round.
 *
 * The collection is publicly readable so every client can explain a decision,
 * and writable only by administrators. Cloud Functions are the authority.
 */
export interface AgeRegionSchema {
  /** Same as the document ID, for example `GB` or `US-CA`. */
  code: string;
  status: AgeRegionStatus;
  /** Entry is ignored before this instant (law not yet in force). */
  effective_from_raw_ms?: number;
  /**
   * Entry is ignored from this instant (law repealed or enjoined). End an
   * entry with this date instead of deleting the document: the daily run
   * lifts pauses for entries that ended, but a deleted entry is only
   * noticed at each person's next clear check.
   */
  effective_until_raw_ms?: number;
  /** Short maintainer-facing reason, for example the law's name. */
  reason: string;
  /** Primary legal or regulator sources used for the review. */
  sources: string[];
  reviewed_by: string;
  reviewed_at_raw_ms: number;
  /** Incremented whenever the entry changes, so decisions can be re-checked. */
  policy_version: number;
  /**
   * A law that sets a minimum age for holding an account at all, such as
   * Australia's under-16 social media minimum age. Separate from `status`,
   * which only concerns 18+ features. Accounts below it are suspended and
   * deleted after 30 days, like an under-13 account. A subdivision entry
   * overrides its country entry here too, so repeat the minimum there.
   */
  minimum_account_age?: AgeRegionMinimumAccountAge;
}

export interface AgeRegionMinimumAccountAge {
  /** In years. Age bands are checked whole: a band must be entirely old enough. */
  age: number;
  /** Applies to accounts created from this instant. */
  new_accounts_from_raw_ms: number;
  /**
   * Applies to every account from this instant. Defaults to
   * `new_accounts_from_raw_ms` (a law with one date).
   */
  existing_accounts_from_raw_ms?: number;
}

export type AgeRegionStatus =
  | "verification_required"
  | "self_declaration_allowed";
