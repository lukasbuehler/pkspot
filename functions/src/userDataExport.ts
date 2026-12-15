import {once} from "node:events";
import type {Readable, Writable} from "node:stream";
import {constants as zlibConstants, crc32, createDeflateRaw} from "node:zlib";
import type {UserDataExportStateSchema} from "../../src/db/schemas/UserDataExportSchema";

/**
 * Self-service data export (GDPR Art. 15 and 20, Swiss FADP Art. 25 and 28).
 *
 * This file is the inventory of where an account's personal data lives. When
 * you add a collection, subcollection or Storage path that holds data about a
 * person, add it to `USER_DATA_EXPORT_SOURCES` below, or add it to
 * `NOT_EXPORTED` with the reason it is left out. The unit test fails when a
 * `users/{uid}` subcollection named in `firestore.rules` is in neither list.
 *
 * Exported, keyed by uid:
 * - Firebase Auth record: email, sign-in providers, account dates.
 * - `users/{uid}`: profile, settings, age policy, moderation status.
 * - `users/{uid}/private_data`: bookmarks, visited Spots, private settings.
 * - `users/{uid}/following`, `community_follows`, `session_plans`.
 * - `users/{uid}/check_ins`, `session_records`, `log_entries`,
 *   `recovery_pauses`: check-ins and training logs.
 * - `users/{uid}/training_months`, `training_spots`, `training_ranks`,
 *   `training_settings`: training summaries, Spot ranks, Local Legend opt-in.
 * - `users/{uid}/notifications`, `notification_registrations`,
 *   `report_outcomes`, `age_assurance_records`.
 * - `user_age/{uid}`: declared age range and 18+ eligibility.
 * - `age_store_links` (uid): hashed store identifiers for accounts under 18.
 * Collection groups (every subcollection with that name):
 * - `rsvps`, `registrations`, `live_update_subscribers` (user_id): event
 *   RSVPs, registrations and live update subscriptions.
 * - `edits` (user.uid): Spot and community edits the person authored.
 * - `votes`, `reviews`, `challenges` (user.uid): edit votes, Spot ratings and
 *   Spot challenges.
 * - `reports` (user.uid): Spot and media reports they filed, including the
 *   top-level `reports` collection.
 * Top-level collections:
 * - `spot_legend_tallies` (uid): Spot rank tallies.
 * - `planned_sessions` (ownerUid): sessions the person planned.
 * - `events` (created_by.uid): events the person created.
 * - `user_reports` (user.uid), `contact_messages` (user.uid),
 *   `event_suggestions` (submitter_id), `event_ownership_claims`
 *   (submitter_id), `spot_create_submissions` (uid), `support_orders`
 *   (user_id).
 * - `safety_cases` (submitter_uid or subject_uid): the same participant view
 *   the case page shows, never the staff view.
 * - `media_upload_reviews` (uid) and Storage: the person's approved uploads
 *   and `profile_pictures/{uid}`, as files in the ZIP.
 *
 * Followers and incoming follow requests are other people's decisions, so the
 * export holds only their number (GDPR Art. 15(4), FADP Art. 26).
 */

export type ExportDocumentData = Record<string, unknown>;

interface SourceBase {
  /** Key in `data.json` → `areas`. */
  area: string;
  /** Plain-language description written into the export. */
  description: string;
  /**
   * Dotted field paths removed before export. Each source says why in a
   * comment next to the list.
   */
  omit?: readonly string[];
  /**
   * Rewrites a document after `omit` and conversion, for records whose
   * envelope (ID, path) or content must be projected per type.
   */
  transform?: (document: ExportedDocument, index: number) => ExportedDocument;
}

export type UserDataExportSource =
  | (SourceBase & {kind: "document"; path: (uid: string) => string})
  | (SourceBase & {kind: "collection"; path: (uid: string) => string})
  | (SourceBase & {
      kind: "query";
      collection: string;
      /** Collection group query over every subcollection with this name. */
      group?: boolean;
      field: string;
    })
  | (SourceBase & {kind: "count"; path: (uid: string) => string})
  /** Built by the callable because it needs Auth, a view helper or Storage. */
  | (SourceBase & {kind: "auth" | "safety_cases" | "media"});

/**
 * Staff identities and internal moderation notes. Other people's personal
 * data (GDPR Art. 15(4)) and internal working notes we may withhold to
 * protect moderators and the integrity of reviews (FADP Art. 26(1)(b), (2)).
 * The outcome and any public reason stay in the export.
 */
