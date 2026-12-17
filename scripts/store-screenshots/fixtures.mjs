import { readFileSync } from "node:fs";

/**
 * The terms version the app counts as agreed, read from the app's own source.
 * A copied number goes stale with the next terms update, and then the
 * agreement dialog covers every capture.
 */
export function currentTermsVersion() {
  const source = readFileSync(new URL("../../src/app/services/consent-version.ts", import.meta.url), "utf8");
  const version = source.match(/CURRENT_TERMS_VERSION\s*=\s*"([^"]+)"/)?.[1];
  if (!version) throw new Error("CURRENT_TERMS_VERSION was not found in src/app/services/consent-version.ts");
  return version;
}

// These browser-only seeds use the same service hooks as the route visual tests.
// They never sign in to Firebase or write sample history to an account.
export async function installSceneFixtures(page, capture, copy, config) {
  const globals = getSceneFixtureGlobals(capture, copy, config);
  await page.addInitScript((seeds) => Object.assign(globalThis, seeds), globals);
}

/** The fixture globals of a capture, for Playwright or the Simulator's injected script. */
export function getSceneFixtureGlobals(capture, copy, config) {
  const uid = config.mockAuthUser.uid;
  const globals = {
    __PKSPOT_SCREENSHOT_EXCLUDE_LINKED_GOOGLE_PLACES__:
      capture.excludeLinkedGooglePlaces ?? config.excludeLinkedGooglePlaces ?? false,
    __PKSPOT_SCREENSHOT_DISABLE_NOTIFICATION_PROMPTS__: true,
    __PKSPOT_SCREENSHOT_NOTIFICATIONS__: [],
    __PKSPOT_SCREENSHOT_ATTENDED_EVENTS__: [],
    __PKSPOT_SCREENSHOT_COMMUNITY_FOLLOWS__: [],
    __PKSPOT_SCREENSHOT_USER_PROFILES__: { [uid]: config.mockAuthUser.data },
    // A declared range, so the startup age prompt stays closed (the visual
    // tests seed the same record).
    __PKSPOT_SCREENSHOT_USER_AGE__: {
      age_declaration: {
        band: "18_plus",
        source: "pkspot_self_declaration",
        declared_at_raw_ms: Date.UTC(2026, 0, 1),
        version: 1,
      },
    },
    __PKSPOT_SCREENSHOT_WEATHER__: weatherFixture(config),
  };

  if (capture.fixture === "training") {
    const now = new Date(config.fixedTime);
    const startedAt = (daysAgo) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, 15);
    const days = [2, 5, 7, 10, 12, 15, 17];
    const spots = ["Lindenhof", "Wipkingen", "Sihlcity"];
    const sessions = days.map((day, index) => ({
      id: `store-session-${index}`,
      owner_id: uid,
      source: "manual",
      started_at_raw_ms: startedAt(day),
      ended_at_raw_ms: startedAt(day) + 90 * 60_000,
      last_activity_raw_ms: startedAt(day) + 90 * 60_000,
      time_zone: "Europe/Zurich",
      spot_visits: [{
        spot_id: `store-spot-${index % 3}`,
        spot_name: spots[index % 3],
        arrived_at_raw_ms: startedAt(day),
      }],
      people_present: [],
      time_created_raw_ms: startedAt(day),
      time_updated_raw_ms: startedAt(day),
    }));
    globals.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ = sessions;
    globals.__PKSPOT_SCREENSHOT_TRAINING_LOG_ENTRIES__ = sessions.map((session, index) => ({
      id: `store-entry-${index}`,
      owner_id: uid,
      note: copy.trainingNotes[index % copy.trainingNotes.length],
      visibility: "private",
      session_record_ids: [session.id],
      session_summaries: [{
        session_record_id: session.id,
        local_date: new Date(session.started_at_raw_ms).toISOString().slice(0, 10),
        duration_minutes: 90,
        spot_count: 1,
      }],
      activity_at_raw_ms: session.started_at_raw_ms,
      time_created_raw_ms: session.ended_at_raw_ms,
      time_updated_raw_ms: session.ended_at_raw_ms,
    }));
    globals.__PKSPOT_SCREENSHOT_RECOVERY_PAUSES__ = [];
  }

  return globals;
}

/**
 * A dry summer morning in Zurich at the screenshot time, so the weather chip
 * and forecasts match the August date instead of the real weather today.
 */
export function weatherFixture(config, [lat, lng] = [47.3769, 8.5417]) {
  const now = new Date(config.fixedTime);
  now.setUTCMinutes(0, 0, 0);
  const hour = (offset) => new Date(now.getTime() + offset * 3_600_000).toISOString();
  const day = now.toISOString().slice(0, 10);
  // Zurich in mid-August: sunrise about 06:25, sunset about 20:30 (CEST).
  const sunrise = `${day}T04:25:00.000Z`;
  const sunset = `${day}T18:30:00.000Z`;
  return {
    provider: "open-meteo",
    mode: "current-and-near-future",
    location: { lat, lng },
    countryCode: "CH",
    generatedAt: now.toISOString(),
    expiresAt: "2099-01-01T00:00:00Z",
    timeZone: "Europe/Zurich",
    current: { time: hour(0), temperatureC: 22, condition: "clear", precipitationMm: 0, precipitationProbabilityPercent: 0, isDay: true, sunrise, sunset },
    forecast: Array.from({ length: 12 }, (_, index) => ({
      time: hour(index + 1),
      temperatureC: Math.min(22 + index, 28),
      condition: index < 6 ? "clear" : "mostly-clear",
      precipitationMm: 0,
      precipitationProbabilityPercent: 0,
      isDay: true,
    })),
    dailyForecast: [{ date: day, maxTemperatureC: 28, minTemperatureC: 16, precipitationMm: 0, precipitationProbabilityPercent: 0, condition: "clear", sunrise, sunset }],
    insights: {
      summary: "Dry all day",
      precipitationRisk: "none",
      sunExposure: "moderate",
      surfaceDrying: { status: "likely_dry", confidence: "medium", factors: [] },
    },
  };
}
