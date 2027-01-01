import { financesFeatureEnabled } from "../../src/app/features/finances-feature";
import type { CDPSession, Locator, Page } from "@playwright/test";
import { alwaysStubGoogleMaps, googleMapsMode, liveGoogleMaps } from "../fixtures/google-maps";
import { expect, test } from "../fixtures/test-base";
import { CURRENT_TERMS_VERSION } from "../../src/app/services/consent-version";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { guardProductionWrites, type BlockedProductionRequest } from "../fixtures/production-write-guard";

/** Production writes each page tried and the guard blocked. */
const blockedProductionRequests = new WeakMap<Page, BlockedProductionRequest[]>();

interface RouteVisualCase {
  name: string;
  path: string;
  viewport?: { width: number; height: number };
  signedIn?: boolean;
  plannedSessionFixture?: "planner" | "private" | "community";
  admin?: boolean;
  verifiedAdult?: boolean;
  publicProfile?: boolean;
  openFabMenu?: boolean;
  openNavigationFab?: boolean;
  openRecoveryPauseDialog?: boolean;
  openTrainWeatherDialog?: boolean;
  openInvalidEventsDialog?: boolean;
  openProfilePrivacySelect?: boolean;
  /**
   * Gives the signed-in user badge stats (no level 5, whose holo shine is
   * animated) and opens the Spot Creator badge dialog.
   */
  openBadgeDialog?: boolean;
  /** Opens the age range dialog from the Settings age section. */
  openAgeBandDialog?: boolean;
  /** Seeds the device-local marker an "under 13" sign-up answer leaves. */
  signUpAgeBlocked?: boolean;
  invalidEventFixture?: boolean;
  expectedPath?: RegExp;
  fullPage?: boolean;
  clip?: { x: number; y: number; width: number; height: number };
  maxDiffPixels?: number;
  eventMapLayout?: "full" | "embedded";
  eventIndexFixture?: boolean;
  /** Community documents for the browser's community lookups; defaults to none with `eventIndexFixture`. */
  communityFixture?: Record<string, unknown>[];
  liveEventFixture?: boolean;
  myEventsDialogFixture?: boolean;
  trainFixture?: boolean;
  /** Nobody said where they train: no device location and no chosen area. */
  trainWithoutArea?: boolean;
  trainStormFixture?: boolean;
  /** Gives the first Train fixture Spot a photo. */
  trainSpotPhoto?: boolean;
  /** Moves the first nearby fixture event so it is live at the fixed time. */
  trainLiveEventFixture?: boolean;
  assertTrainPage?: boolean;
  assertFabAboveBottomNavigation?: string;
  trainingLogFixture?: boolean;
  unloggedCheckIn?: boolean;
  assertContributionGraph?: boolean;
  fixedTime?: string;
  /** Start the clock at `fixedTime` but let it run (interactive review sessions). */
  flowingTime?: boolean;
  scrollToSelector?: string;
  assertCenteredProfile?: boolean;
  assertAlainClearance?: {
    axis: "block" | "inline";
    target: string;
  };
  ticketLayout?: "desktop" | "mobile";
  youtubeFixture?: boolean;
  /** The device's theme; dark unless set, see playwright.config.ts. */
  colorScheme?: "light";
}

const desktopViewport = { width: 1280, height: 900 };
const eventHeaderViewport = { width: 1280, height: 640 };
const mobileViewport = { width: 390, height: 844 };
const alainMobileViewport = { width: 390, height: 680 };

const routeVisualCases: RouteVisualCase[] = [
  { name: "event-suggestions-review", path: "/moderation/event-suggestions", signedIn: true, admin: true, viewport: desktopViewport, fullPage: true },
  { name: "event-suggestions-review-alain", path: "/moderation/event-suggestions", signedIn: true, admin: true, viewport: alainMobileViewport, fullPage: true, assertAlainClearance: {axis: "block", target: "app-event-suggestion-review-page header"} },
  { name: "event-suggestions-denied", path: "/moderation/event-suggestions", signedIn: true, viewport: mobileViewport, fullPage: true },

  { name: "event-youtube-desktop", path: "/events/visual-youtube-event", youtubeFixture: true, viewport: desktopViewport, fixedTime: "2026-10-23T12:00:00.000Z" },
  { name: "event-youtube-mobile", path: "/events/visual-youtube-event", youtubeFixture: true, viewport: mobileViewport, fixedTime: "2026-10-23T12:00:00.000Z" },
  { name: "finances", path: "/finances", signedIn: true, admin: true, fullPage: true, fixedTime: "2026-10-06T12:00:00.000Z" },
  { name: "finances-alain", path: "/finances", signedIn: true, admin: true, viewport: alainMobileViewport, fullPage: true, fixedTime: "2026-10-06T12:00:00.000Z", assertAlainClearance: { axis: "block", target: "app-finances-page header" } },
  { name: "finances-entry", path: "/finances", signedIn: true, admin: true, viewport: mobileViewport, fullPage: true, fixedTime: "2026-10-06T12:00:00.000Z" },
  { name: "finances-denied", path: "/finances", signedIn: true, fullPage: true },

  { name: "moderation-duplicates", path: "/moderation/duplicates", signedIn: true, admin: true, viewport: { width: 390, height: 844 }, fullPage: true },
  { name: "moderation-duplicates-alain", path: "/moderation/duplicates", signedIn: true, admin: true, viewport: alainMobileViewport, fullPage: true, assertAlainClearance: { axis: "block", target: "app-moderation-duplicates-page header" } },
  { name: "session-planner-mobile", path: "/events/session/new", signedIn: true, plannedSessionFixture: "planner", viewport: alainMobileViewport, fullPage: true, assertAlainClearance: { axis: "block", target: "app-session-planner-page h1" } },
  { name: "session-private", path: "/events/session/visual-session", signedIn: true, plannedSessionFixture: "private", fullPage: true },
  { name: "session-community-link", path: "/events/session/visual-session", plannedSessionFixture: "community", viewport: mobileViewport, fullPage: true },

  { name: "map", path: "/map", maxDiffPixels: 80_000 },
  // Every question of the new-Spot stepper and its thank-you sheet.
  ...(["name", "location", "type", "access", "details", "media", "rating", "thanks"] as const).flatMap(
    (step): RouteVisualCase[] => [
      { name: `spot-stepper-${step}-desktop`, path: `/__visual/spot-stepper?step=${step}`, viewport: desktopViewport },
      { name: `spot-stepper-${step}-mobile`, path: `/__visual/spot-stepper?step=${step}`, viewport: mobileViewport },
    ],
  ),
  // The thank-you sheet when the new Spot gave its town a community page.
  { name: "spot-stepper-thanks-community-desktop", path: "/__visual/spot-stepper?step=thanks&rewards=community", viewport: desktopViewport },
  { name: "spot-stepper-thanks-community-mobile", path: "/__visual/spot-stepper?step=thanks&rewards=community", viewport: mobileViewport },
  {
    name: "train",
    path: "/train",
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    assertTrainPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "train-mobile",
    path: "/train",
    viewport: mobileViewport,
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    assertTrainPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "train-alain",
    path: "/train",
    viewport: alainMobileViewport,
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    assertTrainPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    assertAlainClearance: {
      axis: "block",
      target: ".train-header",
    },
    maxDiffPixels: 2_000,
  },
  {
    name: "train-spots",
    path: "/train",
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    assertTrainPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    scrollToSelector: ".flat-spot-grid",
    maxDiffPixels: 2_000,
  },
  {
    name: "train-community-events",
    path: "/train",
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    scrollToSelector: ".coming-up",
    maxDiffPixels: 2_000,
  },
  {
    name: "train-now",
    path: "/train",
    viewport: mobileViewport,
    signedIn: true,
    trainFixture: true,
    trainLiveEventFixture: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "train-weather-dialog",
    path: "/train",
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    openTrainWeatherDialog: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "train-signed-out",
    path: "/train",
    viewport: mobileViewport,
    trainFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  ...([["desktop", desktopViewport], ["mobile", mobileViewport]] as const).map(
    ([device, viewport]): RouteVisualCase => ({
      name: `train-without-area-${device}`,
      path: "/train",
      viewport,
      trainFixture: true,
      trainWithoutArea: true,
      fixedTime: "2026-08-20T12:00:00.000Z",
      maxDiffPixels: 2_000,
    }),
  ),
  {
    name: "train-storm-mobile",
    path: "/train",
    viewport: mobileViewport,
    signedIn: true,
    trainFixture: true,
    trainStormFixture: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "events",
    path: "/events",
    viewport: { width: 1600, height: 900 },
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-continuous-calendar",
    path: "/events?view=calendar&month=2026-08&day=2026-08-01",
    viewport: { width: 1600, height: 900 },
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-compact-calendar",
    path: "/events?view=calendar&month=2026-08",
    viewport: { width: 900, height: 900 },
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-mobile-filters",
    path: "/events",
    viewport: mobileViewport,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-mobile-list",
    path: "/events?view=list",
    viewport: mobileViewport,
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-alain",
    path: "/events",
    viewport: alainMobileViewport,
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    liveEventFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
    assertAlainClearance: {
      axis: "block",
      target: "app-my-events-panel",
    },
  },
  {
    name: "events-mobile-calendar",
    path: "/events?view=calendar&month=2026-08",
    viewport: mobileViewport,
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-mobile-calendar-filtered",
    path: "/events?view=calendar&month=2026-08&category=jam",
    viewport: mobileViewport,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-filtered-switzerland",
    path: "/events?view=list&area=country:ch",
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-filtered-zurich",
    path: "/events?view=list&area=locality:ch:zh:zurich",
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-filtered-country",
    path: "/events?view=list&country=ch",
    viewport: mobileViewport,
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-community-europe",
    path: "/events?view=list&tier=community&region=europe",
    fullPage: true,
    maxDiffPixels: 2_000,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "event-plan-community-authoring",
    path: "/events/community/new",
    plannedSessionFixture: "community",
    expectedPath: /\/events\/session\/new$/,
    viewport: mobileViewport,
    signedIn: true,
    verifiedAdult: true,
    publicProfile: true,
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "event-suggest-authoring",
    path: "/events/suggest",
    viewport: mobileViewport,
    signedIn: true,
    verifiedAdult: true,
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "event-create-authoring",
    path: "/events/new",
    viewport: mobileViewport,
    signedIn: true,
    admin: true,
    verifiedAdult: true,
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "events-admin-drafts",
    path: "/events",
    viewport: mobileViewport,
    signedIn: true,
    admin: true,
    eventIndexFixture: true,
    scrollToSelector: '.drafts-section',
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "events-admin-create",
    path: "/events",
    viewport: mobileViewport,
    signedIn: true,
    admin: true,
    verifiedAdult: true,
    eventIndexFixture: true,
    openFabMenu: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "events-invalid-data-dialog",
    path: "/events?view=list",
    viewport: { width: 390, height: 844 },
    signedIn: true,
    admin: true,
    eventIndexFixture: true,
    invalidEventFixture: true,
    assertFabAboveBottomNavigation: "#eventsCreateFabMenu",
    openInvalidEventsDialog: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "event-ownership-claim-inbox",
    path: "/event-ownership-claims",
    signedIn: true,
    admin: true,
    fullPage: true,
    maxDiffPixels: 4_000,
  },
  {
    name: "event-detail",
    path: "/events/swissjam25",
    viewport: eventHeaderViewport,
    maxDiffPixels: 4_000,
  },
  {
    name: "event-detail-alain",
    path: "/events/swissjam25",
    viewport: alainMobileViewport,
    maxDiffPixels: 4_000,
    assertAlainClearance: {
      axis: "inline",
      target: ".event-nav > a",
    },
  },
  {
    name: "event-tickets",
    path: "/events/visual-ticket-event",
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
    scrollToSelector: ".ticket-section",
    ticketLayout: "desktop",
    maxDiffPixels: 2_000,
  },
  {
    name: "event-tickets-mobile",
    path: "/events/visual-ticket-event",
    viewport: mobileViewport,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
    scrollToSelector: ".ticket-section",
    ticketLayout: "mobile",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "event-map",
    path: "/events/swissjam25/map",
    maxDiffPixels: 2_000,
    eventMapLayout: "full",
  },
  {
    name: "settings-profile",
    path: "/settings/profile",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "settings-account",
    path: "/settings/account",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "settings-account-age-dialog",
    path: "/settings/account",
    signedIn: true,
    openAgeBandDialog: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "settings-account-age-dialog-mobile",
    path: "/settings/account",
    viewport: mobileViewport,
    signedIn: true,
    openAgeBandDialog: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "settings-account-alain",
    path: "/settings/account",
    viewport: alainMobileViewport,
    signedIn: true,
    scrollToSelector: ".profile-access-card",
    openProfilePrivacySelect: true,
    maxDiffPixels: 2_000,
    assertAlainClearance: {
      axis: "block",
      target: ".profile-access-card",
    },
  },
  {
    name: "settings-general",
    path: "/settings/general",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "settings-notifications",
    path: "/settings/notifications",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "settings-notifications-mobile",
    path: "/settings/notifications",
    viewport: mobileViewport,
    signedIn: true,
    scrollToSelector: ".notification-table-section",
    maxDiffPixels: 1_500,
  },
  {
    // Phones drill into settings: /settings lists the sections.
    name: "settings-index-mobile",
    path: "/settings",
    viewport: mobileViewport,
    signedIn: true,
  },
  {
    name: "notifications",
    path: "/notifications",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "notifications-mobile",
    path: "/notifications",
    viewport: mobileViewport,
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "notifications-alain",
    path: "/notifications",
    viewport: alainMobileViewport,
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
    assertAlainClearance: {
      axis: "block",
      target: ".notification-center__header",
    },
  },
  {
    name: "training-log",
    path: "/train/log",
    signedIn: true,
    trainingLogFixture: true,
    assertContributionGraph: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "training-log-mobile",
    path: "/train/log",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    fullPage: true,
  },
  {
    name: "training-log-editor",
    path: "/train/log/new",
    signedIn: true,
    trainingLogFixture: true,
    fullPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-log-editor-mobile",
    path: "/train/log/new",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    fullPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-log-fab",
    path: "/train/log",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    openFabMenu: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "navigation-fab-landscape",
    path: "/train/log",
    viewport: { width: 844, height: 390 },
    signedIn: true,
    trainingLogFixture: true,
    openNavigationFab: true,
    assertAlainClearance: { axis: "block", target: ".log-page .back" },
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-log-timeline",
    path: "/train/log",
    signedIn: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    scrollToSelector: ".timeline",
    maxDiffPixels: 2_000,
    maxDiffPixels: 2_000,
  },
  {
    name: "recovery-pause-dialog",
    path: "/train/log",
    signedIn: true,
    trainingLogFixture: true,
    openRecoveryPauseDialog: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "train-check-in-prompt",
    path: "/train",
    viewport: mobileViewport,
    signedIn: true,
    trainFixture: true,
    trainingLogFixture: true,
    unloggedCheckIn: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-session-detail-alain",
    path: "/train/log/visual-training-entry",
    viewport: alainMobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    assertAlainClearance: { axis: 'block', target: '.session-page__header' },
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-log-check-in-editor",
    path: "/train/log/new?sessionRecord=visual-session-2",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    fullPage: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-session-detail-desktop",
    path: "/train/log/visual-training-entry",
    signedIn: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
  },
  {
    name: "training-session-detail",
    path: "/train/log/visual-training-entry",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    maxDiffPixels: 2_000,
  },
  {
    name: "training-session-detail-lower",
    path: "/train/log/visual-training-entry",
    viewport: mobileViewport,
    signedIn: true,
    trainingLogFixture: true,
    fixedTime: "2026-08-20T12:00:00.000Z",
    scrollToSelector: ".partners-section",
    maxDiffPixels: 2_000,
    maxDiffPixels: 2_000,
  },
  {
    name: "report-outcome",
    path: "/reports/outcomes/visual-report-outcome",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "report-outcome-mobile",
    path: "/reports/outcomes/visual-report-outcome",
    viewport: mobileViewport,
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "my-reports",
    path: "/reports",
    signedIn: true,
    fullPage: true,
    maxDiffPixels: 1_500,
  },
  {
    name: "profile-own",
    path: "/profile",
    signedIn: true,
    expectedPath: /\/de\/u\/visual-route-user$/u,
    fullPage: true,
    maxDiffPixels: 1_500,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  {
    name: "profile-own-mobile",
    path: "/profile",
    viewport: mobileViewport,
    signedIn: true,
    expectedPath: /\/de\/u\/visual-route-user$/u,
    fullPage: true,
    maxDiffPixels: 1_500,
    fixedTime: "2026-07-20T12:00:00.000Z",
    assertCenteredProfile: true,
  },
  ...[
    { name: "profile-badge-dialog", viewport: desktopViewport },
    { name: "profile-badge-dialog-mobile", viewport: mobileViewport },
  ].map(({ name, viewport }): RouteVisualCase => ({
    name,
    viewport,
    path: "/profile",
    signedIn: true,
    expectedPath: /\/de\/u\/visual-route-user$/u,
    openBadgeDialog: true,
    maxDiffPixels: 1_500,
    fixedTime: "2026-07-20T12:00:00.000Z",
  })),
  { name: "account-mobile", path: "/account", viewport: mobileViewport, fullPage: true },
  { name: "account", path: "/account", fullPage: true, maxDiffPixels: 1_000 },
  ...[
    { name: "account-alain-portrait", viewport: { width: 466, height: 678 } },
    { name: "account-alain-landscape", viewport: { width: 844, height: 390 } },
  ].map(({ name, viewport }): RouteVisualCase => ({
    name,
    viewport,
    path: "/account",
    assertAlainClearance: { axis: "block", target: ".account-page .language-strip" },
  })),
  { name: "sign-up", path: "/sign-up", fullPage: true, maxDiffPixels: 1_000 },
  {
    name: "sign-up-age-blocked",
    path: "/sign-up",
    signUpAgeBlocked: true,
    maxDiffPixels: 1_000,
  },
  {
    name: "sign-up-age-blocked-mobile",
    path: "/sign-up",
    viewport: mobileViewport,
    signUpAgeBlocked: true,
    maxDiffPixels: 1_000,
  },
  {
    name: "forgot-password",
    path: "/forgot-password",
    fullPage: true,
    maxDiffPixels: 1_000,
  },
  { name: "about", path: "/about", fullPage: true, maxDiffPixels: 2_000 },
  { name: "download", path: "/download", fullPage: true, maxDiffPixels: 2_000 },
  { name: "download-alain", path: "/download", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: ".download-hero__icon" } },
  { name: "support", path: "/support", fullPage: true, maxDiffPixels: 2_000 },
  { name: "releases", path: "/releases", fullPage: true, maxDiffPixels: 2_000 },
  { name: "releases-alain", path: "/releases", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: ".releases-page__header h1" } },
  { name: "release", path: "/releases/1.2", fullPage: true, maxDiffPixels: 2_000 },
  { name: "release-alain", path: "/releases/1.2", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: ".release-page__back" } },
  { name: "contribute", path: "/contribute", fullPage: true, maxDiffPixels: 2_000 },
  { name: "contribute-alain", path: "/contribute", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: ".contribute-page__header app-release-hero" } },
  { name: "contact", path: "/contact", fullPage: true, maxDiffPixels: 1_000 },
  { name: "contact-alain", path: "/contact", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: ".contact-page .back-link" } },
  {
    name: "terms-of-service",
    path: "/terms-of-service",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  {
    name: "privacy-policy",
    path: "/privacy-policy",
    fullPage: true,
    maxDiffPixels: 2_000,
  },
  { name: "impressum", path: "/impressum", fullPage: true, maxDiffPixels: 1_000 },
  { name: "data-sources", path: "/data-sources", fullPage: true, maxDiffPixels: 1_000 },
  { name: "data-sources-alain", path: "/data-sources", viewport: alainMobileViewport,
    assertAlainClearance: { axis: "block", target: "#data-sources h1" } },
  {
    name: "embed",
    path: "/embed?embedType=event&eventId=visual-city-jam",
    fullPage: true,
    maxDiffPixels: 1_500,
    eventIndexFixture: true,
    fixedTime: "2026-07-20T12:00:00.000Z",
  },
  { name: "embed-spot-picker", path: "/embed?embedType=spot", viewport: mobileViewport, eventIndexFixture: true },
  { name: "embed-community-picker", path: "/embed?embedType=map&mapContent=community", viewport: mobileViewport, eventIndexFixture: true },
  { name: "embed-alain", path: "/embed?embedType=spot", viewport: alainMobileViewport, eventIndexFixture: true,
    assertAlainClearance: { axis: "block", target: "app-embed-page h2" } },
  { name: "embedded-selection-event", path: "/embedded/results?refs=" + encodeURIComponent(JSON.stringify([{ kind: "event", id: "visual-city-jam" }])), viewport: mobileViewport, eventIndexFixture: true, fixedTime: "2026-07-20T12:00:00.000Z" },
  { name: "embedded-selection-empty", path: "/embedded/results", viewport: mobileViewport },
  {
    name: "embedded-event",
    path: "/embedded/events/swissjam25",
    viewport: mobileViewport,
    clip: { x: 0, y: 0, width: 390, height: 532 },
    maxDiffPixels: 2_000,
  },
  {
    name: "embedded-event-map",
    path: "/embedded/events/swissjam25/map",
    viewport: mobileViewport,
    maxDiffPixels: 1_000,
    eventMapLayout: "embedded",
  },
  {
    name: "not-found",
    path: "/route-visual-not-found",
    fullPage: true,
    maxDiffPixels: 1_000,
  },
];

