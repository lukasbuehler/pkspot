// Firebase Admin setup shared by maintenance scripts.
//
// Scripts authenticate with Application Default Credentials (ADC):
// `gcloud auth application-default login`, optionally with
// `--impersonate-service-account=<email>`. No downloaded service-account key
// is needed; long-lived key files give full project access if they leak.
//
// The project comes from GOOGLE_CLOUD_PROJECT / GCLOUD_PROJECT, then from a
// service-account file named by GOOGLE_APPLICATION_CREDENTIALS (so a key for
// another project never silently targets the default), then the default.
//
// The caller passes its own `firebase-admin` module so scripts with their own
// node_modules keep using their installed version.
const fs = require("node:fs");

const DEFAULT_PROJECT_ID = "parkour-base-project";

function projectIdFromCredentialsFile() {
  const file = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!file) return undefined;
  try {
    const credentials = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof credentials.project_id === "string" ? credentials.project_id : undefined;
  } catch {
    return undefined;
  }
}

function adminProjectId() {
  return process.env.GOOGLE_CLOUD_PROJECT
    || process.env.GCLOUD_PROJECT
    || projectIdFromCredentialsFile()
    || DEFAULT_PROJECT_ID;
}

/**
 * Initialises the default Firebase Admin app once and returns its project ID.
 * @param {typeof import("firebase-admin")} admin
 * @param {import("firebase-admin").AppOptions} [options]
 */
function initAdminApp(admin, options = {}) {
  const projectId = adminProjectId();
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      projectId,
      ...options,
    });
  }
  return { projectId };
}

module.exports = { DEFAULT_PROJECT_ID, adminProjectId, initAdminApp };
