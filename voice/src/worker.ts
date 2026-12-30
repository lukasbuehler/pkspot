import { cleanUpCallRecords } from "./call-cleanup";
import {
  formatOfficeHoursDe,
  formatOfficeHoursEn,
  isWithinOfficeHours,
  parseOfficeHoursConfig,
} from "./office-hours";
import {
  DIAL_SCREEN_CONFIRM_PATH,
  DIAL_SCREEN_PATH,
  DIAL_STATUS_PATH,
  VOICE_PATH,
} from "./paths";
import type { Environment } from "./runtime";
import { openScreenCallerToken, sealScreenCallerToken } from "./screen-token";
import { verifyTwilioSignature } from "./twilio-signature";
import {
  buildAfterHoursTwiml,
  buildDialScreenConfirmTwiml,
  buildDialScreenTwiml,
  buildForwardTwiml,
  buildHangupTwiml,
  buildUnavailableTwiml,
  type PromptLanguage,
} from "./twiml";

const DACH_COUNTRIES = new Set(["CH", "DE", "AT", "LI"]);

function preferredLanguage(fromCountry: string | undefined): PromptLanguage {
  const code = fromCountry?.trim().toUpperCase();
  if (!code || DACH_COUNTRIES.has(code)) {
    return "de";
  }
  return "en";
}

const MAX_BODY = 16384;
const E164_PATTERN = /^\+[1-9]\d{6,14}$/;
// Regular Swiss geographic (+41 2x..6x, +41 81 Graubünden, +41 91 Ticino),
// corporate (+41 58), and mobile (+41 7x) numbers. Excludes Swiss 08xx/09xx
// service numbers (e.g. 0800, 084x, 0900), international numbers, and anonymous callers.
const SWISS_DIRECT_CALLER_PATTERN = /^\+41(?:[2-7]\d|81|91)\d{7}$/;
const DEFAULT_DIAL_TIMEOUT_SECONDS = 18;

function isSwissDirectCaller(from: string | undefined): boolean {
  return SWISS_DIRECT_CALLER_PATTERN.test(from?.trim() ?? "");
}
const MIN_DIAL_TIMEOUT_SECONDS = 5;
const MAX_DIAL_TIMEOUT_SECONDS = 30;
const DEFAULT_SUPPORT_EMAIL = "support@pkspot.app";

const TWIML_HEADERS = {
  "Content-Type": "text/xml; charset=utf-8",
  "Cache-Control": "no-store",
} as const;