/**
 * Screens that together show most colours, repeated on a light device. Their
 * dark twins already cover the layout.
 */
const lightRouteVisualCases = [
  "events-compact-calendar",
  "event-detail",
  "train",
  "train-storm-mobile",
  "training-log-mobile",
  "profile-own-mobile",
  "notifications-mobile",
  "settings-general",
  "account-mobile",
  "about",
  "embed",
].map((name): RouteVisualCase => {
  const route = routeVisualCases.find((candidate) => candidate.name === name);
  if (!route) throw new Error(`No visual route named ${name}`);
  return { ...route, name: `${name}-light`, colorScheme: "light" };
});

/** A light screen needs the same fixtures and checks as its dark twin. */
const withoutTheme = (name: string) => name.replace(/-light$/u, "");

test.describe("Route visual regression @visual", () => {
  test("manages past Local Legend ranks while participation is off", async ({page}) => {
    await page.addInitScript(() => {
      (window as typeof window & {__PKSPOT_SCREENSHOT_LOCAL_LEGEND__?: boolean}).__PKSPOT_SCREENSHOT_LOCAL_LEGEND__ = false;
    });
    await prepareRoute(page, {name: "local-legend-data", path: "/settings/general", signedIn: true,
      trainingLogFixture: true, fixedTime: "2026-10-24T12:00:00Z", viewport: mobileViewport});
    await page.getByRole("button", {name: "Local-Legend-Daten verwalten", exact: true}).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Sihlcity");
    await expect(dialog.getByRole("button", {name: "Local Legend verlassen", exact: true})).toHaveCount(0);
    await expect(dialog).toHaveScreenshot("local-legend-data-off-mobile.png");
    await dialog.getByRole("button", {name: "Diesen Rang entfernen", exact: true}).click();
    await expect(dialog.getByRole("button", {name: "Entfernen", exact: true})).toBeVisible();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(dialog).toHaveScreenshot("local-legend-data-confirm-mobile.png");
  });

  test.describe("account data export", () => {
    // The card formats dates in the browser's zone; pin it for stable baselines.
    test.use({timezoneId: "Europe/Zurich"});

    test("offers the data export download in account settings", async ({page}) => {
      await page.addInitScript(() => {
        (window as typeof window & {__PKSPOT_SCREENSHOT_DATA_EXPORT__?: unknown}).__PKSPOT_SCREENSHOT_DATA_EXPORT__ = {
          status: "ready",
          export_id: "2026-11-24-visual",
          download_url: "https://storage.example/visual-export.zip",
          url_expires_at: "2026-11-24T13:00:00.000Z",
          created_at: "2026-11-24T12:00:00.000Z",
          next_export_available_at: "2026-11-25T12:00:00.000Z",
          size_bytes: 3_565_158,
          reused: false,
        };
      });
      await prepareRoute(page, {name: "data-export", path: "/settings/account", signedIn: true,
        fixedTime: "2026-11-24T12:00:00Z", viewport: mobileViewport});
      const card = page.locator("app-data-export-card");
      await card.scrollIntoViewIfNeeded();
      await card.getByRole("button", {name: "Export vorbereiten", exact: true}).click();
      await expect(card.getByRole("link", {name: "ZIP herunterladen"}))
        .toHaveAttribute("href", "https://storage.example/visual-export.zip");
      expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(card).toHaveScreenshot("data-export-ready-mobile.png");
    });

    test("offers a new link once the download link has expired", async ({page}) => {
      await page.addInitScript(() => {
        (window as typeof window & {__PKSPOT_SCREENSHOT_DATA_EXPORT__?: unknown}).__PKSPOT_SCREENSHOT_DATA_EXPORT__ = {
          status: "ready",
          export_id: "2026-11-24-visual",
          download_url: "https://storage.example/visual-export.zip",
          url_expires_at: "2026-11-24T11:00:00.000Z",
          created_at: "2026-11-24T10:00:00.000Z",
          next_export_available_at: "2026-11-25T10:00:00.000Z",
          size_bytes: 3_565_158,
          reused: true,
        };
      });
      await prepareRoute(page, {name: "data-export-expired", path: "/settings/account", signedIn: true,
        fixedTime: "2026-11-24T12:00:00Z", viewport: mobileViewport});
      const card = page.locator("app-data-export-card");
      await card.scrollIntoViewIfNeeded();
      await card.getByRole("button", {name: "Export vorbereiten", exact: true}).click();
      await expect(card.getByText("Der Download-Link ist abgelaufen.", {exact: false})).toBeVisible();
      await expect(card.getByRole("link", {name: "ZIP herunterladen"})).toHaveCount(0);
      expect(await card.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      await expect(card).toHaveScreenshot("data-export-expired-mobile.png");
    });
  });

  test("loads YouTube only after consent and resets permissions from Settings", async ({page}) => {
    const requests: string[] = [];
    await page.route(/https:\/\/(?:www\.)?(?:youtube(?:-nocookie)?\.com|i\.ytimg\.com)\//, async route => {
      requests.push(route.request().url());
      await route.fulfill({contentType: "text/html", body: "<html><body>Deterministic player fixture</body></html>"});
    });
    await prepareRoute(page, {name: "youtube-consent", path: "/events/visual-youtube-event", youtubeFixture: true, signedIn: true, viewport: mobileViewport});
    const player = page.locator("app-youtube-player");
    await expect(player).toBeVisible();
    expect(requests).toEqual([]);
    await player.locator("button").first().click();
    await expect(player.locator("iframe")).toHaveAttribute("src", "https://www.youtube-nocookie.com/embed/uG9SCwcHA7k?playsinline=1&autoplay=0");
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    expect(await page.evaluate(() => localStorage.getItem("pkspot.youtubeEmbeds.v1"))).toBeNull();
    await page.goto("/de/settings/general");
    // Clicks are only handled once the server-rendered page has hydrated. The
    // routed page and its nested views hydrate after the app root.
    await expect(page.locator("[ngh]")).toHaveCount(0);
    await page.getByRole("button", {name: "Berechtigungen für externe Medien zurücksetzen"}).click();
    expect(await page.evaluate(() => localStorage.getItem("pkspot.youtubeEmbeds.v1"))).toBe("false");
    const count = requests.length;
    await page.goto("/de/events/visual-youtube-event");
    await expect(player).toBeVisible();
    await expect(player.locator("iframe")).toHaveCount(0);
    expect(requests).toHaveLength(count);
  });

  test("embeds a country event calendar for partner websites", async ({ page }) => {
    const searches: URL[] = [];
    const event = (id: string, name: string, start: string, end: string, extra: Record<string, unknown> = {}) => ({
      document: {
        id, slug: id, name, published: true, venue_string: "Grandstand Parkour Park",
        locality_string: "Luzern, CH", community_keys: ["country:ch", "locality:ch:lu:luzern"],
        start_seconds: Date.parse(start) / 1000, end_seconds: Date.parse(end) / 1000,
        time_zone: "Europe/Zurich", listing_tier: "formal", event_categories: ["jam"],
        lifecycle_status: "planned", ...extra,
      },
    });
    // The browser reloads discovery after hydration; answer it with stable fixture data.
    await page.route("https://search.pkspot.app/collections/events_v1/documents/search?**", async (route) => {
      searches.push(new URL(route.request().url()));
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          found: 2, page: 1, facet_counts: [],
          hits: [
            event("visual-santa-jam", "Visual Santa Jam", "2026-12-05T10:00:00Z", "2026-12-05T17:00:00Z", {
              timing: { mode: "open_end", start_date: "2026-12-05", start_time: "11:00" },
            }),
            event("visual-winter-camp", "Visual Winter Camp", "2026-12-27T23:00:00Z", "2026-12-29T23:00:00Z", {
              timing: { mode: "date_only", start_date: "2026-12-28", end_date: "2026-12-29" },
              event_categories: ["camp"],
            }),
          ],
        }),
      });
    });
    await prepareRoute(page, {
      name: "embedded-events", path: "/embedded/events?country=ch",
      viewport: mobileViewport, fixedTime: "2026-11-21T12:00:00.000Z",
    });

    const embed = page.locator("app-embedded-events-page");
    await expect(embed).toContainText("Visual Santa Jam");
    await expect(embed).toContainText("Visual Winter Camp");
    expect(searches.some((url) =>
      (url.searchParams.get("filter_by") ?? "").includes(
        "(community_keys:=[`country:ch`] || country_code:=[`CH`])",
      ),
    )).toBe(true);
    await expect(embed.locator("a.event-card-action").first()).toHaveAttribute("target", "_blank");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expect(page).toHaveScreenshot("embedded-events-mobile.png", { fullPage: true, maxDiffPixels: 2_000 });
    // An embed follows the visitor's device, also when it changes.
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-bs-theme", "light");
    await expect(page).toHaveScreenshot("embedded-events-mobile-light.png", { fullPage: true, maxDiffPixels: 2_000 });
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-bs-theme", "dark");

    await expect(page.locator("[ngh]")).toHaveCount(0);
    await embed.locator(".embedded-events__actions button").click();
    // The app-wide dialog defaults currently omit role="dialog", so locate the container.
    const dialog = page.locator("mat-dialog-container");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Schweiz");
    await expect(dialog.locator('a[href*="/embed"]')).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveValue(
      "https://pkspot.app/calendar/events.ics?country=ch&lang=de",
    );
    await expect(dialog.locator('a[href^="webcal://"]')).toHaveAttribute(
      "href", "webcal://pkspot.app/calendar/events.ics?country=ch&lang=de",
    );
    await expect(dialog).toHaveScreenshot("embedded-events-subscribe-dialog.png");

    // The configurator keeps the filters from the Events page "Embed on a website" link.
    await page.setViewportSize(desktopViewport);
    await page.goto("/de/embed?embedType=events&country=ch", { waitUntil: "domcontentloaded" });
    const preview = page.locator(".embed-preview iframe");
    await expect(preview).toHaveAttribute("src", /\/embedded\/events\?country=ch&view=calendar$/u);
    // The code appears only after the website owner accepted the Embedding Terms.
    await expect(page.locator(".embed-code")).toHaveCount(0);
    // A tick that lands before the page is interactive is lost, so tick until the code shows.
    await expect(async () => {
      await page.locator("app-embed-page mat-checkbox input").check();
      await expect(page.locator(".embed-code")).toBeVisible({ timeout: 1_000 });
    }).toPass();
    await expect(page.locator(".embed-code")).toContainText("/embedded/events?country=ch");
    await expect(page.locator(".embed-code")).toContainText("/terms-of-service#embedding");
    await expect(page.frameLocator(".embed-preview iframe").locator("app-embedded-events-page"))
      .toContainText("Visual Santa Jam");
    await expect(page.locator("#alainMenuButton")).toHaveCount(0);
    // Ticking the box scrolled down; the picture shows the configurator at the top, as before.
    await page.evaluate(() => window.scrollTo(0, 0));
    // A full-page capture resizes the viewport, which briefly switches the shell to Alain mode.
    await expect(page).toHaveScreenshot("embed-event-calendar.png", { maxDiffPixels: 2_000 });
  });

  test("filters the Events page by a community and subscribes to its calendar", async ({ page }) => {
    // Community pages link here with only the key; the page loads the name.
    await prepareRoute(page, {
      name: "events-filtered-community", path: "/events?view=list&area=locality:ch:bs:basel",
      viewport: mobileViewport, eventIndexFixture: true, fixedTime: "2026-07-20T12:00:00.000Z",
    });

    // The community shows in the location chip at the start of the filter row.
    const chip = page.locator("app-event-discovery-toolbar app-event-place-chip mat-chip", { hasText: "Basel" });
    await expect(chip).toHaveCount(1);
    await expect(page.locator("app-event-discovery-toolbar")).toHaveScreenshot(
      "events-filtered-community-toolbar.png", { maxDiffPixels: 500 },
    );

    await expect(page.locator("[ngh]")).toHaveCount(0);
    // On a phone the button shows only its icon; its name stays.
    await page.locator("app-event-discovery-toolbar").getByRole("button", { name: "Abonnieren" }).click();
    const dialog = page.locator("mat-dialog-container");
    await expect(dialog).toContainText("Basel");
    await expect(dialog.getByRole("textbox")).toHaveValue(
      "https://pkspot.app/calendar/events.ics?area=locality:ch:bs:basel&lang=de",
    );
    await expect(dialog.locator('a[href*="/embed"]')).toHaveAttribute(
      "href", /embedType=events&area=locality(%3A|:)ch(%3A|:)bs(%3A|:)basel/u,
    );

    // Choosing "Everywhere" clears the community from the URL.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await chip.click();
    await page.getByRole("menuitemradio", { name: /Überall/u }).click();
    await expect(page).not.toHaveURL(/area=/u);
  });

  for (const route of [...routeVisualCases, ...lightRouteVisualCases]) {
    test(`matches ${route.name} route`, async ({ page }) => {
      test.skip(route.path === "/finances" && !financesFeatureEnabled, "Finance view is disabled in every environment.");
      await prepareRoute(page, route);

      await expect(page.locator("mat-snack-bar-container")).toHaveCount(0);
      if (route.youtubeFixture) {
        await expect(page.locator("app-youtube-player")).toBeVisible();
        await expect(page.locator("app-youtube-player iframe, app-youtube-player img")).toHaveCount(0);
        await expect(page.locator("app-youtube-player .youtube-watch")).toBeVisible();
      }

      if (route.name === "event-create-authoring") {
        // The form is taller once the location map has replaced its placeholder.
        await expect(page.locator(".bounds-picker-loading")).toHaveCount(0, { timeout: 20_000 });
        await expect(page.locator(".bounds-picker google-map").first()).toBeVisible();
      }

      if (route.path === "/moderation/event-suggestions" && route.admin) {
        await expect(page.locator("app-event-suggestion-review-page mat-expansion-panel")).toHaveCount(2);
        await expect(page.locator("app-event-suggestion-review-page")).toContainText("Zürich Community Jam");
      }

      if (route.name.startsWith("moderation-duplicates")) {
        await expect(page.locator(".duplicate-group")).toHaveCount(1);
        await expect(page.locator(".duplicate-group")).toContainText("Riverside training walls");
        await expect(page.locator(".duplicate-group small").first()).toContainText("2025");
      }

      if (route.path === "/finances") {
        if (route.admin) {
          await expect(page.locator("app-finances-page tbody tr")).toHaveCount(5);
          await expect(page.locator(".summary-grid")).toContainText(/50[,.]00/);
          await expect(page.locator(".expense-row")).toContainText(["Infrastructure", "Salaries"]);
          if (route.name === "finances-entry") {
            await page.getByRole("button", { name: "Add entry", exact: true }).click();
            await expect(page.locator(".entry-form")).toBeVisible();
            await page.getByLabel("Description", { exact: true }).fill("Hosting test");
            await page.getByLabel("Amount in CHF", { exact: true }).fill("12.50");
            await page.getByLabel("Status", { exact: true }).selectOption("pending");
          }
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        } else {
          await expect(page.locator("app-finances-page")).toContainText("administrators only");
          await expect(page.locator(".summary-grid")).toHaveCount(0);
        }
      }

      const mapSurfaces = page.locator("app-google-map-2d, google-map, .gm-style");
      const spinners = page.locator("mat-spinner, mat-progress-spinner");
      const masks = route.eventMapLayout ? [] : [mapSurfaces, spinners];

      if (route.name === "profile-own-mobile") {
        await page.locator(".profile-overview__menu-trigger").click();
        await expect(page.locator('[role="menuitem"][href$="/support"]')).toBeVisible();
        await page.keyboard.press("Escape");
      }

      if (route.assertCenteredProfile) {
        const profileLayout = await page
          .locator(".profile-overview__card")
          .evaluate((card) => {
            const bounds = card.getBoundingClientRect();
            return {
              centerOffset: Math.abs(
                bounds.left + bounds.width / 2 - window.innerWidth / 2,
              ),
              clientWidth: card.clientWidth,
              scrollWidth: card.scrollWidth,
            };
          });
        expect(profileLayout.centerOffset).toBeLessThanOrEqual(1);
        expect(profileLayout.scrollWidth).toBeLessThanOrEqual(
          profileLayout.clientWidth,
        );
      }

      if (route.assertAlainClearance) {
        const menuBounds = await page.locator("#alainMenuButton").boundingBox();
        const targetBounds = await page
          .locator(route.assertAlainClearance.target)
          .boundingBox();
        expect(menuBounds).not.toBeNull();
        expect(targetBounds).not.toBeNull();
        if (menuBounds && targetBounds) {
          const gap = 8;
          if (route.assertAlainClearance.axis === "block") {
            expect(targetBounds.y).toBeGreaterThanOrEqual(
              menuBounds.y + menuBounds.height + gap,
            );
          } else {
            expect(targetBounds.x).toBeGreaterThanOrEqual(
              menuBounds.x + menuBounds.width + gap,
            );
          }
        }
      }

      if (route.assertContributionGraph) {
        await page.locator(".activity-details mat-expansion-panel-header").click();
        const graph = page.locator("app-training-activity-contribution-graph");
        const logFab = page.locator("app-fab-menu.app-page-fab .fab-menu__launcher");
        const weekdayLabels = graph.locator(".weekday-labels");
        const activeWeeks = graph.locator(".week.week-active");
        const activeDays = activeWeeks.locator(".cell.day-active");
        await expect(page.locator(".log-hero .back")).toHaveClass(
          /mat-mdc-button-base/,
        );
        await expect(logFab).toHaveCount(1);
        await expect(logFab).toHaveClass(/mat-mdc-button-base/);
        await expect(
          page.locator(".log-hero a[href$='/train/log/new']"),
        ).toHaveCount(0);
        await logFab.click();
        await expect(
          page.locator("app-fab-menu.app-page-fab .fab-menu__action"),
        ).toHaveCount(2);
        await page.keyboard.press("Escape");
        expect(
          await page.locator("app-fab-menu.app-page-fab").evaluate((element) => getComputedStyle(element).position),
        ).toBe("fixed");
        await expect(activeWeeks).toHaveCount(2);
        await expect(activeDays).toHaveCount(3);
        await expect(graph.locator(".week").last().locator(".cell")).toHaveCount(4);
        await expect(weekdayLabels).toHaveCount(1);
        await expect(
          graph.locator(".contribution-graph__scroll .weekday-labels"),
        ).toHaveCount(0);
        await expect(
          graph.locator(".contribution-graph__scroll > .weeks"),
        ).toHaveCount(1);

        const [weekColor, dayColor, activeWeekCellColor, activeDayColor, styles] =
          await Promise.all([
            graph.locator(".legend-swatch.week").evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
            graph.locator(".legend-swatch.day").evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
            activeWeeks.locator(".cell:not(.day-active):not(.recovery-pause)").first().evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
            activeDays.first().evaluate(
              (element) => getComputedStyle(element).backgroundColor,
            ),
            graph.evaluate((element) => {
              const graphCard = element.querySelector(".contribution-graph")!;
              const style = getComputedStyle(graphCard);
              return {
                horizontalOverflow: getComputedStyle(
                  element.querySelector(".contribution-graph__scroll")!,
                ).overflowX,
                verticalOverflow: getComputedStyle(
                  element.querySelector(".contribution-graph__scroll")!,
                ).overflowY,
                activeWeekColor: style.getPropertyValue("--active-week-color").trim(),
                activeDayColor: style.getPropertyValue("--active-day-color").trim(),
                primary: style.getPropertyValue("--mat-sys-primary").trim(),
                primaryContainer: style
                  .getPropertyValue("--mat-sys-primary-container")
                  .trim(),
              };
            }),
          ]);
        expect(activeWeekCellColor).toBe(weekColor);
        expect(activeDayColor).toBe(dayColor);
        expect(styles.horizontalOverflow).toBe("auto");
        expect(styles.verticalOverflow).toBe("hidden");
        expect(styles.activeWeekColor).toBe(styles.primaryContainer);
        expect(styles.activeDayColor).toBe(styles.primary);
        await expect(graph.locator(".legend-swatch.recovery")).toHaveCount(1);
        await expect(graph.locator(".cell.recovery-pause")).toHaveCount(5);
      }

      if (route.assertTrainPage) {
        const contextButton = page.locator("button.training-context-button");
        const weatherButton = page.locator("button.training-weather-button");
        await expect(contextButton).toHaveClass(/mat-mdc-button-base/);
        // The town's name comes from our geo Worker, which the test build does not call.
        await expect(contextButton.locator(".training-context-button__area")).toHaveText("In deiner Nähe");
        await expect(weatherButton).toHaveClass(/mat-mdc-button-base/);
        await expect(weatherButton).toContainText("Trocken bis");
        await expect(page.locator(".train-nav")).toHaveCount(0);
        // Only events you can act on get the green card; the fixture has none.
        await expect(page.locator(".moment-card")).toHaveCount(0);
        await expect(page.locator("app-spot-preview-card")).toHaveCount(4);
        await expect(page.locator(".spot-distance").first()).toContainText("km");
        await expect(page.locator(".coming-up a.mat-mdc-list-item")).toHaveCount(3);
        await expect(page.locator(".coming-up__community")).toContainText("Communities: Switzerland");
        await expect(page.locator("app-event-card")).toHaveCount(0);
        await expect(page.locator(".conditions-card app-precipitation-chart svg")).toBeVisible();
        await expect(
          page.locator(".rhythm-card app-training-activity-contribution-graph .week-strip__day"),
        ).toHaveCount(7);
        await expect(
          page.locator(".rhythm-card app-training-activity-contribution-graph button.cell"),
        ).toHaveCount(0);
        await expect(page.locator(".looking-back app-training-activity-contribution-graph")).toBeVisible();
        await expect(page.locator(".looking-back a[href$='/train/log']")).toHaveClass(/mat-mdc-button-base/);
      }

      if (route.path.startsWith("/train")) {
        // The app shell clips sideways overflow, so measure the page itself.
        const overflow = await page.locator(".train-page, .log-page")
          .evaluateAll((pages) => pages.map((element) => element.scrollWidth - element.clientWidth));
        expect(Math.max(0, ...overflow)).toBe(0);
      }

      if (route.name === "train-now") {
        const moment = page.locator(".moment-card");
        await expect(moment).toHaveCount(1);
        await expect(moment).toContainText("Jetzt live");
        await expect(moment).toContainText("Evening lines at the river");
        await expect(page.locator(".coming-up")).not.toContainText("Evening lines at the river");
      }

      if (route.name === "train-signed-out") {
        await expect(page.locator(".looking-back")).toHaveCount(0);
        await expect(page.locator(".train-rail a[href$='/sign-in']")).toBeVisible();
      }

      if (route.trainWithoutArea) {
        // One question with two answers, and nothing that needs the area yet.
        await expect(page.locator("app-training-area-picker")).toHaveCount(1);
        await expect(page.locator(".train-page mat-chip-option")).toHaveCount(0);
        await expect(page.locator(".train-context")).toHaveCount(0);
      }

      if (route.trainStormFixture) {
        const warning = page.locator("app-weather-warning-card");
        await expect(warning).toContainText("Starker Wind");
        await expect(warning).toContainText("MeteoSchweiz");
        await expect(page.locator(".training-weather-button")).toContainText("Starker Wind");
      }

      if (route.name === "events-community-europe") {
        // A filter in the URL must not reorder the chips while hydrating.
        await expect(page.locator(".detail-filters mat-chip-option").first()).toContainText("Wettkampf");
      }

      if (route.name === "events-mobile-list") {
        const filters = page.locator(".detail-filters");
        await expect(filters).toBeVisible();
        const detailTops = await filters.locator('mat-chip-option').evaluateAll(chips => chips.map(chip => Math.round(chip.getBoundingClientRect().top)));
        expect(new Set(detailTops).size).toBe(1);
        // Regions, series and organisers sit behind the Filter chip, not in the type row.
        await expect(filters.locator(".filters-chip")).toBeVisible();
        await expect(filters).not.toContainText("Europa");
        expect(await page.evaluate(() => document.documentElement.scrollWidth))
          .toBeLessThanOrEqual(route.viewport!.width);
      }

      if (route.name === 'events-mobile-filters') {
        const row = page.locator('.detail-filters');
        await expect(row).toBeVisible();
        await expect(row.locator('.scroll-button.right')).toBeVisible();
        // The place menu, the filter chips, the arrow and the Filter chip share one line.
        const lines = await row.locator('.place-chip, mat-chip-option, .scroll-button, .filters-chip').evaluateAll(items => items.map(item => {
          const { top, height } = item.getBoundingClientRect();
          return `${top.toFixed(1)} ${height.toFixed(1)}`;
        }));
        expect(new Set(lines).size).toBe(1);
        await row.locator('.scroll-button.right').click();
        await expect.poll(() => row.locator('.chips-scroll-area').evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
        await row.locator('.chips-scroll-area').evaluate(element => element.scrollTo({ left: 0, behavior: 'instant' }));
        await expect(row.locator('.scroll-button.left')).toHaveCount(0);
      }
      if (route.name === 'events-admin-drafts') {
        const header = page.locator('.drafts-section mat-expansion-panel-header');
        await expect(header).toHaveAttribute('aria-expanded', 'false');
        await header.click();
        await expect(page.locator('.draft-grid')).toContainText('Draft training weekend');
        await header.click();
        await expect(header).toHaveAttribute('aria-expanded', 'false');
      }
      if (route.name.startsWith('account')) {
        // Strip links are router buttons so taps never fall back to a document load.
        await expect(page.locator('.language-strip [routerlink="/support"]')).toBeVisible();
      }
      if (route.name === 'training-log') {
        const stats = page.locator('app-training-stats');
        await expect(stats.locator('.stats-spot')).toHaveCount(4);
        // Only the verified check-in Spot carries this month's private rank.
        await expect(stats.locator('.stats-spot__rank')).toHaveCount(1);
        await expect(stats.locator('.stats-spot').filter({ hasText: 'Sihlcity steps' }).locator('.stats-spot__rank')).toContainText('#2');
      }
      if (route.name === 'training-log-check-in-editor') {
        // A check-in is linked for the person; nothing asks them to pick records.
        await expect(page.locator('.linked')).toContainText('Sihlcity steps');
        await expect(page.locator('mat-checkbox')).toHaveCount(0);
        await expect(page.locator('.duration mat-button-toggle')).toHaveCount(6);
        await expect(page.locator('textarea')).toBeVisible();
        expect(await page.locator('textarea').inputValue()).toBe('');
      }
      if (route.name === 'train-check-in-prompt') {
        await expect(page.locator('app-check-in-log-prompt .prompt')).toBeVisible();
        await expect(page.locator('app-check-in-log-prompt a')).toHaveAttribute('href', /sessionRecord=visual-session-2/);
      }
      if (route.name.startsWith('training-session-detail')) {
        await expect(page.locator('.future-grid')).toHaveCount(0);
        await expect(page.locator('.description')).toContainText('precision practice');
      }
      if (route.name.startsWith("spot-stepper-")) {
        await expect(page.locator("app-spot-stepper .step")).toHaveCount(1);
        expect(
          await page.locator("app-spot-stepper").evaluate((element) => element.scrollWidth <= element.clientWidth),
        ).toBe(true);
      }
      await expect(page).toHaveScreenshot(`${route.name}-route.png`, {
        animations: "disabled",
        clip: route.clip,
        fullPage: route.fullPage ?? false,
        maxDiffPixels: route.maxDiffPixels ?? 1_000,
        mask: masks,
      });
      if (route.name === 'training-log-check-in-editor') {
        const save = page.locator('.editor-page footer button[type="submit"]');
        await save.evaluate(element => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
        await expect.poll(async () => {
          const button = await save.boundingBox();
          const navigation = await page.locator('.floating-bottom-navigation').boundingBox();
          return navigation!.y - (button!.y + button!.height);
        }).toBeGreaterThanOrEqual(8);
      }
      if (route.name === 'train-check-in-prompt') {
        await page.locator('app-check-in-log-prompt button').click();
        await expect(page.locator('app-check-in-log-prompt .prompt')).toHaveCount(0);
        await page.reload();
        await expect(page.locator('.looking-back')).toBeVisible();
        await expect(page.locator('app-check-in-log-prompt .prompt')).toHaveCount(0);
      }


      if (route.assertContributionGraph) {
        const stickyLabels = await page
          .locator("app-training-activity-contribution-graph")
          .evaluate((element) => {
            const labels = element.querySelector<HTMLElement>(".weekday-labels")!;
            const scroll = element.querySelector<HTMLElement>(
              ".contribution-graph__scroll",
            )!;
            scroll.style.inlineSize = "180px";
            const before = labels.getBoundingClientRect().left;
            scroll.scrollLeft = 160;
            return {
              labelOffset: Math.abs(labels.getBoundingClientRect().left - before),
              scrollLeft: scroll.scrollLeft,
            };
          });
        expect(stickyLabels.scrollLeft).toBeGreaterThan(0);
        expect(stickyLabels.labelOffset).toBeLessThanOrEqual(0.1);
      }
    });
  }

  test("keeps page and navigation FABs inside simulated safe edges", async ({ page }) => {
    await prepareRoute(page, { name: "events-fab-safe-edges", path: "/events", signedIn: true, admin: true, eventIndexFixture: true, fixedTime: "2026-07-20T12:00:00.000Z", viewport: { width: 960, height: 480 } });
    await page.evaluate(() => {
      for (const [edge, value] of Object.entries({ top: 28, left: 48, right: 72, bottom: 34 })) {
        document.documentElement.style.setProperty(`--safe-area-inset-${edge}`, `${value}px`);
      }
    });
    const pageFab = page.locator("app-fab-menu.app-page-fab");
    const menuFab = page.locator("#alainMenuButton");
    await expect(pageFab).toBeVisible();
    const action = (await pageFab.boundingBox())!;
    expect(960 - action.x - action.width).toBeCloseTo(72 + 24, 0);
    expect(480 - action.y - action.height).toBeCloseTo(34 + 24, 0);
    const nav = (await menuFab.boundingBox())!;
    expect(nav.x).toBeCloseTo(48 + 16, 0);
    expect(nav.y).toBeCloseTo(28 + 16, 0);
    await menuFab.locator(".fab-menu__launcher").click();
    const expanded = (await menuFab.locator(".fab-menu__actions").boundingBox())!;
    expect(expanded.y + expanded.height).toBeLessThanOrEqual(480 - 34);
    expect(expanded.x + expanded.width).toBeLessThanOrEqual(960 - 72);
    await page.keyboard.press("Escape");
    await expect(page).toHaveScreenshot("events-fab-safe-edges.png", { animations: "disabled" });
  });

  test("pads native floating navigation above and below its buttons", async ({ page }) => {
    await prepareRoute(page, { name: "native-nav-padding", path: "/about", viewport: mobileViewport });
    const nav = page.locator(".floating-bottom-navigation");
    await nav.evaluate(element => element.classList.add("native-platform"));
    const box = (await nav.boundingBox())!;
    for (const button of await nav.locator(".button-container").all()) {
      const child = (await button.boundingBox())!;
      expect(child.y - box.y).toBeGreaterThanOrEqual(4);
      expect(box.y + box.height - child.y - child.height).toBeGreaterThanOrEqual(4);
    }
    await expect(nav).toHaveScreenshot("native-nav-padding.png", { animations: "disabled" });
  });

  test("keeps the map edge-to-edge while controls clear simulated safe areas", async ({ page }) => {
    await prepareRoute(page, {
      name: "map-safe-area",
      path: "/map",
      viewport: { width: 960, height: 720 },
    });
    await page.addStyleTag({ content: `:root {
      --safe-area-inset-top: 24px;
      --safe-area-inset-right: 84px;
      --safe-area-inset-left: 16px;
    }` });
    const map = page.locator("app-map-page app-spot-map");
    await expect(map).toBeVisible();
    const bounds = await map.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y).toBeCloseTo(0, 0);
    expect(bounds!.x + bounds!.width).toBeCloseTo(960, 0);
    await page.setViewportSize({ width: 390, height: 650 });
    await expect(page.locator("app-root")).not.toHaveClass(/has-navigation-rail/);
    const compactBounds = await map.boundingBox();
    expect(compactBounds!.x).toBeCloseTo(0, 0);
    expect(compactBounds!.width).toBeCloseTo(390, 0);
    const search = await page.locator(".search-bar-overlay app-search-field").boundingBox();
    expect(search!.y).toBeGreaterThanOrEqual(24);
    expect(search!.x + search!.width).toBeLessThanOrEqual(390 - 84);
  });

  test("keeps the map island clear of a trailing tab bar", async ({ page }) => {
    // The unfolded iPhone Duo in landscape: the native tab bar runs down the
    // right edge, over the full-screen map.
    const viewport = { width: 1000, height: 700 };
    await prepareRoute(page, { name: "map-island-trailing-inset", path: "/map", viewport });
    await page.evaluate(() => document.documentElement.style.setProperty("--safe-area-inset-right", "84px"));
    const host = page.locator(".map-context-host");
    for (const open of [true, false]) {
      await expect(host).toBeAttached();
      await expect.poll(async () => {
        const box = (await host.boundingBox())!;
        return box.x + box.width;
      }).toBeLessThanOrEqual(viewport.width - 84 - 16);
      if (open) await page.locator(".sidenav-toggle button").click();
    }
  });

  test("keeps a content peek above navigation when Android insets arrive and rotate", async ({ page }) => {
    await prepareRoute(page, {
      name: "android-sheet-peek", path: "/map", signedIn: true,
      viewport: { width: 390, height: 844 },
    });
    const sheet = page.locator(".map-bottom-sheet .sheet");
    const nav = page.locator(".floating-bottom-navigation");
    for (const bottom of [0, 24, 34]) {
      await page.evaluate((inset) => {
        document.documentElement.style.setProperty("--safe-area-inset-top", "32px");
        document.documentElement.style.setProperty("--safe-area-inset-bottom", `${inset}px`);
      }, bottom);
      await expect.poll(async () => {
        const panel = (await sheet.boundingBox())!;
        const bar = (await nav.boundingBox())!;
        return bar.y - panel.y;
      }).toBeGreaterThanOrEqual(90);
      const search = await page.locator(".search-bar-overlay app-search-field").boundingBox();
      expect(search!.y).toBeGreaterThanOrEqual(40);
      await page.setViewportSize({ width: 844, height: 390 });
      await page.setViewportSize({ width: 390, height: 844 });
      await expect.poll(async () => {
        const panel = (await sheet.boundingBox())!;
        const bar = (await nav.boundingBox())!;
        return bar.y - panel.y;
      }).toBeGreaterThanOrEqual(90);
    }
  });

  test("keeps landscape drawer content aligned with search across safe-area changes", async ({ page }) => {
    await prepareRoute(page, { name: "map-landscape-safe-area", path: "/map", viewport: { width: 678, height: 466 } });
    for (const left of [84, 0, 84]) {
      await page.evaluate((inset) => {
        document.documentElement.style.setProperty("--safe-area-inset-left", `${inset}px`);
        document.documentElement.style.setProperty("--safe-area-inset-right", `${84 - inset}px`);
      }, left);
      const search = page.locator(".search-field-container");
      const drawer = page.locator(".info-panel .mat-drawer-inner-container");
      await expect(search).toBeVisible();
      await expect(drawer).toBeVisible();
      await expect.poll(async () => {
        const a = (await search.boundingBox())!;
        const b = (await drawer.boundingBox())!;
        return Math.abs(a.x - b.x) + Math.abs(a.width - b.width);
      }).toBeLessThan(1);
      expect((await drawer.boundingBox())!.width).toBeGreaterThanOrEqual(330);
      await expect(page.locator(".map-mini-fabs")).toBeVisible();
    }
  });

  test("keeps sheet surfaces safe and the native menu aligned through rotation", async ({ page }) => {
    await prepareRoute(page, { name: "map-sheet-safe-area", path: "/map", viewport: { width: 466, height: 678 } });
    for (const viewport of [{ width: 466, height: 678 }, { width: 678, height: 466 }, { width: 466, height: 678 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const landscape = viewport.height < 500;
      await page.evaluate(({ landscape }) => {
        const root = document.documentElement.style;
        root.setProperty("--safe-area-inset-left", landscape ? "84px" : "0px");
        root.setProperty("--safe-area-inset-right", landscape ? "0px" : "44px");
        root.setProperty("--safe-area-inset-top", "24px");
        root.setProperty("--safe-area-inset-bottom", "34px");
        document.querySelector("#alainMenuButton")?.classList.add("native-platform");
      }, { landscape });
      if (viewport.height < 700) {
        const search = page.locator("app-map-page app-search-field");
        const menu = page.locator("#alainMenuButton .fab-menu__launcher");
        await expect(menu).toBeVisible();
        await expect.poll(async () => {
          const a = (await search.boundingBox())!;
          const b = (await menu.boundingBox())!;
          return Math.abs(a.y - b.y);
        }).toBeLessThan(1);
      }
      if (!landscape) {
        const sheet = page.locator(".map-bottom-sheet");
        await expect(sheet).toBeVisible();
        const bounds = (await sheet.boundingBox())!;
        expect(bounds.x).toBeCloseTo(0, 0);
        expect(bounds.width).toBeCloseTo(viewport.width - 44, 0);
        expect(await page.locator(".handle-region").evaluate(el => getComputedStyle(el).userSelect)).toBe("none");
        const padding = await sheet.locator(".content").evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
        expect(padding).toBeGreaterThanOrEqual(50);
      } else {
        const panel = page.locator(".info-panel");
        await expect(panel).toBeVisible();
        expect((await panel.boundingBox())!.y).toBeCloseTo(0, 0);
        expect(await panel.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe("rgba(0, 0, 0, 0)");
        const map = page.locator("app-spot-map");
        expect((await map.boundingBox())!.x).toBeCloseTo(84, 0);
        await page.locator(".sidenav-toggle button").click();
        await expect(panel).not.toBeVisible();
        expect((await map.boundingBox())!.x).toBeCloseTo(84, 0);
      }
    }
  });

  test("centers the book layout seam including the navigation rail", async ({ page }) => {
    await prepareRoute(page, { name: "map-book-seam", path: "/map", viewport: { width: 951, height: 669 } });
    for (const left of [0, 84]) {
      await page.evaluate(inset => {
        document.documentElement.style.setProperty("--safe-area-inset-left", `${inset}px`);
        document.documentElement.style.setProperty("--safe-area-inset-right", `${84 - inset}px`);
      }, left);
      for (const selector of [".info-panel", ".search-field-container"]) {
        await expect.poll(async () => {
          const bounds = (await page.locator(selector).boundingBox())!;
          return Math.abs(bounds.x + bounds.width - 951 / 2);
        }).toBeLessThan(1);
      }
    }
  });

  test("aligns map credits with mini FABs inside safe edges", async ({ page }) => {
    await prepareRoute(page, { name: "map-credits", path: "/map", viewport: { width: 960, height: 720 } });
    await expect(page.locator(".gm-style-cc").first()).toBeAttached({ timeout: 15000 });
    for (const { viewport, rightInset } of [
      { viewport: { width: 960, height: 720 }, rightInset: 0 },
      { viewport: { width: 466, height: 678 }, rightInset: 0 },
      { viewport: { width: 960, height: 720 }, rightInset: 84 },
      { viewport: { width: 466, height: 678 }, rightInset: 84 },
    ]) {
      await page.setViewportSize(viewport);
      await page.evaluate((inset) => {
        document.documentElement.style.setProperty("--safe-area-inset-right", `${inset}px`);
        document.documentElement.style.setProperty("--safe-area-inset-bottom", "34px");
      }, rightInset);
      const credits = page.locator("app-google-map-2d div:has(> .gm-style-cc):not(.gmnoprint)");
      await expect(credits).toBeVisible();
      await expect.poll(async () => {
        const box = (await credits.boundingBox())!;
        return box.x + box.width;
      }).toBeCloseTo(viewport.width - rightInset - 20, 0);
      const box = (await credits.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height - 34);
      expect(box.x).toBeGreaterThanOrEqual(0);
      const controls = (await page.locator(".map-mini-fabs").boundingBox())!;
      expect(box.x + box.width).toBeCloseTo(controls.x + controls.width, 0);
      expect(controls.y + controls.height).toBeLessThanOrEqual(box.y - 14);
      const logo = page.locator("app-google-map-2d .gm-logo");
      await expect(logo).toBeVisible();
      expect((await logo.boundingBox())!.y + (await logo.boundingBox())!.height).toBeLessThanOrEqual(viewport.height - 34);
    }
  });

  test("fades and shrinks map section headings with the area heading while dragging", async ({ page }) => {
    await prepareRoute(page, {
      name: "map-heading-collapse", path: "/map",
      viewport: { width: 390, height: 844 },
    });
    await page.evaluate(() => document.fonts.ready);
    const sheet = page.locator(".map-bottom-sheet .sheet");
    const handle = sheet.locator(".handle-region");
    const areaTitle = sheet.locator(".area-title");
    const sectionTitles = sheet.locator(".peek-title");
    // One tap raises the list to its half stop, where the headings are fully shown.
    await handle.click();
    await expect(areaTitle).toHaveCSS("opacity", "1");
    const expandedHeight = (await sectionTitles.first().boundingBox())!.height;
    const box = (await handle.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Part of the way from the half stop down to the peek.
    await page.mouse.move(x, y + 100, { steps: 12 });
    // Hold an intermediate drag position: headings must already fade and shrink,
    // rather than waiting for the old near-closed threshold to start hiding.
    await expect.poll(async () => Number(await areaTitle.evaluate(el => getComputedStyle(el).opacity)))
      .toBeLessThan(0.9);
    await expect.poll(async () => Number(await sectionTitles.first().evaluate(el => getComputedStyle(el).opacity)))
      .toBeLessThan(0.9);
    await sheet.evaluate(async el => {
      await Promise.all(el.getAnimations({ subtree: true }).filter((animation) => animation.timeline instanceof DocumentTimeline).map(animation => animation.finished.catch(() => undefined)));
    });
    const areaOpacity = Number(await areaTitle.evaluate(el => getComputedStyle(el).opacity));
    expect(areaOpacity).toBeGreaterThan(0.2);
    for (const title of await sectionTitles.all()) {
      expect(Number(await title.evaluate(el => getComputedStyle(el).opacity))).toBeCloseTo(areaOpacity, 2);
      expect((await title.boundingBox())!.height).toBeLessThan(expandedHeight);
    }
    await page.mouse.move(x, 820, { steps: 12 });
    await page.mouse.up();
    await expect(areaTitle).toHaveCSS("opacity", "0");
    for (const title of await sectionTitles.all()) {
      await expect(title).toHaveCSS("opacity", "0");
      await expect(title).toHaveCSS("max-height", "0px");
      await expect(title).toHaveCSS("padding-top", "0px");
      await expect(title).toHaveCSS("margin-bottom", "0px");
    }
    await handle.click();
    await expect(sectionTitles.first()).toHaveCSS("opacity", "1");
  });

  test("scrolls the chip row horizontally without dragging the bottom sheet", async ({ page }) => {
    // The type chips fit a phone (types with nothing in view are hidden), so a
    // very narrow screen makes the row scroll.
    await prepareRoute(page, { name: "sheet-chip-gesture", path: "/map", viewport: { width: 200, height: 650 } });
    const sheet = page.locator(".map-bottom-sheet .sheet");
    const transform = () => sheet.evaluate(el => getComputedStyle(el).transform);
    // The first tap raises the sheet to its half stop, the second opens it fully.
    const closed = await transform();
    await sheet.locator(".handle-region").click();
    await expect.poll(transform).not.toBe(closed);
    await expect.poll(async () => {
      const first = await transform();
      await page.waitForTimeout(120);
      return first === (await transform());
    }).toBe(true);
    await sheet.locator(".handle-region").click();
    await expect.poll(transform).toBe("matrix(1, 0, 0, 1, 0, 0)");
    const row = sheet.locator(".chips-scroll-area").first();
    await expect(row).toBeVisible();
    expect(await row.locator("button").first().evaluate(el => getComputedStyle(el).touchAction)).toBe("pan-x");
    const before = await sheet.evaluate(el => getComputedStyle(el).transform);
    const box = (await row.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 40, box.y + box.height / 2 + 18, { steps: 12 });
    await page.mouse.up();
    expect(await row.evaluate(el => el.scrollLeft)).toBeGreaterThan(20);
    expect(await sheet.evaluate(el => getComputedStyle(el).transform)).toBe(before);
    const touchPrevented = await row.evaluate(el => {
      const target = el.querySelector("button")!;
      const rect = target.getBoundingClientRect();
      const touch = (x: number, y: number) => new Touch({ identifier: 7, target, clientX: x, clientY: y, pageX: x, pageY: y });
      const start = touch(rect.x + 40, rect.y + 15);
      target.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, touches: [start], changedTouches: [start] }));
      const moved = touch(rect.x - 40, rect.y + 30);
      const move = new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [moved], changedTouches: [moved] });
      target.dispatchEvent(move);
      target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [moved] }));
      return move.defaultPrevented;
    });
    expect(touchPrevented).toBe(false);
    expect(await sheet.evaluate(el => getComputedStyle(el).transform)).toBe(before);
  });

  test("keeps the rail and Alain menu exclusive when unfolding without window resize", async ({ page }) => {
    await prepareRoute(page, { name: "navigation-unfold", path: "/about", viewport: { width: 466, height: 678 } });
    await expect(page.locator("#alainMenuButton")).toBeVisible();
    // Emulate WebKit updating layout via visualViewport rather than window resize.
    await page.evaluate(() => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 951 });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: 669 });
      Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 951 });
      Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 669 });
      window.visualViewport!.dispatchEvent(new Event("resize"));
    });
    await expect(page.locator("app-nav-rail")).toBeVisible();
    await expect(page.locator("#alainMenuButton")).toHaveCount(0);
  });

  test("uses the passport-unfolded rail while documents retain window scrolling", async ({
    page,
  }) => {
    await prepareRoute(page, {
      name: "passport-unfolded-navigation",
      path: "/about",
      // Galaxy Z Fold8's unfolded panel is 4:3. Browser CSS dimensions depend
      // on Android density, so use a representative 4:3 layout viewport.
      viewport: { width: 720, height: 960 },
    });

    await expect(page.locator("app-root")).toHaveClass(/has-navigation-rail/);
    await expect(page.locator("app-nav-rail")).toHaveCount(1);
    await expect(page.locator(".floating-bottom-navigation")).toHaveCount(0);

    const scrolling = await page.locator("body").evaluate(() => ({
      bodyOverflowY: getComputedStyle(document.body).overflowY,
      mainOverflowY: getComputedStyle(
        document.querySelector(".main-content")!,
      ).overflowY,
      scrollingElement: document.scrollingElement?.tagName,
    }));

    expect(scrolling.bodyOverflowY).not.toBe("hidden");
    expect(scrolling.mainOverflowY).not.toMatch(/auto|scroll/);
    expect(scrolling.scrollingElement).toBe("HTML");
  });
});

