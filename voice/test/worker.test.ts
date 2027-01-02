import { describe, expect, it } from "vitest";
import {
  formatOfficeHoursDe,
  formatOfficeHoursEn,
  isWithinOfficeHours,
  parseOfficeHoursConfig,
} from "../src/office-hours";
import {
  DIAL_SCREEN_CONFIRM_PATH,
  DIAL_SCREEN_PATH,
  DIAL_STATUS_PATH,
  VOICE_PATH,
} from "../src/paths";
import type { Environment } from "../src/runtime";
import { computeTwilioSignature, verifyTwilioSignature } from "../src/twilio-signature";
import { handle } from "../src/worker";

const TEST_ORIGIN = "https://voice.pkspot.app";
const TEST_TOKEN = "test-twilio-auth-token-0123456789";
const TEST_MOBILE = "+41791234567";
const TEST_TWILIO_NUMBER = "+41555391530";
// Monday 2026-12-21 12:30 CET (Europe/Zurich): inside Mon-Fri 09:00-17:00 with no lunch break.
const MONDAY_LUNCH_CET = new Date("2026-12-21T11:30:00Z");
// Tuesday 2026-12-22 02:15 CET (middle of the night in Europe/Zurich).
const TUESDAY_NIGHT_CET = new Date("2026-12-22T01:15:00Z");

function makeEnv(overrides: Partial<Environment> = {}): Environment {
  return {
    PUBLIC_ORIGIN: TEST_ORIGIN,
    TWILIO_AUTH_TOKEN: TEST_TOKEN,
    FORWARD_TO_NUMBER: TEST_MOBILE,
    DIAL_TIMEOUT_SECONDS: "18",
    ENABLE_CALL_SCREENING: "false",
    SUPPORT_EMAIL: "support@pkspot.app",
    OFFICE_HOURS_ENABLED: "true",
    OFFICE_HOURS_TIMEZONE: "Europe/Zurich",
    OFFICE_HOURS_DAYS: "mon,tue,wed,thu,fri",
    OFFICE_HOURS_START: "09:00",
    OFFICE_HOURS_END: "18:00",
    ...overrides,
  };
}

async function signedTwilioRequest(
  path: string,
  params: Record<string, string>,
  options: { origin?: string; token?: string; signature?: string | null } = {},
): Promise<Request> {
  const origin = options.origin ?? TEST_ORIGIN;
  const url = `${origin}${path}`;
  const body = new URLSearchParams(params).toString();
  const signature =
    options.signature !== undefined
      ? options.signature
      : await computeTwilioSignature(options.token ?? TEST_TOKEN, url, params);
  const headers = new Headers({
    "Content-Type": "application/x-www-form-urlencoded",
  });
  if (signature !== null) {
    headers.set("X-Twilio-Signature", signature);
  }
  return new Request(url, { method: "POST", headers, body });
}

describe("Twilio signature verification", () => {
  it("matches Twilio's official documented HMAC-SHA1 test vector", async () => {
    const sig = await computeTwilioSignature(
      "12345",
      "https://mycompany.com/myapp.php?foo=1&bar=2",
      {
        To: "+18005551212",
        From: "+14158675309",
        CallSid: "CA1234567890ABCDE",
        Digits: "1234",
        Caller: "+14158675309",
      },
    );
    expect(sig).toBe("RSOYDt4T1cUTdK1PDd93/VVr8B8=");
    expect(
      await verifyTwilioSignature(
        "12345",
        "RSOYDt4T1cUTdK1PDd93/VVr8B8=",
        "https://mycompany.com/myapp.php?foo=1&bar=2",
        {
          CallSid: "CA1234567890ABCDE",
          Caller: "+14158675309",
          Digits: "1234",
          From: "+14158675309",
          To: "+18005551212",
        },
      ),
    ).toBe(true);
  });

  it("accepts standard :443 port variation like Twilio's official SDK", async () => {
    const sigWithPort = await computeTwilioSignature(
      TEST_TOKEN,
      `https://voice.pkspot.app:443${VOICE_PATH}`,
      { CallSid: "CA1", To: TEST_TWILIO_NUMBER },
    );
    expect(
      await verifyTwilioSignature(TEST_TOKEN, sigWithPort, `${TEST_ORIGIN}${VOICE_PATH}`, {
        CallSid: "CA1",
        To: TEST_TWILIO_NUMBER,
      }),
    ).toBe(true);
  });

  it("rejects tampered parameters or wrong signatures", async () => {
    const valid = await computeTwilioSignature(TEST_TOKEN, `${TEST_ORIGIN}${VOICE_PATH}`, {
      CallSid: "CA1",
      To: TEST_TWILIO_NUMBER,
    });
    expect(
      await verifyTwilioSignature(TEST_TOKEN, valid, `${TEST_ORIGIN}${VOICE_PATH}`, {
        CallSid: "CA2",
        To: TEST_TWILIO_NUMBER,
      }),
    ).toBe(false);
    expect(
      await verifyTwilioSignature(TEST_TOKEN, "invalid", `${TEST_ORIGIN}${VOICE_PATH}`, {
        CallSid: "CA1",
        To: TEST_TWILIO_NUMBER,
      }),
    ).toBe(false);
    expect(
      await verifyTwilioSignature(TEST_TOKEN, null, `${TEST_ORIGIN}${VOICE_PATH}`, {}),
    ).toBe(false);
  });
});

