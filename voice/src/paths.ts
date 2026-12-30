/**
 * Webhook paths configured in Twilio. They live outside worker.ts because the
 * Workers runtime refuses to start when the entry file exports plain values.
 */
export const VOICE_PATH = "/twilio/voice";
export const DIAL_STATUS_PATH = "/twilio/dial-status";
export const DIAL_SCREEN_PATH = "/twilio/dial-screen";
export const DIAL_SCREEN_CONFIRM_PATH = "/twilio/dial-screen-confirm";
