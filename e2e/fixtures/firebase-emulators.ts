import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { CURRENT_TERMS_VERSION } from "../../src/app/services/consent-version";
import { localizedPath, workflowViewports } from "./workflow";

export const FIREBASE_EMULATOR_STORAGE_KEY = "pkspot:e2e:firebaseEmulators";

export interface FirebaseEmulatorBrowserSettings {
  firebaseConfig: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    storageBucket: string;
    appId: string;
  };
  firestore: {
    host: string;
    port: number;
  };
  auth: {
    url: string;
  };
  functions: {
    host: string;
    port: number;
  };
  storage: {
    host: string;
    port: number;
  };
}

export interface EmulatorUser {
  uid?: string;
  email: string;
  password: string;
  displayName: string;
}

export interface CreatedEmulatorUser {
  uid: string;
  email: string;
  idToken: string;
  displayName: string;
}

export const defaultFirebaseEmulatorSettings: FirebaseEmulatorBrowserSettings = {
  firebaseConfig: {
    apiKey: "demo-api-key",
    authDomain: "demo-pkspot.firebaseapp.com",
    projectId: "demo-pkspot",
    storageBucket: "demo-pkspot.appspot.com",
    appId: "demo-pkspot",
  },
  firestore: {
    ...emulatorHostPort("FIRESTORE_EMULATOR_HOST", "127.0.0.1", 8080),
  },
  auth: {
    url: emulatorUrl("FIREBASE_AUTH_EMULATOR_HOST", "127.0.0.1", 9099),
  },
  functions: {
    host: "127.0.0.1",
    port: 5001,
  },
  storage: {
    host: "127.0.0.1",
    port: 9199,
  },
};

function emulatorHostPort(
  environmentKey: string,
  defaultHost: string,
  defaultPort: number,
): { host: string; port: number } {
  const [host, portValue] = (process.env[environmentKey] ?? "").split(":");
  const port = Number(portValue);
  return host && Number.isInteger(port)
    ? { host, port }
    : { host: defaultHost, port: defaultPort };
}

function emulatorUrl(
  environmentKey: string,
  defaultHost: string,
  defaultPort: number,
): string {
  const { host, port } = emulatorHostPort(
    environmentKey,
    defaultHost,
    defaultPort,
  );
  return `http://${host}:${port}`;
}

export function firebaseEmulatorE2eEnabled(): boolean {
  return (
    process.env["E2E_FIREBASE_EMULATORS"] === "1" ||
    !!process.env["FIRESTORE_EMULATOR_HOST"] ||
    !!process.env["FIREBASE_AUTH_EMULATOR_HOST"]
  );
}

