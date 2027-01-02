import type { Environment } from "./runtime";

/**
 * Nightly deletion of old call records from the Twilio account.
 *
 * The Privacy Policy promises to delete these records. Twilio has no retention
 * setting for calls, and the Ireland region has no Bulk Export, which is the
 * only way to reach a record once it is 13 months old. So every record has to
 * go well before that.
 *
 * Privacy guard: Twilio's answers contain phone numbers. Log and throw counts
 * and status codes only, never an answer, a Call SID or a parse error, which
 * would quote the answer.
 */

/** Regional host: Twilio keeps the records of calls handled in Ireland only there. */
const TWILIO_API_ORIGIN = "https://api.dublin.ie1.twilio.com";
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
const MAX_DELETIONS_PER_RUN = 2000;
const MAX_CONSECUTIVE_RATE_LIMITS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Upper limit stays clear of the 13 months after which deletion is impossible. */
const MAX_RETENTION_DAYS = 365;

const ACCOUNT_SID_PATTERN = /^AC[0-9a-fA-F]{32}$/;
const KEY_SID_PATTERN = /^SK[0-9a-fA-F]{32}$/;
const CALL_SID_PATTERN = /^CA[0-9a-fA-F]{32}$/;
/** Twilio's date format. Date.parse alone also turns text like "error 1" into an old date. */
const RFC_2822_PATTERN = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}$/;

type CleanupMode = "off" | "dry-run" | "delete";

interface CleanupConfig {
  mode: Exclude<CleanupMode, "off">;
  retentionDays: number;
  callsPath: string;
  authorization: string;
  heartbeatUrl: string;
}

export interface CleanupResult {
  mode: CleanupMode;
  /** Call records found in the account. */
  checked: number;
  /** Records older than the retention period. */
  expired: number;
  deleted: number;
}

/** Like fetch, but network errors lose their message, which can contain the address. */
async function safeFetch(what: string, url: string, init: RequestInit): Promise<Response> {
  try {
    // Never carry credentials to another address.
    return await fetch(url, { ...init, redirect: "manual" });
  } catch {
    throw new Error(`Call cleanup: ${what} failed without an answer`);
  }
}

function isPlainHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function parseMode(raw: string | undefined): CleanupMode {
  const mode = raw?.trim();
  if (mode === "off" || mode === "dry-run" || mode === "delete") return mode;
  throw new Error("Call cleanup: CALL_CLEANUP_MODE is not off, dry-run or delete");
}

function parseConfig(env: Environment, mode: CleanupConfig["mode"]): CleanupConfig {
  const rawDays = env.CALL_RECORD_RETENTION_DAYS?.trim() ?? "";
  const retentionDays = /^\d+$/.test(rawDays) ? Number(rawDays) : 0;
  if (retentionDays < 1 || retentionDays > MAX_RETENTION_DAYS) {
    throw new Error("Call cleanup: CALL_RECORD_RETENTION_DAYS is not between 1 and 365");
  }

  const accountSid = env.TWILIO_ACCOUNT_SID?.trim() ?? "";
  const keySid = env.TWILIO_CLEANUP_KEY_SID?.trim() ?? "";
  const keySecret = env.TWILIO_CLEANUP_KEY_SECRET?.trim() ?? "";
  if (!ACCOUNT_SID_PATTERN.test(accountSid) || !KEY_SID_PATTERN.test(keySid) || !keySecret) {
    throw new Error("Call cleanup: Twilio account or API key is missing or malformed");
  }

  // Without the heartbeat nobody would notice when the job stops working.
  const heartbeatUrl = env.CALL_CLEANUP_HEARTBEAT_URL?.trim() ?? "";
  if (mode === "delete" && !isPlainHttpsUrl(heartbeatUrl)) {
    throw new Error("Call cleanup: CALL_CLEANUP_HEARTBEAT_URL is missing or not HTTPS");
  }

  return {
    mode,
    retentionDays,
    callsPath: `/2010-04-01/Accounts/${accountSid}/Calls`,
    authorization: `Basic ${btoa(`${keySid}:${keySecret}`)}`,
    heartbeatUrl,
  };
}

function twilioFetch(
  config: CleanupConfig,
  what: string,
  path: string,
  method: "GET" | "DELETE",
): Promise<Response> {
  return safeFetch(what, TWILIO_API_ORIGIN + path, {
    method,
    headers: { Authorization: config.authorization, Accept: "application/json" },
  });
}

interface CallPage {
  calls: { sid: string; createdAt: number }[];
  nextPageUri: string | null;
}