describe("Office hours evaluation", () => {
  it("handles continuous weekdays without lunch break, night/weekend closures, and CET/CEST DST", () => {
    const config = parseOfficeHoursConfig(makeEnv());
    expect(config).not.toBeNull();

    // Winter (CET = UTC+1): Monday 2026-12-21
    expect(isWithinOfficeHours(config!, new Date("2026-12-21T07:59:00Z"))).toBe(false); // 08:59 CET
    expect(isWithinOfficeHours(config!, new Date("2026-12-21T08:00:00Z"))).toBe(true);  // 09:00 CET
    expect(isWithinOfficeHours(config!, MONDAY_LUNCH_CET)).toBe(true);                  // 12:30 CET (no lunch break)
    expect(isWithinOfficeHours(config!, new Date("2026-12-21T16:59:00Z"))).toBe(true);  // 17:59 CET
    expect(isWithinOfficeHours(config!, new Date("2026-12-21T17:00:00Z"))).toBe(false); // 18:00 CET
    expect(isWithinOfficeHours(config!, TUESDAY_NIGHT_CET)).toBe(false);                // 02:15 CET
    // Weekend (Sunday 2026-12-20 12:00 CET)
    expect(isWithinOfficeHours(config!, new Date("2026-12-20T11:00:00Z"))).toBe(false);

    // Summer (CEST = UTC+2): Monday 2026-07-06
    expect(isWithinOfficeHours(config!, new Date("2026-07-06T06:59:00Z"))).toBe(false); // 08:59 CEST
    expect(isWithinOfficeHours(config!, new Date("2026-07-06T07:00:00Z"))).toBe(true);  // 09:00 CEST
    expect(isWithinOfficeHours(config!, new Date("2026-07-06T15:59:00Z"))).toBe(true);  // 17:59 CEST
    expect(isWithinOfficeHours(config!, new Date("2026-07-06T16:00:00Z"))).toBe(false); // 18:00 CEST

    expect(formatOfficeHoursDe(config!)).toBe("Montag bis Freitag von 09:00 bis 18:00 Uhr Schweizer Zeit");
    expect(formatOfficeHoursEn(config!)).toBe("Monday to Friday from 09:00 to 18:00 Swiss time");
  });

  it("allows disabling office hours and rejects invalid office-hours configuration", () => {
    const disabled = parseOfficeHoursConfig(makeEnv({ OFFICE_HOURS_ENABLED: "false" }));
    expect(disabled).not.toBeNull();
    expect(isWithinOfficeHours(disabled!, TUESDAY_NIGHT_CET)).toBe(true);

    expect(parseOfficeHoursConfig(makeEnv({ OFFICE_HOURS_TIMEZONE: "Mars/Olympus" }))).toBeNull();
    expect(parseOfficeHoursConfig(makeEnv({ OFFICE_HOURS_DAYS: "funday" }))).toBeNull();
    expect(parseOfficeHoursConfig(makeEnv({ OFFICE_HOURS_START: "18:00", OFFICE_HOURS_END: "09:00" }))).toBeNull();
  });
});

