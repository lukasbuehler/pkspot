import type { OfficeHoursEnv } from "./office-hours";

/** Cloudflare Worker environment bindings for the PK Spot voice line. */
export interface Environment extends OfficeHoursEnv {
  /** Public HTTPS origin configured in Twilio Console (e.g. https://voice.pkspot.app). */
  PUBLIC_ORIGIN: string;
  /** Worker secret: Twilio auth token used to verify X-Twilio-Signature headers. */
  TWILIO_AUTH_TOKEN: string;
  /** Worker secret: E.164 destination phone number to forward calls to. */
  FORWARD_TO_NUMBER: string;
  /** Optional E.164 Twilio number to restrict incoming /twilio/voice webhooks. */
  TWILIO_PHONE_NUMBER?: string;
  /** Optional E.164 caller ID shown on the forwarded phone instead of the caller's number. */
  FORWARD_CALLER_ID?: string;
  /** Ring timeout in seconds before playing the fallback message (clamped to 5..30, default 18). */
  DIAL_TIMEOUT_SECONDS?: string;
  /** When "true", prompts the recipient to press 1 before bridging so carrier voicemail cannot answer. */
  ENABLE_CALL_SCREENING?: string;
  /** Support email read aloud when nobody answers (default support@pkspot.app). */
  SUPPORT_EMAIL?: string;
  /** Optional HTTPS audio URLs (WAV/MP3) for recorded Phase 1 unavailable clips (DE/EN). */
  UNAVAILABLE_AUDIO_DE_URL?: string;
  UNAVAILABLE_AUDIO_EN_URL?: string;
  /** Optional HTTPS audio URLs (WAV/MP3) for recorded after-hours clips (DE/EN). */
  AFTER_HOURS_AUDIO_DE_URL?: string;
  AFTER_HOURS_AUDIO_EN_URL?: string;
  /** Nightly call record deletion: "off", "dry-run" (counts only) or "delete". */
  CALL_CLEANUP_MODE?: string;
  /** Call records older than this many days are deleted (1..365). */
  CALL_RECORD_RETENTION_DAYS?: string;
  /** Worker secret: Twilio account SID that owns the call records. */
  TWILIO_ACCOUNT_SID?: string;
  /** Worker secrets: API key created in Twilio's Ireland (IE1) region, used only for the deletion. */
  TWILIO_CLEANUP_KEY_SID?: string;
  TWILIO_CLEANUP_KEY_SECRET?: string;
  /** Worker secret: monitoring URL called after each verified deletion run. */
  CALL_CLEANUP_HEARTBEAT_URL?: string;
}