const visualCommunityDocuments: Record<string, unknown>[] = [
  {
    id: "country:ch", communityKey: "country:ch", displayName: "Switzerland", scope: "country",
    preferredSlug: "switzerland", canonicalPath: "/map/communities/switzerland",
    geography: { countryCode: "CH", countryName: "Switzerland", countryLocalName: "Switzerland" },
    counts: { totalSpots: 555 }, image: { url: "/assets/banner_1200x630.png" },
  },
  {
    id: "locality:ch:bs:basel", communityKey: "locality:ch:bs:basel", displayName: "Basel", scope: "locality",
    preferredSlug: "basel", canonicalPath: "/map/communities/basel",
    geography: {
      countryCode: "CH", countryName: "Switzerland", countryLocalName: "Switzerland",
      regionCode: "BS", regionName: "Basel-Stadt", regionLocalName: "Basel-Stadt",
      localityName: "Basel", localityLocalName: "Basel",
    },
    counts: { totalSpots: 41 }, image: { url: "/assets/banner_1200x630.png" },
    place_localization: { names: { de: "Basel", en: "Basel", fr: "Bâle", it: "Basilea" } },
  },
];

/** Fixed open issues, so the contribute page never calls the real GitHub API. */
const githubIssuesFixture = [
  { number: 52, title: "Show opening hours for indoor Spots", html_url: "https://github.com/lukasbuehler/pkspot/issues/52",
    comments: 4, labels: [{ name: "enhancement" }] },
  { number: 51, title: "Nav button icons jiggle in Safari on hover", html_url: "https://github.com/lukasbuehler/pkspot/issues/51",
    comments: 0, labels: [{ name: "enhancement" }, { name: "good first issue" }] },
  { number: 49, title: "Map search loses focus after pasting a link", html_url: "https://github.com/lukasbuehler/pkspot/issues/49",
    comments: 1, labels: [{ name: "bug" }] },
];