export async function enableFirebaseEmulatorsForPage(
  page: Page,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<void> {
  await page.addInitScript(
    ({ acceptedVersion, key, value }) => {
      localStorage.setItem(key, value);
      localStorage.setItem("acceptedVersion", acceptedVersion);
    },
    {
      acceptedVersion: CURRENT_TERMS_VERSION,
      key: FIREBASE_EMULATOR_STORAGE_KEY,
      value: JSON.stringify(settings),
    },
  );
}

export async function resetFirebaseEmulators(
  request: APIRequestContext,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<void> {
  await Promise.all([
    deleteIfAvailable(
      request,
      `${settings.auth.url}/emulator/v1/projects/${settings.firebaseConfig.projectId}/accounts`,
    ),
    deleteIfAvailable(
      request,
      firestoreEmulatorUrl(
        settings,
        `/emulator/v1/projects/${settings.firebaseConfig.projectId}/databases/(default)/documents`,
      ),
    ),
  ]);
}

export async function createEmulatorUser(
  request: APIRequestContext,
  user: EmulatorUser,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<CreatedEmulatorUser> {
  const response = await request.post(
    `${settings.auth.url}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=${settings.firebaseConfig.apiKey}`,
    {
      data: {
        email: user.email,
        password: user.password,
        displayName: user.displayName,
        localId: user.uid,
        returnSecureToken: true,
      },
    },
  );

  expect(response.ok(), await response.text()).toBe(true);

  const body = (await response.json()) as {
    localId: string;
    email: string;
    idToken: string;
    displayName?: string;
  };

  return {
    uid: body.localId,
    email: body.email,
    idToken: body.idToken,
    displayName: body.displayName ?? user.displayName,
  };
}

export async function seedFirestoreDocument(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<void> {
  await writeFirestoreDocument(request, path, data, settings);
}

/**
 * Seeds a server-owned document. The emulator treats the `owner` token as an
 * admin, so rules do not apply, the same as the Admin SDK in Functions.
 */
export async function seedServerFirestoreDocument(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<void> {
  await writeFirestoreDocument(request, path, data, settings, "owner");
}

/** A declared adult, so the age range prompt does not cover the page. */
export async function seedDeclaredAdult(
  request: APIRequestContext,
  uid: string,
): Promise<void> {
  await seedServerFirestoreDocument(request, `user_age/${uid}`, {
    age_declaration: {
      band: "18_plus",
      source: "pkspot_self_declaration",
      declared_at_raw_ms: Date.now(),
      version: 1,
    },
  });
}

export async function seedAuthenticatedFirestoreDocument(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
  idToken: string,
  settings: FirebaseEmulatorBrowserSettings = defaultFirebaseEmulatorSettings,
): Promise<void> {
  await writeFirestoreDocument(request, path, data, settings, idToken);
}

async function writeFirestoreDocument(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
  settings: FirebaseEmulatorBrowserSettings,
  idToken?: string,
): Promise<void> {
  const response = await request.patch(
    firestoreEmulatorUrl(
      settings,
      `/v1/projects/${settings.firebaseConfig.projectId}/databases/(default)/documents/${path}`,
    ),
    {
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
      data: {
        fields: toFirestoreFields(data),
      },
    },
  );

  expect(response.ok(), await response.text()).toBe(true);
}

export async function signInThroughAccount(
  page: Page,
  user: Pick<CreatedEmulatorUser, "email">,
  returnUrl: string,
  password = "correct-horse-battery-staple",
): Promise<void> {
  await page.setViewportSize({
    width: workflowViewports[0].width,
    height: workflowViewports[0].height,
  });
  await page.goto(`/de/account?returnUrl=${encodeURIComponent(returnUrl)}`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("app-root", { state: "attached", timeout: 20_000 });

  await page.locator('input[formControlName="email"]').fill(user.email);
  await page.locator('input[formControlName="password"]').fill(password);
  // Text survives hydration, but the submit click is only handled afterwards.
  // The root is done first and the form later, so wait for the whole page;
  // an earlier click reloads /account.
  await expect(
    page.locator("app-sign-in-page[ngh], app-sign-in-page [ngh]"),
  ).toHaveCount(0);

  await Promise.all([
    page.waitForURL(new RegExp(`${localizedPath(returnUrl)}$`, "u"), {
      timeout: 30_000,
    }),
    page.locator('form button[type="submit"]').click(),
  ]);
}

async function deleteIfAvailable(
  request: APIRequestContext,
  url: string,
): Promise<void> {
  const response = await request.delete(url);
  if (response.ok() || response.status() === 404) {
    return;
  }

  throw new Error(`Failed to reset emulator at ${url}: ${await response.text()}`);
}

function firestoreEmulatorUrl(
  settings: FirebaseEmulatorBrowserSettings,
  path: string,
): string {
  return `http://${settings.firestore.host}:${settings.firestore.port}${path}`;
}

function toFirestoreFields(
  data: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).map(([key, value]) => [key, toFirestoreValue(value)]),
  );
}

function toFirestoreValue(value: unknown): Record<string, unknown> {
  if (value === null) {
    return { nullValue: null };
  }

  if (typeof value === "string") {
    return { stringValue: value };
  }

  if (typeof value === "boolean") {
    return { booleanValue: value };
  }

  if (typeof value === "number") {
    return Number.isInteger(value)
      ? { integerValue: String(value) }
      : { doubleValue: value };
  }

  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }

  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => toFirestoreValue(item)),
      },
    };
  }

  if (typeof value === "object") {
    return {
      mapValue: {
        fields: toFirestoreFields(value as Record<string, unknown>),
      },
    };
  }

  throw new Error(`Unsupported Firestore emulator value: ${String(value)}`);
}
