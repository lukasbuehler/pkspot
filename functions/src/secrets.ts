import { defineSecret } from "firebase-functions/params";

// get the google API Key from the secret manager
export const googleAPIKey = defineSecret("GOOGLE_API_KEY");

// Same value as the secret SERVER_KEY of the geo Worker (see geo/).
export const geoServerKey = defineSecret("GEO_SERVER_KEY");
