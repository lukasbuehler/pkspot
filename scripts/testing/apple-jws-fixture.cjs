// Test helper: an App Store style JWS signed by a certificate chain made here
// with openssl (root, intermediate, leaf, ES256, the same marker extensions
// Apple uses). Tests pass its root to `verifyAppleJws`; production trusts
// only Apple Root CA G3. Nothing here is a real key: every run makes new ones
// in a temporary folder and deletes them.
const {execFileSync} = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const LEAF_MARKER = "1.2.840.113635.100.6.11.1";
const INTERMEDIATE_MARKER = "1.2.840.113635.100.6.2.1";

const run = (cwd, args) =>
  execFileSync("openssl", args, {cwd, stdio: ["ignore", "pipe", "pipe"]});

const derBase64 = (pem) =>
  pem.replace(/-----(BEGIN|END) CERTIFICATE-----/gu, "").replace(/\s+/gu, "");

/**
 * @param {{leafMarker?: boolean, intermediateMarker?: boolean}} options
 *   Leave a marker out to build a chain for another purpose.
 * @return {{rootPem: string, sign: Function}} The root to trust and a signer.
 */
function createAppleJwsFixture(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pkspot-jws-"));
  try {
    fs.writeFileSync(path.join(dir, "ext.cnf"), [
      "[req]", "distinguished_name=dn", "prompt=no",
      "[dn]", "CN=PK Spot Test Root",
      "[root_ext]", "basicConstraints=critical,CA:TRUE",
      "[intermediate_ext]", "basicConstraints=critical,CA:TRUE",
      ...(options.intermediateMarker === false ?
        [] : [`${INTERMEDIATE_MARKER}=DER:0500`]),
      "[leaf_ext]", "basicConstraints=CA:FALSE",
      ...(options.leafMarker === false ? [] : [`${LEAF_MARKER}=DER:0500`]),
      "",
    ].join("\n"));
    for (const name of ["root", "intermediate", "leaf"]) {
      run(dir, ["ecparam", "-name", "prime256v1", "-genkey", "-noout",
        "-out", `${name}.key`]);
    }
    run(dir, ["req", "-x509", "-new", "-key", "root.key", "-sha256",
      "-days", "3650", "-config", "ext.cnf", "-extensions", "root_ext",
      "-out", "root.pem"]);
    for (const [name, issuer, subject] of [
      ["intermediate", "root", "/CN=PK Spot Test Intermediate"],
      ["leaf", "intermediate", "/CN=PK Spot Test Leaf"],
    ]) {
      run(dir, ["req", "-new", "-key", `${name}.key`, "-subj", subject,
        "-config", "ext.cnf", "-out", `${name}.csr`]);
      run(dir, ["x509", "-req", "-in", `${name}.csr`, "-CA", `${issuer}.pem`,
        "-CAkey", `${issuer}.key`, "-CAcreateserial", "-days", "3650",
        "-sha256", "-extfile", "ext.cnf", "-extensions", `${name}_ext`,
        "-out", `${name}.pem`]);
    }
    const read = (name) => fs.readFileSync(path.join(dir, name), "utf8");
    const rootPem = read("root.pem");
    const x5c = ["leaf.pem", "intermediate.pem", "root.pem"]
      .map((name) => derBase64(read(name)));
    const leafKey = read("leaf.key");

    /**
     * @param {object} payload The JWS payload.
     * @param {{alg?: string, x5c?: string[], tamper?: boolean}} overrides
     *   Changes for negative tests.
     * @return {string} The compact JWS.
     */
    const sign = (payload, overrides = {}) => {
      const header = Buffer.from(JSON.stringify({
        alg: overrides.alg ?? "ES256",
        x5c: overrides.x5c ?? x5c,
      })).toString("base64url");
      const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
      const signature = crypto.sign(
        "sha256",
        Buffer.from(`${header}.${body}`, "ascii"),
        {key: leafKey, dsaEncoding: "ieee-p1363"},
      ).toString("base64url");
      const signedBody = overrides.tamper ?
        Buffer.from(JSON.stringify({...payload, tampered: true}))
          .toString("base64url") :
        body;
      return `${header}.${signedBody}.${signature}`;
    };
    return {rootPem, x5c, sign};
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

module.exports = {createAppleJwsFixture};
