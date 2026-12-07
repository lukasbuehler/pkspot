import {randomUUID} from "node:crypto";
import {finished} from "node:stream/promises";
import * as admin from "firebase-admin";
import {FieldPath} from "firebase-admin/firestore";
import {getStorage} from "firebase-admin/storage";
import {logger} from "firebase-functions/v2";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import {onSchedule} from "firebase-functions/v2/scheduler";
import type {SafetyCaseSchema} from "../../src/db/schemas/SafetyCaseSchema";
import type {
  ExportMyUserDataRequest,
  ExportMyUserDataResponse,
  UserDataExportReady,
  UserDataExportStateSchema,
} from "../../src/db/schemas/UserDataExportSchema";
import {SAFETY_CASE_HOLDS, publicSafetyCaseView} from "./safetyCaseHelpers";
import {DEFAULT_STORAGE_BUCKET} from "./storageBucket";
import {
  NOT_EXPORTED,
  USER_DATA_EXPORT_INTERVAL_MS,
  USER_DATA_EXPORT_SOURCES,
  ZipWriter,
  decideUserDataExport,
  exportAuthUser,
  exportDocument,
  exportReadme,
  exportableMediaPath,
  heldMediaIdentities,
  isStaleExportDeletion,
  mediaIdentity,
  mediaZipPath,
  omitFields,
  reporterSafetyCaseView,
  toExportValue,
  type ExportedDocument,
  type UserDataExportSource,
} from "./userDataExport";

const db = () => admin.firestore();
const STATE_COLLECTION = "user_data_exports";
/** Private Storage prefix. storage.rules deny all client access to it. */
const STORAGE_PREFIX = "user_data_exports";
/** Long enough for a coffee break; the card offers a new link after it. */
const LINK_TTL_MS = 60 * 60 * 1_000;
/** Records per data area; a larger area is cut off and marked `truncated`. */
const MAX_DOCUMENTS_PER_AREA = 10_000;
/** Media caps keep the archive below the ZIP32 limit and the timeout. */
const MAX_MEDIA_FILES = 1_000;
const MAX_MEDIA_BYTES = 1.5 * 1024 * 1024 * 1024;
/** Safety cases per role (submitted, concerning you). */
const MAX_SAFETY_CASES_PER_ROLE = 500;

interface AreaOutput {
  description: string;
  documents?: ExportedDocument[] | unknown[];
  count?: number;
  truncated?: boolean;
}

interface MediaEntry {
  storage_path: string;
  zip_path?: string;
  size_bytes?: number;
  content_type?: string;
  included: boolean;
  /** `restricted`: a moderation decision holds this upload. */
  reason?: "missing" | "limit" | "restricted";
}

function documentsArea(
  source: UserDataExportSource,
  docs: admin.firestore.DocumentSnapshot[],
): AreaOutput {
  const present = docs.filter((doc) => doc.exists);
  return {
    description: source.description,
    documents: present
      .slice(0, MAX_DOCUMENTS_PER_AREA)
      .map((doc) => exportDocument(doc.ref.path, doc.data() ?? {}, source.omit))
      .map((document, index) => source.transform?.(document, index) ?? document),
    ...(present.length > MAX_DOCUMENTS_PER_AREA ? {truncated: true} : {}),
  };
}