function parsePage(body: unknown): CallPage {
  if (!body || typeof body !== "object") {
    throw new Error("Call cleanup: unexpected call list from Twilio");
  }
  const record = body as Record<string, unknown>;
  const { calls, next_page_uri: next } = record;
  const hasExplicitNext = Object.prototype.hasOwnProperty.call(record, "next_page_uri");
  const validNext = next === null || (typeof next === "string" && next.length > 0);
  if (!Array.isArray(calls) || !hasExplicitNext || !validNext) {
    throw new Error("Call cleanup: unexpected call list from Twilio");
  }
  return {
    calls: calls.map((call: Record<string, unknown> | null) => {
      const sid = call?.sid;
      const date = call?.date_created;
      const createdAt =
        typeof date === "string" && RFC_2822_PATTERN.test(date) ? Date.parse(date) : NaN;
      if (typeof sid !== "string" || !CALL_SID_PATTERN.test(sid) || Number.isNaN(createdAt)) {
        throw new Error("Call cleanup: call record without a usable ID or date");
      }
      return { sid, createdAt };
    }),
    nextPageUri: next,
  };
}

/**
 * Reads every call record and returns the expired ones. The date is checked
 * here and not with Twilio's StartTime filter: a filter that Twilio ignores
 * would return, and so delete, every call, and calls without a start time
 * would never match it.
 */
async function findExpired(
  config: CleanupConfig,
  cutoff: number,
): Promise<{ checked: number; expired: string[] }> {
  let checked = 0;
  const expired = new Set<string>();
  let path = `${config.callsPath}.json?PageSize=${PAGE_SIZE}`;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const response = await twilioFetch(config, "listing calls", path, "GET");
    if (response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`Call cleanup: listing calls failed with status ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error("Call cleanup: call list is not valid JSON");
    }
    const { calls, nextPageUri } = parsePage(body);
    checked += calls.length;
    for (const call of calls) {
      if (call.createdAt < cutoff) expired.add(call.sid);
    }
    if (!nextPageUri) return { checked, expired: [...expired] };

    // Twilio sends a path. Anything else must not receive the API key.
    if (!nextPageUri.startsWith(`${config.callsPath}.json?`)) {
      throw new Error("Call cleanup: unexpected next page address from Twilio");
    }
    path = nextPageUri;
  }
  throw new Error("Call cleanup: too many pages of calls");
}

/** Returns null when the record is gone, also if an earlier run deleted it, or the failure. */
async function deleteCall(config: CleanupConfig, sid: string): Promise<string | null> {
  try {
    const path = `${config.callsPath}/${sid}.json`;
    const response = await twilioFetch(config, "deleting a call", path, "DELETE");
    await response.body?.cancel();
    return response.status === 204 || response.status === 404 ? null : `status ${response.status}`;
  } catch {
    return "no answer";
  }
}

/**
 * Deletes all call records older than the retention period, checks that none
 * are left and only then reports to the heartbeat monitor. Any problem throws,
 * so the monitor hears nothing and raises an alert. The next night tries again.
 *
 * A forwarded call has two records, the caller's and the forwarded leg. Both
 * are in the list and both are deleted.
 */
export async function cleanUpCallRecords(env: Environment, now: Date): Promise<CleanupResult> {
  const mode = parseMode(env.CALL_CLEANUP_MODE);
  if (mode === "off") {
    console.log("Call cleanup is off");
    return { mode, checked: 0, expired: 0, deleted: 0 };
  }

  const config = parseConfig(env, mode);
  const cutoff = now.getTime() - config.retentionDays * DAY_MS;
  const { checked, expired } = await findExpired(config, cutoff);

  if (mode === "dry-run") {
    const result = { mode, checked, expired: expired.length, deleted: 0 };
    console.log("Call cleanup", result);
    return result;
  }

  let deleted = 0;
  let consecutiveRateLimits = 0;
  const failures: Record<string, number> = {};
  for (const sid of expired.slice(0, MAX_DELETIONS_PER_RUN)) {
    const failure = await deleteCall(config, sid);
    if (failure === null) {
      deleted += 1;
      consecutiveRateLimits = 0;
    } else {
      failures[failure] = (failures[failure] ?? 0) + 1;
      if (failure === "status 429") {
        consecutiveRateLimits += 1;
        if (consecutiveRateLimits >= MAX_CONSECUTIVE_RATE_LIMITS) {
          console.error("Call cleanup: deletions failed", failures);
          throw new Error("Call cleanup: stopped after repeated 429 rate limits");
        }
      } else {
        consecutiveRateLimits = 0;
      }
    }
  }
  const result = { mode, checked, expired: expired.length, deleted };
  console.log("Call cleanup", result);
  if (Object.keys(failures).length > 0) console.error("Call cleanup: deletions failed", failures);

  if (expired.length > 0) {
    const left = (await findExpired(config, cutoff)).expired.length;
    if (left > 0) throw new Error(`Call cleanup: ${left} expired call records are left`);
  }

  const heartbeat = await safeFetch("heartbeat", config.heartbeatUrl, {});
  await heartbeat.body?.cancel();
  if (!heartbeat.ok) {
    throw new Error(`Call cleanup: heartbeat failed with status ${heartbeat.status}`);
  }
  return result;
}