describe("PK Spot voice Worker (Phase 1 forwarding)", () => {
  it("reports health and officeHoursOpen without exposing secrets or phone numbers", async () => {
    const ok = await handle(new Request(`${TEST_ORIGIN}/health`), makeEnv(), MONDAY_LUNCH_CET);
    expect(ok.status).toBe(200);
    const body = await ok.text();
    expect(JSON.parse(body)).toEqual({
      service: "pkspot-voice",
      mode: "forward",
      ready: true,
      officeHoursOpen: true,
    });
    expect(body).not.toContain(TEST_MOBILE);
    expect(body).not.toContain(TEST_TOKEN);

    const closed = await handle(new Request(`${TEST_ORIGIN}/health`), makeEnv(), TUESDAY_NIGHT_CET);
    expect(closed.status).toBe(200);
    expect(await closed.json()).toEqual({
      service: "pkspot-voice",
      mode: "forward",
      ready: true,
      officeHoursOpen: false,
    });

    const unconfigured = await handle(
      new Request(`${TEST_ORIGIN}/health`),
      makeEnv({ FORWARD_TO_NUMBER: "" }),
      MONDAY_LUNCH_CET,
    );
    expect(unconfigured.status).toBe(503);
    expect(await unconfigured.json()).toEqual({
      service: "pkspot-voice",
      mode: "forward",
      ready: false,
      officeHoursOpen: true,
    });
  });

  it("rejects mismatched host origins, wrong methods, and missing/bad Twilio signatures", async () => {
    const wrongHost = await handle(
      new Request(`https://other.example${VOICE_PATH}`, { method: "POST" }),
      makeEnv(),
    );
    expect(wrongHost.status).toBe(421);

    const getWebhook = await handle(
      new Request(`${TEST_ORIGIN}${VOICE_PATH}`, { method: "GET" }),
      makeEnv(),
    );
    expect(getWebhook.status).toBe(405);
    expect(getWebhook.headers.get("Allow")).toBe("POST");

    const unsigned = await signedTwilioRequest(
      VOICE_PATH,
      { CallSid: "CA1", To: TEST_TWILIO_NUMBER },
      { signature: null },
    );
    const unsignedRes = await handle(unsigned, makeEnv());
    expect(unsignedRes.status).toBe(403);
    expect(await unsignedRes.text()).not.toContain(TEST_MOBILE);

    const badSig = await signedTwilioRequest(
      VOICE_PATH,
      { CallSid: "CA1", To: TEST_TWILIO_NUMBER },
      { token: "wrong-token" },
    );
    const badSigRes = await handle(badSig, makeEnv());
    expect(badSigRes.status).toBe(403);
    expect(await badSigRes.text()).not.toContain(TEST_MOBILE);
  });

  it("returns no-record forwarding TwiML with voicemail-safe timeout for valid Twilio webhooks", async () => {
    const req = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA123",
      From: "+41441112233",
      To: TEST_TWILIO_NUMBER,
    });
    const res = await handle(req, makeEnv(), MONDAY_LUNCH_CET);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/xml; charset=utf-8");
    expect(res.headers.get("Cache-Control")).toBe("no-store");

    const xml = await res.text();
    expect(xml).toContain('record="do-not-record"');
    expect(xml).toContain('answerOnBridge="true"');
    expect(xml).toContain('timeout="18"');
    expect(xml).toContain(`action="${DIAL_STATUS_PATH}"`);
    expect(xml).toContain(`<Number>${TEST_MOBILE}</Number>`);
    expect(xml).not.toContain("callerId=");
    expect(xml).not.toContain(DIAL_SCREEN_PATH);
  });

  it("supports optional TWILIO_PHONE_NUMBER restriction and FORWARD_CALLER_ID", async () => {
    const env = makeEnv({
      TWILIO_PHONE_NUMBER: TEST_TWILIO_NUMBER,
      FORWARD_CALLER_ID: TEST_TWILIO_NUMBER,
      DIAL_TIMEOUT_SECONDS: "15",
    });

    const wrongTo = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA123",
      To: "+41440000000",
    });
    expect((await handle(wrongTo, env)).status).toBe(403);

    const matchingTo = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA123",
      To: TEST_TWILIO_NUMBER,
    });
    const res = await handle(matchingTo, env, MONDAY_LUNCH_CET);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain(`callerId="${TEST_TWILIO_NUMBER}"`);
    expect(xml).toContain('timeout="15"');
  });

  it("handles optional call screening to prevent personal carrier voicemail from answering", async () => {
    const env = makeEnv({ ENABLE_CALL_SCREENING: "true" });

    const voiceReq = await signedTwilioRequest(VOICE_PATH, { CallSid: "CA123" });
    const voiceXml = await (await handle(voiceReq, env, MONDAY_LUNCH_CET)).text();
    expect(voiceXml).toContain(`<Number url="${DIAL_SCREEN_PATH}" method="POST">${TEST_MOBILE}</Number>`);

    const screenReq = await signedTwilioRequest(DIAL_SCREEN_PATH, { CallSid: "CA123" });
    const screenXml = await (await handle(screenReq, env)).text();
    expect(screenXml).toContain('<Gather input="dtmf" numDigits="1"');
    expect(screenXml).toContain(`action="${DIAL_SCREEN_CONFIRM_PATH}"`);
    expect(screenXml).toContain("<Hangup/>");

    const acceptedReq = await signedTwilioRequest(DIAL_SCREEN_CONFIRM_PATH, {
      CallSid: "CA123",
      Digits: "1",
    });
    const acceptedXml = await (await handle(acceptedReq, env)).text();
    expect(acceptedXml).toContain("<Response/>");
    expect(acceptedXml).not.toContain("<Hangup/>");

    const rejectedReq = await signedTwilioRequest(DIAL_SCREEN_CONFIRM_PATH, {
      CallSid: "CA123",
      Digits: "9",
    });
    const rejectedXml = await (await handle(rejectedReq, env)).text();
    expect(rejectedXml).toContain("<Hangup/>");
  });

  it("keeps Swiss caller ID directly (including +4181 and +4191) while overriding non-Swiss/service callers and announcing their number only after press 1", async () => {
    const env = makeEnv({
      FORWARD_CALLER_ID: TEST_TWILIO_NUMBER,
      ENABLE_CALL_SCREENING: "true",
    });

    // Swiss mobile and geographic numbers (including Chur +4181 and Bellinzona +4191)
    // keep their own Caller ID and plain whisper.
    for (const swissNumber of ["+41781234567", "+41812501234", "+41918001234"]) {
      const chVoiceReq = await signedTwilioRequest(VOICE_PATH, {
        CallSid: "CA-CH",
        From: swissNumber,
        FromCountry: "CH",
        To: TEST_TWILIO_NUMBER,
      });
      const chVoiceXml = await (await handle(chVoiceReq, env, MONDAY_LUNCH_CET)).text();
      expect(chVoiceXml).not.toContain("callerId=");
      expect(chVoiceXml).toContain(
        `<Number url="${DIAL_SCREEN_PATH}" method="POST">${TEST_MOBILE}</Number>`,
      );
    }

    // Swiss toll-free (+41800) and premium (+41900) service numbers still override Caller ID.
    for (const serviceNumber of ["+41800123456", "+41900123456"]) {
      const svcReq = await signedTwilioRequest(VOICE_PATH, {
        CallSid: "CA-SVC",
        From: serviceNumber,
        FromCountry: "CH",
        To: TEST_TWILIO_NUMBER,
      });
      const svcXml = await (await handle(svcReq, env, MONDAY_LUNCH_CET)).text();
      expect(svcXml).toContain(`callerId="${TEST_TWILIO_NUMBER}"`);
    }

    // International caller (e.g. US toll-free verification bot) uses verified
    // Twilio Caller ID and passes an opaque encrypted token to /twilio/dial-screen.
    const usVoiceReq = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA-US",
      From: "+18662753866",
      FromCountry: "US",
      To: TEST_TWILIO_NUMBER,
    });
    const usVoiceXml = await (await handle(usVoiceReq, env, MONDAY_LUNCH_CET)).text();
    expect(usVoiceXml).toContain(`callerId="${TEST_TWILIO_NUMBER}"`);
    expect(usVoiceXml).not.toContain("8662753866");
    const urlMatch = /url="(\/twilio\/dial-screen\?c=[^"]+)"/.exec(usVoiceXml);
    expect(urlMatch).not.toBeNull();
    const screenPathWithToken = urlMatch![1]!;

    // Pre-confirmation whisper NEVER announces the caller's number (so carrier
    // voicemail can never record it), and forwards the token to confirm.
    const usScreenReq = await signedTwilioRequest(screenPathWithToken, {
      CallSid: "CA-US-LEG",
      From: TEST_TWILIO_NUMBER,
      To: TEST_MOBILE,
    });
    const usScreenXml = await (await handle(usScreenReq, env, MONDAY_LUNCH_CET)).text();
    expect(usScreenXml).toContain(
      'Incoming <say-as interpret-as="spell-out">PK</say-as> Spot call. Press 1 to accept.',
    );
    expect(usScreenXml).not.toContain("8662753866");
    expect(usScreenXml).not.toContain("United States");
    const confirmMatch = /action="(\/twilio\/dial-screen-confirm\?c=[^"]+)"/.exec(usScreenXml);
    expect(confirmMatch).not.toBeNull();
    const confirmPathWithToken = confirmMatch![1]!;

    // Declining or wrong digit hangs up without ever speaking the caller's number.
    const declinedReq = await signedTwilioRequest(confirmPathWithToken, {
      CallSid: "CA-US-LEG",
      Digits: "9",
    });
    const declinedXml = await (await handle(declinedReq, env, MONDAY_LUNCH_CET)).text();
    expect(declinedXml).toContain("<Hangup/>");
    expect(declinedXml).not.toContain("8662753866");

    // Pressing 1 announces the caller's country and number right before bridging.
    const acceptedReq = await signedTwilioRequest(confirmPathWithToken, {
      CallSid: "CA-US-LEG",
      Digits: "1",
    });
    const acceptedXml = await (await handle(acceptedReq, env, MONDAY_LUNCH_CET)).text();
    expect(acceptedXml).toContain(
      'From United States, <say-as interpret-as="telephone">+18662753866</say-as>.',
    );
    expect(acceptedXml).not.toContain("<Hangup/>");

    // Expired token falls back safely to instant bridge with no caller info.
    const expiredAt = new Date(MONDAY_LUNCH_CET.getTime() + 6 * 60 * 1000);
    const expiredReq = await signedTwilioRequest(confirmPathWithToken, {
      CallSid: "CA-US-EXPIRED",
      Digits: "1",
    });
    const expiredXml = await (await handle(expiredReq, env, expiredAt)).text();
    expect(expiredXml).toContain("<Response/>");
    expect(expiredXml).not.toContain("8662753866");

    // Anonymous caller announces unknown number after pressing 1.
    const anonVoiceReq = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA-ANON",
      From: "anonymous",
      To: TEST_TWILIO_NUMBER,
    });
    const anonVoiceXml = await (await handle(anonVoiceReq, env, MONDAY_LUNCH_CET)).text();
    const anonUrlMatch = /url="(\/twilio\/dial-screen\?c=[^"]+)"/.exec(anonVoiceXml);
    expect(anonUrlMatch).not.toBeNull();
    const anonScreenXml = await (
      await handle(await signedTwilioRequest(anonUrlMatch![1]!, { CallSid: "CA-ANON-LEG" }), env, MONDAY_LUNCH_CET)
    ).text();
    expect(anonScreenXml).not.toContain("unknown number");
    const anonConfirmMatch = /action="(\/twilio\/dial-screen-confirm\?c=[^"]+)"/.exec(anonScreenXml);
    expect(anonConfirmMatch).not.toBeNull();
    const anonConfirmXml = await (
      await handle(
        await signedTwilioRequest(anonConfirmMatch![1]!, { CallSid: "CA-ANON-LEG", Digits: "1" }),
        env,
        MONDAY_LUNCH_CET,
      )
    ).text();
    expect(anonConfirmXml).toContain("From an unknown number.");
  });

  it("rejects malformed or blank ENABLE_CALL_SCREENING values instead of silently disabling screening", async () => {
    for (const raw of ["ture", "", "   ", undefined]) {
      const invalid = makeEnv({ ENABLE_CALL_SCREENING: raw });
      const health = await handle(new Request(`${TEST_ORIGIN}/health`), invalid, MONDAY_LUNCH_CET);
      expect(health.status).toBe(503);
      expect(await health.json()).toMatchObject({ ready: false });
    }
  });

  it("plays a bilingual unavailable fallback with support email when unanswered or unbridged", async () => {
    const env = makeEnv();

    const failedCases: Record<string, string>[] = [
      { DialCallStatus: "no-answer" },
      { DialCallStatus: "busy" },
      { DialCallStatus: "failed" },
      { DialCallStatus: "completed", DialBridged: "false" },
    ];
    for (const params of failedCases) {
      const req = await signedTwilioRequest(DIAL_STATUS_PATH, params);
      const res = await handle(req, env);
      expect(res.status).toBe(200);
      const xml = await res.text();
      expect(xml).toContain('language="de-DE"');
      expect(xml).toContain('language="en-US"');
      expect(xml).toContain("support@pkspot.app");
      expect(xml).toContain("<Hangup/>");
    }

    const completedReq = await signedTwilioRequest(DIAL_STATUS_PATH, {
      DialCallStatus: "completed",
      DialBridged: "true",
    });
    const completedXml = await (await handle(completedReq, env)).text();
    expect(completedXml).toContain("<Hangup/>");
    expect(completedXml).not.toContain("support@pkspot.app");
  });

  it("uses <Play> for recorded unavailable clips when configured and rejects non-HTTPS clip URLs", async () => {
    const withClips = makeEnv({
      UNAVAILABLE_AUDIO_DE_URL: "https://voice.pkspot.app/audio/unavailable-de-v1.mp3",
      UNAVAILABLE_AUDIO_EN_URL: "https://voice.pkspot.app/audio/unavailable-en-v1.mp3",
    });
    const req = await signedTwilioRequest(DIAL_STATUS_PATH, { DialCallStatus: "no-answer" });
    const res = await handle(req, withClips);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain("<Play>https://voice.pkspot.app/audio/unavailable-de-v1.mp3</Play>");
    expect(xml).toContain("<Play>https://voice.pkspot.app/audio/unavailable-en-v1.mp3</Play>");
    expect(xml).not.toContain("<Say");

    const insecureClip = makeEnv({
      UNAVAILABLE_AUDIO_DE_URL: "http://voice.pkspot.app/audio/unavailable-de-v1.mp3",
    });
    expect((await handle(new Request(`${TEST_ORIGIN}/health`), insecureClip)).status).toBe(503);
  });

  it("plays a bilingual after-hours message auto-ordered by FromCountry without dialing the mobile", async () => {
    const chReq = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA456",
      To: TEST_TWILIO_NUMBER,
      FromCountry: "CH",
    });
    const chRes = await handle(chReq, makeEnv(), TUESDAY_NIGHT_CET);
    expect(chRes.status).toBe(200);
    const chXml = await chRes.text();
    expect(chXml).not.toContain("<Dial");
    expect(chXml).not.toContain(TEST_MOBILE);
    expect(chXml).toContain('voice="Polly.Vicki-Neural" language="de-DE"');
    expect(chXml).toContain('voice="Polly.Joanna-Neural" language="en-US"');
    expect(chXml).toContain('<say-as interpret-as="spell-out">PK</say-as> Spot');
    expect(chXml).toContain("Montag bis Freitag von 09:00 bis 18:00 Uhr Schweizer Zeit");
    expect(chXml).toContain("Monday to Friday from 09:00 to 18:00 Swiss time");
    expect(chXml).toContain("support@pkspot.app");
    expect(chXml).toContain('support at <say-as interpret-as="spell-out">PK</say-as> spot dot app');
    expect(chXml).toContain("<Hangup/>");
    expect(chXml.indexOf('language="de-DE"')).toBeLessThan(chXml.indexOf('language="en-US"'));

    const gbReq = await signedTwilioRequest(VOICE_PATH, {
      CallSid: "CA458",
      To: TEST_TWILIO_NUMBER,
      FromCountry: "GB",
    });
    const gbXml = await (await handle(gbReq, makeEnv(), TUESDAY_NIGHT_CET)).text();
    expect(gbXml.indexOf('language="en-US"')).toBeLessThan(gbXml.indexOf('language="de-DE"'));

    const withClips = makeEnv({
      AFTER_HOURS_AUDIO_DE_URL: "https://voice.pkspot.app/audio/after-hours-de-v1.mp3",
      AFTER_HOURS_AUDIO_EN_URL: "https://voice.pkspot.app/audio/after-hours-en-v1.mp3",
    });
    const clipRes = await handle(
      await signedTwilioRequest(VOICE_PATH, { CallSid: "CA457", FromCountry: "US" }),
      withClips,
      TUESDAY_NIGHT_CET,
    );
    const clipXml = await clipRes.text();
    expect(clipXml).toContain("<Play>https://voice.pkspot.app/audio/after-hours-de-v1.mp3</Play>");
    expect(clipXml).toContain("<Play>https://voice.pkspot.app/audio/after-hours-en-v1.mp3</Play>");
    expect(clipXml.indexOf("after-hours-en-v1.mp3")).toBeLessThan(clipXml.indexOf("after-hours-de-v1.mp3"));
    expect(clipXml).not.toContain("<Say");
    expect(clipXml).not.toContain("<Dial");
  });

  it("accepts localhost requests during local wrangler dev", async () => {
    const localEnv = makeEnv({ PUBLIC_ORIGIN: "http://localhost:8787" });
    const req = await signedTwilioRequest(
      VOICE_PATH,
      { CallSid: "CA999" },
      { origin: "http://localhost:8787" },
    );
    const res = await handle(req, localEnv, MONDAY_LUNCH_CET);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(`<Number>${TEST_MOBILE}</Number>`);
  });
});