const STAFF_FIELDS = [
  "resolvedBy",
  "resolutionNote",
  "reviewed_by",
  "review_note",
  "manual_review",
] as const;

/**
 * Internal safety-scanner and case-handling links. They point to staff-only
 * records and say nothing the person does not already see in the outcome.
 */
const SAFETY_PIPELINE_FIELDS = [
  "scanner",
  "scan_result",
  "review_path",
  "incident_path",
  // Quarantine location and scanner fingerprint of the uploaded bytes.
  "intake_path",
  "sha256",
] as const;

export const USER_DATA_EXPORT_SOURCES: readonly UserDataExportSource[] = [
  {
    area: "account",
    kind: "auth",
    description: "Your sign-in account: email, sign-in methods and account dates.",
  },
  {
    area: "profile",
    kind: "document",
    path: (uid) => `users/${uid}`,
    description: "Your profile, settings, age setting and account status.",
    // The staff member who applied a moderation status is another person.
    omit: ["moderation_state.applied_by"],
  },
  {
    area: "private_data",
    kind: "collection",
    path: (uid) => `users/${uid}/private_data`,
    description: "Your bookmarks, visited Spots and private settings.",
  },
  {
    area: "following",
    kind: "collection",
    path: (uid) => `users/${uid}/following`,
    description: "Accounts you follow.",
  },
  {
    area: "followers",
    kind: "count",
    path: (uid) => `users/${uid}/followers`,
    description: "How many accounts follow you. The accounts themselves are other people's data.",
  },
  {
    area: "follow_requests_received",
    kind: "count",
    path: (uid) => `users/${uid}/follow_requests`,
    description: "How many follow requests are waiting for you. The requesters are other people's data.",
  },
  {
    area: "community_follows",
    kind: "collection",
    path: (uid) => `users/${uid}/community_follows`,
    description: "Communities you follow and their notification settings.",
  },
  {
    area: "check_ins",
    kind: "collection",
    path: (uid) => `users/${uid}/check_ins`,
    description: "Your check-ins at Spots.",
  },
  {
    area: "training_sessions",
    kind: "collection",
    path: (uid) => `users/${uid}/session_records`,
    description: "Your training sessions, from check-ins and manual entries.",
    transform: countPeoplePresent,
  },
  {
    area: "training_logs",
    kind: "collection",
    path: (uid) => `users/${uid}/log_entries`,
    description: "Your training log entries.",
  },
  {
    area: "recovery_pauses",
    kind: "collection",
    path: (uid) => `users/${uid}/recovery_pauses`,
    description: "Recovery pauses you recorded.",
  },
  {
    area: "training_months",
    kind: "collection",
    path: (uid) => `users/${uid}/training_months`,
    description: "Monthly training summaries.",
  },
  {
    area: "training_spots",
    kind: "collection",
    path: (uid) => `users/${uid}/training_spots`,
    description: "Training summaries per Spot.",
  },
  {
    area: "spot_ranks",
    kind: "collection",
    path: (uid) => `users/${uid}/training_ranks`,
    description: "Your private Spot ranks per month.",
  },
  {
    area: "training_settings",
    kind: "collection",
    path: (uid) => `users/${uid}/training_settings`,
    description: "Your Local Legend participation.",
  },
  {
    area: "spot_rank_tallies",
    kind: "query",
    collection: "spot_legend_tallies",
    field: "uid",
    description: "Verified training days counted for open Spot ranks.",
  },
  {
    area: "planned_sessions",
    kind: "query",
    collection: "planned_sessions",
    field: "ownerUid",
    // Attendee and invitation subcollections are not read: they are other people.
    description: "Training sessions you planned.",
  },
  {
    area: "session_plans",
    kind: "collection",
    path: (uid) => `users/${uid}/session_plans`,
    description: "Planned sessions you joined.",
  },
  {
    area: "events_created",
    kind: "query",
    collection: "events",
    field: "created_by.uid",
    description: "Events you created.",
  },
  {
    area: "event_rsvps",
    kind: "query",
    collection: "rsvps",
    group: true,
    field: "user_id",
    description: "Your event RSVPs.",
  },
  {
    area: "event_registrations",
    kind: "query",
    collection: "registrations",
    group: true,
    field: "user_id",
    description: "Your event registrations.",
  },
  {
    area: "event_live_update_subscriptions",
    kind: "query",
    collection: "live_update_subscribers",
    group: true,
    field: "user_id",
    description: "Events whose live updates you follow.",
  },
  {
    area: "event_suggestions",
    kind: "query",
    collection: "event_suggestions",
    field: "submitter_id",
    description: "Events you suggested.",
    // Reviewer identity and internal review notes; the outcome stays.
    omit: ["review.reviewer_id", "review.note"],
  },
  {
    area: "event_ownership_claims",
    kind: "query",
    collection: "event_ownership_claims",
    field: "submitter_id",
    description: "Event ownership claims you submitted.",
    // The current owner's identity, reply and the deciding staff member are
    // other people's data. Their position and the decision stay.
    omit: [
      "owner_before",
      "owner_response.responded_by",
      "owner_response.message",
      "decision.decided_by",
      "decision.owner_after",
    ],
  },
  {
    area: "spot_edits",
    kind: "query",
    collection: "edits",
    group: true,
    field: "user.uid",
    description: "Spot and community edits you made, including new Spots.",
    omit: [...STAFF_FIELDS],
  },
  {
    area: "spot_edit_votes",
    kind: "query",
    collection: "votes",
    group: true,
    field: "user.uid",
    description: "Your votes on other people's Spot edits.",
  },
  {
    area: "spot_ratings",
    kind: "query",
    collection: "reviews",
    group: true,
    field: "user.uid",
    description: "Your Spot ratings.",
  },
  {
    area: "spot_challenges",
    kind: "query",
    collection: "challenges",
    group: true,
    field: "user.uid",
    description: "Spot challenges you created.",
  },
  {
    area: "spot_creation_submissions",
    kind: "query",
    collection: "spot_create_submissions",
    field: "uid",
    description: "Technical records of Spots you submitted.",
  },
  {
    area: "reports_filed",
    kind: "query",
    collection: "reports",
    group: true,
    field: "user.uid",
    description: "Spot and media reports you filed.",
    // `media.userId` and `media.storage_path` identify the person who
    // uploaded the reported media.
    omit: [...STAFF_FIELDS, ...SAFETY_PIPELINE_FIELDS, "media.userId", "media.storage_path"],
  },
  {
    area: "user_reports_filed",
    kind: "query",
    collection: "user_reports",
    field: "user.uid",
    description: "Reports about accounts that you filed.",
    // Keep the reported account's ID so you can tell reports apart, not its
    // name or picture, which are that person's profile data.
    omit: [...STAFF_FIELDS, "reportedUser.display_name", "reportedUser.profile_picture"],
  },
  {
    area: "safety_cases",
    kind: "safety_cases",
    description: "Safety cases you filed or that concern you, as shown on the case page.",
  },
  {
    area: "report_outcomes",
    kind: "collection",
    path: (uid) => `users/${uid}/report_outcomes`,
    description: "Outcomes of reports you filed.",
  },
  {
    area: "contact_messages",
    kind: "query",
    collection: "contact_messages",
    field: "user.uid",
    description: "Messages you sent with the contact form.",
    // A link into our analytics tool that only staff can open.
    omit: ["analytics.posthog_session_replay_url"],
  },
  {
    area: "notifications",
    kind: "collection",
    path: (uid) => `users/${uid}/notifications`,
    description: "Notifications sent to you.",
    // Follow notifications name the other person (uid, name, picture, profile
    // link) in their payload, ID, path and thread key. Incoming follow
    // requests and followers are exported as counts only, so these keep just
    // the type and timestamps (GDPR Art. 15(4), FADP Art. 26).
    transform: redactSocialNotification,
  },
  {
    area: "notification_devices",
    kind: "collection",
    path: (uid) => `users/${uid}/notification_registrations`,
    description: "Devices registered for push notifications.",
    // A push token lets anyone holding the file send pushes to the device. It
    // is a credential, not information about you.
    omit: ["token"],
  },
  {
    // Written by the age self-declaration Functions. Until they are deployed
    // the document does not exist and the area is empty.
    area: "age_declaration",
    kind: "document",
    path: (uid) => `user_age/${uid}`,
    description: "Your declared age range, the 18+ decision with the region it used, and any scheduled deletion of an under-13 account.",
  },
  {
    area: "age_assurance_records",
    kind: "collection",
    path: (uid) => `users/${uid}/age_assurance_records`,
    description: "Records of age checks for your account.",
  },
  {
    // Written for accounts a store reports as under 18 (see
    // ageConsentRevocation.ts). The store's own identifier is never kept,
    // only a one-way code of it.
    area: "age_store_links",
    kind: "query",
    collection: "age_store_links",
    field: "uid",
    description: "For accounts an app store reports as under 18: which store, and a one-way code of its identifier, kept so that a parent's withdrawn approval reaches the right account.",
  },
  {
    area: "support_orders",
    kind: "query",
    collection: "support_orders",
    field: "user_id",
    description: "Support shop orders.",
  },
  {
    area: "uploaded_media",
    kind: "media",
    description: "Photos and videos you uploaded that passed review. The files are in the media folder.",
    // Scanner results, manual review details and staff identities.
    omit: [...STAFF_FIELDS, ...SAFETY_PIPELINE_FIELDS],
  },
];

