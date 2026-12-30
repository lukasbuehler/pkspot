import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanUpCallRecords } from "../src/call-cleanup";
import type { Environment } from "../src/runtime";
import worker from "../src/worker";

const API = "https://api.dublin.ie1.twilio.com";
const ACCOUNT = `AC${"a".repeat(32)}`;
const CALLS_PATH = `/2010-04-01/Accounts/${ACCOUNT}/Calls`;
const HEARTBEAT = "https://heartbeat.example/token";
const CALLER = "+41790000001";
const NOW = new Date("2027-04-01T01:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface FakeCall {
  sid: string;
  date_created: string | null;
  start_time?: string | null;
  parent_call_sid?: string;
}

function callSid(id: number): string {
  return `CA${id.toString(16).padStart(32, "0")}`;
}

/** A call record made `days` before NOW, in Twilio's RFC 2822 date format. */
function call(id: number, days: number, extra: Partial<FakeCall> = {}): FakeCall {
  const date = new Date(NOW.getTime() - days * DAY_MS).toUTCString().replace("GMT", "+0000");
  return { sid: callSid(id), date_created: date, start_time: date, ...extra };
}

function makeEnv(overrides: Partial<Environment> = {}): Environment {
  return {
    PUBLIC_ORIGIN: "https://voice.pkspot.app",
    TWILIO_AUTH_TOKEN: "webhook-token",
    FORWARD_TO_NUMBER: "+41790000000",
    CALL_CLEANUP_MODE: "delete",
    CALL_RECORD_RETENTION_DAYS: "90",
    TWILIO_ACCOUNT_SID: ACCOUNT,
    TWILIO_CLEANUP_KEY_SID: `SK${"b".repeat(32)}`,
    TWILIO_CLEANUP_KEY_SECRET: "key-secret",
    CALL_CLEANUP_HEARTBEAT_URL: HEARTBEAT,
    ...overrides,
  };
}

/** In-memory Twilio account and heartbeat monitor behind a stubbed fetch. */
class FakeTwilio {
  requests: { method: string; url: string; authorization: string | null }[] = [];
  pageSize = 2;
  heartbeatStatus = 200;
  list?: () => Response;
  onDelete?: (sid: string) => Response | undefined;

  constructor(public calls: FakeCall[]) {}

  get sids(): string[] {
    return this.calls.map((entry) => entry.sid);
  }

  count(method: string, prefix: string): number {
    return this.requests.filter((r) => r.method === method && r.url.startsWith(prefix)).length;
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input);
    const method = init.method ?? "GET";
    const authorization = new Headers(init.headers).get("Authorization");
    this.requests.push({ method, url: input, authorization });
    expect(init.redirect).toBe("manual");

    if (input === HEARTBEAT) return new Response(null, { status: this.heartbeatStatus });
    expect(url.origin).toBe(API);

    if (method === "DELETE") {
      expect(url.pathname).toMatch(new RegExp(`^${CALLS_PATH}/CA[0-9a-f]{32}\\.json$`));
      const sid = url.pathname.slice(CALLS_PATH.length + 1).replace(/\.json$/, "");
      const forced = this.onDelete?.(sid);
      if (forced) return forced;
      const known = this.sids.includes(sid);
      this.calls = this.calls.filter((entry) => entry.sid !== sid);
      return new Response(null, { status: known ? 204 : 404 });
    }

    expect(url.pathname).toBe(`${CALLS_PATH}.json`);
    if (this.list) return this.list();
    const start = Number(url.searchParams.get("Page") ?? 0) * this.pageSize;
    const hasNext = start + this.pageSize < this.calls.length;
    return Response.json({
      calls: this.calls
        .slice(start, start + this.pageSize)
        .map((entry) => ({ ...entry, from: CALLER, to: "+41790000002" })),
      next_page_uri: hasNext
        ? `${CALLS_PATH}.json?PageSize=1000&Page=${start / this.pageSize + 1}&PageToken=x`
        : null,
    });
  };
}

function useTwilio(calls: FakeCall[]): FakeTwilio {
  const twilio = new FakeTwilio(calls);
  vi.stubGlobal("fetch", twilio.fetch);
  return twilio;
}

const log = vi.spyOn(console, "log");
const logError = vi.spyOn(console, "error");

