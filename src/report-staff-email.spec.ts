// @vitest-environment node
import {beforeEach, describe, expect, it, vi} from "vitest";

const mocks = vi.hoisted(() => ({deliver: vi.fn(), store: new Map<string, Record<string, unknown>>()}));
vi.mock("../functions/node_modules/firebase-functions/lib/params/index.js", () => ({defineSecret: () => ({value: () => "test-key"})}));
vi.mock("../functions/node_modules/firebase-functions/lib/logger/index.js", () => ({info: vi.fn(), warn: vi.fn(), error: vi.fn()}));
vi.mock("../functions/node_modules/firebase-functions/lib/v2/providers/firestore.js", () => ({
  onDocumentCreated: (_options: unknown, handler: unknown) => handler,
  onDocumentWritten: (_options: unknown, handler: unknown) => handler,
}));
vi.mock("../functions/node_modules/firebase-admin/lib/firestore/index.js", () => ({
  Timestamp: {now: () => "now", fromMillis: (ms: number) => ({ms})},
}));
vi.mock("../functions/node_modules/firebase-admin/lib/index.js", () => {
  // Target names resolve from Spot documents; quota counters and delivery
  // documents live in an in-memory store so transactions can be exercised.
  const snapshot = (path: string) => ({
    exists: mocks.store.has(path) || path.startsWith("spots/"),
    data: () => mocks.store.get(path) ?? (path.startsWith("spots/") ? {name: {en: {text: "Target Spot"}}} : undefined),
  });
  return {
    firestore: () => ({
      doc: (path: string) => ({path, get: async () => snapshot(path)}),
      runTransaction: async (fn: (transaction: unknown) => Promise<unknown>) => fn({
        get: async (ref: {path: string}) => snapshot(ref.path),
        set: (ref: {path: string}, data: Record<string, unknown>) =>
          mocks.store.set(ref.path, {...mocks.store.get(ref.path), ...data}),
      }),
    }),
    auth: () => ({getUser: async () => ({email: "member@example.org", emailVerified: true})}),
  };
});
vi.mock("../functions/src/staffEmailDelivery", () => ({deliverStaffEmail: mocks.deliver}));

import {buildReportStaffEmail} from "../functions/src/reportStaffEmail";
import {
  onRootReportStaffEmailCreate,
  onSpotReportStaffEmailWrite,
  STAFF_EMAILS_PER_SENDER_PER_HOUR,
  staffEmailSenderKey,
} from "../functions/src/reportStaffEmailFunctions";

const guestMediaReport = {
  kind: "media",
  reasons: ["illegal or unsafe content"],
  comment: "Please look at this",
  media: {type: "image", src: "https://example.org/photo.jpg"},
  context: "spot",
  spotId: "spot1",
  targetId: "spot1",
  user: {email: "guest@example.org", email_verified: false},
  submission: {app_check: false},
};

describe("report staff email", () => {
  it("sends guest media reports to support with an unverified Reply-To", () => {
    const email = buildReportStaffEmail({
      kind: "media",
      reportId: "r1",
      sourcePath: "reports/r1",
      data: guestMediaReport,
      targetName: "Target Spot",
    });
    expect(email.to).toEqual(["support@pkspot.app"]);
    expect(email.from).toBe("PK Spot Reports <support@pkspot.app>");
    expect(email.reply_to).toBe("guest@example.org");
    expect(email.subject).toBe("[PK Spot] New media report: illegal or unsafe content");
    expect(email.text).toContain("Guest (not signed in)");
    expect(email.text).toContain("guest@example.org (unverified)");
    expect(email.text).toContain("App Check: missing");
    expect(email.text).toContain("https://pkspot.app/en/map/spots/spot1");
    expect(email.text).toContain("Please look at this");
  });

  it("labels guests without contact details and ignores malformed addresses", () => {
    const email = buildReportStaffEmail({
      kind: "media",
      reportId: "r1",
      sourcePath: "reports/r1",
      data: {...guestMediaReport, user: {email: "a@b.com\r\nBcc: x@y.com"}},
    });
    expect(email.reply_to).toBeUndefined();
    expect(email.text).toContain("Reporter email: none given");
  });

  it("links scanner reports to their media review", () => {
    const email = buildReportStaffEmail({
      kind: "media",
      reportId: "scanner_abc",
      sourcePath: "reports/scanner_abc",
      data: {
        kind: "media",
        source: "scanner",
        reason: "suggestive",
        review_path: "media_upload_reviews/abc",
        media: {type: "image", src: "https://example.org/held.jpg"},
        scanner: {decision: "block", reason: "Vision SafeSearch flagged potentially suggestive content."},
        user: {uid: "system_media_scanner"},
      },
    });
    expect(email.subject).toBe("[PK Spot] Scanner flagged media: suggestive");
    expect(email.text).toContain("https://pkspot.app/en/moderation/media?review=abc");
    expect(email.text).toContain("Reporter: Media safety scanner");
    expect(email.reply_to).toBeUndefined();
  });

  it("never includes media or reporter details for restricted matches", () => {
    const email = buildReportStaffEmail({
      kind: "media",
      reportId: "scanner_x",
      sourcePath: "reports/scanner_x",
      data: {
        source: "scanner",
        reason: "scanner_reportable_match",
        incident_path: "safety_incidents/inc1",
        media: {type: "image", src: "https://example.org/restricted.jpg", storage_path: "media_intake/u/x/x.jpg"},
        scanner: {decision: "reportable_match", severity: "known_csam_match"},
        user: {uid: "system_media_scanner"},
      },
    });
    expect(email.text).not.toContain("example.org");
    expect(email.text).not.toContain("media_intake");
    expect(email.text).toContain("https://pkspot.app/en/moderation/incidents/inc1");
    expect(email.subject).toContain("Restricted");
  });

  it("uses the account email for signed-in profile reports", () => {
    const email = buildReportStaffEmail({
      kind: "profile",
      reportId: "p1",
      sourcePath: "user_reports/p1",
      data: {reason: "harassment", reportedUser: {uid: "bad1", display_name: "Someone"}, user: {uid: "u1"}},
      accountEmail: "member@example.org",
      accountEmailVerified: true,
      targetName: "Someone",
    });
    expect(email.reply_to).toBe("member@example.org");
    expect(email.text).toContain("Reporter email: member@example.org\n");
    expect(email.text).toContain("https://pkspot.app/en/u/bad1");
  });
});