async function safetyCasesArea(uid: string, source: UserDataExportSource): Promise<AreaOutput> {
  const [submitted, concerning] = await Promise.all([
    db().collection("safety_cases").where("submitter_uid", "==", uid).limit(MAX_SAFETY_CASES_PER_ROLE + 1).get(),
    db().collection("safety_cases").where("subject_uid", "==", uid).limit(MAX_SAFETY_CASES_PER_ROLE + 1).get(),
  ]);
  const views: unknown[] = [];
  let truncated = false;
  for (const [role, snapshot] of [["submitter", submitted], ["subject", concerning]] as const) {
    if (snapshot.size > MAX_SAFETY_CASES_PER_ROLE) truncated = true;
    for (const caseDocument of snapshot.docs.slice(0, MAX_SAFETY_CASES_PER_ROLE)) {
      // The participant view hides reporter details from the subject and
      // staff-only events and notes from both (FADP Art. 26, GDPR Art. 15(4)).
      const view = await publicSafetyCaseView({
        caseRef: caseDocument.ref,
        caseData: caseDocument.data() as SafetyCaseSchema,
        role,
      });
      const subjectView = {...view, subject: view.subject as unknown as Record<string, unknown>};
      views.push(toExportValue({
        role,
        ...(role === "submitter" ?
          reporterSafetyCaseView(subjectView) :
          {...subjectView, subject: omitFields(subjectView.subject, ["owner_uid", "storage_path"])}),
      }));
    }
  }
  return {description: source.description, documents: views, ...(truncated ? {truncated: true} : {})};
}

interface MediaSelection {
  area: AreaOutput;
  paths: string[];
  /** Approved uploads a moderation decision currently holds. */
  restricted: string[];
}

/** Identities (see `mediaIdentity`) of the person's uploads that a moderation decision holds. */
async function heldMediaOf(uid: string): Promise<Set<string>> {
  const holds = await db().collection(SAFETY_CASE_HOLDS).where("subject.owner_uid", "==", uid).get();
  return heldMediaIdentities(holds.docs.map((doc) => doc.data()));
}

async function mediaArea(uid: string, source: UserDataExportSource): Promise<MediaSelection> {
  const [reviews, held] = await Promise.all([
    db()
      .collection("media_upload_reviews")
      .where("uid", "==", uid)
      .limit(MAX_DOCUMENTS_PER_AREA + 1)
      .get(),
    heldMediaOf(uid),
  ]);
  // Only approved uploads: anything else is in quarantine, blocked or under
  // review and may not be redistributed (see NOT_EXPORTED).
  const approved = reviews.docs
    .slice(0, MAX_DOCUMENTS_PER_AREA)
    .filter((doc) => doc.data()["status"] === "approved");
  // A media hold moves the published file away but leaves the approval and
  // the archived original in place, so held uploads are skipped by identity.
  const paths = new Set<string>();
  const restricted = new Set<string>();
  for (const candidate of [`profile_pictures/${uid}`, ...approved.map((review) => review.data()["approved_path"])]) {
    const path = exportableMediaPath(candidate);
    if (!path) continue;
    (held.has(mediaIdentity(path)) ? restricted : paths).add(path);
  }
  return {
    area: {
      description: source.description,
      documents: approved.map((doc) => exportDocument(doc.ref.path, doc.data(), source.omit)),
      ...(reviews.size > MAX_DOCUMENTS_PER_AREA ? {truncated: true} : {}),
    },
    paths: [...paths],
    restricted: [...restricted],
  };
}

interface CollectedAreas {
  areas: Record<string, AreaOutput>;
  mediaPaths: string[];
  restrictedMedia: string[];
}

async function collectAreas(uid: string): Promise<CollectedAreas> {
  const areas: Record<string, AreaOutput> = {};
  let mediaPaths: string[] = [];
  let restrictedMedia: string[] = [];
  for (const source of USER_DATA_EXPORT_SOURCES) {
    switch (source.kind) {
    case "auth": {
      const user = await admin.auth().getUser(uid);
      areas[source.area] = {description: source.description, documents: [exportAuthUser(user)]};
      break;
    }
    case "document":
      areas[source.area] = documentsArea(source, [await db().doc(source.path(uid)).get()]);
      break;
    case "collection": {
      const snapshot = await db()
        .collection(source.path(uid))
        .orderBy(FieldPath.documentId())
        .limit(MAX_DOCUMENTS_PER_AREA + 1)
        .get();
      areas[source.area] = documentsArea(source, snapshot.docs);
      break;
    }
    case "query": {
      const base = source.group ?
        db().collectionGroup(source.collection) :
        db().collection(source.collection);
      const snapshot = await base
        .where(source.field, "==", uid)
        .limit(MAX_DOCUMENTS_PER_AREA + 1)
        .get();
      areas[source.area] = documentsArea(source, snapshot.docs);
      break;
    }
    case "count": {
      const count = await db().collection(source.path(uid)).count().get();
      areas[source.area] = {description: source.description, count: count.data().count};
      break;
    }
    case "safety_cases":
      areas[source.area] = await safetyCasesArea(uid, source);
      break;
    case "media": {
      const media = await mediaArea(uid, source);
      areas[source.area] = media.area;
      mediaPaths = media.paths;
      restrictedMedia = media.restricted;
      break;
    }
    }
  }
  return {areas, mediaPaths, restrictedMedia};
}