beforeEach(() => {
  log.mockReset().mockImplementation(() => undefined);
  logError.mockReset().mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Nightly call record deletion", () => {
  it("deletes only records older than 90 days, across pages, then reports", async () => {
    const twilio = useTwilio([
      call(1, 0),
      call(2, 89),
      call(3, 90),
      call(4, 90 + 1 / 86400),
      call(5, 200),
    ]);

    const result = await cleanUpCallRecords(makeEnv(), NOW);

    expect(result).toEqual({ mode: "delete", checked: 5, expired: 2, deleted: 2 });
    expect(twilio.sids).toEqual([callSid(1), callSid(2), callSid(3)]);
    expect(twilio.count("GET", HEARTBEAT)).toBe(1);
    expect(twilio.requests.at(-1)?.url).toBe(HEARTBEAT);
  });

  it("deletes both records of a forwarded call and calls that never started", async () => {
    const twilio = useTwilio([
      call(1, 100),
      call(2, 100, { parent_call_sid: callSid(1) }),
      call(3, 100, { start_time: null }),
    ]);
    await cleanUpCallRecords(makeEnv(), NOW);
    expect(twilio.sids).toEqual([]);
  });

  it("sends the API key only to Twilio and never the webhook token", async () => {
    const twilio = useTwilio([call(1, 100)]);
    await cleanUpCallRecords(makeEnv(), NOW);
    const expected = `Basic ${btoa(`SK${"b".repeat(32)}:key-secret`)}`;
    for (const request of twilio.requests) {
      expect(request.authorization).toBe(request.url === HEARTBEAT ? null : expected);
    }
  });

  it("reports a quiet night with nothing to delete", async () => {
    const twilio = useTwilio([]);
    expect(await cleanUpCallRecords(makeEnv(), NOW)).toMatchObject({ checked: 0, deleted: 0 });
    expect(twilio.count("GET", HEARTBEAT)).toBe(1);
  });

  it("only counts in dry-run mode, without needing the heartbeat", async () => {
    const twilio = useTwilio([call(1, 100), call(2, 1)]);
    const env = makeEnv({ CALL_CLEANUP_MODE: "dry-run", CALL_CLEANUP_HEARTBEAT_URL: undefined });
    expect(await cleanUpCallRecords(env, NOW)).toEqual({
      mode: "dry-run",
      checked: 2,
      expired: 1,
      deleted: 0,
    });
    expect(twilio.requests.every((request) => request.method === "GET")).toBe(true);
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
  });

  it("contacts nobody when it is off", async () => {
    const twilio = useTwilio([call(1, 100)]);
    await cleanUpCallRecords(makeEnv({ CALL_CLEANUP_MODE: "off" }), NOW);
    expect(twilio.requests).toEqual([]);
  });

  it("accepts a record that is already gone", async () => {
    const twilio = useTwilio([call(1, 100)]);
    twilio.onDelete = () => {
      twilio.calls = [];
      return new Response(null, { status: 404 });
    };
    expect(await cleanUpCallRecords(makeEnv(), NOW)).toMatchObject({ deleted: 1 });
    expect(twilio.count("GET", HEARTBEAT)).toBe(1);
  });

  it("deletes the others but does not report when one deletion fails", async () => {
    const twilio = useTwilio([call(1, 100), call(2, 100), call(3, 100)]);
    twilio.onDelete = (sid) => {
      if (sid === callSid(1)) return new Response(null, { status: 500 });
      if (sid === callSid(2)) throw new Error("network");
      return undefined;
    };
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("2 expired call records are left");
    expect(twilio.sids).toEqual([callSid(1), callSid(2)]);
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
    expect(logError.mock.calls).toEqual([
      ["Call cleanup: deletions failed", { "status 500": 1, "no answer": 1 }],
    ]);
  });

  it("does not report when Twilio confirms a deletion but keeps the record", async () => {
    const twilio = useTwilio([call(1, 100)]);
    twilio.onDelete = () => new Response(null, { status: 204 });
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("1 expired");
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
  });

  it.each([
    ["a refused key", () => new Response(null, { status: 401 }), "status 401"],
    ["a redirect", () => new Response(null, { status: 302 }), "status 302"],
    ["a broken answer", () => new Response(`{"from":"${CALLER}`), "not valid JSON"],
    ["an answer without calls", () => Response.json({}), "unexpected call list"],
    [
      "a record without a date",
      () =>
        Response.json({
          calls: [call(1, 100), { sid: callSid(2), date_created: null }],
          next_page_uri: null,
        }),
      "usable ID or date",
    ],
    [
      "a date in another format",
      () =>
        Response.json({
          calls: [{ sid: callSid(1), date_created: "error 1" }],
          next_page_uri: null,
        }),
      "usable ID or date",
    ],
    [
      "a call ID that is a path",
      () =>
        Response.json({
          calls: [call(1, 100, { sid: "../IncomingPhoneNumbers" })],
          next_page_uri: null,
        }),
      "usable ID or date",
    ],
    [
      "a next page of another resource",
      () => Response.json({ calls: [call(1, 100)], next_page_uri: "/2010-04-01/Accounts.json?Page=1" }),
      "unexpected next page",
    ],
    [
      "a next page on another host",
      () => Response.json({ calls: [call(1, 100)], next_page_uri: `https://evil.example${CALLS_PATH}.json` }),
      "unexpected next page",
    ],
    [
      "an endless list",
      () => Response.json({ calls: [], next_page_uri: `${CALLS_PATH}.json?Page=1` }),
      "too many pages",
    ],
  ])("deletes and reports nothing after %s", async (_name, list, message) => {
    const twilio = useTwilio([]);
    twilio.list = list;
    const error: unknown = await cleanUpCallRecords(makeEnv(), NOW).catch((e: unknown) => e);
    expect(String(error)).toContain(message);
    expect(String(error)).not.toContain(CALLER);
    expect(twilio.count("DELETE", API)).toBe(0);
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
  });

  it.each<[string, Partial<Environment>]>([
    ["no mode", { CALL_CLEANUP_MODE: undefined }],
    ["an unknown mode", { CALL_CLEANUP_MODE: "yes" }],
    ["no retention period", { CALL_RECORD_RETENTION_DAYS: undefined }],
    ["zero days", { CALL_RECORD_RETENTION_DAYS: "0" }],
    ["a period near 13 months", { CALL_RECORD_RETENTION_DAYS: "390" }],
    ["a period that is not a number", { CALL_RECORD_RETENTION_DAYS: "90 days" }],
    ["no API key", { TWILIO_CLEANUP_KEY_SECRET: "" }],
    ["a malformed account", { TWILIO_ACCOUNT_SID: "AC/../x" }],
    ["no heartbeat", { CALL_CLEANUP_HEARTBEAT_URL: "" }],
    ["an unencrypted heartbeat", { CALL_CLEANUP_HEARTBEAT_URL: "http://heartbeat.example/token" }],
    ["a malformed heartbeat", { CALL_CLEANUP_HEARTBEAT_URL: "https://" }],
  ])("refuses to run with %s", async (_name, overrides) => {
    const twilio = useTwilio([call(1, 100)]);
    await expect(cleanUpCallRecords(makeEnv(overrides), NOW)).rejects.toThrow("Call cleanup");
    expect(twilio.requests).toEqual([]);
  });

  it("fails visibly when the heartbeat does not answer with success", async () => {
    const twilio = useTwilio([]);
    twilio.heartbeatStatus = 500;
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("heartbeat failed");
  });

  it("does not report when the check after the deletion fails", async () => {
    const twilio = useTwilio([call(1, 100)]);
    twilio.onDelete = () => {
      twilio.list = () => new Response(null, { status: 503 });
      return new Response(null, { status: 204 });
    };
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("status 503");
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
  });

  it("deletes at most 2000 records a night and does not report until the rest is gone", async () => {
    const twilio = useTwilio(Array.from({ length: 2001 }, (_, i) => call(i + 1, 100)));
    twilio.pageSize = 1000;
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("1 expired");
    await cleanUpCallRecords(makeEnv(), NOW);
    expect(twilio.sids).toEqual([]);
    expect(twilio.count("GET", HEARTBEAT)).toBe(1);
  });

  it("hides the address when the network fails", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      throw new Error(`cannot connect to ${url}`);
    });
    const error: unknown = await cleanUpCallRecords(makeEnv(), NOW).catch((e: unknown) => e);
    expect(String(error)).toBe("Error: Call cleanup: listing calls failed without an answer");
  });

  it("logs counts only", async () => {
    useTwilio([call(1, 100)]);
    await cleanUpCallRecords(makeEnv(), NOW);
    expect(log.mock.calls).toEqual([
      ["Call cleanup", { mode: "delete", checked: 1, expired: 1, deleted: 1 }],
    ]);
  });

  it("rejects responses with missing or empty next_page_uri instead of sending a false heartbeat", async () => {
    for (const payload of [{ calls: [] }, { calls: [], next_page_uri: "" }]) {
      const twilio = useTwilio([]);
      twilio.list = () => Response.json(payload);
      await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("unexpected call list");
      expect(twilio.count("GET", HEARTBEAT)).toBe(0);
    }
  });

  it("stops deleting immediately on repeated 429 rate limits without re-listing or heartbeating", async () => {
    const twilio = useTwilio(Array.from({ length: 10 }, (_, i) => call(i + 1, 100)));
    twilio.onDelete = () => new Response(null, { status: 429 });
    await expect(cleanUpCallRecords(makeEnv(), NOW)).rejects.toThrow("repeated 429 rate limits");
    expect(twilio.count("DELETE", `${API}${CALLS_PATH}`)).toBe(3);
    // FakeTwilio uses pageSize=2, so 5 GETs is the initial scan only (no post-delete re-list).
    expect(twilio.count("GET", `${API}${CALLS_PATH}`)).toBe(5);
    expect(twilio.count("GET", HEARTBEAT)).toBe(0);
  });

  it("runs from the Worker's scheduled handler and ignores a scheduled time in the future", async () => {
    vi.useFakeTimers({ now: NOW });
    const twilio = useTwilio([call(1, 91), call(2, 89)]);
    await worker.scheduled({ scheduledTime: NOW.getTime() + 365 * DAY_MS }, makeEnv());
    expect(twilio.sids).toEqual([callSid(2)]);
  });
});
