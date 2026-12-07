// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { GeoPoint, Timestamp } from "firebase-admin/firestore";
import JSZip from "jszip";
import {
  NOT_EXPORTED,
  USER_DATA_EXPORT_BUILD_LEASE_MS,
  USER_DATA_EXPORT_INTERVAL_MS,
  USER_DATA_EXPORT_SOURCES,
  USER_DATA_EXPORT_STALE_DELETION_MS,
  ZipWriter,
  countPeoplePresent,
  decideUserDataExport,
  exportAuthUser,
  exportDocument,
  exportableMediaPath,
  heldMediaIdentities,
  isStaleExportDeletion,
  mediaIdentity,
  mediaZipPath,
  omitFields,
  redactSocialNotification,
  reporterSafetyCaseView,
  storagePathFromMediaUrl,
  toExportValue,
} from "../functions/src/userDataExport";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function listTypeScriptFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = resolve(dir, entry);
    if (statSync(path).isDirectory()) return listTypeScriptFiles(path);
    return path.endsWith(".ts") && !path.endsWith(".spec.ts") ? [path] : [];
  });
}

/** Every `users/{uid}/<name>` subcollection named in rules or Functions code. */
function knownUserSubcollections(): Set<string> {
  const names = new Set<string>();
  const rules = readFileSync(resolve(repoRoot, "firestore.rules"), "utf8");
  const userBlock = rules.slice(
    rules.indexOf("match /users/{userId}"),
    rules.indexOf("match /public_user_profiles/"),
  );
  for (const name of userSubcollectionsInRules(userBlock, rules)) names.add(name);
  for (const file of listTypeScriptFiles(resolve(repoRoot, "functions/src"))) {
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/users\/\$\{[^}]+\}\/([A-Za-z0-9_-]+)/gu)) {
      names.add(match[1]);
    }
  }
  return names;
}

/**
 * Subcollection IDs declared in the rules, nested inside the `users/{userId}`
 * block or as a full path. IDs are whole path segments in any case.
 */