/**
 * Places that hold data about a person and are deliberately not exported.
 * Keys are `users/{uid}` subcollections or top-level paths.
 */
export const NOT_EXPORTED: Readonly<Record<string, string>> = {
  // Lookup and deduplication indexes the server derives from check-ins; the
  // check-ins themselves are exported.
  "users/{uid}/check_in_lookup": "Derived index of check_ins.",
  "users/{uid}/check_in_spot_index": "Derived index of check_ins.",
  "users/{uid}/legacy_check_in_spot_index": "Derived index of check_ins.",
  "users/{uid}/check_in_dedup": "Derived index of check_ins.",
  // Anti-abuse signals. Disclosing them would show how to get around the
  // check-in fraud checks (FADP Art. 26(1)(b), GDPR Art. 23(1)(i)).
  "users/{uid}/check_in_integrity": "Anti-abuse signals.",
  // Device-bound App Attest key material: a credential, not information
  // about the person.
  "users/{uid}/apple_age_keys": "Device key material.",
  // Passkey public keys for Restore Credentials (not enabled yet): sign-in
  // key material, not information about the person.
  "users/{uid}/restore_credentials": "Sign-in key material.",
  // Queues and short-lived working state, removed when processed.
  "users/{uid}/community_spot_digest_items": "Queued digest items.",
  "users/{uid}/notification_action_undo": "Short-lived undo state.",
  "user_data_exports/{uid}": "State of this export.",
  // Rate-limit counters.
  "planned_session_limits/{uid}": "Rate-limit counter.",
  "age_assurance_external_limits/{uid}": "Rate-limit counter.",
  "check_in_rate_limits": "Rate-limit counter.",
  "report_rate_limits": "Rate-limit counter.",
  // Staff-only moderation records about the person. The participant view of
  // each safety case is exported instead (FADP Art. 26(1)(b), (2)).
  "safety_cases/{caseId}/private": "Staff-only case intake and notes.",
  "safety_case_holds": "Moderation holds.",
  "moderation_actions": "Staff moderation log; outcomes are in safety_cases.",
  "safety_incidents": "Staff incident records.",
  "csam_incidents": "Legally restricted incident records.",
  // Media still in quarantine, blocked or under review. The files may be
  // unlawful to redistribute, and the scan results are internal.
  "media_intake/{uid}": "Quarantined uploads.",
  "media_upload_reviews (not approved)": "Uploads blocked or under review.",
  "media_upload_status": "Short-lived upload status, duplicated by media_upload_reviews.",
  // Legacy social posts are no longer written or shown anywhere in the app.
  "posts": "Retired feature.",
};

