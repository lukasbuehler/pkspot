// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error The build script is plain JavaScript.
import { assertNativeEnvironments, environmentDrift } from "../scripts/native-environment.mjs";

const web = {
  name: "Production",
  features: { training: true, supportShop: false },
  webPush: { vapidKey: "web-push" },
  keys: {
    firebaseConfig: { projectId: "demo", apiKey: "web-key" },
    typesense: { host: "search.example.test", apiKey: "search-key" },
  },
};
const native = {
  name: "iOS",
  features: { training: true, mapGlassBlur: false },
  keys: {
    firebaseConfig: { projectId: "demo", apiKey: "ios-key" },
    typesense: { host: "search.example.test", apiKey: "search-key" },
  },
};

describe("native environment guard", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pkspot-native-env-"));
    mkdirSync(join(root, "src", "environments"), { recursive: true });
    write("production", web);
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function write(name: string, environment: unknown): void {
    writeFileSync(
      join(root, "src", "environments", `environment.${name}.ts`),
      `export const environment = ${JSON.stringify(environment)};`,
    );
  }

  const oldHost = {
    ...native,
    keys: {
      ...native.keys,
      typesense: { host: "old-cluster.example.test", apiKey: "search-key" },
    },
  };

  it("accepts the app's own Firebase key and flags that are off either way", () => {
    expect(environmentDrift(native, web)).toEqual([]);
  });

  it("reports drift in both directions, without the values", () => {
    expect(
      environmentDrift(
        { ...oldHost, features: { training: false, extra: true } },
        web,
      ),
    ).toEqual(["features.extra", "features.training", "keys.typesense.host"]);
  });

  it.each(["ios", "android"])("stops a %s production build with another search host", async (platform) => {
    write(platform, oldHost);
    await expect(assertNativeEnvironments(root, [platform])).rejects.toThrow(
      /keys\.typesense\.host/u,
    );
    write(platform, native);
    await expect(assertNativeEnvironments(root, [platform])).resolves.toBeUndefined();
  });

  it("stops when the environment file is missing", async () => {
    await expect(assertNativeEnvironments(root, ["android"])).rejects.toThrow(/not found/u);
  });

  it("leaves web and development builds alone", async () => {
    await expect(
      assertNativeEnvironments(root, ["production", "ios-dev"]),
    ).resolves.toBeUndefined();
  });
});