/**
 * Prefers the file at its published path. Resized images move their original
 * to `resized_originals/<path>`, which is the full-quality upload.
 */
async function resolveMediaFile(
  bucket: ReturnType<ReturnType<typeof getStorage>["bucket"]>,
  path: string,
) {
  for (const candidate of [path, `resized_originals/${path}`]) {
    const file = bucket.file(candidate);
    const [exists] = await file.exists();
    if (exists) {
      const [metadata] = await file.getMetadata();
      return {file, metadata};
    }
  }
  return null;
}

interface BuiltExport {
  storagePath: string;
  sizeBytes: number;
  /** Storage paths of the media files in the ZIP. */
  includedMedia: string[];
}

async function buildExport(uid: string, exportId: string, now: Date): Promise<BuiltExport> {
  const bucket = getStorage().bucket(DEFAULT_STORAGE_BUCKET);
  const storagePath = `${STORAGE_PREFIX}/${uid}/${exportId}.zip`;
  const {areas, mediaPaths, restrictedMedia} = await collectAreas(uid);

  const output = bucket.file(storagePath).createWriteStream({
    contentType: "application/zip",
    metadata: {
      cacheControl: "private, no-store",
      metadata: {uid, export_id: exportId},
    },
  });
  const uploaded = finished(output);
  // Keeps an upload error from becoming an unhandled rejection before the
  // writer awaits `uploaded` below; the writer sees the same error.
  uploaded.catch(() => undefined);
  const zip = new ZipWriter(output, now);

  try {
    const media: MediaEntry[] = restrictedMedia.map((path) => ({
      storage_path: path,
      included: false,
      reason: "restricted" as const,
    }));
    let mediaBytes = 0;
    let mediaFiles = 0;
    for (const path of mediaPaths) {
      const resolved = await resolveMediaFile(bucket, path);
      if (!resolved) {
        // The profile picture path is always checked; most people have none.
        if (path !== `profile_pictures/${uid}`) media.push({storage_path: path, included: false, reason: "missing"});
        continue;
      }
      const size = Number(resolved.metadata.size ?? 0);
      if (mediaFiles >= MAX_MEDIA_FILES || mediaBytes + size > MAX_MEDIA_BYTES) {
        media.push({storage_path: path, size_bytes: size, included: false, reason: "limit"});
        continue;
      }
      const zipPath = mediaZipPath(path, resolved.metadata.contentType);
      await zip.addStream(zipPath, resolved.file.createReadStream(), 0);
      mediaBytes += size;
      mediaFiles += 1;
      media.push({
        storage_path: path,
        zip_path: zipPath,
        size_bytes: size,
        content_type: resolved.metadata.contentType,
        included: true,
      });
    }

    const generatedAt = now.toISOString();
    const data = {
      format: "pkspot-user-data-export",
      format_version: 1,
      generated_at: generatedAt,
      uid,
      areas,
      media,
      not_included: NOT_EXPORTED,
    };
    await zip.addBuffer("data.json", JSON.stringify(data, null, 2));
    await zip.addBuffer("README.txt", exportReadme(generatedAt));
    const sizeBytes = await zip.finish();
    await uploaded;
    return {
      storagePath,
      sizeBytes,
      includedMedia: media.filter((entry) => entry.included).map((entry) => entry.storage_path),
    };
  } catch (error) {
    output.destroy(error instanceof Error ? error : new Error(String(error)));
    await bucket.file(storagePath).delete({ignoreNotFound: true}).catch(() => undefined);
    throw error;
  }
}