function userSubcollectionsInRules(userBlock: string, rules: string): Set<string> {
  const names = new Set<string>();
  for (const match of userBlock.matchAll(/match \/([A-Za-z0-9_-]+)\/\{/gu)) {
    if (match[1] !== "users") names.add(match[1]);
  }
  for (const match of rules.matchAll(/match \/users\/\{[A-Za-z0-9_]+\}\/([A-Za-z0-9_-]+)\//gu)) {
    names.add(match[1]);
  }
  return names;
}

async function zipToBuffer(build: (zip: ZipWriter) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = new Promise((resolveEnd) => out.on("end", resolveEnd));
  const zip = new ZipWriter(out, new Date("2026-11-24T10:20:30Z"));
  await build(zip);
  const written = await zip.finish();
  await ended;
  const buffer = Buffer.concat(chunks);
  expect(written).toBe(buffer.length);
  return buffer;
}

describe("user data export inventory", () => {
  it("names every data area once", () => {
    const areas = USER_DATA_EXPORT_SOURCES.map((source) => source.area);
    expect(new Set(areas).size).toBe(areas.length);
    for (const source of USER_DATA_EXPORT_SOURCES) {
      expect(source.description.length).toBeGreaterThan(5);
    }
  });

  it("exports or explains every users/{uid} subcollection", () => {
    const exported = new Set(
      USER_DATA_EXPORT_SOURCES.flatMap((source) =>
        source.kind === "collection" || source.kind === "count"
          ? [source.path("{uid}")]
          : [],
      ),
    );
    const missing = [...knownUserSubcollections()]
      .map((name) => `users/{uid}/${name}`)
      .filter((path) => !exported.has(path) && !(path in NOT_EXPORTED));
    expect(missing).toEqual([]);
  });

  it("finds subcollection IDs in rules whatever their case", () => {
    const userBlock = [
      "match /users/{userId} {",
      "  match /check_ins/{id} { allow read; }",
      "  match /savedRoutes/{id} { allow read; }",
      "}",
    ].join("\n");
    const rules = `${userBlock}\nmatch /users/{userId}/trainingPlans-v2/{id} { allow read; }`;
    expect([...userSubcollectionsInRules(userBlock, rules)].sort()).toEqual([
      "check_ins",
      "savedRoutes",
      "trainingPlans-v2",
    ]);
  });

  it("only exports the caller's records: every query filters by the caller", () => {
    for (const source of USER_DATA_EXPORT_SOURCES) {
      if (source.kind === "document" || source.kind === "collection" || source.kind === "count") {
        // Either under the person's user document or keyed by their uid.
        expect(source.path("UID_A")).toMatch(/^(users\/UID_A(\/|$)|[a-z_]+\/UID_A$)/u);
      }
      if (source.kind === "query") {
        expect(source.field).toMatch(/(^|\.)(uid|user_id|submitter_id|ownerUid)$/u);
      }
    }
  });
});

describe("toExportValue", () => {
  it("converts Firestore types to plain JSON", () => {
    const value = toExportValue({
      at: Timestamp.fromMillis(Date.UTC(2026, 10, 24, 8)),
      where: new GeoPoint(47.37, 8.54),
      date: new Date(Date.UTC(2026, 0, 1)),
      bytes: Buffer.from("hi"),
      nested: [{ at: Timestamp.fromMillis(0) }],
      skipped: undefined,
      nan: Number.NaN,
    });
    expect(value).toEqual({
      at: "2026-11-24T08:00:00.000Z",
      where: { latitude: 47.37, longitude: 8.54 },
      date: "2026-01-01T00:00:00.000Z",
      bytes: { base64: "aGk=" },
      nested: [{ at: "1970-01-01T00:00:00.000Z" }],
      nan: "NaN",
    });
  });

  it("removes omitted fields and keeps Timestamps elsewhere intact", () => {
    const data = {
      moderation_state: {
        status: "suspended",
        applied_at: Timestamp.fromMillis(0),
        applied_by: { uid: "staff", display_name: "Staff" },
      },
      review: { note: "internal", outcome: "approved" },
    };
    const exported = exportDocument("users/UID_A", data, [
      "moderation_state.applied_by",
      "review.note",
      "missing.path",
    ]);
    expect(exported).toEqual({
      path: "users/UID_A",
      id: "UID_A",
      data: {
        moderation_state: { status: "suspended", applied_at: "1970-01-01T00:00:00.000Z" },
        review: { outcome: "approved" },
      },
    });
    // The source document is not changed.
    expect(data.moderation_state.applied_by).toBeDefined();
    expect(omitFields(data, [])).toBe(data);
  });

  it("drops push tokens, staff notes and other people's identities by source", () => {
    const omitted = (area: string) =>
      USER_DATA_EXPORT_SOURCES.find((source) => source.area === area)?.omit ?? [];
    expect(omitted("notification_devices")).toContain("token");
    expect(omitted("profile")).toContain("moderation_state.applied_by");
    expect(omitted("spot_edits")).toEqual(expect.arrayContaining(["reviewed_by", "review_note"]));
    expect(omitted("reports_filed")).toEqual(
      expect.arrayContaining(["resolvedBy", "resolutionNote", "media.userId"]),
    );
    expect(omitted("event_ownership_claims")).toEqual(
      expect.arrayContaining(["owner_before", "decision.decided_by"]),
    );
  });
});

describe("exportAuthUser", () => {
  it("keeps account facts and leaves out credentials", () => {
    const exported = exportAuthUser({
      uid: "UID_A",
      email: "a@example.com",
      emailVerified: true,
      metadata: { creationTime: "Tue, 01 Sep 2026 10:00:00 GMT", lastSignInTime: "x", lastRefreshTime: null },
      providerData: [{ providerId: "password", email: "a@example.com", uid: "a@example.com" }],
      ...({ passwordHash: "secret", passwordSalt: "salt", tokensValidAfterTime: "y" } as object),
    });
    expect(exported).toMatchObject({
      uid: "UID_A",
      email: "a@example.com",
      email_verified: true,
      sign_in_methods: [{ provider: "password", email: "a@example.com" }],
    });
    expect(JSON.stringify(exported)).not.toMatch(/secret|salt|tokensValidAfter/u);
  });
});

describe("decideUserDataExport", () => {
  const now = Date.UTC(2026, 10, 24, 12);

  it("builds the first export and rebuilds after failures", () => {
    expect(decideUserDataExport(undefined, now)).toEqual({ action: "build" });
    expect(
      decideUserDataExport({ status: "failed", export_id: "x", started_at_raw_ms: now - 1_000 }, now),
    ).toEqual({ action: "build" });
  });

  it("asks the caller to wait while a build runs, until the lease expires", () => {
    const building = { status: "building" as const, export_id: "x", started_at_raw_ms: now - 10_000 };
    expect(decideUserDataExport(building, now)).toEqual({ action: "wait", retry_after_seconds: 60 });
    expect(
      decideUserDataExport({ ...building, started_at_raw_ms: now - USER_DATA_EXPORT_BUILD_LEASE_MS }, now),
    ).toEqual({ action: "build" });
    // Started by an instance whose clock runs slightly ahead.
    expect(decideUserDataExport({ ...building, started_at_raw_ms: now + 2_000 }, now)).toEqual({
      action: "wait",
      retry_after_seconds: 60,
    });
  });

  it("reuses a ready export for 24 hours, then builds a fresh one", () => {
    const ready = {
      status: "ready" as const,
      export_id: "x",
      started_at_raw_ms: now - 60_000,
      completed_at_raw_ms: now - 30_000,
      storage_path: "user_data_exports/UID_A/x.zip",
      size_bytes: 10,
    };
    expect(decideUserDataExport(ready, now)).toEqual({ action: "reuse", state: ready });
    expect(
      decideUserDataExport(
        { ...ready, completed_at_raw_ms: now - USER_DATA_EXPORT_INTERVAL_MS },
        now,
      ),
    ).toEqual({ action: "build" });
  });

  it("refuses while the account is being deleted", () => {
    expect(
      decideUserDataExport({ status: "deleting", export_id: "account-deletion", started_at_raw_ms: now }, now),
    ).toEqual({ action: "refuse" });
  });

  it("rebuilds a missing file only while the state still points to it", () => {
    const ready = {
      status: "ready" as const,
      export_id: "x",
      started_at_raw_ms: now - 60_000,
      completed_at_raw_ms: now - 30_000,
      storage_path: "user_data_exports/UID_A/x.zip",
      size_bytes: 10,
    };
    const missing = ready.storage_path;
    expect(decideUserDataExport(ready, now, missing)).toEqual({ action: "build" });
    // Another request already claimed the rebuild.
    expect(
      decideUserDataExport({ status: "building", export_id: "y", started_at_raw_ms: now - 1_000 }, now, missing),
    ).toEqual({ action: "wait", retry_after_seconds: 60 });
    // Another request already finished a newer export.
    const newer = { ...ready, export_id: "z", storage_path: "user_data_exports/UID_A/z.zip" };
    expect(decideUserDataExport(newer, now, missing)).toEqual({ action: "reuse", state: newer });
  });
});

describe("reporterSafetyCaseView", () => {
  it("keeps the reporter's text and removes the reported account's ID", () => {
    const named = reporterSafetyCaseView({
      subject: { type: "profile", owner_uid: "UID_B", path: "users/UID_B", label: "Bob Climber", storage_path: "x" },
      summary: "Report about Bob Climber",
      description: "Rude comments",
    });
    expect(named).toEqual({
      subject: { type: "profile", label: "Bob Climber" },
      summary: "Report about Bob Climber",
      description: "Rude comments",
    });
    const unnamed = reporterSafetyCaseView({
      subject: { type: "profile", owner_uid: "UID_B", path: "users/UID_B", label: "User UID_B" },
      summary: "Report about User UID_B",
    });
    expect(unnamed).toEqual({ subject: { type: "profile", label: "Profile" }, summary: "Report about Profile" });
    // A Spot is not a person: its path stays.
    expect(
      reporterSafetyCaseView({ subject: { type: "spot", path: "spots/S1", label: "Bridge" }, summary: "Report about Bridge" }),
    ).toEqual({ subject: { type: "spot", path: "spots/S1", label: "Bridge" }, summary: "Report about Bridge" });
  });
});

describe("isStaleExportDeletion", () => {
  const now = Date.UTC(2026, 11, 7, 12);
  const marker = { status: "deleting" as const, export_id: "account-deletion", started_at_raw_ms: now };

  it("finishes only deletion markers older than a day", () => {
    expect(isStaleExportDeletion(marker, now)).toBe(false);
    expect(isStaleExportDeletion(marker, now + USER_DATA_EXPORT_STALE_DELETION_MS - 1)).toBe(false);
    expect(isStaleExportDeletion(marker, now + USER_DATA_EXPORT_STALE_DELETION_MS)).toBe(true);
    expect(isStaleExportDeletion(undefined, now)).toBe(false);
    expect(
      isStaleExportDeletion({ status: "failed", export_id: "x", started_at_raw_ms: 0 }, now),
    ).toBe(false);
  });
});

describe("countPeoplePresent", () => {
  it("replaces the other people in a session with how many there were", () => {
    const document = {
      path: "users/UID_A/session_records/s1",
      id: "s1",
      data: {
        spot_visits: [],
        people_present: [
          { uid: "UID_B", display_name: "Bea", profile_picture: "https://example.com/b.jpg" },
          { uid: "UID_C", display_name: "Cem" },
        ],
      },
    };
    const exported = countPeoplePresent(document);
    expect(exported.data).toEqual({ spot_visits: [], people_present_count: 2 });
    expect(JSON.stringify(exported)).not.toContain("UID_B");
    expect(countPeoplePresent({ ...document, data: { spot_visits: [] } })).toEqual({
      ...document,
      data: { spot_visits: [] },
    });
  });
});

describe("redactSocialNotification", () => {
  const base = {
    path: "users/UID_A/notifications/follow_request_UID_A_UID_B_1",
    id: "follow_request_UID_A_UID_B_1",
  };

  it("keeps only type, state and timestamps of follow notifications", () => {
    const redacted = redactSocialNotification(
      {
        ...base,
        data: {
          type: "follow_request",
          active: true,
          channel_id: "follow_incoming",
          created_at: "2026-11-24T08:00:00.000Z",
          created_at_raw_ms: 1,
          read_at: "2026-11-24T09:00:00.000Z",
          path: "/u/UID_B",
          source_path: "users/UID_A/follow_requests/UID_B",
          dedupe_key: "follow_request_UID_A_UID_B_1",
          thread_key: "follow:UID_B",
          image_url: "https://example.test/bob.jpg",
          payload: { requester_id: "UID_B", requester_name: "Bob" },
          actions: [{ id: "accept_follow_request" }],
        },
      },
      2,
    );
    expect(redacted).toEqual({
      path: "users/UID_A/notifications/redacted-3",
      id: "redacted-3",
      data: {
        type: "follow_request",
        active: true,
        channel_id: "follow_incoming",
        created_at: "2026-11-24T08:00:00.000Z",
        created_at_raw_ms: 1,
        read_at: "2026-11-24T09:00:00.000Z",
        redacted: true,
      },
    });
    expect(JSON.stringify(redacted)).not.toMatch(/UID_B|Bob/u);
  });

  it("leaves other notification types unchanged", () => {
    const eventUpdate = { ...base, id: "event_update_1", data: { type: "event_update", payload: { event_id: "E1" } } };
    expect(redactSocialNotification(eventUpdate, 0)).toBe(eventUpdate);
  });

  it("is applied to the notifications area", () => {
    const source = USER_DATA_EXPORT_SOURCES.find((candidate) => candidate.area === "notifications");
    expect(source?.transform).toBe(redactSocialNotification);
  });
});

describe("held media", () => {
  it("matches an upload across its archived original and resized sizes", () => {
    expect(mediaIdentity("spot_pictures/abc.jpg")).toBe("spot_pictures/abc");
    expect(mediaIdentity("resized_originals/spot_pictures/abc.jpg")).toBe("spot_pictures/abc");
    expect(mediaIdentity("spot_pictures/abc_800x800.jpg")).toBe("spot_pictures/abc");
    expect(mediaIdentity("profile_pictures/UID_A")).toBe("profile_pictures/UID_A");
  });

  it("reads held paths from active media holds only", () => {
    const held = heldMediaIdentities([
      {
        kind: "media",
        state: "held",
        media_item: {
          src: "https://firebasestorage.googleapis.com/v0/b/bucket/o/spot_pictures%2Fheld_800x800.jpg?alt=media",
        },
        subject: { owner_uid: "UID_A" },
      },
      {
        kind: "media",
        state: "preparing",
        subject: { storage_path: "post_media/pending.webp" },
      },
      { kind: "media", state: "restored", subject: { storage_path: "spot_pictures/restored.jpg" } },
      { kind: "account", state: "held", subject: { storage_path: "spot_pictures/other.jpg" } },
    ]);
    expect([...held].sort()).toEqual(["post_media/pending", "spot_pictures/held"]);
  });

  it("reads Storage paths from download URLs and plain paths", () => {
    expect(
      storagePathFromMediaUrl("https://storage.googleapis.com/bucket/spot_pictures/a%20b.jpg"),
    ).toBe("spot_pictures/a b.jpg");
    expect(storagePathFromMediaUrl("spot_pictures/a.jpg")).toBe("spot_pictures/a.jpg");
    expect(storagePathFromMediaUrl("https://example.test/other")).toBeUndefined();
    expect(storagePathFromMediaUrl(undefined)).toBeUndefined();
  });
});

describe("exportableMediaPath", () => {
  it("accepts published media paths only", () => {
    expect(exportableMediaPath("spot_pictures/abc_DEF-1.jpg")).toBe("spot_pictures/abc_DEF-1.jpg");
    expect(exportableMediaPath("profile_pictures/UID_A")).toBe("profile_pictures/UID_A");
    // The old uploader turned a file name without a dot into the extension.
    expect(exportableMediaPath("spot_pictures/abc.old photo")).toBe("spot_pictures/abc.old photo");
    for (const path of [
      "spot_pictures/a\\..\\b.jpg",
      "spot_pictures/a\nb.jpg",
      "media_intake/UID_A/upload/file.jpg",
      "moderation_holds/case/file.jpg",
      "user_data_exports/UID_B/x.zip",
      "spot_pictures/../user_data_exports/UID_B/x.zip",
      "/spot_pictures/a.jpg",
      "spot_pictures",
      42,
    ]) {
      expect(exportableMediaPath(path)).toBeNull();
    }
  });
});

describe("mediaZipPath", () => {
  it("keeps existing extensions and adds one for extensionless profile pictures", () => {
    expect(mediaZipPath("spot_pictures/a.jpg", "image/jpeg")).toBe("media/spot_pictures/a.jpg");
    expect(mediaZipPath("profile_pictures/UID_A", "image/webp")).toBe("media/profile_pictures/UID_A.webp");
    expect(mediaZipPath("profile_pictures/UID_A", "application/octet-stream")).toBe("media/profile_pictures/UID_A");
  });
});

describe("ZipWriter", () => {
  it("writes an archive that standard readers open", async () => {
    const media = Buffer.alloc(300_000);
    for (let index = 0; index < media.length; index++) media[index] = (index * 7919) % 251;
    const buffer = await zipToBuffer(async (zip) => {
      await zip.addStream("media/spot_pictures/a.jpg", Readable.from([media.subarray(0, 1000), media.subarray(1000)]));
      await zip.addBuffer("data.json", JSON.stringify({ name: "Zürich Spot ✓" }));
      await zip.addBuffer("README.txt", "");
    });

    const archive = await JSZip.loadAsync(buffer, { checkCRC32: true });
    expect(Object.keys(archive.files).sort()).toEqual([
      "README.txt",
      "data.json",
      "media/spot_pictures/a.jpg",
    ]);
    expect(JSON.parse(await archive.file("data.json")!.async("string"))).toEqual({ name: "Zürich Spot ✓" });
    expect(Buffer.from(await archive.file("media/spot_pictures/a.jpg")!.async("uint8array")).equals(media)).toBe(true);
    expect(await archive.file("README.txt")!.async("string")).toBe("");
    expect(archive.file("data.json")!.date.toISOString()).toBe("2026-11-24T10:20:30.000Z");
  });

  it("rejects unsafe entry names and propagates stream errors", async () => {
    const zip = new ZipWriter(new PassThrough());
    await expect(zip.addBuffer("../escape.txt", "x")).rejects.toThrow(/Invalid ZIP entry name/u);
    const failing = new Readable({
      read() {
        this.destroy(new Error("download failed"));
      },
    });
    const sink = new PassThrough();
    sink.resume();
    await expect(new ZipWriter(sink).addStream("media/a.jpg", failing)).rejects.toThrow("download failed");
  });

  it("fails the next write after the output stream errored instead of waiting for drain", async () => {
    const out = new PassThrough({ highWaterMark: 1 });
    const zip = new ZipWriter(out);
    out.destroy(new Error("upload failed"));
    await new Promise((resolveTick) => setImmediate(resolveTick));
    await expect(zip.addBuffer("data.json", "{}")).rejects.toThrow("upload failed");
  });
});