/** Firestore-free check: does the value look like an Admin SDK Timestamp? */
const isTimestampLike = (
  value: object,
): value is {toDate: () => Date; seconds: number; nanoseconds: number} =>
  typeof (value as {toDate?: unknown}).toDate === "function" &&
  typeof (value as {seconds?: unknown}).seconds === "number";

/**
 * Converts Firestore values to plain JSON: Timestamps become ISO strings,
 * GeoPoints `{latitude, longitude}`, document references their path and
 * bytes base64.
 */
export function toExportValue(value: unknown): unknown {
  if (value === null || value === undefined) return value ?? null;
  if (typeof value !== "object") {
    return typeof value === "number" && !Number.isFinite(value) ?
      String(value) :
      value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return {base64: Buffer.from(value).toString("base64")};
  }
  if (Array.isArray(value)) return value.map(toExportValue);
  if (isTimestampLike(value)) return value.toDate().toISOString();
  const record = value as Record<string, unknown>;
  if (
    typeof record["latitude"] === "number" &&
    typeof record["longitude"] === "number" &&
    typeof (value as {isEqual?: unknown}).isEqual === "function"
  ) {
    return {latitude: record["latitude"], longitude: record["longitude"]};
  }
  if (
    typeof record["path"] === "string" &&
    typeof (value as {collection?: unknown}).collection === "function"
  ) {
    return record["path"];
  }
  if (typeof (value as {toBase64?: unknown}).toBase64 === "function") {
    return {base64: (value as {toBase64: () => string}).toBase64()};
  }
  const output: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(record)) {
    if (nested !== undefined) output[key] = toExportValue(nested);
  }
  return output;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

