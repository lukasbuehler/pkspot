#!/usr/bin/env node
/**
 * Age lab commands for `npm run age-lab`. They only talk to the local
 * emulators (project demo-pkspot); run `npm run age-lab:do -- help`.
 *
 * Store signals and native refreshes cannot come from a browser, so these
 * commands play the part of the iPhone and Android apps and of Apple and
 * Google. The app in the browser updates live from Firestore.
 */
"use strict";

const { createRequire } = require("node:module");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const PROJECT = "demo-pkspot";
Object.assign(process.env, {
  GCLOUD_PROJECT: PROJECT,
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
});
const load = createRequire(path.join(root, "functions/package.json"));
const admin = load("firebase-admin");
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();

const FUNCTIONS_URL = `http://127.0.0.1:5001/${PROJECT}/europe-west1`;
const GEO_URL = "http://127.0.0.1:4310";
const DAY_MS = 24 * 60 * 60 * 1000;
// The production app ids: the Functions treat a refresh from these as native.
const APP_IDS = {
  android: "1:294969617102:android:7dc490ae0f078f00313e9f",
  ios: "1:294969617102:ios:09f0254997b55369313e9f",
};
const BANDS = ["under_13", "13_to_15", "16_to_17", "18_plus", "under_18"];

const HELP = `Age lab commands (npm run age-lab:do -- <command>):

  status [user]                     everyone, or one person in detail
  switch on|off                     the self-declaration switch
  ip <region>|none                  the browser's IP region, e.g. CH, GB, US-TN
  restrict <region> [--from DATE] [--until DATE]
                                    restrict-list entry (verification required)
  allow <region>                    entry that explicitly allows self-declaration
  unrestrict <region>               end an entry now (as production would)
  minimum <region> <age>|none [--from DATE] [--existing DATE]
                                    a minimum account age, e.g. AU 16; --from
                                    is for new accounts, --existing for all
  store <user> google|apple <band>|clear [--requirement] [--supervised] [--verified]
                                    a Play Age Signals or Apple Declared Age
                                    Range result arriving for this account
  native <user> android|ios [--store CC] [--ip REGION] [--gps LAT,LNG] [--requirement]
                                    an app open on a phone: the refresh the
                                    native app sends, with its store country
  maintenance [--days N]            the nightly job, as if N days had passed
                                    (under-13 deletion after 30 days, switch-off
                                    cleanup, restrict-list dates)
  seed                              switch on and example restrict-list entries

<user> is an email address or a uid. <band> is one of ${BANDS.join(", ")}.
Example: a child declares 18+ in the browser, then Google says under 13:
  npm run age-lab:do -- store kid@example.com google under_13
`;

function flag(args, name) {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return undefined;
  const value = args[index + 1];
  args.splice(index, value && !value.startsWith("--") ? 2 : 1);
  return value && !value.startsWith("--") ? value : true;
}

function dateMs(value, label) {
  if (value === undefined) return undefined;
  const ms = Date.parse(String(value));
  if (Number.isNaN(ms)) throw new Error(`${label} must be a date like 2027-01-01`);
  return ms;
}

async function resolveUser(value) {
  if (!value) throw new Error("Name a user (email or uid).");
  const user = value.includes("@")
    ? await admin.auth().getUserByEmail(value)
    : await admin.auth().getUser(value);
  return user;
}

function regionCode(value) {
  const code = String(value ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/u.test(code)) {
    throw new Error(`"${value}" is not a region code like GB or US-TX`);
  }
  return code;
}

/** An unsigned JWT; the emulators decode tokens without verifying them. */
function unsignedToken(claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({ iat, exp: iat + 3600, ...claims })}.`;
}

async function callAs(uid, appId, name, data) {
  const response = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${unsignedToken({
        sub: uid,
        user_id: uid,
        aud: PROJECT,
        iss: `https://securetoken.google.com/${PROJECT}`,
        firebase: { sign_in_provider: "password" },
      })}`,
      "X-Firebase-AppCheck": unsignedToken({ sub: appId }),
    },
    body: JSON.stringify({ data }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${name}: ${JSON.stringify(body.error ?? body)}`);
  }
  return body.result ?? body.data;
}

async function geoToken(region) {
  // The lab's geo server signs with the emulator's secret.
  const set = await fetch(`${GEO_URL}/lab/ip?region=${region}`, { method: "POST" });
  if (!set.ok) throw new Error((await set.json()).error);
  const { token } = await (await fetch(`${GEO_URL}/api/geo-token`)).json();
  return token;
}

