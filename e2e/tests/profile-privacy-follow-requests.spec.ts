import { mkdirSync } from "node:fs";
import { expect, test } from "../fixtures/test-base";
import {
  createEmulatorUser,
  enableFirebaseEmulatorsForPage,
  firebaseEmulatorE2eEnabled,
  resetFirebaseEmulators,
  seedDeclaredAdult,
  seedAuthenticatedFirestoreDocument,
  signInThroughAccount,
  type CreatedEmulatorUser,
} from "../fixtures/firebase-emulators";


/**
 * The baselines come from macOS, while CI renders on Ubuntu with different
 * font antialiasing (491 of the action row's ~12,000 pixels). The global
 * limit of 100 pixels would win over a ratio, so raise the pixel limit here.
 * These shots guard the button layout, which the bounding-box checks below
 * also cover.
 */
const FONT_RENDERING_MAX_DIFF_PIXELS = 750;
const screenshotDir = "output/playwright";
/** Requests that carry the app's Firestore writes (WebChannel, POST). */
const FIRESTORE_WRITE_CHANNEL = /\/google\.firestore\.v1\.Firestore\/Write\/channel/u;

test.describe("profile privacy follow request workflows", () => {
  test.describe.configure({ mode: "serial" });

  let owner: CreatedEmulatorUser;
  let requester: CreatedEmulatorUser;

  test.beforeEach(async ({ page, request }, testInfo) => {
    test.skip(
      testInfo.project.name !== "chromium",
      "Profile privacy workflows run once in Chromium.",
    );
    test.skip(
      !firebaseEmulatorE2eEnabled(),
      "Set E2E_FIREBASE_EMULATORS=1 and run Firebase Auth/Firestore emulators.",
    );

    mkdirSync(screenshotDir, { recursive: true });
    await resetFirebaseEmulators(request);

    owner = await createEmulatorUser(request, {
      email: "e2e-private-owner@example.test",
      password: "correct-horse-battery-staple",
      displayName: "E2E Private Coach",
    });
    requester = await createEmulatorUser(request, {
      email: "e2e-follow-requester@example.test",
      password: "correct-horse-battery-staple",
      displayName: "E2E Requester",
    });

    await seedAuthenticatedFirestoreDocument(request, `users/${owner.uid}`, {
      display_name: owner.displayName,
      biography: "Private profile fixture for follow request review.",
      account_privacy: "private",
      profile_visibility: "mutuals",
      verified_email: true,
    }, owner.idToken);
    await seedAuthenticatedFirestoreDocument(request, `users/${requester.uid}`, {
      display_name: requester.displayName,
      account_privacy: "public",
      profile_visibility: "public",
      verified_email: true,
    }, requester.idToken);
    await seedDeclaredAdult(request, owner.uid);
    await seedDeclaredAdult(request, requester.uid);

    await enableFirebaseEmulatorsForPage(page);
  });

  test("requester sees a stable follow request loading state", async ({
    page,
  }) => {
    await signInThroughAccount(page, requester, `/u/${owner.uid}`);
    await page.setViewportSize({ width: 390, height: 844 });

    const profile = page.locator("app-profile-page");
    await expect(profile.locator(".profile-overview__card")).toBeVisible({
      timeout: 30_000,
    });
    await page.locator("#app-splash-screen").waitFor({ state: "detached" });
    await expect(profile).toContainText(owner.displayName);

    await page.screenshot({
      path: `${screenshotDir}/profile-phase2-requester-before.png`,
      fullPage: true,
    });

    const actions = profile.locator(".profile-overview__actions");
    const followButton = profile.getByTestId("follow-action");
    await expect(followButton).toContainText(/Request follow|Folgeanfrage senden/u);
    await expect(actions).toHaveScreenshot("profile-follow-action-ready.png", {
      animations: "disabled",
      maxDiffPixels: FONT_RENDERING_MAX_DIFF_PIXELS,
    });

    // Hold the follow request on its way to Firestore until the loading
    // state is checked. Slowing the whole network does not do this: the app
    // saves the account language after sign-in, so the write stream is
    // already open and Firestore confirms the next write at once.
    let releaseFollowRequest: () => void = () => undefined;
    const followRequestHeld = new Promise<void>((resolve) => {
      releaseFollowRequest = resolve;
    });
    await page.route(FIRESTORE_WRITE_CHANNEL, async (route) => {
      if (route.request().method() === "POST") await followRequestHeld;
      await route.continue();
    });
    await followButton.click();
    const spinner = followButton.locator("mat-spinner");
    await expect(spinner).toBeVisible();
    await expect(actions).toHaveScreenshot("profile-follow-action-loading.png", {
      animations: "disabled",
      maxDiffPixels: FONT_RENDERING_MAX_DIFF_PIXELS,
    });

    const [buttonBox, spinnerBox] = await Promise.all([
      followButton.boundingBox(),
      spinner.boundingBox(),
    ]);
    expect(buttonBox).not.toBeNull();
    expect(spinnerBox).not.toBeNull();
    expect(Math.abs(
      buttonBox!.x + buttonBox!.width / 2 -
        (spinnerBox!.x + spinnerBox!.width / 2),
    )).toBeLessThanOrEqual(1);
    expect(Math.abs(
      buttonBox!.y + buttonBox!.height / 2 -
        (spinnerBox!.y + spinnerBox!.height / 2),
    )).toBeLessThanOrEqual(1);

    releaseFollowRequest();
    await expect(followButton).toContainText(/Requested|Angefragt/u);
    await expect(spinner).toBeHidden();
  });

  test("requester can send a follow request", async ({ page }) => {
    await signInThroughAccount(page, requester, `/u/${owner.uid}`);
    await page.setViewportSize({ width: 390, height: 844 });

    const profile = page.locator("app-profile-page");
    await expect(profile.locator(".profile-overview__card")).toBeVisible({
      timeout: 30_000,
    });
    await page.locator("#app-splash-screen").waitFor({ state: "detached" });

    const actions = profile.locator(".profile-overview__actions");
    const followButton = profile.getByTestId("follow-action");
    await expect(followButton).toContainText(/Request follow|Folgeanfrage senden/u);
    await followButton.click();

    await expect(followButton).toContainText(/Requested|Angefragt/u);
    await expect(followButton).toHaveAttribute("aria-busy", "false");
    await expect(followButton.locator("mat-spinner")).toBeHidden();
    // Following confirms the request and offers notifications in one inline
    // snackbar that leaves the profile usable, rather than interrupting with
    // the full opt-in dialog.
    await expect(page.locator("app-notification-opt-in-dialog")).toHaveCount(0);
    const notificationPrompt = page.locator("mat-snack-bar-container", {
      hasText: /Follow request sent\. Get notified|Folgeanfrage gesendet\. Über Follows/u,
    });
    await expect(notificationPrompt).toBeVisible();
    await expect(
      notificationPrompt.getByRole("button", { name: /Notify me|Benachrichtigen/u }),
    ).toBeVisible();
    await expect(followButton).toContainText(/Requested|Angefragt/u);
    await expect(actions).toHaveScreenshot("profile-follow-action-requested.png", {
      animations: "disabled",
      maxDiffPixels: FONT_RENDERING_MAX_DIFF_PIXELS,
    });

    await page.screenshot({
      path: `${screenshotDir}/profile-phase2-requester-requested.png`,
      fullPage: true,
    });
  });

  test("profile owner can view and approve a pending follow request", async ({
    page,
    request,
  }) => {
    await seedAuthenticatedFirestoreDocument(
      request,
      `users/${owner.uid}/follow_requests/${requester.uid}`,
      {
        display_name: requester.displayName,
        requested_at: new Date("2026-01-01T12:00:00.000Z"),
        requested_at_raw_ms: 1767268800000,
      },
      requester.idToken,
    );

    await page.setViewportSize({ width: 1024, height: 900 });
    await signInThroughAccount(page, owner, `/u/${owner.uid}`);

    const profile = page.locator("app-profile-page");
    await expect(profile.locator(".profile-overview__card")).toBeVisible({
      timeout: 30_000,
    });
    await page.locator("#app-splash-screen").waitFor({ state: "detached" });
    await expect(profile).toContainText(/Follow requests|Folgeanfragen/u);
    await expect(profile).toContainText(requester.displayName);
    const profileLink = profile.getByTestId("follow-request-profile");
    await expect(
      profileLink,
    ).toHaveAttribute("href", new RegExp(`/u/${requester.uid}$`));

    await page.screenshot({
      path: `${screenshotDir}/profile-phase2-owner-requests.png`,
      fullPage: true,
    });

    await profileLink.click();
    await expect(page).toHaveURL(new RegExp(`/u/${requester.uid}$`));
    const requesterProfile = page.locator("app-profile-page");
    const followButton = requesterProfile.getByTestId("follow-action");
    await expect(followButton).toContainText(
      /Accept follow request|Folgeanfrage annehmen/u,
    );

    await followButton.click();
    // Accepting lets them follow me; it does not make me follow them, so the
    // button offers to follow back.
    await expect(followButton).toHaveText(/^\s*(Follow|Folgen)\s*$/u);

    await page.goBack();
    // With nothing left to review, the follow requests card goes away and the
    // approved requester counts as a follower. A Cloud Function counts the
    // followers, and its first run in the Functions emulator waits behind
    // the cold starts of the other follow triggers, so give it time.
    await expect(profile.getByRole("button", { name: /^1 (Follower|Followers)$/u }))
      .toBeVisible({ timeout: 30_000 });
    await expect(profile).not.toContainText(/Follow requests|Folgeanfragen/u);
  });
});