/**
 * Hides fixed, floating UI (bottom navigation, legal bar, page action
 * buttons) for a long screenshot, where it would land in an arbitrary place
 * over the content. Returns a function that shows it again.
 */
async function hideFloatingUi(page: Page): Promise<() => Promise<void>> {
  const style = await page.addStyleTag({
    content: `.floating-bottom-navigation, .terms-footer, .app-page-fab
      { visibility: hidden !important; }`,
  });
  return async () => {
    await style.evaluate((element) => element.remove());
  };
}

async function prepareRoute(page: Page, route: RouteVisualCase): Promise<void> {
  await page.setViewportSize(route.viewport ?? desktopViewport);
  if (route.colorScheme) await page.emulateMedia({ colorScheme: route.colorScheme });
  blockedProductionRequests.set(page, await guardProductionWrites(page));
  await page.route("https://api.github.com/repos/lukasbuehler/pkspot/issues?**", (request) =>
    request.fulfill({ contentType: "application/json", body: JSON.stringify(githubIssuesFixture) }));
  if (route.trainFixture) {
    // Keep locality labels deterministic and never geocode real locations in visual tests.
    await alwaysStubGoogleMaps(page);
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({
      latitude: 47.3769,
      longitude: 8.5417,
      accuracy: 20,
    });
  }
  if (withoutTheme(route.name) === "embed") {
    // The event field reads the chosen event from search.
    const start = Date.UTC(2026, 7, 1, 10) / 1000;
    await page.route("https://search.pkspot.app/collections/events_v1/documents/search?**", (request) =>
      request.fulfill({
        json: {
          found: 1, page: 1, facet_counts: [],
          hits: [{ document: {
            id: "visual-city-jam", slug: "visual-city-jam", name: "City Parkour Jam", published: true,
            venue_string: "Riverside Park", locality_string: "Basel, CH", time_zone: "Europe/Zurich",
            start_seconds: start, end_seconds: start + 86_400, lifecycle_status: "planned",
          } }],
        },
      }));
  }
  if (route.eventIndexFixture || route.communityFixture) {
    // Community names and Spot counts come from search; keep them off the network.
    const documents = route.communityFixture ?? visualCommunityDocuments;
    await page.route("https://search.pkspot.app/collections/communities_v1/documents/search?**", (request) => {
      const filter = new URL(request.request().url()).searchParams.get("filter_by") ?? "";
      const hits = documents
        .filter((document) => !filter.includes("communityKey:") || filter.includes(`\`${document["communityKey"]}\``))
        .map((document) => ({ document }));
      return request.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ found: hits.length, page: 1, hits }),
      });
    });
  }
  if (route.fixedTime && route.flowingTime) {
    // Start at the fixture's date but let time run, so debounced input
    // (search fields) and timers behave as they do for people.
    await page.clock.install({ time: new Date(route.fixedTime) });
    await page.clock.resume();
  } else if (route.fixedTime) {
    await page.clock.setFixedTime(new Date(route.fixedTime));
  }
  await page.addInitScript(
    ({
      acceptedVersion,
      plannedSessionFixture,
      youtubeFixture,
      admin,
      eventIndexFixture,
      invalidEventFixture,
      liveEventFixture,
      myEventsDialogFixture,
      openBadgeDialog,
      publicProfile,
      signedIn,
      trainFixture,
      trainWithoutArea,
      trainStormFixture,
      trainSpotPhoto,
      trainLiveEventFixture,
      trainingLogFixture,
      unloggedCheckIn,
      verifiedAdult,
    }) => {
      // Visual fixtures exercise local UI, not reCAPTCHA or App Check providers.
      (globalThis as typeof globalThis & { __PKSPOT_STORE_SCREENSHOT__?: boolean })
        .__PKSPOT_STORE_SCREENSHOT__ = true;
      localStorage.setItem("acceptedVersion", acceptedVersion);
      if (youtubeFixture) {
        (window as typeof window & { __PKSPOT_SCREENSHOT_EVENT_INDEX__?: unknown }).__PKSPOT_SCREENSHOT_EVENT_INDEX__ = {
          events: [{id: "visual-youtube-event", slug: "visual-youtube-event", name: "World Championships broadcast test",
            start: "2026-10-23T10:00:00Z", end: "2026-10-24T18:00:00Z", time_zone: "Europe/Zurich",
            published: true, publication_state: "published", visibility: "public", kind: "competition",
            notification_policy: "none", media: [{type: "video", src: "https://www.youtube.com/watch?v=uG9SCwcHA7k", isInStorage: false}],
          }],
        };
      }

      (globalThis as typeof globalThis & { __PKSPOT_SCREENSHOT_DUPLICATES__?: unknown }).__PKSPOT_SCREENSHOT_DUPLICATES__ = [{
        id: "visual-duplicates", closestDistanceMeters: 2,
        spots: [{id: "visual-spot-one", label: "Riverside training walls", createdAtMillis: 1750000000000},
          {id: "visual-spot-two", label: "Riverside", createdAtMillis: 1760000000000}],
      }];
      if (plannedSessionFixture) {
        (globalThis as typeof globalThis & { __PKSPOT_PLANNED_SESSION_FIXTURE__?: unknown }).__PKSPOT_PLANNED_SESSION_FIXTURE__ = {
          session: { id: "visual-session", title: "Evening training", notes: "Bring water and choose your own pace.", spotId: "visual-spot",
            startsAt: Date.UTC(2027, 0, 15, 16), endsAt: Date.UTC(2027, 0, 15, 18), timeZone: "Europe/Zurich",
            audience: plannedSessionFixture === "community" ? "community" : "private", ownerUid: signedIn ? "visual-route-user" : "", cancelled: false, revision: 1 },
          isOwner: !!signedIn, canAttendVisibly: !!signedIn,
          mine: signedIn ? { saved: true, reminder: false, attendance: "private" } : null,
        };
      }

      localStorage.setItem(
        "lastLocationAndZoom",
        JSON.stringify({
          location: { lat: 47.3769, lng: 8.5417 },
          zoom: 16,
        }),
      );
      localStorage.setItem("mapStyle", "roadmap");

      if (trainFixture) {
        if (!trainWithoutArea) {
          localStorage.setItem(
            "pkspot_location_access",
            JSON.stringify({ mode: "on" }),
          );
        }
        (
          window as typeof window & {
            __PKSPOT_SCREENSHOT_TRAIN_PAGE__?: unknown;
            __PKSPOT_SCREENSHOT_COMMUNITY_FOLLOWS__?: unknown;
          }
        ).__PKSPOT_SCREENSHOT_TRAIN_PAGE__ = {
          nearbyEvents: [
            {
              id: "visual-evening-lines",
              slug: "visual-evening-lines",
              name: "Evening lines at the river",
              venueString: "Riverside rails",
              localityString: "Zurich, Switzerland",
              isSponsored: false,
              hasOrganization: false,
              hasVenueSpot: true,
              venueSpotCount: 1,
              location: [47.3773, 8.539],
              startSeconds: Date.UTC(2026, 7, 20, trainLiveEventFixture ? 11 : 16) / 1_000,
              endSeconds: Date.UTC(2026, 7, 20, trainLiveEventFixture ? 15 : 19) / 1_000,
              timeZone: "Europe/Zurich",
              lifecycleStatus: "planned",
              eventLinks: [],
              ticketOptions: [],
              spotIds: ["visual-riverside-rails"],
              communityKeys: ["locality:ch:zh:zurich"],
              seriesIds: [],
              eventCategories: ["jam"],
              rsvpCounts: { going: 7, interested: 3, notgoing: 0, total: 10 },
              seriesRoles: [],
              qualifiesToKeys: [],
              requiredQualifierKeys: [],
            },
            {
              id: "visual-saturday-session",
              slug: "visual-saturday-session",
              name: "Saturday flow session",
              venueString: "Lindenhof walls",
              localityString: "Zurich, Switzerland",
              isSponsored: false,
              hasOrganization: false,
              hasVenueSpot: true,
              venueSpotCount: 1,
              location: [47.3707, 8.5392],
              startSeconds: Date.UTC(2026, 7, 22, 10) / 1_000,
              endSeconds: Date.UTC(2026, 7, 22, 13) / 1_000,
              timeZone: "Europe/Zurich",
              lifecycleStatus: "planned",
              eventLinks: [],
              ticketOptions: [],
              spotIds: ["visual-lindenhof-walls"],
              communityKeys: ["locality:ch:zh:zurich"],
              seriesIds: [],
              eventCategories: ["session"],
              rsvpCounts: { going: 4, interested: 5, notgoing: 0, total: 9 },
              seriesRoles: [],
              qualifiesToKeys: [],
              requiredQualifierKeys: [],
            },
          ],
          communityEvents: [
            {
              id: "visual-geneva-gathering",
              slug: "visual-geneva-gathering",
              name: "Geneva community gathering",
              venueString: "Parc des Bastions",
              localityString: "Geneva, Switzerland",
              isSponsored: false,
              hasOrganization: false,
              hasVenueSpot: false,
              venueSpotCount: 0,
              location: [46.2044, 6.1432],
              startSeconds: Date.UTC(2026, 7, 30, 11) / 1_000,
              endSeconds: Date.UTC(2026, 7, 30, 16) / 1_000,
              timeZone: "Europe/Zurich",
              lifecycleStatus: "planned",
              eventLinks: [],
              ticketOptions: [],
              spotIds: [],
              communityKeys: ["country:ch"],
              seriesIds: [],
              eventCategories: ["jam"],
              rsvpCounts: { going: 13, interested: 8, notgoing: 0, total: 21 },
              seriesRoles: [],
              qualifiesToKeys: [],
              requiredQualifierKeys: [],
            },
          ],
          spots: [
            {
              id: "visual-riverside-rails",
              slug: "visual-riverside-rails",
              name: "Riverside rails",
              locality: "Zurich",
              countryCode: "CH",
              imageSrc: trainSpotPhoto ? "/assets/icons/icon-512.webp" : "",
              isIconic: true,
              rating: 9,
              location_raw: { lat: 47.3773, lng: 8.539 },
              amenities: { dry: false, lighting: true },
            },
            {
              id: "visual-lindenhof-walls",
              slug: "visual-lindenhof-walls",
              name: "Lindenhof walls",
              locality: "Zurich",
              countryCode: "CH",
              imageSrc: "",
              isIconic: false,
              rating: 8,
              location_raw: { lat: 47.3707, lng: 8.5392 },
              amenities: { dry: true, lighting: false },
            },
            {
              id: "visual-central-rails",
              slug: "visual-central-rails",
              name: "Central rails",
              locality: "Zurich",
              countryCode: "CH",
              imageSrc: "",
              isIconic: false,
              rating: 8,
              location_raw: { lat: 47.38, lng: 8.53 },
              amenities: { dry: true, lighting: true },
            },
            {
              id: "visual-university-ledges",
              slug: "visual-university-ledges",
              name: "University ledges",
              locality: "Zurich",
              countryCode: "CH",
              imageSrc: "",
              isIconic: false,
              rating: 7,
              location_raw: { lat: 47.385, lng: 8.548 },
              amenities: { dry: false, lighting: false },
            },
          ],
          communities: [
            {
              id: "country-ch",
              communityKey: "country:ch",
              slug: "switzerland",
              displayName: "Switzerland",
              totalSpots: 240,
              canonicalPath: "/map/communities/switzerland",
            },
          ],
        };
        // Dry now, rain from 17:00 Zurich time, so the precipitation chart has shape.
        const rainMm = [0, 0, 0, 0.4, 1.8, 2.6, 1.2, 0.3, 0, 0, 0, 0];
        (
          window as typeof window & { __PKSPOT_SCREENSHOT_WEATHER__?: unknown }
        ).__PKSPOT_SCREENSHOT_WEATHER__ = {
          provider: "open-meteo",
          mode: "current-and-near-future",
          location: { lat: 47.3769, lng: 8.5417 },
          countryCode: "CH",
          generatedAt: "2026-08-20T12:00:00Z",
          expiresAt: "2099-01-01T00:00:00Z",
          timeZone: "Europe/Zurich",
          current: {
            time: "2026-08-20T12:00:00Z",
            temperatureC: 21,
            condition: "partly-cloudy",
            precipitationMm: 0,
            precipitationProbabilityPercent: 10,
            isDay: true,
          },
          forecast: rainMm.map((precipitationMm, index) => ({
            time: new Date(Date.UTC(2026, 7, 20, 12 + index)).toISOString(),
            temperatureC: 21 - Math.floor(index / 3),
            condition: precipitationMm >= 1 ? "rain" : precipitationMm > 0 ? "drizzle" : "partly-cloudy",
            precipitationMm,
            precipitationProbabilityPercent: precipitationMm > 0 ? 70 : 10,
            isDay: index < 8,
            ...(trainStormFixture && index < 5 ? { windSpeedKmh: 48 + index * 3 } : {}),
          })),
          ...(trainStormFixture
            ? {
                alerts: [{
                  id: "visual-storm", type: "WIND", title: "Starker Wind, Stufe 3: Böen von 90 bis 110 km/h",
                  severity: "severe", certainty: "likely", urgency: "expected", areaName: "Zürich",
                  startsAt: "2026-08-20T09:00:00Z", expiresAt: "2026-08-20T18:00:00Z",
                  instructions: [], safetyRecommendations: [],
                  source: { name: "MeteoSchweiz", url: "https://www.meteoschweiz.admin.ch" },
                }],
              }
            : {}),
          insights: {
            summary: "Rain expected later",
            rainStartsAt: "2026-08-20T15:00:00Z",
            precipitationRisk: "medium",
            sunExposure: "low",
            surfaceDrying: { status: "likely_dry", confidence: "low", factors: [] },
          },
        };
        (
          window as typeof window & {
            __PKSPOT_SCREENSHOT_COMMUNITY_FOLLOWS__?: unknown;
          }
        ).__PKSPOT_SCREENSHOT_COMMUNITY_FOLLOWS__ = [
          {
            id: "visual-country-ch-follow",
            community_key: "country:ch",
            scope: "country",
            display_name: "Switzerland",
            canonical_path: "/map/communities/switzerland",
            time_created_raw_ms: Date.UTC(2026, 0, 1),
          },
        ];
      }

      if (eventIndexFixture) {
        (
          window as typeof window & {
            __PKSPOT_SCREENSHOT_EVENT_INDEX__?: unknown;
          }
        ).__PKSPOT_SCREENSHOT_EVENT_INDEX__ = {
          events: [
            {
              id: "visual-city-jam",
              slug: "visual-city-jam",
              name: "City Parkour Jam",
              organizer_user: { uid: "visual-alex", display_name: "Alex Runner" },
              organizer_kind: "user",
              organizer_display_name: "Alex Runner",
              organizer_user_id: "visual-alex",
              published: true,
              visibility: "public",
              discoverability: { audience: "global" },
              venue_string: "Riverside Park",
              locality_string: "Basel, Switzerland",
              location_raw: { lat: 47.5596, lng: 7.5886 },
              start: "2026-08-01T10:00:00.000Z",
              end: "2026-08-02T18:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: ["country:ch", "region:bs", "locality:ch:bs:basel"],
              event_categories: ["jam"],
              series_ids: ["community-jam-series"],
              listing_tier: "community",
              country_code: "CH",
              region_keys: ["europe"],
              rsvp_counts: { going: 8, interested: 4, notgoing: 0, total: 12 },
            },
            {
              id: "visual-ticket-event",
              slug: "visual-ticket-event",
              name: "Movement Weekend",
              organizer_name: "PK Spot Community",
              venue_string: "Movement Hall",
              locality_string: "Zurich, Switzerland",
              start: "2026-09-19T09:00:00.000Z",
              end: "2026-09-20T18:00:00.000Z",
              time_zone: "Europe/Zurich",
              event_categories: ["camp"],
              listing_tier: "formal",
              country_code: "CH",
              region_keys: ["europe"],
              ticket_options: [
                {
                  id: "weekend",
                  label: "Full weekend pass",
                  description:
                    "Access to both event days, all open training areas, workshops, and the Saturday evening community session.",
                  url: "https://tickets.example/weekend",
                  price: { amount: 90, currency: "CHF" },
                  original_price: { amount: 120, currency: "CHF" },
                  availability: "available",
                  badge: "discount",
                },
                {
                  id: "supporter",
                  label: "Supporter pass with flexible contribution",
                  description:
                    "Choose an amount within the range. Every contribution helps fund the youth program and keeps community sessions accessible.",
                  url: "https://tickets.example/supporter",
                  price: {
                    min_amount: 110,
                    max_amount: 160,
                    currency: "CHF",
                  },
                  availability: "waitlist",
                  badge: "member",
                },
                {
                  id: "saturday",
                  label: "Saturday day pass",
                  description: "All Saturday activities and workshops.",
                  url: "https://tickets.example/saturday",
                  price: { amount: 49, currency: "CHF" },
                  availability: "sold_out",
                },
                {
                  id: "sunday",
                  label: "Sunday day pass",
                  description: "All Sunday activities and workshops.",
                  price: { amount: 49, currency: "CHF" },
                  availability: "coming_soon",
                  badge: "early_bird",
                },
                {
                  id: "team",
                  label: "Team experience",
                  url: "https://tickets.example/team",
                  availability: "ended",
                },
              ],
            },
            {
              id: "visual-skills-open",
              slug: "visual-skills-open",
              name: "Parkour Skills Open",
              // An approved organisation. The organizer_* fields are what the events
              // index adds; until the app maps them, cards show only the verified mark.
              has_organization: true,
              organizer: {
                type: "organization",
                organization: { id: "visual-movement-league", slug: "movement-league", name: "Movement League" },
              },
              organizer_kind: "organization",
              organizer_display_name: "Movement League",
              organizer_organization_id: "visual-movement-league",
              organizer_organization_slug: "movement-league",
              banner_src: "assets/swissjam/swissjam26_banner.jpeg",
              venue_string: "Movement Hall",
              locality_string: "Zurich, Switzerland",
              location_raw: { lat: 47.3769, lng: 8.5417 },
              start: "2026-08-08T09:00:00.000Z",
              end: "2026-08-08T18:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: [
                "country:ch",
                "region:zh",
                "locality:ch:zh:zurich",
              ],
              event_categories: ["competition"],
              series_ids: ["parkour-earth"],
              listing_tier: "formal",
              country_code: "CH",
              region_keys: ["europe"],
              rsvp_counts: { going: 3, interested: 6, notgoing: 0, total: 9 },
            },
            {
              id: "visual-summer-camp",
              slug: "visual-summer-camp",
              name: "Summer Training Camp",
              venue_string: "Training Campus",
              locality_string: "Bern, Switzerland",
              location_raw: { lat: 46.948, lng: 7.4474 },
              start: "2026-08-14T10:00:00.000Z",
              end: "2026-08-16T17:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: ["country:ch", "region:be", "locality:ch:be:bern"],
              event_categories: ["camp"],
              listing_tier: "community",
              country_code: "CH",
              region_keys: ["europe"],
              rsvp_counts: { going: 5, interested: 2, notgoing: 0, total: 7 },
            },
            {
              id: "visual-date-only",
              slug: "visual-date-only",
              name: "Parkour Gathering — Details Soon",
              start: "2026-08-22T00:00:00.000Z",
              end: "2026-08-22T23:59:59.999Z",
              timing: {
                start_date: "2026-08-22",
                mode: "date_only",
              },
              has_location: false,
              event_categories: ["jam"],
              rsvp_counts: {
                going: 2,
                interested: 8,
                notgoing: 0,
                total: 10,
              },
            },
            {
              id: "visual-open-session",
              slug: "visual-open-session",
              name: "Open-end Riverside Session",
              venue_string: "Riverside rails",
              locality_string: "Zurich, Switzerland",
              location_raw: { lat: 47.3769, lng: 8.5417 },
              start: "2026-08-29T16:00:00.000Z",
              end: "2026-08-29T20:00:00.000Z",
              active_until_seconds: 1788033600,
              timing: {
                start_date: "2026-08-29",
                start_time: "18:00",
                mode: "open_end",
              },
              time_zone: "Europe/Zurich",
              event_categories: ["jam"],
            },
            {
              id: "visual-championship",
              slug: "visual-championship",
              name: "European Parkour Championship",
              banner_src: "assets/logos/parkour_earth.jpg",
              banner_fit: "contain",
              banner_accent_color: "#ffffff",
              venue_string: "National Arena",
              locality_string: "Geneva, Switzerland",
              location_raw: { lat: 46.2044, lng: 6.1432 },
              start: "2026-09-05T09:00:00.000Z",
              end: "2026-09-06T18:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: ["country:ch", "region:ge", "locality:ch:ge:geneva"],
              event_categories: ["competition"],
              series_ids: ["parkour-earth"],
            },
            {
              id: "visual-rooftop-session",
              slug: "visual-rooftop-session",
              name: "Rooftop Training Session",
              venue_string: "Urban Sports Center",
              locality_string: "Lausanne, Switzerland",
              location_raw: { lat: 46.5197, lng: 6.6323 },
              start: "2026-09-12T14:00:00.000Z",
              end: "2026-09-12T19:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: ["country:ch", "region:vd", "locality:ch:vd:lausanne"],
              event_categories: ["jam", "workshop"],
              series_ids: ["community-jam-series"],
            },
            {
              id: "visual-past-event",
              slug: "visual-past-event",
              name: "Spring Movement Meetup",
              venue_string: "Old Town Plaza",
              locality_string: "Lucerne, Switzerland",
              location_raw: { lat: 47.0502, lng: 8.3093 },
              start: "2026-06-20T10:00:00.000Z",
              end: "2026-06-21T17:00:00.000Z",
              time_zone: "Europe/Zurich",
              community_keys: ["country:ch", "region:lu", "locality:ch:lu:lucerne"],
              event_categories: ["jam"],
              series_ids: ["community-jam-series"],
            },
          ],
          drafts: [{
            id: 'visual-admin-draft', name: 'Draft training weekend',
            start: '2026-09-19T09:00:00.000Z', end: '2026-09-20T17:00:00.000Z',
            published: false, venue_string: 'Riverside Park', locality_string: 'Zurich, Switzerland',
            time_zone: 'Europe/Zurich',
          }],
          seriesById: {
            "community-jam-series": {
              id: "community-jam-series",
              name: "Community Meetup Series",
            },
            "parkour-earth": {
              id: "parkour-earth",
              name: "Parkour Earth",
              logo_src: "assets/logos/parkour_earth.jpg",
              logo_background_color: "#ffffff",
            },
          },
        };
        if (invalidEventFixture) {
          const eventIndex = (
            window as typeof window & {
              __PKSPOT_SCREENSHOT_EVENT_INDEX__?: {
                events: Record<string, unknown>[];
              };
            }
          ).__PKSPOT_SCREENSHOT_EVENT_INDEX__;
          eventIndex?.events.push(
            {
              id: "visual-missing-zone",
              slug: "visual-missing-zone",
              name: "Timezone Repair Jam",
              banner_src: "assets/swissjam/swissjam26_banner.jpeg",
              venue_string: "Repair Hall",
              locality_string: "Zurich, Switzerland",
              location_raw: { lat: 47.3769, lng: 8.5417 },
              start: "2026-08-22T10:00:00.000Z",
              end: "2026-08-22T18:00:00.000Z",
              community_keys: [
                "country:ch",
                "region:zh",
                "locality:ch:zh:zurich",
              ],
              event_categories: ["jam"],
              rsvp_counts: {
                going: 2,
                interested: 3,
                notgoing: 0,
                total: 5,
              },
            },
            {
              id: "visual-missing-zone-finland",
              slug: "visual-missing-zone-finland",
              name: "Power Flow Jam",
              venue_string: "Goat Gym",
              locality_string: "Lahti, Finland",
              location_raw: { lat: 60.9827, lng: 25.6615 },
              start: "2026-07-09T10:00:00.000Z",
              end: "2026-07-12T18:00:00.000Z",
              community_keys: ["country:fi"],
              event_categories: ["jam"],
              rsvp_counts: {
                going: 0,
                interested: 1,
                notgoing: 0,
                total: 1,
              },
            },
            {
              id: "visual-missing-zone-canada",
              slug: "visual-missing-zone-canada",
              name: "North Coast Gathering",
              venue_string: "Movement Centre",
              locality_string: "Montreal, Canada",
              location_raw: { lat: 45.5019, lng: -73.5674 },
              start: "2026-09-04T14:00:00.000Z",
              end: "2026-09-06T22:00:00.000Z",
              community_keys: ["country:ca"],
              event_categories: ["jam"],
              rsvp_counts: {
                going: 4,
                interested: 7,
                notgoing: 0,
                total: 11,
              },
            },
          );
        }
      }

      if (signedIn) {
        const screenshotWindow = (
          window as typeof window & {
            __PKSPOT_SCREENSHOT_AUTH_USER__?: unknown;
            __PKSPOT_SCREENSHOT_USER_PROFILES__?: Record<string, unknown>;
            __PKSPOT_SCREENSHOT_DISABLE_NOTIFICATION_PROMPTS__?: boolean;
            __PKSPOT_SCREENSHOT_EVENT_OWNERSHIP_CLAIMS__?: unknown[];
            __PKSPOT_SCREENSHOT_NOTIFICATIONS__?: unknown;
            __PKSPOT_SCREENSHOT_REPORT_OUTCOMES__?: unknown;
            __PKSPOT_SCREENSHOT_MY_REPORTS__?: unknown;
            __PKSPOT_SCREENSHOT_TRAINING_LOG_ENTRIES__?: unknown;
            __PKSPOT_SCREENSHOT_TRAINING_SESSIONS__?: unknown;
            __PKSPOT_SCREENSHOT_SPOT_RANKS__?: unknown;
            __PKSPOT_SCREENSHOT_RECOVERY_PAUSES__?: unknown;
          }
        );
        const screenshotUserData = {
          display_name: "Visual Route User",
          biography: "Parkour athlete and PK Spot route visual fixture.",
          verified_email: true,
          follower_count: 12,
          following_count: 8,
          // Matches the visited list in __PKSPOT_SCREENSHOT_PRIVATE_DATA__ below.
          visited_spots_count: 4,
          ...(openBadgeDialog
            ? {
                signup_number: 300,
                spot_creates_count: 37,
                spot_edits_count: 8,
                media_added_count: 120,
              }
            : {}),
          start_date: {
            seconds: Date.UTC(2019, 3, 12) / 1_000,
            nanoseconds: 0,
          },
          start_date_raw_ms: Date.UTC(2019, 3, 12),
          nationality_code: "CH",
          home_city: "Zurich",
          socials: {
            instagram_handle: "visualroute",
            youtube_handle: "visualroute",
            other: [
              {
                name: "Personal Website",
                url: "https://example.test/personal-website",
              },
            ],
          },
          age_policy: {
            participation_state: "allowed",
            source: "manual",
            platform: "web",
            ...(verifiedAdult
              ? {
                  adult_eligibility: "verified",
                  age_band: "18_plus",
                  assurance: {
                    status: "active",
                    client_integrity: "play_integrity_request_bound",
                    approval_basis: "visual-fixture",
                  },
                }
              : {}),
          },
          public_profile_enabled: publicProfile === true,
          ...(verifiedAdult ? { adult_features: true } : {}),
          account_privacy: "public",
          profile_visibility: "public",
          is_admin: admin,
        };
        // A declared range, so the startup age prompt stays closed.
        (screenshotWindow as typeof screenshotWindow & {
          __PKSPOT_SCREENSHOT_USER_AGE__?: unknown;
        }).__PKSPOT_SCREENSHOT_USER_AGE__ = {
          age_declaration: {
            band: "18_plus",
            source: "pkspot_self_declaration",
            declared_at_raw_ms: Date.UTC(2026, 0, 1),
            version: 1,
          },
        };
        screenshotWindow.__PKSPOT_SCREENSHOT_AUTH_USER__ = {
          uid: "visual-route-user",
          email: "visual-route-user@example.test",
          emailVerified: true,
          providerId: "password",
          data: screenshotUserData,
        };
        screenshotWindow.__PKSPOT_SCREENSHOT_USER_PROFILES__ = {
          "visual-route-user": screenshotUserData,
          // Another athlete's public profile, as the signed-in user sees it.
          "visual-other-athlete": {
            display_name: "Alex Runner",
            biography: "Flow and precision. Training mostly in Basel and Zürich.",
            verified_email: true,
            follower_count: 48,
            following_count: 31,
            start_date: { seconds: Date.UTC(2015, 5, 1) / 1_000, nanoseconds: 0 },
            start_date_raw_ms: Date.UTC(2015, 5, 1),
            nationality_code: "CH",
            home_city: "Basel",
            socials: { instagram_handle: "alexrunner" },
            public_profile_enabled: true,
            account_privacy: "public",
            profile_visibility: "public",
          },
        };
        // Private saved and visited lists, by user ID: public Spots from the
        // map fixture area.
        (window as typeof window & { __PKSPOT_SCREENSHOT_PRIVATE_DATA__?: unknown })
          .__PKSPOT_SCREENSHOT_PRIVATE_DATA__ = {
            "visual-route-user": {
              bookmarks: ["VqmXvKVW6Pe5dWfj15Pf", "8CHFHRFUCozO9yeLEq6N"],
              visited_spots: [
                "VqmXvKVW6Pe5dWfj15Pf",
                "8CHFHRFUCozO9yeLEq6N",
                "hF7gwisn6as4c9j77vr0",
                "EdUIZW03vJ7wLiPx2JOC",
              ],
            },
          };
        // Follower lists that match follower_count and following_count above.
        const followNames = [
          "Alex Runner", "Bea Climb", "Chris Vault", "Dana Flow", "Eli Precision",
          "Fay Wallrun", "Gus Kong", "Hana Lache", "Ivo Cat", "Jo Tic Tac",
          "Kim Dash", "Lou Roll",
        ];
        const followEntry = (name: string, index: number) => ({
          uid: `visual-follow-${index}`,
          display_name: name,
          start_following_raw_ms: Date.UTC(2026, 0, 1 + index * 9),
        });
        (window as typeof window & { __PKSPOT_SCREENSHOT_FOLLOWS__?: unknown })
          .__PKSPOT_SCREENSHOT_FOLLOWS__ = {
            "visual-route-user": {
              followers: followNames.map(followEntry),
              following: followNames.slice(0, 8).map((name, index) => followEntry(name, index + 20)),
            },
          };
        screenshotWindow.__PKSPOT_SCREENSHOT_DISABLE_NOTIFICATION_PROMPTS__ = true;
        screenshotWindow.__PKSPOT_SCREENSHOT_EVENT_OWNERSHIP_CLAIMS__ = [];
        screenshotWindow.__PKSPOT_SCREENSHOT_REPORT_OUTCOMES__ = {
          "visual-report-outcome": {
            id: "visual-report-outcome",
            kind: "spot",
            target_name: "Central Station",
            outcome: "action_taken",
            public_reason: "action_taken",
            source_path: "spots/visual-spot/reports/visual-report",
            decided_at: { seconds: Math.floor(Date.now() / 1000), nanoseconds: 0 },
            decided_at_raw_ms: Date.now() - 60 * 60_000,
          },
        };
        screenshotWindow.__PKSPOT_SCREENSHOT_MY_REPORTS__ = [
          {
            id: "visual-open-report",
            kind: "spot",
            status: "open",
            reasons: ["private", "other"],
            comment: "The gate is closed after training hours.",
            spot: {id: "visual-spot", name: "Central Station"},
          },
          {
            id: "visual-withdrawn-report",
            kind: "media",
            status: "withdrawn",
            reasons: ["inappropriate"],
            comment: "",
            media: {type: "image", src: "assets/mock/visual-report.jpg"},
          },
        ];
        if (trainingLogFixture) {
          const august = (day: number, hour: number) =>
            Date.UTC(2026, 7, day, hour);
          screenshotWindow.__PKSPOT_SCREENSHOT_TRAINING_SESSIONS__ = [
            {
              id: "visual-session-1",
              owner_id: "visual-route-user",
              source: "manual",
              started_at_raw_ms: august(15, 15),
              ended_at_raw_ms: august(15, 17),
              last_activity_raw_ms: august(15, 17),
              time_zone: "Europe/Zurich",
              spot_visits: [
                { spot_id: "lindenhof-walls", spot_name: "Lindenhof walls", arrived_at_raw_ms: august(15, 15) },
                { spot_id: "central-rails", spot_name: "Central rails", arrived_at_raw_ms: august(15, 16) },
              ],
              people_present: [
                { uid: "maya", display_name: "Maya A." },
                { uid: "dario", display_name: "Dario" },
              ],
              time_created_raw_ms: august(15, 17),
              time_updated_raw_ms: august(15, 17),
            },
            {
              id: "visual-session-2",
              owner_id: "visual-route-user",
              source: "check_in",
              started_at_raw_ms: august(12, 16),
              ended_at_raw_ms: august(12, 17),
              last_activity_raw_ms: august(12, 17),
              time_zone: "Europe/Zurich",
              spot_visits: [
                { spot_id: "sihlcity-steps", spot_name: "Sihlcity steps", check_in_id: "visual-check-in-1", arrived_at_raw_ms: august(12, 16) },
              ],
              people_present: [],
              time_created_raw_ms: august(12, 17),
              time_updated_raw_ms: august(12, 17),
            },
            {
              id: "visual-session-3",
              owner_id: "visual-route-user",
              source: "manual",
              started_at_raw_ms: august(4, 18),
              ended_at_raw_ms: august(4, 19),
              last_activity_raw_ms: august(4, 19),
              time_zone: "Europe/Zurich",
              spot_visits: [
                { spot_id: "langstrasse-ledges", spot_name: "Langstrasse ledges", arrived_at_raw_ms: august(4, 18) },
              ],
              people_present: [],
              time_created_raw_ms: august(4, 19),
              time_updated_raw_ms: august(4, 19),
            },
          ];
          // Private monthly rank for the verified check-in Spot (only ever shown to its owner).
          screenshotWindow.__PKSPOT_SCREENSHOT_SPOT_RANKS__ = {
            version: 1,
            month: "2026-08",
            final: false,
            computed_at_raw_ms: august(20, 3),
            spots: {
              "sihlcity-steps": { status: "ranked", verified_days: 2, rank: 2, tied_with: 0, legend: false },
            },
          };
          screenshotWindow.__PKSPOT_SCREENSHOT_TRAINING_LOG_ENTRIES__ = [
            {
              id: "visual-training-entry",
              owner_id: "visual-route-user",
              note: "Worked a smooth line from the ledge to the rails, then finished with precision practice. The flow finally started to feel natural.",
              visibility: "private",
              session_record_ids: ["visual-session-1"],
              session_summaries: [{ session_record_id: "visual-session-1", local_date: "2026-08-15", duration_minutes: 120, spot_count: 2 }],
              activity_at_raw_ms: august(15, 15),
              time_created_raw_ms: august(15, 17),
              time_updated_raw_ms: august(15, 17),
            },
            {
              id: "visual-training-entry-2",
              owner_id: "visual-route-user",
              note: "Evening session after work.",
              visibility: "private",
              session_record_ids: ["visual-session-2"],
              session_summaries: [{ session_record_id: "visual-session-2", local_date: "2026-08-12", duration_minutes: 60, spot_count: 1 }],
              activity_at_raw_ms: august(12, 16),
              time_created_raw_ms: august(12, 17),
              time_updated_raw_ms: august(12, 17),
            },
            {
              id: "visual-training-entry-3",
              owner_id: "visual-route-user",
              note: "A short technique reset.",
              visibility: "friends",
              session_record_ids: ["visual-session-3"],
              session_summaries: [{ session_record_id: "visual-session-3", local_date: "2026-08-04", duration_minutes: 60, spot_count: 1 }],
              activity_at_raw_ms: august(4, 18),
              time_created_raw_ms: august(4, 19),
              time_updated_raw_ms: august(4, 19),
            },
          ];
          if (unloggedCheckIn) {
            screenshotWindow.__PKSPOT_SCREENSHOT_TRAINING_LOG_ENTRIES__ = (screenshotWindow.__PKSPOT_SCREENSHOT_TRAINING_LOG_ENTRIES__ as { id: string }[]).filter(entry => entry.id !== 'visual-training-entry-2');
          }
          screenshotWindow.__PKSPOT_SCREENSHOT_RECOVERY_PAUSES__ = [
            {
              id: "visual-recovery-pause",
              owner_id: "visual-route-user",
              started_on: "2026-08-06",
              ended_on: "2026-08-10",
              reason: "injury",
              note: "A quiet reset before getting back to lines.",
              time_created_raw_ms: august(6, 9),
              time_updated_raw_ms: august(6, 9),
            },
          ];
        }
        if (liveEventFixture) {
          // Meine Events lists this event under "Dabei", so its page shows Going too.
          (window as typeof window & { __PKSPOT_SCREENSHOT_EVENT_RSVPS__?: unknown })
            .__PKSPOT_SCREENSHOT_EVENT_RSVPS__ = { "visual-city-jam": "going" };
          (
            window as typeof window & {
              __PKSPOT_SCREENSHOT_ATTENDED_EVENTS__?: unknown;
            }
          ).__PKSPOT_SCREENSHOT_ATTENDED_EVENTS__ = [
            {
              id: "visual-city-jam",
              slug: "visual-city-jam",
              name: "City Parkour Jam",
              published: true,
              visibility: "public",
              discoverability: { audience: "global" },
              venue_string: "Riverside Park",
              locality_string: "Basel, Switzerland",
              start: "2026-08-01T10:00:00.000Z",
              end: "2026-08-02T18:00:00.000Z",
              time_zone: "Europe/Zurich",
              attendance: { social: "rsvp", admission: "none" },
              program: {
                active_plan_id: "main",
                plans: [
                  {
                    id: "main",
                    label: "Main program",
                    kind: "main",
                    items: [
                      {
                        id: "welcome-jam",
                        title: "Welcome jam",
                        category: "jam",
                        start: "2026-08-01T10:00:00.000Z",
                        end: "2026-08-01T12:00:00.000Z",
                      },
                      {
                        id: "movement-workshop",
                        title: "Movement workshop",
                        category: "workshop",
                        start: "2026-08-01T12:30:00.000Z",
                        end: "2026-08-01T14:00:00.000Z",
                      },
                    ],
                  },
                ],
              },
            },
          ];
        }
        if (myEventsDialogFixture) {
          (window as typeof window & {__PKSPOT_SCREENSHOT_ATTENDED_EVENTS__?: unknown}).__PKSPOT_SCREENSHOT_ATTENDED_EVENTS__ = Array.from({length: 12}, (_, index) => ({
            id: `past-jam-${index}`, slug: `past-jam-${index}`, name: `Past community jam ${index + 1}`,
            published: true, visibility: "public", venue_string: "Riverside Park",
            start: "2026-08-01T10:00:00.000Z", end: "2026-08-01T18:00:00.000Z", time_zone: "Europe/Zurich",
          }));
        }
        const now = Date.now();
        screenshotWindow.__PKSPOT_SCREENSHOT_NOTIFICATIONS__ = [
          {
            id: "visual-follow-request",
            type: "follow_request",
            source_path: "users/visual-route-user/follow_requests/traceur-1",
            dedupe_key: "visual-follow-request",
            path: "/profile",
            payload: { requester_name: "Maya" },
            active: true,
            created_at_raw_ms: now - 5 * 60_000,
            available_at_raw_ms: now - 5 * 60_000,
            expires_at_raw_ms: now + 30 * 86_400_000,
            updated_at_raw_ms: now - 5 * 60_000,
          },
          {
            id: "visual-event-update",
            type: "event_update",
            source_path: "events/swissjam25",
            dedupe_key: "visual-event-update",
            path: "/events/swissjam25",
            payload: {
              event_name: "Swiss Jam",
              change: "location",
            },
            active: true,
            created_at_raw_ms: now - 3 * 3_600_000,
            available_at_raw_ms: now - 3 * 3_600_000,
            expires_at_raw_ms: now + 29 * 86_400_000,
            updated_at_raw_ms: now - 3 * 3_600_000,
            read_at_raw_ms: now - 2 * 3_600_000,
          },
          {
            id: "visual-spot-edit",
            type: "spot_edit_update",
            source_path: "spots/spot-1/edits/edit-1",
            dedupe_key: "visual-spot-edit",
            path: "/s/central-station",
            payload: {
              spot_name: "Central Station",
              outcome: "approved",
            },
            active: true,
            created_at_raw_ms: now - 2 * 86_400_000,
            available_at_raw_ms: now - 2 * 86_400_000,
            expires_at_raw_ms: now + 88 * 86_400_000,
            updated_at_raw_ms: now - 2 * 86_400_000,
            read_at_raw_ms: now - 2 * 86_400_000,
          },
        ];
      }
    },
    {
      youtubeFixture: route.youtubeFixture === true,
      acceptedVersion: CURRENT_TERMS_VERSION,
      plannedSessionFixture: route.plannedSessionFixture,
      admin: route.admin === true,
      eventIndexFixture: route.eventIndexFixture === true,
      invalidEventFixture: route.invalidEventFixture === true,
      liveEventFixture: route.liveEventFixture === true,
      myEventsDialogFixture: route.myEventsDialogFixture === true,
      openBadgeDialog: route.openBadgeDialog === true,
      publicProfile: route.publicProfile === true,
      signedIn: route.signedIn === true,
      trainFixture: route.trainFixture === true,
      trainWithoutArea: route.trainWithoutArea === true,
      trainStormFixture: route.trainStormFixture === true,
      trainSpotPhoto: route.trainSpotPhoto === true,
      trainLiveEventFixture: route.trainLiveEventFixture === true,
      trainingLogFixture: route.trainingLogFixture === true,
      unloggedCheckIn: route.unloggedCheckIn === true,
      verifiedAdult: route.verifiedAdult === true,
    },
  );

  if (route.path === "/moderation/event-suggestions" && route.admin) {
    await page.addInitScript(() => {
      (window as typeof window & {__PKSPOT_SCREENSHOT_EVENT_SUGGESTIONS__?: unknown}).__PKSPOT_SCREENSHOT_EVENT_SUGGESTIONS__ = [
        {id: "visual-suggestion-one", name: "Zürich Community Jam", status: "submitted", submitter_id: "visual-athlete",
          locality_string: "Zürich", country_code: "CH", organizer_name: "Local movement crew",
          description: "Open training and a friendly gathering for the local parkour community.\nBring water and meet at the main training area.",
          source_url: "https://example.test/community-jam", time_zone: "Europe/Zurich",
          start: "2026-11-14T12:00:00Z", end: "2026-11-14T16:00:00Z", time_created: "2026-10-28T12:00:00Z", time_updated: "2026-10-28T12:00:00Z"},
        {id: "visual-suggestion-two", name: "Winter Movement Gathering", status: "submitted", submitter_id: "visual-athlete-two",
          locality_string: "Basel", country_code: "CH", time_zone: "Europe/Zurich",
          start: "2026-12-05T12:00:00Z", end: "2026-12-05T16:00:00Z", time_created: "2026-10-27T12:00:00Z", time_updated: "2026-10-27T12:00:00Z"},
      ];
    });
  }

  if (route.signUpAgeBlocked) {
    await page.addInitScript(() => {
      localStorage.setItem("pkspot.signUpAgeBlock.v1", String(Date.now()));
    });
  }

  if (route.path === "/finances") {
    await page.addInitScript(() => {
      (window as typeof window & { __PKSPOT_SCREENSHOT_FINANCES__?: unknown }).__PKSPOT_SCREENSHOT_FINANCES__ = {
        settings: { notes: 'Synthetic visual fixture. No real financial records.', rates: null },
        entries: [
          { id: 'hosting', date: '2026-10-01', description: 'Web application hosting', partner: 'Example provider', kind: 'expense', category: 'infrastructure', status: 'settled', amount_chf_cents: 12500, notes: '' },
          { id: 'reimbursement', date: '2026-10-02', description: 'Hosting reimbursement', partner: 'Example supporter', kind: 'income', category: 'reimbursement', status: 'settled', amount_chf_cents: 7500, notes: '' },
          { id: 'funding', date: '2026-10-01', description: 'Founder contribution', partner: '', kind: 'founder', category: 'founder', status: 'settled', amount_chf_cents: 10000, notes: '' },
          { id: 'pending', date: '2026-10-15', description: 'Partner payment', partner: 'Example partner', kind: 'income', category: 'partnership', status: 'pending', amount_chf_cents: 20000, notes: 'Expected payment' },
          { id: 'ticket', date: '2026-08-01', description: 'Camp admission', partner: 'Example partner', kind: 'in_kind', category: 'partnership', status: 'settled', amount_chf_cents: null, notes: 'Provided in exchange for project services' },
        ],
      };
    });
  }

  await page.goto(`/de${route.path}`, { waitUntil: "domcontentloaded" });
  await page.addStyleTag({
    // The partner carousel uses requestAnimationFrame, so Playwright's CSS
    // animation disabling does not freeze its inline transform.
    content: ".grecaptcha-badge { visibility: hidden !important; } app-about-page .carousel-track { transform: none !important; }",
  });
  await page.waitForSelector("app-root", { state: "attached", timeout: 20_000 });

  if (route.expectedPath) {
    await expect.poll(() => new URL(page.url()).pathname).toMatch(route.expectedPath);
  }

  await expect
    .poll(async () => (await page.locator("body").innerText()).trim().length)
    .toBeGreaterThan(20);
  await page.waitForLoadState("load");
  await expect(page.locator("#app-splash-screen")).toHaveCount(0);
  await page.waitForTimeout(900);
  // Under load the fallback font can still be showing after the page has settled.
  await page.evaluate(async () => {
    await Promise.all(["400 16px Roboto", "500 16px Roboto"].map(font => document.fonts.load(font)));
    await document.fonts.ready;
  });

  if (route.name === "event-plan-community-authoring") {
    await expect(page.locator("app-session-planner-page form")).toBeVisible();
  }

  if (route.assertFabAboveBottomNavigation) {
    const fabBounds = await page
      .locator(route.assertFabAboveBottomNavigation)
      .boundingBox();
    const navigationBounds = await page.locator("mat-toolbar").boundingBox();
    expect(fabBounds).not.toBeNull();
    expect(navigationBounds).not.toBeNull();
    if (fabBounds && navigationBounds) {
      expect(fabBounds.y + fabBounds.height + 8).toBeLessThanOrEqual(
        navigationBounds.y,
      );
    }
  }

  if (route.openFabMenu) {
    const launcher = page.locator("app-fab-menu .fab-menu__launcher");
    await expect(launcher).toBeVisible();
    await launcher.click();
    await expect(page.locator(".fab-menu__actions")).toBeVisible();
  }

  if (route.openNavigationFab) {
    const launcher = page.locator("#alainMenuButton .fab-menu__launcher");
    await launcher.click();
    const actions = page.locator("#alainMenuButton .fab-menu__actions");
    await expect(actions).toBeVisible();
    const bounds = await actions.boundingBox();
    expect(bounds!.y).toBeGreaterThan(60);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(route.viewport!.height);
    await actions.locator("button").last().scrollIntoViewIfNeeded();
    await expect(actions.locator("button").last()).toBeInViewport();
    await actions.evaluate((element) => { element.scrollTop = 0; });
  }

  if (route.openTrainWeatherDialog) {
    await page.locator("button.training-weather-button").click();
    const strip = page.locator("app-weather-forecast-dialog app-hourly-forecast-strip");
    await expect(strip).toBeVisible();
    await expect(strip.locator(".weather-hour")).toHaveCount(12);
    await expect(strip.locator(".precipitation-bar__amount")).toHaveCount(5);
  }
  if (route.openRecoveryPauseDialog) {
    await page.locator("#trainingLogFabMenu .fab-menu__launcher").click();
    await page
      .locator("#trainingLogFabMenu .fab-menu__action")
      .nth(1)
      .click();
    await expect(page.locator("app-recovery-pause-dialog")).toBeVisible();
  }

  if (route.openBadgeDialog) {
    const badges = page.locator("app-profile-page .badge-item");
    await expect(badges).toHaveCount(4);
    await badges.filter({ has: page.locator('img[src$="spot_3.svg"]') }).click();
    const dialog = page.locator("app-badge-category-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("img.level__sticker")).toHaveCount(3);
    await expect(dialog.locator(".level__sticker.silhouette")).toHaveCount(2);
    await expect(dialog.locator("mat-progress-bar")).toBeVisible();
    await expect
      .poll(() =>
        dialog.locator("img").evaluateAll((images) =>
          images.every((image) => (image as HTMLImageElement).complete),
        ),
      )
      .toBe(true);
    await page.locator(".cdk-overlay-container").evaluate(async (container) => {
      await Promise.all(
        container
          .getAnimations({ subtree: true })
          .filter((animation) => animation.timeline instanceof DocumentTimeline)
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
  }

  if (route.openInvalidEventsDialog) {
    const reviewButton = page.locator(".warning-card button");
    await expect(reviewButton).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await reviewButton.evaluate((button: HTMLButtonElement) => button.click());
    const dialog = page.locator("mat-dialog-container");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("app-event-card")).toHaveCount(3);
    await page.locator(".cdk-overlay-container").evaluate(async (container) => {
      await Promise.all(
        container
          .getAnimations({ subtree: true })
          .filter((animation) => animation.timeline instanceof DocumentTimeline)
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
  }

  if (route.name === "event-ownership-claim-inbox") {
    await expect(
      page.locator("app-event-ownership-claim-inbox mat-card"),
    ).toBeVisible();
    await expect(
      page.locator("mat-spinner:visible, mat-progress-spinner:visible"),
    ).toHaveCount(0);
  }

  if (route.name === "embedded-selection-event") {
    await expect(page.locator("app-embedded-results-page app-event-card")).toContainText("City Parkour Jam");
  }

  if (withoutTheme(route.name) === "embed") {
    await expect(page.locator("app-embed-page")).toContainText("City Parkour Jam");
    await expect(page.locator("app-embed-page iframe")).toHaveAttribute(
      "src",
      /visual-city-jam/u,
    );
    await expect(page.locator("app-embed-page mat-checkbox input")).not.toBeChecked();
    await expect(page.locator(".embed-code")).toHaveCount(0);
  }

  if (route.eventMapLayout) {
    await waitForStableEventMap(page, route.eventMapLayout);
  }

  if (route.scrollToSelector) {
    await page.locator(route.scrollToSelector).first().scrollIntoViewIfNeeded();
  }

  if (route.openProfilePrivacySelect) {
    await page.locator(".profile-access-control mat-select").click();
    const options = page.locator("mat-option");
    await expect(options).toHaveCount(2);
    await expect(options.nth(0)).toContainText("Öffentlich");
    await expect(options.nth(1)).toContainText("Privat");
  }

  if (route.openAgeBandDialog) {
    await page.locator("app-age-band-settings button").click();
    const dialog = page.locator("app-age-band-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("mat-radio-button")).toHaveCount(4);
    await page.locator(".cdk-overlay-container").evaluate(async (container) => {
      await Promise.all(
        container
          .getAnimations({ subtree: true })
          .filter((animation) => animation.timeline instanceof DocumentTimeline)
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
  }

  if (route.signUpAgeBlocked) {
    await expect(page.locator("#sign-up-age-block-title")).toBeVisible();
  }

  if (route.ticketLayout) {
    await assertTicketLayout(page, route.ticketLayout);
  }
}

async function assertTicketLayout(
  page: Page,
  layout: "desktop" | "mobile",
): Promise<void> {
  const list = page.locator("app-event-ticket-list .ticket-list");
  await expect(list).toBeVisible();

  const measurements = await list.evaluate((element) => {
    const rows = [...element.querySelectorAll<HTMLElement>(".ticket-row")];
    const firstPrice = rows[0]?.querySelector<HTMLElement>(".ticket-price");
    const firstPriceBlock = rows[0]?.querySelector<HTMLElement>(
      ".ticket-price-block",
    );
    const firstAction = rows[0]?.querySelector<HTMLElement>(".ticket-action");
    const priceRect = firstPrice?.getBoundingClientRect();
    const actionRect = firstAction?.getBoundingClientRect();
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      rowOverflows: rows.some((row) => row.scrollWidth > row.clientWidth),
      priceTop: priceRect?.top,
      priceBlockWidth: firstPriceBlock?.getBoundingClientRect().width,
      actionTop: actionRect?.top,
      priceLeft: priceRect?.left,
      actionLeft: actionRect?.left,
    };
  });

  expect(measurements.scrollWidth).toBeLessThanOrEqual(measurements.clientWidth);
  expect(measurements.rowOverflows).toBe(false);
  expect(measurements.priceTop).toBeDefined();
  expect(measurements.actionTop).toBeDefined();

  if (layout === "mobile") {
    expect(measurements.priceTop!).toBeLessThan(measurements.actionTop!);
    expect(measurements.priceLeft!).toBeLessThan(measurements.actionLeft!);
    expect(measurements.priceBlockWidth).toBeLessThan(measurements.clientWidth);
  } else {
    expect(measurements.priceLeft!).toBeLessThan(measurements.actionLeft!);
  }
}

async function waitForStableEventMap(
  page: Page,
  layout: "full" | "embedded",
): Promise<void> {
  const eventMap = page.locator("app-event-map-page");
  const mapSurface = eventMap.locator("app-google-map-2d");

  await expect(eventMap).toBeVisible();
  await expect(mapSurface).toBeVisible();
  await expect.poll(async () => {
    const bounds = await mapSurface.boundingBox();
    const viewport = page.viewportSize();
    return !!bounds && !!viewport && bounds.height >= 150 &&
      bounds.y + bounds.height <= viewport.height + 1;
  }).toBe(true);

  if (layout === "embedded") {
    const promo = page.locator(".embedded-promo");
    const brand = promo.locator(".embedded-promo__brand");
    await expect(promo).toBeVisible();
    await expect(brand).toBeVisible();
    await expect(brand).toBeInViewport();
    await expect
      .poll(async () => {
        const box = await promo.boundingBox();
        const viewport = page.viewportSize();
        return !!box && !!viewport && box.y + box.height <= viewport.height;
      })
      .toBe(true);
  } else {
    await expect(eventMap.locator("mat-drawer.mat-drawer-opened")).toBeVisible();
    await expect(eventMap.locator("app-spot-preview-card").first()).toBeVisible();
  }

  await waitForResizeToSettle(mapSurface);
  await page.addStyleTag({
    content: `
      app-event-map-page app-google-map-2d {
        visibility: hidden !important;
      }
    `,
  });
}

async function waitForResizeToSettle(locator: Locator): Promise<void> {
  await locator.evaluate(
    (element, quietPeriodMs) =>
      new Promise<void>((resolve) => {
        let quietTimer = 0;
        let timeoutTimer = 0;

        const finish = () => {
          window.clearTimeout(quietTimer);
          window.clearTimeout(timeoutTimer);
          observer.disconnect();
          resolve();
        };
        const observer = new ResizeObserver(() => {
          window.clearTimeout(quietTimer);
          quietTimer = window.setTimeout(finish, quietPeriodMs);
        });

        observer.observe(element);
        quietTimer = window.setTimeout(finish, quietPeriodMs);
        timeoutTimer = window.setTimeout(finish, 5_000);
      }),
    500,
  );
}

for (const viewport of [{width: 390, height: 844}, {width: 844, height: 390}]) {
  test(`My Events dialog respects safe areas ${viewport.width} @visual`, async ({page}) => {
    await prepareRoute(page, {name: "my-events-dialog-safe", path: "/events", viewport,
      signedIn: true, eventIndexFixture: true, myEventsDialogFixture: true, fixedTime: "2026-10-13T12:00:00Z"});
    await page.evaluate(() => {
      for (const [edge, value] of Object.entries({top: 44, bottom: 34, left: 20, right: 32}))
        document.documentElement.style.setProperty(`--safe-area-inset-${edge}`, `${value}px`);
    });
    await page.locator("app-my-events-panel .my-events-more button").click();
    const dialog = page.locator("app-my-events-dialog");
    await expect(dialog).toBeVisible();
    await page.locator(".my-events-safe-dialog").evaluate(async el => {
      await Promise.all(el.getAnimations({subtree: true}).filter((animation) => animation.timeline instanceof DocumentTimeline).map(animation => animation.finished.catch(() => undefined)));
    });
    const surface = page.locator(".my-events-safe-dialog .mat-mdc-dialog-surface");
    const bounds = (await surface.boundingBox())!;
    expect(bounds.y).toBeGreaterThanOrEqual(60);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height - 50);
    expect(bounds.x).toBeGreaterThanOrEqual(36);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 48);
    const headerY = (await dialog.locator(".dialog-header").boundingBox())!.y;
    const content = dialog.locator("mat-dialog-content");
    await content.evaluate(el => { el.scrollTop = el.scrollHeight; });
    expect(await content.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
    expect((await dialog.locator(".dialog-header").boundingBox())!.y).toBe(headerY);
    await expect(dialog.locator("app-my-event-list a").last()).toBeInViewport();
    await expect(page).toHaveScreenshot(`my-events-safe-${viewport.width}.png`);
  });
}

test("recent check-in prompt has space above the card @visual", async ({page}) => {
  await prepareRoute(page, {name: "training-log-prompt-spacing", path: "/train/log", viewport: mobileViewport,
    signedIn: true, trainingLogFixture: true, unloggedCheckIn: true, fixedTime: "2026-08-20T12:00:00Z"});
  const prompt = page.locator("app-check-in-log-prompt .prompt");
  await expect(prompt).toBeVisible();
  const preceding = (await page.locator(".log-hero").boundingBox())!;
  const card = (await prompt.boundingBox())!;
  expect(card.y - preceding.y - preceding.height).toBeGreaterThanOrEqual(23);
});

test.describe("Mobile calendar selection @visual", () => {
  test.use({ hasTouch: true });

  test("selects later-month days and displays their events without jumping", async ({ page }) => {
    await prepareRoute(page, {
      name: "mobile-calendar-selection",
      path: "/events?view=calendar&month=2026-08&day=2026-08-01",
      viewport: mobileViewport,
      eventIndexFixture: true,
      fixedTime: "2026-07-20T12:00:00.000Z",
    });
    const calendar = page.locator("app-continuous-event-calendar");
    const grid = calendar.locator(".calendar-scroll");
    expect((await grid.boundingBox())!.height).toBeLessThanOrEqual(300);
    const day = calendar.locator('[data-day="2026-09-19"]');
    await day.scrollIntoViewIfNeeded();
    const before = await grid.evaluate(el => ({ grid: el.scrollTop, page: window.scrollY }));
    await day.tap();
    await expect(day).toHaveClass(/is-selected/);
    await expect(page).toHaveURL(/day=2026-09-19/);
    await expect(calendar.locator(".day-agenda")).toContainText("Movement Weekend");
    const after = await grid.evaluate(el => ({ grid: el.scrollTop, page: window.scrollY }));
    expect(after.grid).toBeCloseTo(before.grid, 0);
    expect(after.page).toBeCloseTo(before.page, 0);

    const emptyDay = calendar.locator('[data-day="2026-09-21"]');
    await emptyDay.tap();
    await expect(emptyDay).toHaveClass(/is-selected/);
    await expect(calendar.locator(".day-agenda .empty-day")).toBeVisible();
    await page.goBack();
    await expect(day).toHaveClass(/is-selected/);
    await expect(calendar.locator(".day-agenda")).toContainText("Movement Weekend");
  });

  test("keeps the scroll position when filters, dates and the view change", async ({ page }) => {
    await prepareRoute(page, {
      name: "events-keep-scroll",
      path: "/events?view=calendar&month=2026-08&day=2026-08-01",
      viewport: mobileViewport,
      signedIn: true,
      eventIndexFixture: true,
      liveEventFixture: true,
      fixedTime: "2026-07-20T12:00:00.000Z",
    });
    await expect(page.locator(".all-events-header")).toBeVisible();
    await expect(page.locator("[ngh]")).toHaveCount(0);
    await page.evaluate(() => window.scrollTo(0, 220));

    const steps: [string, () => Promise<void>, RegExp][] = [
      ["filter", () => page.locator("app-event-discovery-toolbar mat-chip-option", { hasText: "Jam" }).tap(), /category=jam/u],
      ["date", () => page.locator(".date-jump input").fill("2026-09-19"), /day=2026-09-19/u],
      ["today", () => page.locator(".jump-actions button").tap(), /day=2026-07-20/u],
      ["list", () => page.locator("app-event-discovery-view-toggle").getByRole("radio", { name: "Listenansicht" }).tap(), /view=list/u],
      ["calendar", () => page.locator("app-event-discovery-view-toggle").getByRole("radio", { name: "Kalenderansicht" }).tap(), /view=calendar/u],
    ];
    for (const [name, act, url] of steps) {
      await act();
      await expect(page, name).toHaveURL(url);
      // The router would scroll shortly after the navigation.
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.scrollY), name).toBeCloseTo(220, 0);
    }
  });
});

test.describe("Account top navigation @visual", () => {
  test.use({ hasTouch: true });

  for (const route of ["about", "support"]) {
    test(`opens ${route} without restarting the app`, async ({page}) => {
      await prepareRoute(page, {name: "account-navigation", path: "/account", viewport: mobileViewport});
      const app = await page.locator("app-root").elementHandle();
      const timeOrigin = await page.evaluate(() => performance.timeOrigin);
      const documents: string[] = [];
      page.on("request", request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(request.url());
      });
      for (const activation of ["tap", "non-mouse"] as const) {
        const control = page.locator(`.language-strip [routerlink="/${route}"]`);
        if (activation === "tap") await control.tap();
        else {
          // Non-mouse activations must not fall back to a native anchor load.
          await control.dispatchEvent("click", {button: -1, bubbles: true, cancelable: true});
        }
        await expect(page).toHaveURL(new RegExp(`/de/${route}$`));
        await expect(page.locator(`app-${route}-page`)).toBeVisible();
        expect(await app!.evaluate(el => el === document.querySelector("app-root"))).toBe(true);
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
        await expect(page.locator("#app-splash-screen")).toHaveCount(0);
        expect(documents).toEqual([]);
        if (activation === "tap") await page.goBack();
      }
    });
  }
});

test("signed-out visitors choose the appearance on the Account page @visual", async ({ page }) => {
  await prepareRoute(page, { name: "account-appearance", path: "/account", viewport: mobileViewport });
  const root = page.locator("html");
  const button = page.locator(".appearance-button");
  // The tests' device is dark, and System is the default.
  await expect(root).toHaveAttribute("data-bs-theme", "dark");
  await expect(button.locator("mat-icon")).toHaveText("brightness_auto");

  await button.click();
  const choices = page.getByRole("menuitemradio");
  await expect(choices).toHaveCount(3);
  await expect(choices.nth(0)).toBeChecked();
  await choices.filter({ hasText: "Hell" }).click();
  await expect(root).toHaveAttribute("data-bs-theme", "light");
  await expect(button.locator("mat-icon")).toHaveText("light_mode");

  // The choice is kept on this device. The server sends the System icon, so the
  // sun also shows that the app has started and the button works.
  await page.reload();
  await expect(root).toHaveAttribute("data-bs-theme", "light");
  await expect(button.locator("mat-icon")).toHaveText("light_mode");
  await button.click();
  await expect(choices.nth(1)).toBeChecked();
  await choices.filter({ hasText: "System" }).click();
  await expect(root).toHaveAttribute("data-bs-theme", "dark");
});

test("Spots with a photo get the big card, all others the flat one below @visual", async ({ page }) => {
  const photoCards = page.locator(".spot-preview-grid app-spot-preview-card");
  const flatCards = page.locator(".flat-spot-grid app-spot-preview-card");

  await prepareRoute(page, { name: "train-spots-no-media", path: "/train", signedIn: true, trainFixture: true,
    trainingLogFixture: true, assertTrainPage: true, fixedTime: "2026-08-20T12:00:00.000Z" });
  await flatCards.first().scrollIntoViewIfNeeded();
  await expect(photoCards).toHaveCount(0);
  const allSpots = await flatCards.count();
  expect(allSpots).toBeGreaterThan(1);

  await prepareRoute(page, { name: "train-spots-mixed-media", path: "/train", signedIn: true, trainFixture: true,
    trainSpotPhoto: true, trainingLogFixture: true, assertTrainPage: true, fixedTime: "2026-08-20T12:00:00.000Z" });
  await photoCards.first().scrollIntoViewIfNeeded();
  await expect(photoCards).toHaveCount(1);
  await expect(photoCards.locator("img")).toBeVisible();
  await expect(flatCards).toHaveCount(allSpots - 1);
  await expect(flatCards.locator("img")).toHaveCount(0);

  const photo = (await photoCards.first().boundingBox())!;
  for (const card of await flatCards.all()) {
    const flat = (await card.boundingBox())!;
    expect(flat.y).toBeGreaterThanOrEqual(photo.y + photo.height);
    expect(flat.height).toBeLessThan(photo.height / 2);
  }
  await expect(page.locator(".train-section").filter({ has: photoCards }))
    .toHaveScreenshot("train-spots-mixed-media.png", { animations: "disabled" });
});

test("dialogs respect Duo side cutouts after rotation and with a keyboard @visual", async ({ page }) => {
  await prepareRoute(page, { name: "duo-training-dialog", path: "/train",
    viewport: { width: 466, height: 678 }, trainFixture: true, signedIn: true,
    trainingLogFixture: true, fixedTime: "2026-08-20T12:00:00Z" });
  await page.locator(".training-context-button").click();
  const surface = page.locator(".mat-mdc-dialog-surface");
  await expect(page.locator("app-train-context-dialog")).toBeVisible();
  for (const state of [
    { width: 466, height: 678, left: 0, right: 84, top: 0, bottom: 20, keyboard: 0 },
    { width: 678, height: 466, left: 84, right: 0, top: 24, bottom: 20, keyboard: 0 },
    { width: 466, height: 678, left: 0, right: 84, top: 0, bottom: 20, keyboard: 240 },
  ]) {
    await page.setViewportSize(state);
    // Browser viewport resizing does not emit the native orientation event.
    await page.evaluate(() => window.dispatchEvent(new Event("orientationchange")));
    await expect.poll(() => page.evaluate(() =>
      getComputedStyle(document.body).getPropertyValue("--keyboard-offset").trim(),
    )).toBe("0px");
    await page.evaluate(({left, right, top, bottom, keyboard}) => {
      for (const [edge, value] of Object.entries({left, right, top, bottom}))
        document.documentElement.style.setProperty(`--safe-area-inset-${edge}`, `${value}px`);
      for (const element of [document.documentElement, document.body]) {
        element.style.setProperty("--keyboard-offset", `${keyboard}px`);
        element.classList.toggle("keyboard-open", keyboard > 0);
      }
    }, state);
    await waitForResizeToSettle(surface);
    const bounds = (await surface.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(state.left + 16);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(state.width - state.right - 16);
    expect(bounds.y).toBeGreaterThanOrEqual(state.top + 16);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(state.height - state.keyboard - state.bottom - 16);
    await expect(page).toHaveScreenshot(`duo-dialog-${state.width}-${state.keyboard}.png`);
  }
});

test("event calendar fits the Duo outer display in landscape @visual", async ({ page }) => {
  const viewport = { width: 678, height: 466 };
  await prepareRoute(page, { name: "duo-calendar-landscape", path: "/events?view=calendar&month=2026-08&day=2026-08-01",
    viewport, eventIndexFixture: true, fixedTime: "2026-07-20T12:00:00.000Z" });
  // The insets iOS reports for the outer display in landscape.
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--safe-area-inset-left", "84px");
    document.documentElement.style.setProperty("--safe-area-inset-bottom", "34px");
  });
  const scroll = page.locator(".calendar-scroll");
  await scroll.scrollIntoViewIfNeeded();
  const weekdays = (await page.locator(".weekday-row").boundingBox())!;
  const box = (await scroll.boundingBox())!;
  // The weekday row and the scrolling weeks share one screen above the inset.
  expect(box.y + box.height - weekdays.y).toBeLessThanOrEqual(viewport.height - 34);
  await expect(page).toHaveScreenshot("duo-calendar-landscape.png");
});

for (const viewport of [{width: 466, height: 678}, {width: 1040, height: 768}]) {
  test(`About background and carousel respect Duo layout ${viewport.width} @visual`, async ({page}) => {
    await prepareRoute(page, {name: "duo-about", path: "/about", viewport});
    await page.evaluate(() => {
      document.documentElement.style.setProperty("--safe-area-inset-right", "84px");
      document.documentElement.style.setProperty("--safe-area-inset-top", "24px");
    });
    const background = page.locator(".about-page-background");
    const box = (await background.boundingBox())!;
    expect(box.y).toBeCloseTo(0, 0);
    expect(box.x + box.width).toBeCloseTo(viewport.width, 0);
    const content = (await page.locator(".about-page").boundingBox())!;
    expect(content.x + content.width).toBeLessThanOrEqual(viewport.width - 84);
    await expect(page).toHaveScreenshot(`duo-about-${viewport.width}.png`);
    const carousel = page.locator(".carousel-container");
    await carousel.scrollIntoViewIfNeeded();
    const carouselBox = (await carousel.boundingBox())!;
    expect(carouselBox.x).toBeGreaterThanOrEqual(content.x);
    expect(carouselBox.x + carouselBox.width).toBeLessThanOrEqual(content.x + content.width);
    if (viewport.width > 768) {
      const rail = (await page.locator(".nav-rail").boundingBox())!;
      expect(carouselBox.x).toBeGreaterThanOrEqual(rail.x + rail.width);
    }
    await expect(page).toHaveScreenshot(`duo-carousel-${viewport.width}.png`);
  });
}

/**
 * UI review tooling. Two entry points share the step runner below:
 * - "UI review capture" (UI_REVIEW_DIR) writes plain screenshots of the
 *   reviewed sections, dialogs, menus and states at fixed breakpoints;
 * - "UI review session" (UI_REVIEW_SESSION) replays a reviewer's own steps.
 * Both reuse the route fixtures above, run on mocked data in a fresh browser
 * context, and never compare against baselines.
 */
const uiReviewViewports = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 820, height: 1180 },
  mobile: { width: 390, height: 844 },
} as const;
type UiReviewViewport = keyof typeof uiReviewViewports;

type ReviewTarget =
  | { text: string; exact?: boolean }
  | { role: Parameters<Page["getByRole"]>[0]; name?: string; exact?: boolean }
  | { label: string }
  | { placeholder: string }
  | { css: string };

type ReviewStep =
  | { action: "goto"; path: string }
  | { action: "click" | "hover"; target: ReviewTarget; index?: number }
  | { action: "fill"; target: ReviewTarget; value: string; index?: number }
  | { action: "press"; key: string }
  | { action: "scroll"; y?: number; target?: ReviewTarget }
  | { action: "swipe"; target?: ReviewTarget; dx?: number; dy: number }
  | { action: "wait"; ms: number }
  | { action: "viewport"; width: number; height: number }
  | { action: "back" }
  | { action: "network"; mode: "online" | "offline" | "slow" }
  | { action: "geolocation"; mode: "allow" | "deny" }
  | { action: "emulate"; reducedMotion?: "reduce" | "no-preference"; colorScheme?: "dark" | "light" }
  | { action: "textScale"; percent: number }
  | { action: "screenshot"; name: string; fullPage?: boolean }
  | { action: "snapshot"; name: string }
  | { action: "axe"; name: string };

interface ReviewSession {
  fixture: string;
  viewport?: UiReviewViewport | { width: number; height: number };
  signedIn?: boolean;
  /** Location permission from the start: allowed (in Zürich) or denied. */
  geolocation?: "allow" | "deny";
  /** Records a video of the whole run as `session.webm`. */
  video?: boolean;
  out: string;
  steps: ReviewStep[];
}

function reviewLocator(page: Page, target: ReviewTarget, index = 0): Locator {
  let locator: Locator;
  if ("text" in target) locator = page.getByText(target.text, { exact: target.exact ?? false });
  else if ("role" in target) {
    locator = page.getByRole(target.role, target.name ? { name: target.name, exact: target.exact ?? false } : {});
  }
  else if ("label" in target) locator = page.getByLabel(target.label);
  else if ("placeholder" in target) locator = page.getByPlaceholder(target.placeholder);
  else locator = page.locator(target.css);
  return locator.nth(index);
}

const hideAppCheckStatus = ".app-check-status { display: none !important; }";
const zurichLocation = { latitude: 47.3769, longitude: 8.5417, accuracy: 20 };

async function setReviewGeolocation(page: Page, mode: "allow" | "deny"): Promise<void> {
  const context = page.context();
  await context.clearPermissions();
  if (mode === "allow") {
    await context.grantPermissions(["geolocation"]);
    await context.setGeolocation(zurichLocation);
  }
}

/** Names the dialogs, sheets and menus open right now, for logs and coverage. */
async function openOverlays(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const text = (element: Element | null) =>
      (element?.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 60);
    const found: string[] = [];
    for (const dialog of document.querySelectorAll(".mat-mdc-dialog-container")) {
      const label = dialog.getAttribute("aria-label")
        || text(dialog.querySelector("[mat-dialog-title], .mat-mdc-dialog-title, h1, h2, h3"));
      found.push(`dialog: ${label || "(untitled)"}`);
    }
    for (const sheet of document.querySelectorAll(".mat-bottom-sheet-container")) {
      found.push(`bottom sheet: ${text(sheet.querySelector("h1, h2, h3")) || "(untitled)"}`);
    }
    for (const menu of document.querySelectorAll(".mat-mdc-menu-panel")) {
      const items = [...menu.querySelectorAll("[mat-menu-item], .mat-mdc-menu-item")]
        .slice(0, 3).map((item) => text(item)).join(" | ");
      found.push(`menu: ${items || "(empty)"}`);
    }
    for (const panel of document.querySelectorAll(".mat-mdc-select-panel, .mat-mdc-autocomplete-panel")) {
      found.push(`list: ${text(panel).slice(0, 40)}`);
    }
    for (const launcher of document.querySelectorAll(".fab-menu__launcher[aria-expanded='true']")) {
      const actions = launcher.closest(".fab-menu")?.querySelectorAll(".fab-menu__action") ?? [];
      found.push(`fab menu: ${[...actions].map((action) => action.getAttribute("aria-label") || text(action)).join(" | ")}`);
    }
    if (document.querySelector(".mat-datepicker-content")) found.push("date picker");
    // Inline panels that work like dialogs.
    if (document.querySelector(".event-report-panel")) found.push("panel: event report");
    for (const snack of document.querySelectorAll(".mat-mdc-snack-bar-label")) {
      found.push(`snackbar: ${text(snack)}`);
    }
    return found;
  });
}