async function downloadLink(storagePath: string, createdAt: Date): Promise<{url: string; expiresAt: Date}> {
  const file = getStorage().bucket(DEFAULT_STORAGE_BUCKET).file(storagePath);
  const expiresAt = new Date(Date.now() + LINK_TTL_MS);
  const filename = `pkspot-data-export-${createdAt.toISOString().slice(0, 10)}.zip`;
  if (process.env["FUNCTIONS_EMULATOR"] === "true") {
    // The Storage emulator cannot verify V4 signatures and the emulator has no
    // signing credentials, so local runs use a download token instead.
    const token = randomUUID();
    await file.setMetadata({metadata: {firebaseStorageDownloadTokens: token}});
    const host = process.env["FIREBASE_STORAGE_EMULATOR_HOST"] ?? "127.0.0.1:9199";
    return {
      url: `http://${host}/v0/b/${file.bucket.name}/o/${encodeURIComponent(storagePath)}?alt=media&token=${token}`,
      expiresAt,
    };
  }
  const [url] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: expiresAt,
    responseDisposition: `attachment; filename="${filename}"`,
    responseType: "application/zip",
  });
  return {url, expiresAt};
}

async function readyResponse(
  state: Pick<UserDataExportStateSchema, "export_id" | "storage_path" | "size_bytes" | "completed_at_raw_ms">,
  reused: boolean,
): Promise<UserDataExportReady> {
  const createdAt = new Date(state.completed_at_raw_ms ?? Date.now());
  const link = await downloadLink(state.storage_path!, createdAt);
  return {
    status: "ready",
    export_id: state.export_id,
    download_url: link.url,
    url_expires_at: link.expiresAt.toISOString(),
    created_at: createdAt.toISOString(),
    next_export_available_at: new Date(createdAt.getTime() + USER_DATA_EXPORT_INTERVAL_MS).toISOString(),
    size_bytes: state.size_bytes ?? 0,
    reused,
  };
}

/**
 * Deletes every export file and the export state of a deleted account.
 *
 * The state is first marked `deleting`, so a build that is still running
 * cannot publish: publishing only succeeds while the state still names that
 * build (see `publishExport`). The marker is removed with the files.
 */
export async function deleteUserDataExports(uid: string): Promise<void> {
  const stateRef = db().doc(`${STATE_COLLECTION}/${uid}`);
  // Every export claims this state before it writes a file. The state goes
  // only with the files, or when a failed build gives up for an account that
  // is already gone; the 7-day lifecycle rule covers any part it left. So
  // without a state there is nothing to delete, and most account deletions
  // skip Storage entirely.
  if (!(await stateRef.get()).exists) return;
  await stateRef.set({
    status: "deleting",
    export_id: "account-deletion",
    started_at_raw_ms: Date.now(),
  } satisfies UserDataExportStateSchema);
  await getStorage()
    .bucket(DEFAULT_STORAGE_BUCKET)
    .deleteFiles({prefix: `${STORAGE_PREFIX}/${uid}/`});
  await stateRef.delete();
}

/**
 * Finishes export cleanups that account deletion left half done: when the
 * Storage delete failed, the `deleting` marker stays, and the 7-day lifecycle
 * rule removes only the files. Only account deletion (`deleteAccountData`)
 * writes the marker, so finishing the cleanup again is safe.
 */
