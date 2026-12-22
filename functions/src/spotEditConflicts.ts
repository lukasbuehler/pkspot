import {GeoPoint, Timestamp} from "firebase-admin/firestore";

/** The parts of a Spot edit that decide whether it is still safe to apply. */
export interface ComparableSpotEdit {
  approved?: boolean;
  /** Written together with the Spot's data, a moment before `approved`. */
  applied_at?: unknown;
  modification_type?: "APPEND" | "OVERWRITE";
  user?: {uid?: string};
  processed_at?: unknown;
  decision_at?: unknown;
  data?: Record<string, unknown>;
  prevData?: Record<string, unknown>;
}

/** Edits write these maps key by key, every other field as a whole. */
const MERGED_FIELDS = new Set(["amenities", "external_references", "name", "description"]);
/** Two spellings of one value. */
const FIELD_ALIASES: Record<string, string> = {
  location_raw: "location",
  bounds_raw: "bounds",
};
const IGNORED_FIELDS = new Set(["source"]);

/** An edit with the time the server stored it, in milliseconds. */
export interface StoredSpotEdit {
  id: string;
  createdAtMs: number;
  edit: ComparableSpotEdit;
}

/**
 * The other edits that changed the Spot after `edit` was written: those written later, and older ones that were only approved later.
 * An author who edits twice knows their own first edit, so that one is left out.
 */
export function editsAppliedSince(
  {id, createdAtMs, edit}: StoredSpotEdit,
  allEdits: readonly StoredSpotEdit[],
): ComparableSpotEdit[] {
  return allEdits
    .filter((other) => {
      if (other.id === id || !isApplied(other.edit)) return false;
      if (other.createdAtMs > createdAtMs) return true;
      const sameAuthor = edit.user?.uid !== undefined && other.edit.user?.uid === edit.user.uid;
      return !sameAuthor && appliedAtMs(other.edit) > createdAtMs;
    })
    .map((other) => other.edit);
}

function appliedAtMs(edit: ComparableSpotEdit): number {
  const at = edit.applied_at ?? edit.decision_at ?? edit.processed_at;
  return at instanceof Timestamp ? at.toMillis() : 0;
}

/**
 * The fields of `edit` that a later edit has changed on the Spot since.
 * Applying `edit` would undo that later change. Fields nobody touched since
 * are not listed, and neither are values the Spot already has.
 *
 * `appliedSince` comes from `editsAppliedSince`.
 */
export function outdatedSpotEditFields(
  edit: ComparableSpotEdit,
  appliedSince: readonly ComparableSpotEdit[],
  spot: Record<string, unknown>,
): string[] {
  const changedSince = new Set(
    appliedSince.flatMap((applied) => changedFields(applied)),
  );
  return changedFields(edit).filter((field) => {
    if (field === "media") {
      return edit.modification_type === "OVERWRITE" &&
        mediaChangedSince(edit, changedSince.has(field), spot);
    }
    return changedSince.has(field) &&
      comparable(valueAt(edit.data, field)) !== comparable(valueAt(spot, field));
  });
}

function isApplied(edit: ComparableSpotEdit): boolean {
  return edit.approved === true || edit.applied_at !== undefined;
}

function changedFields(edit: ComparableSpotEdit): string[] {
  const fields = new Set<string>();
  for (const [key, value] of Object.entries(edit.data ?? {})) {
    if (value === undefined || IGNORED_FIELDS.has(key)) continue;
    if (MERGED_FIELDS.has(key)) {
      if (!isRecord(value)) continue;
      for (const nested of Object.keys(value)) fields.add(`${key}.${nested}`);
    } else {
      fields.add(FIELD_ALIASES[key] ?? key);
    }
  }
  return [...fields];
}

/**
 * An overwriting media edit carries the whole list. Photos can also come and
 * go without an edit (moderation, uploads), so the list the author saw is
 * compared too: the edit must neither bring a removed photo back nor drop one
 * the author never saw, because dropping deletes the file.
 */
function mediaChangedSince(
  edit: ComparableSpotEdit,
  editedSince: boolean,
  spot: Record<string, unknown>,
): boolean {
  const next = mediaSources(edit.data?.["media"]);
  const current = mediaSources(spot["media"]);
  if (next.join("\n") === current.join("\n")) return false;
  if (editedSince) return true;
  if (!Array.isArray(edit.prevData?.["media"])) return false;
  const seen = mediaSources(edit.prevData["media"]);
  return next.some((src) => seen.includes(src) && !current.includes(src)) ||
    current.some((src) => !seen.includes(src) && !next.includes(src));
}

function mediaSources(media: unknown): string[] {
  return Array.isArray(media)
    ? media.map((item) => (isRecord(item) ? String(item["src"] ?? "") : ""))
    : [];
}

function valueAt(data: Record<string, unknown> | undefined, field: string): unknown {
  const [key, nested] = field.split(/\.(.*)/su);
  if (nested !== undefined && MERGED_FIELDS.has(key)) {
    const map = data?.[key];
    return isRecord(map) ? map[nested] : undefined;
  }
  // The raw form exists on every edit from the apps and on every Spot.
  const alias = Object.keys(FIELD_ALIASES).find((raw) => FIELD_ALIASES[raw] === key);
  return data?.[key] ?? (alias ? data?.[alias] : undefined);
}

/** One text per value: key order, null, and the shape of a point do not matter. */
function comparable(value: unknown): string {
  return JSON.stringify(normalized(value)) ?? "null";
}

function normalized(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof GeoPoint) return point(value.latitude, value.longitude);
  if (value instanceof Timestamp) return value.toMillis();
  if (Array.isArray(value)) return value.map(normalized);
  if (!isRecord(value)) return value;
  const latitude = value["latitude"] ?? value["_latitude"] ?? value["lat"];
  const longitude = value["longitude"] ?? value["_longitude"] ?? value["lng"];
  if (typeof latitude === "number" && typeof longitude === "number") {
    return point(latitude, longitude);
  }
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined && value[key] !== null)
      .map((key) => [key, normalized(value[key])]),
  );
}

function point(latitude: number, longitude: number) {
  return {lat: latitude, lng: longitude};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
