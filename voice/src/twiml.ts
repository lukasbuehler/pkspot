/** Pure TwiML builders for Phase 1 call forwarding and voicemail-safe fallbacks. */

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8"?>';

export function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export interface ForwardTwimlOptions {
  forwardTo: string;
  timeoutSeconds: number;
  actionPath: string;
  callerId?: string;
  screenPath?: string;
}

/**
 * Returns TwiML that forwards the call without recording.
 *
 * `answerOnBridge="true"` keeps ringing the caller until the destination answers.
 * `record="do-not-record"` explicitly ensures Twilio never records the call.
 * `action` catches unanswered, busy, or unscreened calls so callers hear a PK Spot
 * fallback instead of landing on a private mobile voicemail box.
 */
export function buildForwardTwiml(options: ForwardTwimlOptions): string {
  const dialAttrs = [
    `timeout="${options.timeoutSeconds}"`,
    'answerOnBridge="true"',
    'record="do-not-record"',
    `action="${escapeXml(options.actionPath)}"`,
    'method="POST"',
  ];
  if (options.callerId) {
    dialAttrs.push(`callerId="${escapeXml(options.callerId)}"`);
  }

  const numberAttrs = options.screenPath
    ? ` url="${escapeXml(options.screenPath)}" method="POST"`
    : "";

  return [
    XML_HEADER,
    "<Response>",
    `  <Dial ${dialAttrs.join(" ")}>`,
    `    <Number${numberAttrs}>${escapeXml(options.forwardTo)}</Number>`,
    "  </Dial>",
    "</Response>",
  ].join("\n");
}

const BRAND_SSML = '<say-as interpret-as="spell-out">PK</say-as> Spot';

/**
 * Formats an email address for English Polly Neural TTS so acronyms like `pk`
 * in `pkspot.app` are spelled cleanly instead of swallowed or misread.
 */
function formatEmailForEnglishSsml(email: string): string {
  const escaped = escapeXml(email);
  return escaped
    .replaceAll("@", " at ")
    .replaceAll(".", " dot ")
    .replace(/\bpk(?=spot\b)/gi, '<say-as interpret-as="spell-out">PK</say-as> ');
}

const E164_PATTERN = /^\+[1-9]\d{6,14}$/;
const ISO_REGION_PATTERN = /^[A-Z]{2}$/;

function resolveCountryNameEn(countryCode: string | undefined): string | undefined {
  const code = countryCode?.trim().toUpperCase();
  if (!code || !ISO_REGION_PATTERN.test(code)) return undefined;
  try {
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    const resolved = names.of(code);
    return resolved && resolved !== code ? resolved : undefined;
  } catch {
    return undefined;
  }
}

export interface DialScreenCallerInfo {
  from?: string;
  country?: string;
}

/**
 * Private whisper played only to the forwarding recipient when call screening
 * is enabled. Automated carrier voicemails will not press 1, so the leg hangs
 * up cleanly and Twilio falls through to /twilio/dial-status.
 *
 * Caller details are intentionally NOT spoken here — only after the recipient
 * presses 1 — so a personal carrier voicemail can never record a caller's number.
 */
export function buildDialScreenTwiml(confirmPath: string): string {
  return [
    XML_HEADER,
    "<Response>",
    `  <Gather input="dtmf" numDigits="1" timeout="6" action="${escapeXml(confirmPath)}" method="POST">`,
    `    <Say voice="${NEURAL_VOICES.en.voice}" language="${NEURAL_VOICES.en.language}">Incoming ${BRAND_SSML} call. Press 1 to accept.</Say>`,
    "  </Gather>",
    "  <Hangup/>",
    "</Response>",
  ].join("\n");
}

/**
 * Accepts the bridged call only when the recipient pressed 1.
 *
 * When `callerInfo` is provided (for international/non-Swiss calls whose
 * caller ID was overridden with the verified Twilio number), briefly announces
 * the caller's country and phone number right before bridging.
 */
export function buildDialScreenConfirmTwiml(
  digits: string | undefined,
  callerInfo?: DialScreenCallerInfo,
): string {
  if (digits !== "1") {
    return buildHangupTwiml();
  }
  if (!callerInfo) {
    return `${XML_HEADER}\n<Response/>`;
  }

  const from = callerInfo.from?.trim();
  const validNumber = from && E164_PATTERN.test(from) ? from : undefined;
  const countryName = resolveCountryNameEn(callerInfo.country);

  let announcement: string;
  if (validNumber && countryName) {
    announcement = `From ${escapeXml(countryName)}, <say-as interpret-as="telephone">${escapeXml(validNumber)}</say-as>.`;
  } else if (validNumber) {
    announcement = `From <say-as interpret-as="telephone">${escapeXml(validNumber)}</say-as>.`;
  } else if (countryName) {
    announcement = `From ${escapeXml(countryName)}, unknown number.`;
  } else {
    announcement = "From an unknown number.";
  }

  return [
    XML_HEADER,
    "<Response>",
    `  <Say voice="${NEURAL_VOICES.en.voice}" language="${NEURAL_VOICES.en.language}">${announcement}</Say>`,
    "</Response>",
  ].join("\n");
}