function omitPath(data: ExportDocumentData, keys: readonly string[]): ExportDocumentData {
  const [head, ...rest] = keys;
  if (head === undefined || !(head in data)) return data;
  // Copy only along the path: Timestamps and GeoPoints elsewhere keep their
  // class, which `toExportValue` needs.
  const copy = {...data};
  if (rest.length === 0) {
    delete copy[head];
  } else if (isPlainRecord(data[head])) {
    copy[head] = omitPath(data[head], rest);
  }
  return copy;
}

/** Returns a copy of `data` without the given dotted field paths. */
export function omitFields(
  data: ExportDocumentData,
  paths: readonly string[] = [],
): ExportDocumentData {
  return paths.reduce((current, path) => omitPath(current, path.split(".")), data);
}

/**
 * The subject of a case as the person who reported it gets it in their
 * export. The label and summary are the reporter's own submission and keep
 * the display name they saw. The reported account's ID and storage path were
 * never shown to them and are removed (GDPR Art. 15(4), FADP Art. 26). That
 * includes the `users/{uid}` path and the `User {uid}` label the server uses
 * for a profile without a display name.
 */
export function reporterSafetyCaseView<T extends {subject: Record<string, unknown>; summary?: unknown}>(
  view: T,
): T {
  const ownerUid = typeof view.subject["owner_uid"] === "string" ? view.subject["owner_uid"] : "";
  // `Profile` is the label the server uses when a report has no account at all.
  const withoutOwner = (value: unknown) =>
    ownerUid && typeof value === "string" ?
      value.split(`User ${ownerUid}`).join("Profile").split(ownerUid).join("another account") :
      value;
  const subject = omitFields(view.subject as ExportDocumentData, ["owner_uid", "storage_path"]) as Record<string, unknown>;
  if (ownerUid && typeof subject["path"] === "string" && subject["path"].includes(ownerUid)) delete subject["path"];
  if ("label" in subject) subject["label"] = withoutOwner(subject["label"]);
  return {...view, subject, ...("summary" in view ? {summary: withoutOwner(view.summary)} : {})};
}

export interface ExportedDocument {
  path: string;
  id: string;
  data: unknown;
}

/** Serializes one document for `data.json`. Omits fields before converting. */
export function exportDocument(
  path: string,
  data: ExportDocumentData,
  omit: readonly string[] = [],
): ExportedDocument {
  const id = path.split("/").at(-1) ?? path;
  return {path, id, data: toExportValue(omitFields(data, omit))};
}

/** Firebase Auth fields that describe the person. No hashes or token state. */
export function exportAuthUser(user: {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
  photoURL?: string;
  phoneNumber?: string;
  disabled?: boolean;
  metadata?: {creationTime?: string; lastSignInTime?: string; lastRefreshTime?: string | null};
  providerData?: readonly {providerId: string; email?: string; displayName?: string; uid?: string}[];
}): Record<string, unknown> {
  return toExportValue({
    uid: user.uid,
    email: user.email,
    email_verified: user.emailVerified,
    display_name: user.displayName,
    photo_url: user.photoURL,
    phone_number: user.phoneNumber,
    disabled: user.disabled,
    created_at: user.metadata?.creationTime,
    last_sign_in_at: user.metadata?.lastSignInTime,
    last_active_at: user.metadata?.lastRefreshTime ?? undefined,
    sign_in_methods: (user.providerData ?? []).map((provider) => ({
      provider: provider.providerId,
      email: provider.email,
      display_name: provider.displayName,
    })),
  }) as Record<string, unknown>;
}

