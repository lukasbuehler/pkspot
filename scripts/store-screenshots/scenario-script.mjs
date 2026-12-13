// The inline script the screenshot SSR server puts at the top of every page
// while the iOS Simulator captures a scenario. It does in the app's web view
// what render-store-screenshots.mjs does with Playwright: seed fixtures and
// local storage, fix the clock, hide what the store art never shows, then wait
// for the route, open its sheet and report back so the Simulator screenshot
// shows a settled page.

/**
 * @param {object} scenario
 * @param {string} scenario.id Unique per run, so a late report of an older scenario is ignored.
 * @param {Record<string, unknown>} scenario.globals Fixture globals, as Playwright's init scripts set them.
 * @param {Record<string, unknown>} scenario.localStorage Seeds; objects are stored as JSON.
 * @param {string | null} scenario.fixedTime ISO time the clock starts at, or null for the real time.
 * @param {string} scenario.css Styles added once the document exists.
 * @param {object} scenario.capture The capture from config.json (waitForSelector, settleMs, …).
 */
export function buildScenarioScript({ id, globals, localStorage, fixedTime, css, capture }) {
  const steps = {
    waitForSelector: capture.waitForSelector ?? null,
    settleMs: capture.settleMs ?? 800,
    cssAfterLoad: capture.cssAfterLoad ?? "",
    expandSheet: capture.expandSheet === true,
    scrollToSelector: capture.scrollToSelector ?? null,
    openSelectors: capture.openSelectors ?? [],
    dismissSelectors: capture.dismissSelectors ?? [],
    cssBeforeScreenshot: capture.cssBeforeScreenshot ?? "",
  };
  const payload = JSON.stringify({ id, globals, localStorage, fixedTime, css, steps });
  return `(${runScenario.toString()})(${payload});`;
}

// Runs in the page. Kept free of outside references: it is serialized.
function runScenario({ id, globals, localStorage: seeds, fixedTime, css, steps }) {
  // Errors go back with the report: the Simulator shows no browser console.
  const errors = [];
  const consoleError = console.error.bind(console);
  console.error = (...values) => {
    errors.push(values.map((value) => value?.stack ?? value?.message ?? String(value)).join(" ").slice(0, 500));
    consoleError(...values);
  };
  addEventListener("error", (event) => errors.push(String(event.message)));
  addEventListener("unhandledrejection", (event) => errors.push(String(event.reason?.message ?? event.reason)));
  Object.assign(globalThis, globals);
  for (const [key, value] of Object.entries(seeds)) {
    localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  }

  if (fixedTime) {
    // The clock starts at the fixed time and keeps running, so timers and
    // "time ago" labels behave as on a phone.
    const RealDate = Date;
    const offset = new RealDate(fixedTime).getTime() - RealDate.now();
    const now = () => RealDate.now() + offset;
    function FixedDate(...args) {
      if (!new.target) return new RealDate(now()).toString();
      return args.length > 0 ? new RealDate(...args) : new RealDate(now());
    }
    Object.setPrototypeOf(FixedDate, RealDate);
    FixedDate.prototype = RealDate.prototype;
    FixedDate.now = now;
    FixedDate.parse = RealDate.parse;
    FixedDate.UTC = RealDate.UTC;
    globalThis.Date = FixedDate;
  }

  const addStyle = (text) => {
    if (!text) return;
    const style = document.createElement("style");
    style.textContent = text;
    (document.head ?? document.documentElement).append(style);
  };
  addStyle(css);

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isVisible = (element) => {
    if (!element) return false;
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
  };
  const waitFor = async (test, label, timeoutMs = 30_000) => {
    const start = performance.now();
    while (!test()) {
      if (performance.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${label}`);
      await sleep(200);
    }
  };
  const report = (body) => fetch("/__store-screenshot/ready", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, ...body }),
  }).catch(() => {});

  const settle = async () => {
    if (steps.waitForSelector) {
      await waitFor(() => isVisible(document.querySelector(steps.waitForSelector)), steps.waitForSelector);
    }
    // Layout changes such as hiding the side panel stop the map from loading
    // markers when they apply before the first load.
    addStyle(steps.cssAfterLoad);
    await sleep(steps.settleMs);
    if (steps.expandSheet) {
      const handle = document.querySelector("app-bottom-sheet .handle-region");
      if (isVisible(handle)) {
        // Routes may already open their sheet; never blindly toggle it closed.
        // A tap moves the sheet one stop up, and a sheet with a half stop
        // needs two taps from its peek.
        for (let tap = 0; tap < 2 && handle.getBoundingClientRect().y > innerHeight * 0.4; tap += 1) {
          handle.click();
          await sleep(900);
        }
        await waitFor(() => handle.getBoundingClientRect().top < innerHeight * 0.4, "the open sheet");
        await sleep(500);
      }
    }
    for (const selector of steps.openSelectors) {
      document.querySelector(selector)?.click();
      await sleep(500);
    }
    if (steps.scrollToSelector) {
      const target = document.querySelector(steps.scrollToSelector);
      const clearance = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--safe-area-inset-top")) || 0;
      target.scrollIntoView({ block: "start", behavior: "instant" });
      let parent = target.parentElement;
      while (parent && !(parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))) {
        parent = parent.parentElement;
      }
      if (parent) parent.scrollTop -= clearance;
      else window.scrollBy({ top: -clearance, behavior: "instant" });
      await sleep(400);
    }
    for (const selector of steps.dismissSelectors) {
      const button = document.querySelector(selector);
      if (isVisible(button)) button.click();
    }
    await waitFor(() => !document.querySelector("mat-snack-bar-container"), "snack bars to close", 15_000);
    await document.fonts.ready;
    if (globalThis.__PKSPOT_SCREENSHOT_EXCLUDE_LINKED_GOOGLE_PLACES__ &&
        document.querySelector("app-spot-details app-google-place-preview")) {
      throw new Error("Linked Google Place preview is still present. Rebuild the screenshot bundle.");
    }
    addStyle(steps.cssBeforeScreenshot);
    await sleep(steps.cssBeforeScreenshot ? 500 : 0);
    // Two frames, so the last style change is on screen before the screenshot.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };

  const start = () => settle().then(
    () => report({ ok: true, width: innerWidth, height: innerHeight, errors: errors.slice(-20) }),
    (error) => report({ ok: false, error: String(error?.message ?? error), errors: errors.slice(-20), text: document.body?.innerText?.slice(0, 2000) }),
  );
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
}