export const finishUserDataExportDeletions = onSchedule(
  {schedule: "43 4 * * *", timeZone: "Europe/Zurich"},
  async () => {
    const nowMs = Date.now();
    const markers = await db().collection(STATE_COLLECTION).where("status", "==", "deleting").limit(500).get();
    let finished = 0;
    for (const marker of markers.docs) {
      if (!isStaleExportDeletion(marker.data() as UserDataExportStateSchema, nowMs)) continue;
      try {
        await deleteUserDataExports(marker.id);
        finished += 1;
      } catch (error) {
        logger.warn("Could not finish a data export deletion", {uid: marker.id, error});
      }
    }
    if (finished > 0) logger.info("Finished data export deletions", {finished});
  },
);

async function accountExists(uid: string): Promise<boolean> {
  try {
    await admin.auth().getUser(uid);
    return true;
  } catch (error) {
    if ((error as {code?: unknown}).code === "auth/user-not-found") return false;
    throw error;
  }
}

/**
 * Writes `next`, or deletes the state when `next` is null, only while the
 * state still names this build. Account deletion, or another request whose
 * lease replaced an expired one, changes the state first, and then this build
 * must not write.
 */
async function writeIfStillBuilding(
  stateRef: admin.firestore.DocumentReference,
  exportId: string,
  next: UserDataExportStateSchema | null,
): Promise<boolean> {
  return db().runTransaction(async (transaction) => {
    const current = (await transaction.get(stateRef)).data() as UserDataExportStateSchema | undefined;
    if (current?.status !== "building" || current.export_id !== exportId) return false;
    if (next) transaction.set(stateRef, next);
    else transaction.delete(stateRef);
    return true;
  });
}

const deleteExportFile = (storagePath: string) =>
  getStorage()
    .bucket(DEFAULT_STORAGE_BUCKET)
    .file(storagePath)
    .delete({ignoreNotFound: true})
    .catch((error: unknown) => logger.warn("Could not delete an abandoned data export", {storagePath, error}));

/** Removes the person's earlier export files once a new one is ready. */
async function deleteOlderExports(uid: string, keepPath: string): Promise<void> {
  const [files] = await getStorage()
    .bucket(DEFAULT_STORAGE_BUCKET)
    .getFiles({prefix: `${STORAGE_PREFIX}/${uid}/`});
  await Promise.all(
    files
      .filter((file) => file.name !== keepPath)
      .map((file) => file.delete({ignoreNotFound: true})),
  );
}

/**
 * Builds a ZIP of the caller's own personal data and returns a short-lived
 * download link. It deliberately does not check `moderation_state` or the age
 * policy: suspended accounts, including under-13 accounts waiting for
 * deletion, keep their right of access until the account is deleted.
 */