export const USER_DATA_EXPORT_INTERVAL_MS = 24 * 60 * 60 * 1_000;
/** A build that has not finished after this long is treated as failed. */
export const USER_DATA_EXPORT_BUILD_LEASE_MS = 15 * 60 * 1_000;
/**
 * Account deletion removes its `deleting` marker within seconds. One that is
 * this old means the cleanup failed part-way and has to be finished.
 */
export const USER_DATA_EXPORT_STALE_DELETION_MS = 24 * 60 * 60 * 1_000;

/** Whether an export state is a deletion marker that a failed cleanup left behind. */
export function isStaleExportDeletion(state: UserDataExportStateSchema | undefined, nowMs: number): boolean {
  return (
    state?.status === "deleting" &&
    typeof state.started_at_raw_ms === "number" &&
    nowMs - state.started_at_raw_ms >= USER_DATA_EXPORT_STALE_DELETION_MS
  );
}

export type UserDataExportDecision =
  | {action: "build"}
  | {action: "refuse"}
  | {action: "reuse"; state: UserDataExportStateSchema & {storage_path: string; completed_at_raw_ms: number}}
  | {action: "wait"; retry_after_seconds: number};

/**
 * Rate limit: one new export per 24 hours. A repeat request in that window
 * gets a fresh link to the same file, so a lost link never blocks access.
 * Failed builds do not count against the limit.
 *
 * `missingStoragePath` is set when a reused export's file turned out to be
 * missing: only that same ready state is rebuilt early. Anything newer, such
 * as another request's build lease, takes the normal path.
 */
export function decideUserDataExport(
  state: UserDataExportStateSchema | undefined,
  nowMs: number,
  missingStoragePath?: string,
): UserDataExportDecision {
  // Account deletion is removing the exports; never start a new one.
  if (state?.status === "deleting") return {action: "refuse"};
  if (
    missingStoragePath !== undefined &&
    state?.status === "ready" &&
    state.storage_path === missingStoragePath
  ) {
    return {action: "build"};
  }
  if (state?.status === "building") {
    // A negative elapsed time is a lease another instance started with a
    // slightly later clock; it is still running.
    const elapsed = nowMs - state.started_at_raw_ms;
    if (elapsed < USER_DATA_EXPORT_BUILD_LEASE_MS) {
      const remaining = Math.ceil((USER_DATA_EXPORT_BUILD_LEASE_MS - elapsed) / 1_000);
      return {action: "wait", retry_after_seconds: Math.max(15, Math.min(60, remaining))};
    }
  }
  if (
    state?.status === "ready" &&
    typeof state.storage_path === "string" &&
    typeof state.completed_at_raw_ms === "number" &&
    nowMs - state.completed_at_raw_ms < USER_DATA_EXPORT_INTERVAL_MS
  ) {
    return {
      action: "reuse",
      state: state as UserDataExportStateSchema & {storage_path: string; completed_at_raw_ms: number},
    };
  }
  return {action: "build"};
}

/** Storage path of an approved upload, or null for anything unexpected. */
export function exportableMediaPath(path: unknown): string | null {
  if (typeof path !== "string") return null;
  // The old uploader used whatever followed the last dot of the original file
  // name as the extension, so a name without a dot (`old photo`) became part
  // of the path. Later segments therefore allow any printable character
  // except slashes and backslashes.
  if (!/^[A-Za-z0-9_-]+(\/[^/\\\p{Cc}]+)+$/u.test(path)) return null;
  if (path.split("/").some((part) => part === "." || part === "..")) return null;
  // Exports only contain the person's own published media, never quarantine,
  // moderation holds or other exports.
  if (/^(media_intake|moderation_holds|user_data_exports|imports)\//u.test(path)) return null;
  return path;
}

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "video/mp4": ".mp4",
  "video/quicktime": ".mov",
  "video/webm": ".webm",
};

/**
 * Path of a media file inside the ZIP. Profile pictures are stored without an
 * extension; adding one lets the person's computer open the file.
 */
export function mediaZipPath(path: string, contentType: unknown): string {
  const extension = /\.[A-Za-z0-9]{2,5}$/u.test(path) ?
    "" :
    MEDIA_EXTENSIONS[String(contentType).toLowerCase()] ?? "";
  return `media/${path}${extension}`;
}

const DOS_EPOCH_YEAR = 1980;

