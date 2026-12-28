const RELOAD_DELAY_MS = 5_000;

type StartWindow = Pick<Window, "location" | "performance" | "navigator" | "fetch" | "setTimeout">;

/** Chromium, Firefox and Safari each word a failed `import()` differently. */
function isModuleLoadError(error: unknown): boolean {
  return error instanceof Error &&
    /dynamically imported module|importing a module script failed/iu.test(error.message);
}

/**
 * While a new version is deployed, a page can briefly name bundles that the
 * visitor's nearest server does not have yet. The browser never asks for a
 * failed module again, so the page would stay as the server rendered it, with
 * buttons that do nothing. Reloading once fixes that.
 *
 * A page that was already reloaded is left alone. The browser knows that
 * itself: a framed page may store nothing before the visitor loads it.
 */
export async function recoverFromFailedStart(
  error: unknown,
  win: StartWindow = window,
): Promise<void> {
  console.error(error);
  if (!isModuleLoadError(error)) return;
  const [navigation] = win.performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  if (!navigation || navigation.type === "reload") return;

  await new Promise<void>((resolve) => win.setTimeout(resolve, RELOAD_DELAY_MS));
  if (!win.navigator.onLine) return;
  try {
    // Without a connection, a reload would replace a readable page with an error.
    const response = await win.fetch(win.location.href, { method: "HEAD", cache: "no-store" });
    if (response.ok) win.location.reload();
  } catch {
    // Still offline: keep the server-rendered page.
  }
}