function describeUser(user, data, age) {
  const policy = data?.age_policy;
  const eligibility = age?.age_eligibility;
  return {
    email: user.email ?? "(none)",
    uid: user.uid,
    declared: age?.age_declaration?.band ?? "-",
    decision: eligibility
      ? `${eligibility.adult_features ?? "-"} (${eligibility.basis ?? "-"}${eligibility.reason ? `, ${eligibility.reason}` : ""})`
      : "-",
    adult_features: data?.adult_features === true,
    store_signal: policy?.age_band
      ? `${policy.source ?? "?"}: ${policy.age_band}${policy.platform_age_requirement ? ` +${policy.platform_age_requirement}` : ""}`
      : "-",
    suspended: age?.deletion_due_raw_ms
      ? `deletion ${new Date(age.deletion_due_raw_ms).toISOString().slice(0, 10)} (${age.deletion_reason ?? "declared_under_13"})`
      : "",
    minimum_age: age?.minimum_age_check
      ? `${age.minimum_age_check.minimum_band ?? "none"} by ${age.minimum_age_check.source}${age.minimum_age_check.region ? ` (${age.minimum_age_check.region})` : ""}`
      : "-",
    public_profile: data?.public_profile_enabled === true,
  };
}

const commands = {
  help: async () => console.log(HELP),

  async seed() {
    await db.doc("age_settings/self_declaration").set({ enabled: true }, { merge: true });
    const existing = await db.collection("age_regions").limit(1).get();
    if (existing.empty) {
      const now = Date.now();
      const entry = (code, reason, extra = {}) =>
        db.doc(`age_regions/${code}`).set({
          code,
          status: "verification_required",
          reason,
          sources: ["age lab example, not a legal review"],
          reviewed_by: "age-lab",
          reviewed_at_raw_ms: now,
          policy_version: 1,
          ...extra,
        });
      // The legal chat's draft for launch (2026-12-11), not yet decided:
      // GB and BR verified-only, US-TN conservatively, CH recorded as allowed.
      // US-MS is dated 20 days ahead here only to try a scheduled entry.
      await entry("GB", "Lab example: Online Safety Act");
      await entry("BR", "Lab example: Digital ECA");
      await entry("US-TN", "Lab example: a US state, conservative");
      await entry("US-MS", "Lab example: takes effect in 20 days", {
        effective_from_raw_ms: now + 20 * DAY_MS,
      });
      await entry("CH", "Lab example: self-declaration reviewed and allowed", {
        status: "self_declaration_allowed",
      });
      // Australia's Social Media Minimum Age has applied since 10 December
      // 2025, to new and existing accounts alike.
      await entry("AU", "Lab example: Social Media Minimum Age (16)", {
        status: "self_declaration_allowed",
        minimum_account_age: {
          age: 16,
          new_accounts_from_raw_ms: Date.parse("2025-12-10T00:00:00+11:00"),
        },
      });
    }
    console.log("Self-declaration is on. Restrict list:");
    await commands.regions();
  },

  async regions() {
    const snapshot = await db.collection("age_regions").get();
    for (const doc of snapshot.docs) {
      const entry = doc.data();
      const from = entry.effective_from_raw_ms
        ? ` from ${new Date(entry.effective_from_raw_ms).toISOString().slice(0, 10)}`
        : "";
      const until = entry.effective_until_raw_ms
        ? ` until ${new Date(entry.effective_until_raw_ms).toISOString().slice(0, 10)}`
        : "";
      const minimum = entry.minimum_account_age
        ? `, accounts ${entry.minimum_account_age.age}+ (new from ${new Date(entry.minimum_account_age.new_accounts_from_raw_ms).toISOString().slice(0, 10)}${entry.minimum_account_age.existing_accounts_from_raw_ms ? `, existing from ${new Date(entry.minimum_account_age.existing_accounts_from_raw_ms).toISOString().slice(0, 10)}` : ""})`
        : "";
      console.log(`  ${doc.id}: ${entry.status}${from}${until}${minimum}`);
    }
    if (snapshot.empty) console.log("  (empty)");
  },

  async switch([state]) {
    if (state !== "on" && state !== "off") throw new Error("switch on|off");
    await db.doc("age_settings/self_declaration").set({ enabled: state === "on" });
    console.log(`Self-declaration switched ${state}.`);
  },

  async ip([value]) {
    const region = value?.toLowerCase() === "none" ? "none" : regionCode(value);
    const response = await fetch(`${GEO_URL}/lab/ip?region=${region}`, { method: "POST" });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    console.log(
      body.region
        ? `The browser's IP region is now ${body.region.subdivision ?? body.region.country}. Reload the app to send it.`
        : "The browser now has no IP region.",
    );
  },

  async restrict(args, status = "verification_required") {
    const from = dateMs(flag(args, "from"), "--from");
    const until = dateMs(flag(args, "until"), "--until");
    const code = regionCode(args[0]);
    const ref = db.doc(`age_regions/${code}`);
    const previous = (await ref.get()).data();
    await ref.set({
      code,
      status,
      reason: "Age lab entry",
      sources: ["age lab, not a legal review"],
      reviewed_by: "age-lab",
      reviewed_at_raw_ms: Date.now(),
      policy_version: (previous?.policy_version ?? 0) + 1,
      ...(from !== undefined ? { effective_from_raw_ms: from } : {}),
      ...(until !== undefined ? { effective_until_raw_ms: until } : {}),
    });
    console.log(`${code}: ${status}.`);
    await commands.regions();
  },

  async allow(args) {
    await commands.restrict(args, "self_declaration_allowed");
  },

  async minimum(args) {
    const from = dateMs(flag(args, "from"), "--from") ?? Date.now();
    const existing = dateMs(flag(args, "existing"), "--existing");
    const code = regionCode(args[0]);
    const ref = db.doc(`age_regions/${code}`);
    const previous = (await ref.get()).data();
    if (args[1] === "none") {
      if (!previous) throw new Error(`${code} is not on the list`);
      await ref.update({
        minimum_account_age: admin.firestore.FieldValue.delete(),
        policy_version: (previous.policy_version ?? 0) + 1,
      });
    } else {
      const age = Number(args[1]);
      if (!Number.isInteger(age) || age <= 13 || age > 18) {
        throw new Error("minimum <region> <age 14-18>|none");
      }
      await ref.set({
        code,
        status: previous?.status ?? "self_declaration_allowed",
        reason: previous?.reason ?? "Age lab entry",
        sources: previous?.sources ?? ["age lab, not a legal review"],
        reviewed_by: "age-lab",
        reviewed_at_raw_ms: Date.now(),
        policy_version: (previous?.policy_version ?? 0) + 1,
        minimum_account_age: {
          age,
          new_accounts_from_raw_ms: from,
          ...(existing !== undefined ? { existing_accounts_from_raw_ms: existing } : {}),
        },
      }, { merge: true });
    }
    console.log(`${code}: minimum account age ${args[1]}. Reopen the app to check it.`);
    await commands.regions();
  },

  async unrestrict([value]) {
    const code = regionCode(value);
    const ref = db.doc(`age_regions/${code}`);
    const previous = (await ref.get()).data();
    if (!previous) throw new Error(`${code} is not on the list`);
    await ref.update({
      effective_until_raw_ms: Date.now(),
      policy_version: (previous.policy_version ?? 0) + 1,
    });
    console.log(`${code} ended now.`);
    await commands.regions();
  },

  async store(args) {
    const requirement = flag(args, "requirement") === true;
    const supervised = flag(args, "supervised") === true;
    const verified = flag(args, "verified") === true;
    const [userValue, store, band] = args;
    const user = await resolveUser(userValue);
    if (store !== "google" && store !== "apple") throw new Error("store <user> google|apple <band>");
    const ref = db.doc(`users/${user.uid}`);
    if (band === "clear") {
      await ref.update({ age_policy: admin.firestore.FieldValue.delete() });
      console.log(`Removed the store signal of ${user.email ?? user.uid}.`);
      return;
    }
    if (!BANDS.includes(band)) throw new Error(`band must be one of ${BANDS.join(", ")}`);
    if (verified && band !== "18_plus") throw new Error("--verified needs 18_plus");
    const android = store === "google";
    // The fields the store age writers (updateAgePolicyV3, Apple's
    // finishAppleAgeAssurance) keep: the band, never a raw range.
    const policy = {
      source: android ? "android_play_age_signals" : "ios_declared_age_range",
      platform: android ? "android" : "ios",
      age_band: band,
      adult_eligibility: verified ? "verified" : "not_verified",
      signal_updated_at: admin.firestore.Timestamp.now(),
      // As the real writers map it: supervision first, then a range below
      // 13 makes the account read-only (participationStateForSignal).
      ...(supervised
        ? { participation_state: "needs_parental_consent" }
        : band === "under_13"
          ? { participation_state: "read_only_age_restricted" }
          : {}),
      ...(requirement
        ? android
          ? { platform_age_requirement: "mandatory_sharing" }
          : {
              platform_age_requirement: "regulatory_features",
              required_regulatory_features: ["ageAssurance"],
            }
        : {}),
      ...(verified
        ? {
            assurance: {
              status: "active",
              client_integrity: android
                ? "play_integrity_request_bound"
                : "apple_app_attest_request_bound",
              approval_basis: "age-lab",
            },
          }
        : {}),
    };
    // Replaces the whole map, as the store writers do.
    await ref.update({ age_policy: policy });
    console.log(
      `${android ? "Google" : "Apple"} now says ${band} for ${user.email ?? user.uid}. ` +
        "The profile trigger re-decides 18+ access in a few seconds.",
    );
  },

  async native(args) {
    const store = flag(args, "store");
    const ip = flag(args, "ip");
    const gps = flag(args, "gps");
    const requirement = flag(args, "requirement") === true;
    const [userValue, platform] = args;
    const user = await resolveUser(userValue);
    if (platform !== "android" && platform !== "ios") throw new Error("native <user> android|ios");
    const payload = {
      ...(store ? { storeCountry: regionCode(store) } : {}),
      ...(ip ? { ipToken: await geoToken(regionCode(ip)) } : {}),
      ...(gps
        ? (() => {
            const [lat, lng] = String(gps).split(",").map(Number);
            return { gps: { lat, lng } };
          })()
        : {}),
      platform:
        platform === "android"
          ? { mandatorySharing: requirement }
          : {
              isEligibleForAgeFeatures: requirement,
              requiredRegulatoryFeatures: requirement ? ["ageAssurance"] : [],
            },
    };
    const result = await callAs(user.uid, APP_IDS[platform], "refreshAgeEligibility", payload);
    console.log(JSON.stringify(result, null, 2));
    if (ip) console.log(`(The browser's IP region is now ${regionCode(ip)} too.)`);
  },

  async maintenance(args) {
    const days = Number(flag(args, "days") ?? 0);
    const nowMs = Date.now() + days * DAY_MS;
    const lib = path.join(root, "functions/lib/functions/src/ageEligibilityFunctions.js");
    const {
      dueAgeHoldAccounts,
      holdPlatformUnder13Accounts,
      revokeSelfDeclaredAdultFeatures,
      applyRestrictListSchedule,
    } = load(lib);
    // Same steps as dailyAgeMaintenance, at a chosen time.
    const due = await dueAgeHoldAccounts(nowMs);
    for (const uid of due) await admin.auth().deleteUser(uid);
    const held = await holdPlatformUnder13Accounts();
    const switchDoc = await db.doc("age_settings/self_declaration").get();
    const revoked =
      switchDoc.data()?.enabled === true ? { revoked: 0 } : await revokeSelfDeclaredAdultFeatures();
    const schedule = await applyRestrictListSchedule(nowMs);
    console.log(
      `Nightly job at ${new Date(nowMs).toISOString()}: deleted ${due.length} under-13 account(s), ` +
        `held ${held} more a store reports as under 13, ` +
        `cleared 18+ for ${revoked.revoked ?? 0}, restrict list ${JSON.stringify(schedule)}.`,
    );
  },

  async status([userValue]) {
    if (userValue) {
      const user = await resolveUser(userValue);
      const [data, age] = await Promise.all([
        db.doc(`users/${user.uid}`).get(),
        db.doc(`user_age/${user.uid}`).get(),
      ]);
      console.log(JSON.stringify(
        {
          ...describeUser(user, data.data(), age.data()),
          user_age: age.data() ?? null,
          age_policy: data.data()?.age_policy ?? null,
        },
        null,
        2,
      ));
      return;
    }
    const switchDoc = await db.doc("age_settings/self_declaration").get();
    console.log(`Self-declaration: ${switchDoc.data()?.enabled === true ? "on" : "off"}`);
    const ip = await fetch(`${GEO_URL}/lab/ip`).then((r) => r.json()).catch(() => null);
    console.log(`Browser IP region: ${ip?.region ? ip.region.subdivision ?? ip.region.country : "none"}`);
    console.log("Restrict list:");
    await commands.regions();
    const { users } = await admin.auth().listUsers(100);
    const rows = [];
    for (const user of users) {
      const [data, age] = await Promise.all([
        db.doc(`users/${user.uid}`).get(),
        db.doc(`user_age/${user.uid}`).get(),
      ]);
      const row = describeUser(user, data.data(), age.data());
      delete row.uid;
      rows.push(row);
    }
    if (rows.length) console.table(rows);
    else console.log("No accounts yet. Sign up at http://localhost:4200/de/");
  },
};

async function main() {
  const [name = "help", ...args] = process.argv.slice(2);
  const command = commands[name];
  if (!command) {
    console.error(`Unknown command "${name}".\n`);
    console.log(HELP);
    process.exit(1);
  }
  await command(args);
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