function dosDateTime(date: Date): {time: number; date: number} {
  const year = Math.max(DOS_EPOCH_YEAR, date.getUTCFullYear());
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | Math.floor(date.getUTCSeconds() / 2),
    date: ((year - DOS_EPOCH_YEAR) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

interface CentralEntry {
  name: Buffer;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
  time: number;
  date: number;
}

/** Entries above this would need ZIP64; callers cap media well below it. */
const ZIP32_LIMIT = 0xffff_ffff;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;
const METHOD_DEFLATE = 8;

/**
 * Minimal streaming ZIP writer (deflate with data descriptors, no ZIP64), so
 * media streams straight from Storage into the export without holding files
 * in memory and without a new dependency. Every common unzip tool reads it.
 */
export class ZipWriter {
  private offset = 0;
  private readonly entries: CentralEntry[] = [];

  /** First error the output emitted; a destroyed stream never drains. */
  private failure: Error | undefined;

  constructor(private readonly out: Writable, private readonly now = new Date()) {
    out.on("error", (error: Error) => {
      this.failure ??= error;
    });
  }

  get bytesWritten(): number {
    return this.offset;
  }

  async addBuffer(name: string, data: Buffer | string, level = 6): Promise<void> {
    const buffer = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    await this.addChunks(name, [buffer], level);
  }

  /**
   * Adds a stream. Media is already compressed, so callers pass level 0:
   * deflate then stores blocks at almost no CPU cost.
   */
  async addStream(name: string, source: Readable, level = 0): Promise<void> {
    await this.addChunks(name, source, level);
  }

  async finish(): Promise<number> {
    if (this.entries.length > 0xffff) throw new Error("Too many ZIP entries.");
    const centralStart = this.offset;
    for (const entry of this.entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 8);
      header.writeUInt16LE(METHOD_DEFLATE, 10);
      header.writeUInt16LE(entry.time, 12);
      header.writeUInt16LE(entry.date, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt32LE(entry.offset, 42);
      await this.write(header);
      await this.write(entry.name);
    }
    const centralSize = this.offset - centralStart;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralStart, 16);
    await this.write(end);
    this.out.end();
    return this.offset;
  }

  private async addChunks(
    name: string,
    source: AsyncIterable<Buffer | Uint8Array | string> | Iterable<Buffer>,
    level: number,
  ): Promise<void> {
    const encodedName = Buffer.from(name, "utf8");
    if (name.startsWith("/") || name.split("/").includes("..") || encodedName.length > 0xffff) {
      throw new Error(`Invalid ZIP entry name: ${name}`);
    }
    const {time, date} = dosDateTime(this.now);
    const offset = this.offset;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(FLAG_DATA_DESCRIPTOR | FLAG_UTF8, 6);
    header.writeUInt16LE(METHOD_DEFLATE, 8);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt16LE(encodedName.length, 26);
    await this.write(header);
    await this.write(encodedName);

    const deflate = createDeflateRaw({level, strategy: zlibConstants.Z_DEFAULT_STRATEGY});
    let crc = 0;
    let size = 0;
    let compressedSize = 0;
    const pump = (async () => {
      for await (const raw of source) {
        const chunk = typeof raw === "string" ? Buffer.from(raw) : raw;
        crc = crc32(chunk, crc);
        size += chunk.length;
        if (size > ZIP32_LIMIT) throw new Error(`ZIP entry too large: ${name}`);
        if (!deflate.write(chunk)) await once(deflate, "drain");
      }
      deflate.end();
    })().catch((error: unknown) => {
      deflate.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
    const drain = (async () => {
      for await (const chunk of deflate) {
        compressedSize += (chunk as Buffer).length;
        await this.write(chunk as Buffer);
      }
    })().catch((error: unknown) => {
      // Unblocks a pump that waits for the deflate stream to drain.
      deflate.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    });
    await Promise.all([pump, drain]);
    if (this.offset > ZIP32_LIMIT) throw new Error("ZIP archive too large.");

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(compressedSize, 8);
    descriptor.writeUInt32LE(size, 12);
    await this.write(descriptor);
    this.entries.push({name: encodedName, crc: crc >>> 0, compressedSize, size, offset, time, date});
  }

  private async write(chunk: Buffer): Promise<void> {
    if (this.failure) throw this.failure;
    this.offset += chunk.length;
    if (!this.out.write(chunk)) {
      // `once` rejects if the stream errors while we wait for it to drain.
      await once(this.out, "drain");
    }
  }
}

/** Plain-text guide placed next to `data.json` in every export. */
export function exportReadme(generatedAt: string): string {
  return [
    "PK Spot data export",
    `Created: ${generatedAt}`,
    "",
    "data.json holds your personal data as JSON, one entry per data area in",
    "\"areas\". Each area has a description and its records. Dates are UTC.",
    "",
    "The media folder holds the photos and videos you uploaded, at their",
    "original storage paths. \"media\" in data.json lists every file, and",
    "files that could not be included.",
    "",
    "\"not_included\" in data.json lists data we keep about you but leave out,",
    "and why. To ask about it, contact us at the address on pkspot.app/impressum.",
    "",
  ].join("\n");
}

/** Notification types whose records identify another account. */
export const SOCIAL_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  "follow_request",
  "new_follower",
  "follow_accepted",
]);

/**
 * Keeps a follow notification's type, state and timestamps and drops
 * everything that names the other person, including the document ID, which
 * is derived from their uid. Other notification types are unchanged.
 */
export function redactSocialNotification(document: ExportedDocument, index: number): ExportedDocument {
  const data = document.data;
  if (!data || typeof data !== "object") return document;
  const record = data as Record<string, unknown>;
  if (typeof record["type"] !== "string" || !SOCIAL_NOTIFICATION_TYPES.has(record["type"])) {
    return document;
  }
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === "type" || key === "active" || key === "channel_id" || /_at(_raw_ms)?$/u.test(key)) {
      kept[key] = value;
    }
  }
  const id = `redacted-${index + 1}`;
  const parent = document.path.slice(0, document.path.lastIndexOf("/"));
  return {path: `${parent}/${id}`, id, data: {...kept, redacted: true}};
}

