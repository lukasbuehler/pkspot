import {randomUUID} from "node:crypto";
import {finished} from "node:stream/promises";
import * as admin from "firebase-admin";
import {FieldPath} from "firebase-admin/firestore";
import {getStorage} from "firebase-admin/storage";
import {logger} from "firebase-functions/v2";
import {HttpsError, onCall} from "firebase-functions/v2/https";
import type {SafetyCaseSchema} from "../../src/db/schemas/SafetyCaseSchema";
import type {
  ExportMyUserDataRequest,
  ExportMyUserDataResponse,
  UserDataExportReady,
  UserDataExportStateSchema,
} from "../../src/db/schemas/UserDataExportSchema";
import {publicSafetyCaseView} from "./safetyCaseHelpers";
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
  mediaZipPath,
  omitFields,
  toExportValue,
  type ExportedDocument,
  type UserDataExportSource,
} from "./userDataExport";

const db = () => admin.firestore();
const STATE_COLLECTION = "user_data_exports";
/** Private Storage prefix. storage.rules deny all client access to it. */
const STORAGE_PREFIX = "user_data_exports";
const LINK_TTL_MS = 15 * 60 * 1_000;
/** Records per data area; a larger area is cut off and marked `truncated`. */
const MAX_DOCUMENTS_PER_AREA = 10_000;
/** Media caps keep the archive below the ZIP32 limit and the timeout. */
const MAX_MEDIA_FILES = 1_000;
const MAX_MEDIA_BYTES = 1.5 * 1024 * 1024 * 1024;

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
  reason?: "missing" | "limit";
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
      .map((doc) => exportDocument(doc.ref.path, doc.data() ?? {}, source.omit)),
    ...(present.length > MAX_DOCUMENTS_PER_AREA ? {truncated: true} : {}),
  };
}

async function safetyCasesArea(uid: string, source: UserDataExportSource): Promise<AreaOutput> {
  const [submitted, concerning] = await Promise.all([
    db().collection("safety_cases").where("submitter_uid", "==", uid).limit(500).get(),
    db().collection("safety_cases").where("subject_uid", "==", uid).limit(500).get(),
  ]);
  const views: unknown[] = [];
  for (const [role, snapshot] of [["submitter", submitted], ["subject", concerning]] as const) {
    for (const caseDocument of snapshot.docs) {
      // The participant view hides reporter details from the subject and
      // staff-only events and notes from both (FADP Art. 26, GDPR Art. 15(4)).
      const view = await publicSafetyCaseView({
        caseRef: caseDocument.ref,
        caseData: caseDocument.data() as SafetyCaseSchema,
        role,
      });
      // The submitter view names the reported account; its ID and storage
      // path are that person's data. Type, label and path identify the case.
      views.push(toExportValue({role, ...view, subject: omitFields(
        view.subject as unknown as Record<string, unknown>,
        ["owner_uid", "storage_path"],
      )}));
    }
  }
  return {description: source.description, documents: views};
}

async function mediaArea(
  uid: string,
  source: UserDataExportSource,
): Promise<{area: AreaOutput; paths: string[]}> {
  const reviews = await db()
    .collection("media_upload_reviews")
    .where("uid", "==", uid)
    .limit(MAX_DOCUMENTS_PER_AREA)
    .get();
  // Only approved uploads: anything else is in quarantine, blocked or under
  // review and may not be redistributed (see NOT_EXPORTED).
  const approved = reviews.docs.filter((doc) => doc.data()["status"] === "approved");
  const paths = new Set<string>([`profile_pictures/${uid}`]);
  for (const review of approved) {
    const path = exportableMediaPath(review.data()["approved_path"]);
    if (path) paths.add(path);
  }
  return {
    area: {
      description: source.description,
      documents: approved.map((doc) => exportDocument(doc.ref.path, doc.data(), source.omit)),
    },
    paths: [...paths],
  };
}

async function collectAreas(uid: string): Promise<{areas: Record<string, AreaOutput>; mediaPaths: string[]}> {
  const areas: Record<string, AreaOutput> = {};
  let mediaPaths: string[] = [];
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
      break;
    }
    }
  }
  return {areas, mediaPaths};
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

async function buildExport(uid: string, exportId: string, now: Date): Promise<{storagePath: string; sizeBytes: number}> {
  const bucket = getStorage().bucket(DEFAULT_STORAGE_BUCKET);
  const storagePath = `${STORAGE_PREFIX}/${uid}/${exportId}.zip`;
  const {areas, mediaPaths} = await collectAreas(uid);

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
    const media: MediaEntry[] = [];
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
    return {storagePath, sizeBytes};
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

/** Deletes every export file and the export state of a deleted account. */
export async function deleteUserDataExports(uid: string): Promise<void> {
  await getStorage()
    .bucket(DEFAULT_STORAGE_BUCKET)
    .deleteFiles({prefix: `${STORAGE_PREFIX}/${uid}/`});
  await db().doc(`${STATE_COLLECTION}/${uid}`).delete();
}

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
    const stateRef = db().doc(`${STATE_COLLECTION}/${uid}`);

    // At most two rounds: the second runs only when a recent export's file
    // has gone missing and must be rebuilt.
    for (let round = 0; round < 2; round++) {
      const nowMs = Date.now();
      const exportId = `${new Date(nowMs).toISOString().slice(0, 10)}-${randomUUID()}`;
      const decision = await db().runTransaction(async (transaction) => {
        const snapshot = await transaction.get(stateRef);
        const state = snapshot.data() as UserDataExportStateSchema | undefined;
        const next = round === 0 ? decideUserDataExport(state, nowMs) : {action: "build" as const};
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

      if (decision.action === "wait") {
        return {status: "in_progress", retry_after_seconds: decision.retry_after_seconds};
      }
      if (decision.action === "reuse") {
        const [exists] = await getStorage()
          .bucket(DEFAULT_STORAGE_BUCKET)
          .file(decision.state.storage_path)
          .exists();
        if (exists) return readyResponse(decision.state, true);
        continue;
      }

      try {
        const {storagePath, sizeBytes} = await buildExport(uid, exportId, new Date(nowMs));
        const ready: UserDataExportStateSchema = {
          status: "ready",
          export_id: exportId,
          started_at_raw_ms: nowMs,
          completed_at_raw_ms: Date.now(),
          storage_path: storagePath,
          size_bytes: sizeBytes,
        };
        await stateRef.set(ready);
        await deleteOlderExports(uid, storagePath).catch((error: unknown) =>
          logger.warn("Could not delete older data exports", {uid, error}));
        logger.info("Built user data export", {uid, export_id: exportId, size_bytes: sizeBytes});
        return readyResponse(ready, false);
      } catch (error) {
        logger.error("User data export failed", {uid, export_id: exportId, error});
        await stateRef.set({
          status: "failed",
          export_id: exportId,
          started_at_raw_ms: nowMs,
          failure: error instanceof Error ? error.message.slice(0, 500) : "unknown",
        } satisfies UserDataExportStateSchema);
        throw new HttpsError("internal", "The export could not be created. Please try again later.");
      }
    }
    throw new HttpsError("internal", "The export could not be created. Please try again later.");
  },
);