describe("Spot report staff email trigger", () => {
  const handler = onSpotReportStaffEmailWrite as unknown as (event: unknown) => Promise<void>;
  const snapshot = (data: Record<string, unknown> | undefined) => ({
    exists: data !== undefined,
    data: () => data,
    ref: {path: "spots/s1/reports/r1"},
    createTime: {toMillis: () => 1},
  });
  const write = (before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) =>
    handler({
      params: {spotId: "s1", reportId: "r1"},
      data: {before: snapshot(before), after: snapshot(after)},
    });
  const canonical = {spot: {id: "s1", name: "Wall"}, reasons: ["unsafe"], user: {uid: "u1"}, status: "open", submission: {canonical: true}};

  beforeEach(() => {
    mocks.deliver.mockReset();
    mocks.store.clear();
  });

  it("emails once when a report becomes canonical", async () => {
    await write(undefined, canonical);
    expect(mocks.deliver).toHaveBeenCalledOnce();
    expect(mocks.deliver.mock.calls[0][0].deliveryPath).toBe("report_email_delivery/spot_s1_r1");
  });

  it("skips raw legacy writes, later edits, and superseded duplicates", async () => {
    await write(undefined, {...canonical, submission: undefined});
    await write(canonical, {...canonical, comment: "edited"});
    await write(undefined, {...canonical, status: "superseded", submission: {canonical: false}});
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

describe("report staff email sender cap", () => {
  const handler = onRootReportStaffEmailCreate as unknown as (event: unknown) => Promise<void>;
  const HOUR = 60 * 60 * 1000;
  const create = (reportId: string, data: Record<string, unknown>, createdAtMs = 10 * HOUR) =>
    handler({
      params: {reportId},
      data: {data: () => data, ref: {path: `reports/${reportId}`}, createTime: {toMillis: () => createdAtMs}},
    });
  const signedIn = {kind: "media", reason: "unsafe", media: {src: "https://example.org/p.jpg"}, user: {uid: "u1"}};

  beforeEach(() => {
    mocks.deliver.mockReset();
    mocks.store.clear();
  });

  it("keys senders by account, guest network hash, and exempts the scanner", () => {
    expect(staffEmailSenderKey(signedIn)).toBe("uid:u1");
    expect(staffEmailSenderKey({user: {}, submission: {ip_hash: "abc"}})).toBe("guest:abc");
    expect(staffEmailSenderKey({source: "scanner", user: {uid: "system_media_scanner"}})).toBeUndefined();
  });

  it("emails at most the hourly cap per sender and records the skipped ones", async () => {
    for (let index = 0; index <= STAFF_EMAILS_PER_SENDER_PER_HOUR; index++) {
      await create(`r${index}`, signedIn);
    }
    expect(mocks.deliver).toHaveBeenCalledTimes(STAFF_EMAILS_PER_SENDER_PER_HOUR);
    expect(mocks.store.get(`report_email_delivery/media_r${STAFF_EMAILS_PER_SENDER_PER_HOUR}`)).toMatchObject({
      rate_limit_decision: "limited",
      status: "rate_limited",
    });
    await create("next-hour", signedIn, 11 * HOUR);
    await create("other-user", {...signedIn, user: {uid: "u2"}});
    expect(mocks.deliver).toHaveBeenCalledTimes(STAFF_EMAILS_PER_SENDER_PER_HOUR + 2);
  });

  it("counts a retried trigger only once", async () => {
    for (let attempt = 0; attempt < STAFF_EMAILS_PER_SENDER_PER_HOUR + 2; attempt++) {
      await create("same", signedIn);
    }
    expect(mocks.deliver).toHaveBeenCalledTimes(STAFF_EMAILS_PER_SENDER_PER_HOUR + 2);
    const counters = [...mocks.store.entries()].filter(([path]) => path.startsWith("report_rate_limits/"));
    expect(counters).toHaveLength(1);
    expect(counters[0][1]["count"]).toBe(1);
  });

  it("never caps scanner reports", async () => {
    for (let index = 0; index <= STAFF_EMAILS_PER_SENDER_PER_HOUR; index++) {
      await create(`scanner_${index}`, {source: "scanner", reason: "suggestive", user: {uid: "system_media_scanner"}});
    }
    expect(mocks.deliver).toHaveBeenCalledTimes(STAFF_EMAILS_PER_SENDER_PER_HOUR + 1);
  });
});