function isValidOrigin(value: string | undefined): boolean {
  if (!value) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "https:" ||
        (parsed.protocol === "http:" &&
          (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1"))) &&
      !parsed.username &&
      !parsed.password &&
      parsed.pathname === "/" &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

function isOptionalE164Valid(value: string | undefined): boolean {
  const trimmed = value?.trim();
  return !trimmed || E164_PATTERN.test(trimmed);
}

function parseOptionalHttpsUrl(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function isOptionalHttpsUrlValid(value: string | undefined): boolean {
  const trimmed = value?.trim();
  return !trimmed || Boolean(parseOptionalHttpsUrl(trimmed));
}

function parseTimeoutSeconds(raw: string | undefined): number {
  if (!raw) return DEFAULT_DIAL_TIMEOUT_SECONDS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_DIAL_TIMEOUT_SECONDS;
  return Math.min(MAX_DIAL_TIMEOUT_SECONDS, Math.max(MIN_DIAL_TIMEOUT_SECONDS, parsed));
}

function isRequiredBooleanValid(value: string | undefined): boolean {
  const trimmed = value?.trim().toLowerCase();
  return trimmed === "true" || trimmed === "false";
}

function isCallScreeningEnabled(env: Environment): boolean {
  return env.ENABLE_CALL_SCREENING?.trim().toLowerCase() === "true";
}

function configured(env: Environment): boolean {
  return (
    isValidOrigin(env.PUBLIC_ORIGIN) &&
    Boolean(env.TWILIO_AUTH_TOKEN?.trim()) &&
    E164_PATTERN.test(env.FORWARD_TO_NUMBER?.trim() ?? "") &&
    isOptionalE164Valid(env.TWILIO_PHONE_NUMBER) &&
    isOptionalE164Valid(env.FORWARD_CALLER_ID) &&
    isRequiredBooleanValid(env.ENABLE_CALL_SCREENING) &&
    isOptionalHttpsUrlValid(env.UNAVAILABLE_AUDIO_DE_URL) &&
    isOptionalHttpsUrlValid(env.UNAVAILABLE_AUDIO_EN_URL) &&
    isOptionalHttpsUrlValid(env.AFTER_HOURS_AUDIO_DE_URL) &&
    isOptionalHttpsUrlValid(env.AFTER_HOURS_AUDIO_EN_URL) &&
    parseOfficeHoursConfig(env) !== null
  );
}

async function readBody(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY) {
        await reader.cancel();
        throw new Error("Body too large");
      }
      parts.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function parseFormParams(body: string): Record<string, string> {
  const params: Record<string, string> = {};
  const searchParams = new URLSearchParams(body);
  for (const [key, value] of searchParams.entries()) {
    params[key] = value;
  }
  return params;
}

function twimlResponse(xml: string): Response {
  return new Response(xml, { status: 200, headers: TWIML_HEADERS });
}

function isTwilioWebhookPath(pathname: string): boolean {
  return (
    pathname === VOICE_PATH ||
    pathname === DIAL_STATUS_PATH ||
    pathname === DIAL_SCREEN_PATH ||
    pathname === DIAL_SCREEN_CONFIRM_PATH
  );
}

/**
 * Main Worker request handler.
 *
 * Privacy guard: never log caller phone numbers, destination numbers, or raw
 * Twilio form payloads anywhere in this module.
 */
export async function handle(
  request: Request,
  env: Environment,
  now: Date = new Date(),
): Promise<Response> {
  const url = new URL(request.url);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (!local && url.origin !== env.PUBLIC_ORIGIN) {
    return new Response(null, { status: 421 });
  }

  if (url.pathname === "/health") {
    if (request.method !== "GET") {
      return new Response(null, { status: 405, headers: { Allow: "GET" } });
    }
    const ready = configured(env);
    const officeHours = parseOfficeHoursConfig(env);
    return Response.json(
      {
        service: "pkspot-voice",
        mode: "forward",
        ready,
        officeHoursOpen: officeHours ? isWithinOfficeHours(officeHours, now) : false,
      },
      { status: ready ? 200 : 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  if (!isTwilioWebhookPath(url.pathname)) {
    return new Response(null, { status: 404 });
  }

  // Enforce POST so Twilio never places phone numbers into query strings.
  if (request.method !== "POST") {
    return new Response(null, { status: 405, headers: { Allow: "POST" } });
  }

  if (!configured(env)) {
    return new Response("Voice worker not configured", { status: 503 });
  }

  const contentType = request.headers.get("Content-Type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }

  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY) {
    return new Response("Payload Too Large", { status: 413 });
  }

  let body: string;
  try {
    body = await readBody(request);
  } catch {
    return new Response("Payload Too Large", { status: 413 });
  }

  const params = parseFormParams(body);
  // Canonicalize the signed URL to PUBLIC_ORIGIN in production so host/proxy
  // differences cannot weaken or desynchronize Twilio signature validation.
  const signedUrl = local
    ? request.url
    : new URL(url.pathname + url.search, env.PUBLIC_ORIGIN).toString();

  const providedSignature = request.headers.get("X-Twilio-Signature");
  const valid = await verifyTwilioSignature(
    env.TWILIO_AUTH_TOKEN.trim(),
    providedSignature,
    signedUrl,
    params,
  );
  if (!valid) {
    // Log only non-PII request shape to diagnose webhook verification failures.
    console.warn("Twilio signature rejected", {
      path: url.pathname,
      hasSignature: Boolean(providedSignature),
      signatureLength: providedSignature?.trim().length ?? 0,
      paramCount: Object.keys(params).length,
      hasCallToken: "CallToken" in params,
    });
    return new Response("Forbidden", { status: 403 });
  }

  if (url.pathname === VOICE_PATH) {
    const expectedNumber = env.TWILIO_PHONE_NUMBER?.trim();
    if (expectedNumber && params.To !== expectedNumber) {
      return new Response("Forbidden", { status: 403 });
    }
    const officeHours = parseOfficeHoursConfig(env);
    if (officeHours && !isWithinOfficeHours(officeHours, now)) {
      const supportEmail = env.SUPPORT_EMAIL?.trim() || DEFAULT_SUPPORT_EMAIL;
      return twimlResponse(
        buildAfterHoursTwiml({
          supportEmail,
          officeHoursDe: formatOfficeHoursDe(officeHours),
          officeHoursEn: formatOfficeHoursEn(officeHours),
          primaryLanguage: preferredLanguage(params.FromCountry),
          audioDeUrl: parseOptionalHttpsUrl(env.AFTER_HOURS_AUDIO_DE_URL),
          audioEnUrl: parseOptionalHttpsUrl(env.AFTER_HOURS_AUDIO_EN_URL),
        }),
      );
    }
    const configuredCallerId = env.FORWARD_CALLER_ID?.trim() || undefined;
    // Keep original Caller ID for regular Swiss numbers; override with the
    // verified Twilio number for international/toll-free/anonymous callers so
    // Swiss carriers don't drop the forwarded leg, and announce the caller in
    // the private whisper instead.
    const overrideCallerId = Boolean(configuredCallerId) && !isSwissDirectCaller(params.From);
    let screenPath: string | undefined;
    if (isCallScreeningEnabled(env)) {
      if (overrideCallerId) {
        const token = await sealScreenCallerToken(
          env.TWILIO_AUTH_TOKEN.trim(),
          {
            from: params.From?.trim() || undefined,
            country: params.FromCountry?.trim().toUpperCase() || undefined,
          },
          now,
        );
        screenPath = `${DIAL_SCREEN_PATH}?c=${token}`;
      } else {
        screenPath = DIAL_SCREEN_PATH;
      }
    }
    return twimlResponse(
      buildForwardTwiml({
        forwardTo: env.FORWARD_TO_NUMBER.trim(),
        timeoutSeconds: parseTimeoutSeconds(env.DIAL_TIMEOUT_SECONDS),
        actionPath: DIAL_STATUS_PATH,
        callerId: overrideCallerId ? configuredCallerId : undefined,
        screenPath,
      }),
    );
  }

  if (url.pathname === DIAL_SCREEN_PATH) {
    // Forward the encrypted caller token to the confirm callback without
    // speaking it here, so personal carrier voicemail can never record it.
    const token = url.searchParams.get("c");
    const confirmPath =
      token && /^[A-Za-z0-9_-]+$/.test(token)
        ? `${DIAL_SCREEN_CONFIRM_PATH}?c=${token}`
        : DIAL_SCREEN_CONFIRM_PATH;
    return twimlResponse(buildDialScreenTwiml(confirmPath));
  }

  if (url.pathname === DIAL_SCREEN_CONFIRM_PATH) {
    const token = params.Digits === "1" ? url.searchParams.get("c") : null;
    const callerInfo = token
      ? (await openScreenCallerToken(env.TWILIO_AUTH_TOKEN.trim(), token, now)) ?? undefined
      : undefined;
    return twimlResponse(buildDialScreenConfirmTwiml(params.Digits, callerInfo));
  }

  // /twilio/dial-status: if the dial was not answered or failed screening
  // (DialBridged === "false"), play the PK Spot unavailable message instead of
  // hanging up silently or letting a carrier voicemail record the caller.
  const status = params.DialCallStatus?.toLowerCase();
  const bridged = params.DialBridged?.toLowerCase();
  if (status === "completed" && bridged !== "false") {
    return twimlResponse(buildHangupTwiml());
  }

  const supportEmail = env.SUPPORT_EMAIL?.trim() || DEFAULT_SUPPORT_EMAIL;
  return twimlResponse(
    buildUnavailableTwiml({
      supportEmail,
      primaryLanguage: preferredLanguage(params.FromCountry),
      audioDeUrl: parseOptionalHttpsUrl(env.UNAVAILABLE_AUDIO_DE_URL),
      audioEnUrl: parseOptionalHttpsUrl(env.UNAVAILABLE_AUDIO_EN_URL),
    }),
  );
}

export default {
  // Wrap handle so Cloudflare's ExecutionContext 3rd argument is not passed as `now`.
  fetch: (request: Request, env: Environment) => handle(request, env),
  // Uses the real clock: the scheduled time can be chosen freely when a run is
  // triggered by hand, and a future one would delete recent calls.
  scheduled: async (_controller: unknown, env: Environment): Promise<void> => {
    await cleanUpCallRecords(env, new Date());
  },
};
