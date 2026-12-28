import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recoverFromFailedStart } from "./recover-failed-start";

const CHROMIUM = new TypeError("Failed to fetch dynamically imported module: https://pkspot.app/de/chunk-A.js");

describe("recoverFromFailedStart", () => {
  const reload = vi.fn();
  const fetch = vi.fn();
  const recover = async (error: unknown, type = "navigate", onLine = true) => {
    const done = recoverFromFailedStart(error, {
      location: { href: "https://pkspot.app/de/map", reload },
      performance: { getEntriesByType: () => [{ type }] },
      navigator: { onLine },
      fetch,
      setTimeout: globalThis.setTimeout,
    } as unknown as Parameters<typeof recoverFromFailedStart>[1]);
    await vi.runAllTimersAsync();
    await done;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
    reload.mockReset();
    fetch.mockReset().mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    CHROMIUM,
    new TypeError("error loading dynamically imported module: https://pkspot.app/de/chunk-A.js"),
    new TypeError("Importing a module script failed."),
  ])("reloads once when a bundle is missing: %s", async (error) => {
    await recover(error);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload a page that was already reloaded", async () => {
    await recover(CHROMIUM, "reload");
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the server-rendered page without a connection", async () => {
    await recover(CHROMIUM, "navigate", false);
    fetch.mockRejectedValue(new TypeError("Failed to fetch"));
    await recover(CHROMIUM);
    fetch.mockResolvedValue({ ok: false });
    await recover(CHROMIUM);
    expect(reload).not.toHaveBeenCalled();
  });

  it("only logs other errors", async () => {
    await recover(new Error("NG0201"));
    expect(console.error).toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });
});