export type PromptLanguage = "de" | "en";

const NEURAL_VOICES: Readonly<Record<PromptLanguage, { language: string; voice: string }>> = {
  de: { language: "de-DE", voice: "Polly.Vicki-Neural" },
  en: { language: "en-US", voice: "Polly.Joanna-Neural" },
};

/**
 * Renders a fixed voice prompt using `<Play>` when a recorded clip URL is
 * configured, otherwise falling back to Twilio `<Say>` neural text-to-speech.
 * Pass `saySsml` only for already-escaped SSML fragments.
 */
export function renderPrompt(
  options: { playUrl?: string; sayText?: string; saySsml?: string; language: string; voice?: string },
  indent = "  ",
): string {
  if (options.playUrl) {
    return `${indent}<Play>${escapeXml(options.playUrl)}</Play>`;
  }
  const voiceAttr = options.voice ? ` voice="${escapeXml(options.voice)}"` : "";
  const body = options.saySsml ?? escapeXml(options.sayText ?? "");
  return `${indent}<Say${voiceAttr} language="${escapeXml(options.language)}">${body}</Say>`;
}

function renderBilingualPrompts(
  primaryLanguage: PromptLanguage,
  de: { playUrl?: string; saySsml: string },
  en: { playUrl?: string; saySsml: string },
): string[] {
  const deLine = renderPrompt({ ...NEURAL_VOICES.de, ...de });
  const enLine = renderPrompt({ ...NEURAL_VOICES.en, ...en });
  return primaryLanguage === "en" ? [enLine, deLine] : [deLine, enLine];
}

export interface UnavailableTwimlOptions {
  supportEmail: string;
  primaryLanguage?: PromptLanguage;
  audioDeUrl?: string;
  audioEnUrl?: string;
}

/** Bilingual fallback message when nobody can answer, auto-ordered by caller country. */
export function buildUnavailableTwiml(options: UnavailableTwimlOptions): string {
  const emailDe = escapeXml(options.supportEmail);
  const emailEn = formatEmailForEnglishSsml(options.supportEmail);
  const prompts = renderBilingualPrompts(
    options.primaryLanguage ?? "de",
    {
      playUrl: options.audioDeUrl,
      saySsml: `Hallo, hier ist ${BRAND_SSML}. Leider kann gerade niemand ans Telefon gehen. Schreib uns gerne eine E-Mail an ${emailDe}. Auf Wiederhören.`,
    },
    {
      playUrl: options.audioEnUrl,
      saySsml: `Hi, this is ${BRAND_SSML}. Sorry, nobody is available to take your call right now. Please email us at ${emailEn}. Goodbye.`,
    },
  );
  return [XML_HEADER, "<Response>", ...prompts, "  <Hangup/>", "</Response>"].join("\n");
}

export interface AfterHoursTwimlOptions {
  supportEmail: string;
  officeHoursDe: string;
  officeHoursEn: string;
  primaryLanguage?: PromptLanguage;
  audioDeUrl?: string;
  audioEnUrl?: string;
}

/**
 * Bilingual message played outside office hours so calls never ring a personal
 * mobile overnight or on closed days.
 */
export function buildAfterHoursTwiml(options: AfterHoursTwimlOptions): string {
  const emailDe = escapeXml(options.supportEmail);
  const emailEn = formatEmailForEnglishSsml(options.supportEmail);
  const hoursDe = escapeXml(options.officeHoursDe);
  const hoursEn = escapeXml(options.officeHoursEn);
  const prompts = renderBilingualPrompts(
    options.primaryLanguage ?? "de",
    {
      playUrl: options.audioDeUrl,
      saySsml: `Hallo, hier ist ${BRAND_SSML}. Du rufst ausserhalb unserer Bürozeiten an. Wir sind ${hoursDe} telefonisch erreichbar. Schreib uns gerne eine E-Mail an ${emailDe}. Auf Wiederhören.`,
    },
    {
      playUrl: options.audioEnUrl,
      saySsml: `Hi, this is ${BRAND_SSML}. You are calling outside our office hours. You can reach us by phone ${hoursEn}. Please email us at ${emailEn}. Goodbye.`,
    },
  );
  return [XML_HEADER, "<Response>", ...prompts, "  <Hangup/>", "</Response>"].join("\n");
}

export function buildHangupTwiml(): string {
  return `${XML_HEADER}\n<Response>\n  <Hangup/>\n</Response>`;
}