export const exportMyUserData = onCall<ExportMyUserDataRequest, Promise<ExportMyUserDataResponse>>(
  {
    cors: true,
    enforceAppCheck: true,
    invoker: "public",
    memory: "1GiB",
    timeoutSeconds: 540,
    concurrency: 1,
  },
  async (request) => {
    const uid = request.auth?.uid;
    if (!uid) throw new HttpsError("unauthenticated", "Sign in to export your data.");
    // An ID token stays valid for up to an hour after the account is deleted.
    if (!(await accountExists(uid))) throw new HttpsError("not-found", "This account no longer exists.");
    const stateRef = db().doc(`${STATE_COLLECTION}/${uid}`);

    // At most two rounds: the second runs only when a recent export's file
    // has gone missing, or a moderation hold started during the first build.
    let missingStoragePath: string | undefined;
    for (let round = 0; round < 2; round++) {
      const nowMs = Date.now();
      const exportId = `${new Date(nowMs).toISOString().slice(0, 10)}-${randomUUID()}`;
      const decision = await db().runTransaction(async (transaction) => {
        const snapshot = await transaction.get(stateRef);
        const state = snapshot.data() as UserDataExportStateSchema | undefined;
        const next = decideUserDataExport(state, nowMs, missingStoragePath);
        if (next.action === "build") {
          const building: UserDataExportStateSchema = {
            status: "building",
            export_id: exportId,
            started_at_raw_ms: nowMs,
          };
          transaction.set(stateRef, building);
        }
        return next;
      });

      if (decision.action === "refuse") {
        throw new HttpsError("not-found", "This account no longer exists.");
      }
      if (decision.action === "wait") {
        return {status: "in_progress", retry_after_seconds: decision.retry_after_seconds};
      }
      if (decision.action === "reuse") {
        const [exists] = await getStorage()
          .bucket(DEFAULT_STORAGE_BUCKET)
          .file(decision.state.storage_path)
          .exists();
        if (exists) {
          const response = await readyResponse(decision.state, true);
          // Account deletion can start after the check above. Its cleanup
          // may not have reached this file yet.
          if (!(await accountExists(uid))) {
            await deleteUserDataExports(uid);
            throw new HttpsError("not-found", "This account no longer exists.");
          }
          return response;
        }
        missingStoragePath = decision.state.storage_path;
        continue;
      }

      let built: BuiltExport;
      try {
        built = await buildExport(uid, exportId, new Date(nowMs));
      } catch (error) {
        // Account deletion may have run while this build held its lease, and
        // then the Auth read in the build fails. The deleted account must not
        // get its export state back.
        if (!(await accountExists(uid).catch(() => true))) {
          await writeIfStillBuilding(stateRef, exportId, null).catch(() => undefined);
          throw new HttpsError("not-found", "This account no longer exists.");
        }
        logger.error("User data export failed", {uid, export_id: exportId, error});
        await writeIfStillBuilding(stateRef, exportId, {
          status: "failed",
          export_id: exportId,
          started_at_raw_ms: nowMs,
          failure: error instanceof Error ? error.message.slice(0, 500) : "unknown",
        }).catch((stateError: unknown) =>
          logger.warn("Could not record the failed data export", {uid, error: stateError}));
        throw new HttpsError("internal", "The export could not be created. Please try again later.");
      }

      // A moderation hold that started during the build may cover a file the
      // ZIP already contains. Such a build is discarded and, in the first
      // round, built again without that file. A failed state does not count
      // against the rate limit.
      const heldNow = await heldMediaOf(uid);
      if (built.includedMedia.some((path) => heldNow.has(mediaIdentity(path)))) {
        await deleteExportFile(built.storagePath);
        await writeIfStillBuilding(stateRef, exportId, {
          status: "failed",
          export_id: exportId,
          started_at_raw_ms: nowMs,
          failure: "A moderation hold started during the build.",
        });
        logger.info("Discarded a data export that contained newly held media", {uid, export_id: exportId});
        missingStoragePath = undefined;
        continue;
      }

      const ready: UserDataExportStateSchema = {
        status: "ready",
        export_id: exportId,
        started_at_raw_ms: nowMs,
        completed_at_raw_ms: Date.now(),
        storage_path: built.storagePath,
        size_bytes: built.sizeBytes,
      };
      if (!(await writeIfStillBuilding(stateRef, exportId, ready))) {
        // Account deletion started, or this build outlived its lease.
        await deleteExportFile(built.storagePath);
        if (!(await accountExists(uid))) throw new HttpsError("not-found", "This account no longer exists.");
        throw new HttpsError("aborted", "The export was replaced by a newer request. Please try again.");
      }
      // The account may have been deleted after the check above and its
      // cleanup may have run before this export was published.
      if (!(await accountExists(uid))) {
        await deleteUserDataExports(uid);
        throw new HttpsError("not-found", "This account no longer exists.");
      }
      await deleteOlderExports(uid, built.storagePath).catch((error: unknown) =>
        logger.warn("Could not delete older data exports", {uid, error}));
      logger.info("Built user data export", {
        uid,
        export_id: exportId,
        size_bytes: built.sizeBytes,
        media_files: built.includedMedia.length,
        duration_ms: Date.now() - nowMs,
      });
      return readyResponse(ready, false);
    }
    throw new HttpsError("internal", "The export could not be created. Please try again later.");
  },
);