interface AxeSummary {
  violations: { id: string; impact: string | null; help: string; nodes: number; targets: string[] }[];
}

/** Runs axe-core (WCAG 2.1 A/AA) on the page; Google's map canvas is left out. */
async function runAxe(page: Page): Promise<AxeSummary> {
  await page.addScriptTag({ path: join(process.cwd(), "node_modules/axe-core/axe.min.js") });
  return page.evaluate(async () => {
    const axe = (window as unknown as {
      axe: { run: (context: unknown, options: unknown) => Promise<{ violations: {
        id: string; impact: string | null; help: string; nodes: { target: unknown[] }[];
      }[] }> };
    }).axe;
    const result = await axe.run(
      { exclude: [[".gm-style"]] },
      { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } },
    );
    return {
      violations: result.violations.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.length,
        targets: violation.nodes.slice(0, 4).map((node) => String(node.target.join(" "))),
      })),
    };
  });
}

/**
 * Runs one review step. Screenshots, snapshots and axe reports are written
 * to `out` with `prefix` in front of their name.
 */
const reviewNetworkSessions = new WeakMap<Page, CDPSession>();

async function runReviewStep(page: Page, step: ReviewStep, out: string, prefix: string): Promise<void> {
  switch (step.action) {
    case "goto":
      await page.goto(step.path.startsWith("/de") ? step.path : `/de${step.path}`, { waitUntil: "domcontentloaded" });
      await page.addStyleTag({ content: hideAppCheckStatus });
      await page.waitForTimeout(1_500);
      break;
    case "click":
      await reviewLocator(page, step.target, step.index).click({ timeout: 10_000 });
      await page.waitForTimeout(800);
      break;
    case "hover":
      await reviewLocator(page, step.target, step.index).hover({ timeout: 10_000 });
      await page.waitForTimeout(400);
      break;
    case "fill":
      await reviewLocator(page, step.target, step.index).fill(step.value, { timeout: 10_000 });
      break;
    case "press":
      await page.keyboard.press(step.key);
      await page.waitForTimeout(300);
      break;
    case "scroll":
      if (step.target) await reviewLocator(page, step.target).scrollIntoViewIfNeeded({ timeout: 10_000 });
      else await page.mouse.wheel(0, step.y ?? 600);
      await page.waitForTimeout(500);
      break;
    case "swipe": {
      // A pointer drag, e.g. to pull a bottom sheet up (negative dy) or down.
      const viewport = page.viewportSize() ?? { width: 390, height: 844 };
      const box = step.target
        ? await reviewLocator(page, step.target).boundingBox({ timeout: 10_000 })
        : null;
      const startX = box ? box.x + box.width / 2 : viewport.width / 2;
      const startY = box ? box.y + Math.min(box.height / 2, 24) : viewport.height / 2;
      await page.mouse.move(startX, startY);
      await page.mouse.down();
      await page.mouse.move(startX + (step.dx ?? 0), startY + step.dy, { steps: 12 });
      await page.mouse.up();
      await page.waitForTimeout(900);
      break;
    }
    case "wait":
      await page.waitForTimeout(Math.min(step.ms, 10_000));
      break;
    case "viewport":
      await page.setViewportSize({ width: step.width, height: step.height });
      await page.waitForTimeout(800);
      break;
    case "back":
      await page.goBack();
      await page.waitForTimeout(1_000);
      break;
    case "network": {
      const context = page.context();
      await context.setOffline(step.mode === "offline");
      // One DevTools session per page: conditions set on an earlier session
      // would otherwise stay in force and keep the page offline.
      let cdp = reviewNetworkSessions.get(page);
      if (!cdp) {
        cdp = await context.newCDPSession(page);
        reviewNetworkSessions.set(page, cdp);
      }
      await cdp.send("Network.emulateNetworkConditions", step.mode === "slow"
        ? { offline: false, latency: 600, downloadThroughput: 40_000, uploadThroughput: 20_000 }
        : { offline: step.mode === "offline", latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await page.waitForTimeout(300);
      break;
    }
    case "geolocation":
      await setReviewGeolocation(page, step.mode);
      break;
    case "emulate":
      await page.emulateMedia({
        ...(step.reducedMotion ? { reducedMotion: step.reducedMotion } : {}),
        ...(step.colorScheme ? { colorScheme: step.colorScheme } : {}),
      });
      await page.waitForTimeout(300);
      break;
    case "textScale":
      // Like a larger browser or system text size: rem-based text grows.
      await page.evaluate((percent) => {
        document.documentElement.style.fontSize = `${percent}%`;
      }, Math.min(Math.max(step.percent, 50), 300));
      await page.waitForTimeout(600);
      break;
    case "screenshot": {
      // A long image cannot show fixed UI where people see it, so the
      // floating navigation and action buttons are left out of it.
      const restoreFloatingUi = step.fullPage ? await hideFloatingUi(page) : null;
      await page.screenshot({ path: `${out}/${prefix}${step.name}.png`, fullPage: step.fullPage ?? false });
      await restoreFloatingUi?.();
      break;
    }
    case "snapshot":
      writeFileSync(
        `${out}/${prefix}${step.name}.aria.yml`,
        (await page.locator("body").ariaSnapshot()).slice(0, 40_000),
      );
      break;
    case "axe":
      writeFileSync(`${out}/${prefix}${step.name}.axe.json`, JSON.stringify(await runAxe(page), null, 2));
      break;
  }
}

interface UiReviewSection {
  section: string;
  /** Route fixture the capture starts from. */
  base: string;
  /** Breakpoints to capture; all three when left out. */
  only?: UiReviewViewport[];
  signedIn?: boolean;
  geolocation?: "allow" | "deny";
  /** Steps that bring the page into the reviewed state, e.g. open a dialog. */
  steps?: ReviewStep[];
  /**
   * "page" grows the image to the document height (long pages); "screen"
   * keeps the viewport, for dialogs, menus, sheets and map screens.
   */
  frame?: "page" | "screen";
}

const uiReviewDir = process.env["UI_REVIEW_DIR"];
/** Optional comma-separated filter for UI_REVIEW_DIR captures, e.g. "dialog-,menu-". */
const uiReviewOnly = process.env["UI_REVIEW_ONLY"]?.split(",").map((value) => value.trim()).filter(Boolean);

const openFirstSpot: ReviewStep[] = [
  { action: "click", target: { css: "app-spot-preview-card" } },
  { action: "wait", ms: 2_500 },
];

const uiReviewSections: UiReviewSection[] = [
  // Pages
  { section: "training", base: "train" },
  { section: "training-signed-out", base: "train-signed-out" },
  { section: "training-check-in", base: "train-check-in-prompt" },
  { section: "own-profile", base: "profile-own" },
  { section: "events-signed-in", base: "events-alain" },
  { section: "map", base: "map", frame: "screen" },
  // Desktop and tablet show results in a side panel; only phones use the sheet.
  { section: "map-sheet-open", base: "map", only: ["mobile"], frame: "screen",
    steps: [{ action: "click", target: { css: "app-bottom-sheet .handle-region" } }, { action: "wait", ms: 1_500 }] },
  { section: "spot-details", base: "map", frame: "screen", steps: openFirstSpot },
  { section: "spot-details-signed-in", base: "map", signedIn: true, frame: "screen", steps: openFirstSpot },
  { section: "events", base: "events" },
  { section: "event-detail", base: "event-detail" },
  { section: "about", base: "about" },
  { section: "support", base: "support" },
  { section: "contact", base: "contact" },
  { section: "sign-in", base: "account" },
  { section: "sign-up", base: "sign-up" },
  { section: "forgot-password", base: "forgot-password" },
  { section: "settings-index", base: "settings-index-mobile", only: ["mobile"] },
  { section: "settings-profile", base: "settings-profile" },
  { section: "settings-account", base: "settings-account" },
  { section: "settings-general", base: "settings-general" },
  { section: "settings-notifications", base: "settings-notifications" },
  ...uiReviewExtraSections(),
];

/**
 * Pages, dialogs, menus and states beyond the main sections. Dialogs, menus
 * and states use phone and desktop only, and keep the screen-sized frame.
 */
function uiReviewExtraSections(): UiReviewSection[] {
  const click = (target: ReviewTarget): ReviewStep => ({ action: "click", target });
  const button = (name: string, exact = false): ReviewStep => click({ role: "button", name, exact });
  const goto = (path: string, ms = 2_500): ReviewStep[] => [{ action: "goto", path }, { action: "wait", ms }];
  const phoneAndDesktop: UiReviewViewport[] = ["mobile", "desktop"];
  const overlay = (section: string, base: string, steps: ReviewStep[], extra: Partial<UiReviewSection> = {}): UiReviewSection =>
    ({ section, base, steps, only: phoneAndDesktop, frame: "screen", ...extra });

  return [
    // More pages
    { section: "notifications", base: "notifications" },
    { section: "leaderboard", base: "profile-own", steps: goto("/leaderboard", 4_000) },
    { section: "training-log", base: "training-log" },
    { section: "training-log-editor", base: "training-log-editor" },
    { section: "training-session-detail", base: "training-session-detail" },
    { section: "event-create", base: "event-create-authoring" },
    { section: "event-suggest", base: "event-suggest-authoring" },
    { section: "event-map", base: "events-alain", frame: "screen", steps: goto("/events/visual-city-jam/map", 4_000) },
    { section: "community", base: "map", frame: "screen", steps: goto("/map/communities/zuerich", 4_000) },
    { section: "public-profile", base: "profile-own", signedIn: true, steps: goto("/u/visual-other-athlete") },
    { section: "spot-edit", base: "map", signedIn: true, frame: "screen",
      steps: [...openFirstSpot, button("Spot bearbeiten"), { action: "wait", ms: 1_500 }] },
    { section: "spot-history", base: "map", frame: "screen", steps: goto("/map/spots/rwi/edits", 4_000) },
    { section: "my-reports", base: "my-reports" },
    { section: "report-outcome", base: "report-outcome" },
    { section: "not-found", base: "not-found" },

    // Dialogs and sheets
    overlay("dialog-spot-review", "map", [...openFirstSpot, button("Spot bewerten")], { signedIn: true }),
    // Report sits in the header's More menu; on phones the sheet opens fully first.
    overlay("dialog-spot-report", "map", [...openFirstSpot, button("Weitere Spot-Aktionen"), click({ role: "menuitem", name: "Melden", exact: true })], { signedIn: true, only: ["desktop"] }),
    overlay("dialog-spot-report", "map", [...openFirstSpot, click({ css: "app-bottom-sheet .handle-region" }), { action: "wait", ms: 1_500 },
      button("Weitere Spot-Aktionen"), click({ role: "menuitem", name: "Melden", exact: true })], { signedIn: true, only: ["mobile"] }),
    overlay("dialog-media-upload", "map", [...openFirstSpot, button("Medien hinzufügen")], { signedIn: true }),
    overlay("dialog-map-filters", "map", [button("Filter", true)]),
    overlay("dialog-location", "map", [button("Standort einschalten")]),
    overlay("dialog-language", "map", [button("Sprache", true)], { only: ["desktop"] }),
    overlay("dialog-event-filters", "events", [button("Filter", true)]),
    overlay("dialog-event-report", "events-alain", [...goto("/events/visual-city-jam"), button("Event melden")]),
    overlay("dialog-followers", "profile-own", [button("12 Follower"), { action: "wait", ms: 1_000 }]),
    overlay("dialog-my-spots", "profile-own", [button("Besuchte Spots"), { action: "wait", ms: 1_500 }]),
    overlay("dialog-discard-changes", "settings-profile", [
      { action: "fill", target: { role: "textbox", name: "Anzeigename" }, value: "Visual Route User 2" },
      button("Konto"),
    ], { only: ["desktop"] }),
    overlay("dialog-date-picker", "settings-profile", [click({ css: "mat-datepicker-toggle button" })]),
    overlay("dialog-training-area", "train", [button("Trainingsgebiet ändern")]),
    overlay("dialog-weather", "train", [button("Wettervorhersage anzeigen")]),
    overlay("dialog-recovery-pause", "recovery-pause-dialog", []),

    // Menus and pickers
    overlay("menu-events-create", "events-alain", [button("Event erstellen")]),
    overlay("menu-profile", "profile-own", [button("Profileinstellungen")]),
    overlay("menu-event-notifications", "events-alain", [...goto("/events/visual-city-jam"), button("Event-Benachrichtigungen")]),
    overlay("menu-navigation-more", "events", [{ action: "viewport", width: 320, height: 700 }, button("Mehr", true)], { only: ["mobile"] }),
    overlay("menu-search", "map", [
      click({ placeholder: "Finde Spots und mehr" }),
      { action: "fill", target: { placeholder: "Finde Spots und mehr" }, value: "Zür" },
      { action: "wait", ms: 2_000 },
    ]),
    overlay("menu-nationality", "settings-profile", [
      { action: "fill", target: { role: "combobox", name: "Nationalität" }, value: "De" },
      { action: "wait", ms: 500 },
    ]),

    // States
    // Fixture pages render at once, so slow down a page that loads live data
    // and open it in the app, as a person would.
    overlay("state-leaderboard-loading", "profile-own", [
      { action: "network", mode: "slow" }, click({ role: "link", name: "Bestenliste" }), { action: "wait", ms: 1_200 },
    ]),
    overlay("state-events-offline", "map", [
      { action: "network", mode: "offline" }, click({ role: "link", name: "Events" }), { action: "wait", ms: 5_000 },
    ]),
    overlay("state-events-empty", "events", goto("/events?region=africa")),
    overlay("state-large-text-events", "events", [{ action: "textScale", percent: 200 }], { only: ["mobile"] }),
    overlay("state-large-text-settings", "settings-general", [{ action: "textScale", percent: 200 }], { only: ["mobile"] }),
    overlay("state-large-text-spot", "map", [...openFirstSpot, { action: "textScale", percent: 200 }], { only: ["mobile"] }),
  ];
}

const needsLiveMaps = "Captures with a map need the real one: set PKSPOT_E2E_LIVE_MAPS=1 (billed).";

/** Waits until a Google map under `scope` shows loaded raster tiles. */
async function mapTilesLoaded(page: Page, scope: string, timeout = 30_000): Promise<boolean> {
  // The stub draws no tiles, and a review of an empty map is worthless.
  if (!liveGoogleMaps) throw new Error(needsLiveMaps);
  try {
    await expect.poll(() => page.evaluate((selector) => {
      const images = [...document.querySelectorAll<HTMLImageElement>(`${selector} .gm-style img`)];
      return images.filter(image => image.complete && image.naturalWidth > 0).length;
    }, scope), { timeout }).toBeGreaterThan(4);
    return true;
  } catch {
    return false;
  }
}

test.describe("UI review capture", () => {
  test.skip(!uiReviewDir, "Set UI_REVIEW_DIR to capture review screenshots.");
  const sections = uiReviewOnly
    ? uiReviewSections.filter(({ section }) => uiReviewOnly.some((prefix) => section.startsWith(prefix)))
    : uiReviewSections;
  for (const { section, base, only, signedIn, geolocation, steps, frame } of sections) {
    for (const [label, viewport] of Object.entries(uiReviewViewports)) {
      if (only && !only.includes(label as UiReviewViewport)) continue;
      test(`capture ${section} ${label}`, async ({ page }) => {
        test.setTimeout(180_000);
        const route = routeVisualCases.find(candidate => candidate.name === base);
        expect(route, `missing route fixture ${base}`).toBeDefined();
        const { assertAlainClearance: _alain, clip: _clip, ...rest } = route!;
        if (geolocation) await setReviewGeolocation(page, geolocation);
        await prepareRoute(page, { ...rest, viewport, ...(signedIn !== undefined ? { signedIn } : {}) });
        // The App Check status only appears in local and screenshot builds.
        await page.addStyleTag({ content: hideAppCheckStatus });
        await page.waitForTimeout(1_000);
        const usesMap = base === "map" || base.startsWith("map-");
        if (usesMap) {
          // Map tiles sometimes stall in the test browser; reload once before giving up.
          if (!(await mapTilesLoaded(page, "body"))) {
            await page.reload();
            await page.addStyleTag({ content: hideAppCheckStatus });
            expect(await mapTilesLoaded(page, "body", 45_000), "map tiles did not load").toBe(true);
          }
        }
        for (const step of steps ?? []) {
          await runReviewStep(page, step, uiReviewDir!, `${section}--${label}-`);
        }
        if (section.startsWith("spot-details")) {
          await expect(page.locator("app-spot-details")).toBeVisible({ timeout: 20_000 });
          // Let the map settle so the selected-spot preview loads its photo too.
          await page.locator(".gm-style app-spot-preview-card img.is-loaded").first()
            .waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
        }
        const isScreen = (frame ?? "page") === "screen";
        if (!isScreen) {
          // Grow the viewport to the document height so fixed navigation stays
          // at the bottom edge instead of floating over the middle of the page.
          const fitToDocument = async () => {
            const height = await page.evaluate(() => document.documentElement.scrollHeight);
            await page.setViewportSize({ width: viewport.width, height: Math.min(Math.max(height, viewport.height), 6_000) });
            await page.waitForTimeout(800);
          };
          if (section === "event-detail") {
            // The event map is deferred until it scrolls into view; bring it in
            // at the normal viewport size and let its tiles load first.
            // It intermittently never initialises in the test browser, so
            // reload a few times rather than show the council an empty box.
            let loaded = false;
            for (let load = 0; load < 4 && !loaded; load++) {
              if (load > 0) {
                await page.reload();
                await page.addStyleTag({ content: hideAppCheckStatus });
              }
              for (let attempt = 0; attempt < 6; attempt++) {
                await page.mouse.wheel(0, 600);
                await page.waitForTimeout(400);
                if (await page.locator(".map-preview").count()) break;
              }
              // The SSR placeholder can linger beside the loaded card for a moment.
              await page.locator(".map-preview").last().scrollIntoViewIfNeeded();
              loaded = await mapTilesLoaded(page, ".map-preview-frame", 25_000);
            }
            expect(loaded, "event map tiles did not load").toBe(true);
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.waitForTimeout(1_000);
          }
          await fitToDocument();
          // Late content can grow the document; measure once more.
          await fitToDocument();
        }
        // The steps may have opened a map on a page that started without one.
        if (!liveGoogleMaps) expect(await page.locator(".gm-style").count(), needsLiveMaps).toBe(0);
        const restoreFloatingUi = isScreen ? null : await hideFloatingUi(page);
        await page.screenshot({
          path: `${uiReviewDir}/${section}--${label}.png`,
          animations: "disabled",
        });
        await restoreFloatingUi?.();
      });
    }
  }
});

const uiReviewSessionFile = process.env["UI_REVIEW_SESSION"];
const uiReviewSession = uiReviewSessionFile
  ? JSON.parse(readFileSync(uiReviewSessionFile, "utf8")) as ReviewSession
  : null;

const sessionViewport = typeof uiReviewSession?.viewport === "object"
  ? uiReviewSession.viewport
  : uiReviewViewports[uiReviewSession?.viewport ?? "desktop"];
// Video needs its own worker, so Playwright only accepts it at file level. It
// applies only while a session that asks for it runs.
if (uiReviewSession?.video) test.use({ video: { mode: "on", size: sessionViewport } });

test.describe("UI review session", () => {
  test.skip(!uiReviewSession, "Set UI_REVIEW_SESSION to run a review session.");

  test("run review session", async ({ page }) => {
    test.setTimeout(600_000);
    const session = uiReviewSession!;
    mkdirSync(session.out, { recursive: true });
    const log: {
      step: number; action: string; ok: boolean; note?: string; url?: string; overlays?: string[];
    }[] = [];
    // Errors the page reports while the reviewer works, e.g. failed loads.
    const consoleErrors: { step: number; text: string }[] = [];
    let currentStep = -1;
    page.on("console", (message) => {
      if (message.type() === "error" && consoleErrors.length < 200) {
        consoleErrors.push({ step: currentStep, text: message.text().slice(0, 300) });
      }
    });
    page.on("pageerror", (error) => {
      if (consoleErrors.length < 200) consoleErrors.push({ step: currentStep, text: `Uncaught: ${error.message.slice(0, 300)}` });
    });
    const writeLog = () => writeFileSync(
      `${session.out}/log.json`,
      JSON.stringify({
        fixture: session.fixture,
        viewport: session.viewport ?? "desktop",
        // The stub map has no tiles; a reviewer must not report that as a fault.
        googleMaps: googleMapsMode,
        steps: log,
        consoleErrors,
        // Writes to the live backend are blocked so a review never files real
        // reports or messages; they fail as if the network were down.
        blockedWrites: blockedProductionRequests.get(page) ?? [],
      }, null, 2),
    );

    const route = routeVisualCases.find(candidate => candidate.name === session.fixture);
    if (!route) {
      log.push({ step: -1, action: "fixture", ok: false, note: `Unknown fixture "${session.fixture}". Known: ${routeVisualCases.map(c => c.name).join(", ")}` });
      writeLog();
      return;
    }
    const { assertAlainClearance: _alain, clip: _clip, ...rest } = route;
    if (session.geolocation) await setReviewGeolocation(page, session.geolocation);
    await prepareRoute(page, { ...rest, flowingTime: true, viewport: sessionViewport, ...(session.signedIn !== undefined ? { signedIn: session.signedIn } : {}) });
    await page.addStyleTag({ content: hideAppCheckStatus });
    await page.waitForTimeout(1_000);
    log.push({ step: -1, action: "fixture", ok: true, url: page.url(), overlays: await openOverlays(page) });

    for (const [index, step] of session.steps.entries()) {
      currentStep = index;
      const prefix = `${String(index).padStart(2, "0")}-`;
      try {
        await runReviewStep(page, step, session.out, prefix);
        const overlays = await openOverlays(page).catch(() => []);
        log.push({ step: index, action: step.action, ok: true, url: page.url(), ...(overlays.length ? { overlays } : {}) });
      } catch (error) {
        log.push({ step: index, action: step.action, ok: false, note: String(error).split("\n")[0], url: page.url() });
        await page.screenshot({ path: `${session.out}/${prefix}failed.png` }).catch(() => undefined);
      }
      writeLog();
    }
    writeLog();
    if (session.video) {
      const video = page.video();
      await page.close();
      await video?.saveAs(`${session.out}/session.webm`);
    }
  });
});