/**
 * The people someone added to a training session are other accounts: their
 * IDs, names and pictures are their personal data (GDPR Art. 15(4)). The
 * export keeps how many people were there.
 */
export function countPeoplePresent(document: ExportedDocument): ExportedDocument {
  const data = document.data;
  if (!data || typeof data !== "object") return document;
  const {people_present: people, ...rest} = data as Record<string, unknown>;
  if (people === undefined) return document;
  return {...document, data: {...rest, people_present_count: Array.isArray(people) ? people.length : 0}};
}

/**
 * Identifies one uploaded image across its stored forms: the published path,
 * the archived original under `resized_originals/` and the `_<n>x<n>` sizes
 * the resizer writes next to it.
 */
export function mediaIdentity(path: string): string {
  const withoutArchive = path.replace(/^resized_originals\//u, "");
  return withoutArchive
    .replace(/\.[A-Za-z0-9]+$/u, "")
    .replace(/_\d+x\d+$/u, "");
}

/** Storage paths a media hold refers to, as stored on a safety case hold. */
export function heldMediaIdentities(holds: readonly Record<string, unknown>[]): Set<string> {
  const identities = new Set<string>();
  for (const hold of holds) {
    if (hold["kind"] !== "media" || hold["state"] === "restored") continue;
    const storage = hold["storage"] as Record<string, unknown> | undefined;
    const subject = hold["subject"] as Record<string, unknown> | undefined;
    const item = hold["media_item"] as Record<string, unknown> | undefined;
    for (const candidate of [
      storage?.["original_path"],
      subject?.["storage_path"],
      storagePathFromMediaUrl(item?.["src"]),
      storagePathFromMediaUrl(subject?.["media_src"]),
    ]) {
      if (typeof candidate === "string" && candidate) identities.add(mediaIdentity(candidate));
    }
  }
  return identities;
}

/**
 * Object path of a stored media item: a plain path, a Firebase download URL
 * (`…/o/<encoded path>`) or a direct `storage.googleapis.com/<bucket>/<path>` URL.
 */
export function storagePathFromMediaUrl(src: unknown): string | undefined {
  if (typeof src !== "string" || !src) return undefined;
  if (!src.startsWith("http")) return src;
  try {
    const url = new URL(src);
    const firebase = /\/o\/([^?]+)/u.exec(url.pathname);
    if (firebase) return decodeURIComponent(firebase[1]);
    if (url.hostname === "storage.googleapis.com") {
      const [, , ...rest] = url.pathname.split("/");
      return rest.length > 0 ? decodeURIComponent(rest.join("/")) : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}
