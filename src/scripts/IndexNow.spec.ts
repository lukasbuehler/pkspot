// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  INDEXNOW_BATCH_SIZE,
  INDEXNOW_ENDPOINT,
  INDEXNOW_KEY,
  INDEXNOW_KEY_LOCATION,
  StorageSitemapManifestStore,
  buildLocalizedIndexNowUrls,
  buildPageFingerprint,
  createSitemapManifest,
  diffSitemapManifests,
  parseSitemapManifest,
  submitUrlsToIndexNow,
  syncIndexNowWithManifest,
  type SitemapManifest,
  type SitemapManifestStore,
} from "../../functions/src/indexNow";
import { BASE_URL, SUPPORTED_LOCALES } from "../../functions/src/sitemapXml";

function memoryManifestStore(initial: SitemapManifest | null = null) {
  let current = initial;
  const saved: SitemapManifest[] = [];
  const store: SitemapManifestStore = {
    load: async () => current,
    save: async (manifest) => {
      current = manifest;
      saved.push(manifest);
    },
  };
  return { store, saved, getCurrent: () => current };
}

describe("indexNow", () => {
  it("builds one URL per localized public route", () => {
    const urls = buildLocalizedIndexNowUrls("/map/spots/spot-dame-du-lac");

    expect(urls).toEqual(
      SUPPORTED_LOCALES.map(
        (locale) => `${BASE_URL}/${locale}/map/spots/spot-dame-du-lac`
      )
    );
    expect(urls).not.toContain(
      `${BASE_URL}/de-CH/map/spots/spot-dame-du-lac`
    );
  });

  it("uses a root key file location matching the submitted key", () => {
    expect(INDEXNOW_KEY).toMatch(/^[a-f0-9]{32}$/u);
    expect(INDEXNOW_KEY_LOCATION).toBe(`${BASE_URL}/${INDEXNOW_KEY}.txt`);
  });

  it("diffs only added, changed, and removed pages across manifests", () => {
    const locales = ["en", "de"];
    const previous = createSitemapManifest(
      {
        "/map": "",
        "/map/spots/unchanged": "2026-01-01T00:00:00.000Z",
        "/map/spots/edited": "2026-01-01T00:00:00.000Z",
        "/map/spots/deleted": "2026-01-01T00:00:00.000Z",
      },
      locales
    );
    const current = createSitemapManifest(
      {
        "/map": "",
        "/map/spots/unchanged": "2026-01-01T00:00:00.000Z",
        "/map/spots/edited": "2026-02-01T12:00:00.000Z",
        "/map/spots/added": "2026-02-01T12:00:00.000Z",
      },
      locales
    );

    const diff = diffSitemapManifests(previous, current);
    expect(diff.addedPages).toBe(1);
    expect(diff.changedPages).toBe(1);
    expect(diff.removedPages).toBe(1);
    expect(diff.addedLocales).toEqual([]);
    expect(diff.removedLocales).toEqual([]);
    expect(diff.urls.sort()).toEqual(
      [
        `${BASE_URL}/en/map/spots/edited`,
        `${BASE_URL}/de/map/spots/edited`,
        `${BASE_URL}/en/map/spots/added`,
        `${BASE_URL}/de/map/spots/added`,
        `${BASE_URL}/en/map/spots/deleted`,
        `${BASE_URL}/de/map/spots/deleted`,
      ].sort()
    );
  });

  it("submits only newly added or removed locale URLs for unchanged pages", () => {
    const previous = createSitemapManifest(
      {
        "/map": "",
        "/map/spots/imax": "2026-01-01T00:00:00.000Z",
      },
      ["en", "de", "de-CH"]
    );
    const current = createSitemapManifest(
      {
        "/map": "",
        "/map/spots/imax": "2026-01-01T00:00:00.000Z",
      },
      ["en", "de", "pt"]
    );

    const diff = diffSitemapManifests(previous, current);
    expect(diff.addedPages).toBe(0);
    expect(diff.changedPages).toBe(0);
    expect(diff.removedPages).toBe(0);
    expect(diff.addedLocales).toEqual(["pt"]);
    expect(diff.removedLocales).toEqual(["de-CH"]);
    expect(diff.urls.sort()).toEqual(
      [
        `${BASE_URL}/pt/map`,
        `${BASE_URL}/de-CH/map`,
        `${BASE_URL}/pt/map/spots/imax`,
        `${BASE_URL}/de-CH/map/spots/imax`,
      ].sort()
    );
  });

  it("initializes baseline on first run without hammering IndexNow", async () => {
    const { store, saved } = memoryManifestStore(null);
    const submit = vi.fn(async () => undefined);
    const manifest = createSitemapManifest(
      { "/map": "", "/map/spots/imax": "2026-01-01T00:00:00.000Z" },
      ["en", "de"]
    );

    const result = await syncIndexNowWithManifest(store, manifest, submit);

    expect(result.mode).toBe("baseline_initialized");
    expect(result.submittedUrls).toBe(0);
    expect(submit).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual(manifest);
  });

  it("skips submission and manifest write when nothing changed", async () => {
    const manifest = createSitemapManifest(
      { "/map": "", "/map/spots/imax": "2026-01-01T00:00:00.000Z" },
      ["en", "de"]
    );
    const { store, saved } = memoryManifestStore(manifest);
    const submit = vi.fn(async () => undefined);

    const result = await syncIndexNowWithManifest(store, manifest, submit);

    expect(result.mode).toBe("unchanged");
    expect(result.submittedUrls).toBe(0);
    expect(submit).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("keeps the previous manifest when IndexNow submission fails so the next run retries", async () => {
    const previous = createSitemapManifest(
      { "/map/spots/a": "2026-01-01T00:00:00.000Z" },
      ["en"]
    );
    const next = createSitemapManifest(
      {
        "/map/spots/a": "2026-01-01T00:00:00.000Z",
        "/map/spots/b": "2026-02-01T00:00:00.000Z",
      },
      ["en"]
    );
    const { store, saved, getCurrent } = memoryManifestStore(previous);
    const failingSubmit = vi.fn(async () => {
      throw new Error("IndexNow 503");
    });

    await expect(
      syncIndexNowWithManifest(store, next, failingSubmit)
    ).rejects.toThrow("IndexNow 503");
    // Pre-submit write-ahead intent was persisted so uncertain transitions are reconciled.
    expect(saved).toHaveLength(1);
    expect(getCurrent()?.inFlightLocalePages).toEqual({
      en: { "/map/spots/b": "2026-02-01T00:00:00.000Z" },
    });

    const succeedingSubmit = vi.fn(async () => undefined);
    const retry = await syncIndexNowWithManifest(store, next, succeedingSubmit);
    expect(retry.mode).toBe("submitted");
    expect(retry.submittedUrls).toBe(1);
    expect(succeedingSubmit).toHaveBeenCalledWith([`${BASE_URL}/en/map/spots/b`]);
    expect(getCurrent()).toEqual(next);
    expect(getCurrent()?.inFlightLocalePages).toBeUndefined();
  });

  it("reconciles rolled-back transitions after a post-submit Storage save failure", async () => {
    const base = createSitemapManifest({ "/map": "" }, ["en"]);
    const active = createSitemapManifest(
      { "/map": "", "/u/new-user": "updated" },
      ["en"]
    );
    let stored: SitemapManifest | null = base;
    let saveCalls = 0;
    const flakyStore: SitemapManifestStore = {
      load: async () => stored,
      save: async (manifest) => {
        saveCalls += 1;
        if (saveCalls === 2) {
          throw new Error("storage error on final save");
        }
        stored = manifest;
      },
    };
    const submittedRun1: string[][] = [];
    await expect(
      syncIndexNowWithManifest(flakyStore, active, async (urls) => {
        submittedRun1.push(urls);
      })
    ).rejects.toThrow("storage error on final save");

    // IndexNow received the addition, and the pre-submit WAL recorded it.
    expect(submittedRun1).toEqual([[`${BASE_URL}/en/u/new-user`]]);
    expect(stored?.inFlightLocalePages).toEqual({
      en: { "/u/new-user": "updated" },
    });

    // Before the next run, the user opts out (reverting to `base`).
    const submittedRun2: string[][] = [];
    const retry = await syncIndexNowWithManifest(
      flakyStore,
      base,
      async (urls) => {
        submittedRun2.push(urls);
      }
    );
    expect(retry.mode).toBe("submitted");
    expect(retry.removedPages).toBe(1);
    expect(submittedRun2).toEqual([[`${BASE_URL}/en/u/new-user`]]);
    expect(stored).toEqual(base);
    expect(stored?.inFlightLocalePages).toBeUndefined();
  });

  it("checkpoints acknowledged batches when a later batch fails so removed URLs are still reported", async () => {
    const previous = createSitemapManifest(
      { "/map/spots/existing": "2026-01-01T00:00:00.000Z" },
      ["en", "de"]
    );
    const next = createSitemapManifest(
      {
        "/map/spots/existing": "2026-01-01T00:00:00.000Z",
        "/map/spots/added-1": "2026-02-01T00:00:00.000Z",
        "/map/spots/added-2": "2026-02-01T00:00:00.000Z",
      },
      ["en", "de"]
    );
    const { store, getCurrent } = memoryManifestStore(previous);
    const submittedRun1: string[][] = [];
    const partialSubmit = vi.fn(async (batch: string[]) => {
      submittedRun1.push(batch);
      if (submittedRun1.length === 2) {
        throw new Error("Batch 2 failed");
      }
    });

    // Batch size of 2 URLs = 1 page per batch across 2 locales.
    await expect(
      syncIndexNowWithManifest(store, next, partialSubmit, 2)
    ).rejects.toThrow("Batch 2 failed");

    // Batch 1 (added-1) was checkpointed via partialLocalePages; added-2 remains pending.
    expect(getCurrent()?.partialLocalePages?.["en"]?.["/map/spots/added-1"]).toBe(
      "2026-02-01T00:00:00.000Z"
    );
    expect(getCurrent()?.partialLocalePages?.["de"]?.["/map/spots/added-1"]).toBe(
      "2026-02-01T00:00:00.000Z"
    );
    expect(getCurrent()?.partialLocalePages?.["en"]?.["/map/spots/added-2"]).toBeUndefined();

    // Before the next run, added-1 is removed while added-2 stays.
    const nextAfterRemoval = createSitemapManifest(
      {
        "/map/spots/existing": "2026-01-01T00:00:00.000Z",
        "/map/spots/added-2": "2026-02-01T00:00:00.000Z",
      },
      ["en", "de"]
    );
    const submittedRun2: string[] = [];
    const retry = await syncIndexNowWithManifest(
      store,
      nextAfterRemoval,
      async (batch) => void submittedRun2.push(...batch),
      2
    );

    expect(retry.mode).toBe("submitted");
    expect(retry.addedPages).toBe(1);
    expect(retry.removedPages).toBe(1);
    expect(submittedRun2.sort()).toEqual(
      [
        `${BASE_URL}/en/map/spots/added-1`,
        `${BASE_URL}/de/map/spots/added-1`,
        `${BASE_URL}/en/map/spots/added-2`,
        `${BASE_URL}/de/map/spots/added-2`,
      ].sort()
    );
    expect(getCurrent()).toEqual(nextAfterRemoval);
  });

  it("checkpoints partially submitted locale additions with per-locale fingerprints across chained failures and removals", async () => {
    const previous = createSitemapManifest(
      {
        "/a": "v1",
        "/b": "v1",
      },
      ["en"]
    );
    const addingGerman = createSitemapManifest(
      {
        "/a": "v1",
        "/b": "v1",
      },
      ["en", "de"]
    );
    const { store, getCurrent } = memoryManifestStore(previous);

    // Run 1: /de/a succeeds, /de/b fails.
    const run1Batches: string[][] = [];
    await expect(
      syncIndexNowWithManifest(
        store,
        addingGerman,
        async (batch) => {
          run1Batches.push(batch);
          if (run1Batches.length === 2) {
            throw new Error("Batch 2 failed during locale rollout");
          }
        },
        1
      )
    ).rejects.toThrow("Batch 2 failed during locale rollout");

    expect(run1Batches).toEqual([[`${BASE_URL}/de/a`], [`${BASE_URL}/de/b`]]);
    expect(getCurrent()?.partialLocalePages).toEqual({ de: { "/a": "v1" } });
    expect(parseSitemapManifest(JSON.stringify(getCurrent()))).toEqual(
      getCurrent()
    );

    // Run 2: /a updates to v2; /en/a succeeds, then /de/a fails.
    const updatedA = createSitemapManifest({ "/a": "v2", "/b": "v1" }, ["en", "de"]);
    const run2Batches: string[][] = [];
    await expect(
      syncIndexNowWithManifest(
        store,
        updatedA,
        async (batch) => {
          run2Batches.push(batch);
          if (batch[0] === `${BASE_URL}/de/a`) {
            throw new Error("Second failure on /de/a");
          }
        },
        1
      )
    ).rejects.toThrow("Second failure on /de/a");

    expect(run2Batches).toEqual([[`${BASE_URL}/en/a`], [`${BASE_URL}/de/a`]]);

    // Run 3: retry must still submit BOTH /de/a (v1 -> v2) and /de/b (null -> v1), without resending /en/a.
    const run3Submitted: string[] = [];
    const run3 = await syncIndexNowWithManifest(
      store,
      updatedA,
      async (batch) => void run3Submitted.push(...batch),
      1
    );
    expect(run3.mode).toBe("submitted");
    expect(run3Submitted.sort()).toEqual(
      [`${BASE_URL}/de/a`, `${BASE_URL}/de/b`].sort()
    );
    expect(getCurrent()).toEqual(updatedA);
    expect(getCurrent()?.partialLocalePages).toBeUndefined();
  });

  it("checkpoints partial locale removals per batch and handles both retry and rollback", async () => {
    const previous = createSitemapManifest({ "/a": "v1", "/b": "v1" }, [
      "en",
      "fr",
    ]);
    const removingFrench = createSitemapManifest({ "/a": "v1", "/b": "v1" }, [
      "en",
    ]);
    const { store, getCurrent } = memoryManifestStore(previous);

    // Run 1: /fr/a removal succeeds, /fr/b removal fails.
    const run1Batches: string[][] = [];
    await expect(
      syncIndexNowWithManifest(
        store,
        removingFrench,
        async (batch) => {
          run1Batches.push(batch);
          if (run1Batches.length === 2) {
            throw new Error("Batch 2 failed during locale removal");
          }
        },
        1
      )
    ).rejects.toThrow("Batch 2 failed during locale removal");

    expect(run1Batches).toEqual([[`${BASE_URL}/fr/a`], [`${BASE_URL}/fr/b`]]);
    expect(getCurrent()?.partialLocalePages).toEqual({ fr: { "/a": null } });

    // Rollback (restoring fr): reannounces /fr/a (acknowledged removal) and /fr/b
    // (uncertain in-flight removal) so neither remains dropped in IndexNow.
    const rollbackStore = memoryManifestStore(getCurrent());
    const rollbackSubmitted: string[] = [];
    await syncIndexNowWithManifest(
      rollbackStore.store,
      previous,
      async (batch) => void rollbackSubmitted.push(...batch),
      1
    );
    expect(rollbackSubmitted.sort()).toEqual(
      [`${BASE_URL}/fr/a`, `${BASE_URL}/fr/b`].sort()
    );
    expect(rollbackStore.getCurrent()).toEqual(previous);

    // Retry (continuing fr removal): submits only /fr/b, without resending /fr/a.
    const retrySubmitted: string[] = [];
    await syncIndexNowWithManifest(
      store,
      removingFrench,
      async (batch) => void retrySubmitted.push(...batch),
      1
    );
    expect(retrySubmitted).toEqual([`${BASE_URL}/fr/b`]);
    expect(getCurrent()).toEqual(removingFrench);
    expect(getCurrent()?.partialLocalePages).toBeUndefined();
  });

  it("changes page fingerprint deterministically when published images change", () => {
    const withTwo = buildPageFingerprint(
      ["2026-01-01T00:00:00.000Z"],
      ["https://example.com/b.jpg", "https://example.com/a.jpg"]
    );
    const reordered = buildPageFingerprint(
      ["2026-01-01T00:00:00.000Z"],
      ["https://example.com/a.jpg", "https://example.com/b.jpg"]
    );
    const afterModeration = buildPageFingerprint(
      ["2026-01-01T00:00:00.000Z"],
      ["https://example.com/a.jpg"]
    );
    expect(withTwo).toBe(reordered);
    expect(afterModeration).not.toBe(withTwo);
  });

  it("respects the IndexNow 10,000-URL batch limit and deduplicates URLs", async () => {
    const batchSizes: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe(INDEXNOW_ENDPOINT);
      const body = JSON.parse(String(init?.body)) as {
        host: string;
        key: string;
        keyLocation: string;
        urlList: string[];
      };
      expect(body.host).toBe("pkspot.app");
      expect(body.key).toBe(INDEXNOW_KEY);
      expect(body.keyLocation).toBe(INDEXNOW_KEY_LOCATION);
      expect(body.urlList.length).toBeLessThanOrEqual(INDEXNOW_BATCH_SIZE);
      batchSizes.push(body.urlList.length);
      return new Response("", { status: 200 });
    });

    const totalUnique = INDEXNOW_BATCH_SIZE * 2 + 5;
    const urls = Array.from(
      { length: totalUnique },
      (_, i) => `${BASE_URL}/en/map/spots/s-${i}`
    );
    // Add duplicate entries to verify deduplication before chunking.
    urls.push(urls[0], urls[1]);

    await submitUrlsToIndexNow(urls, fetchMock as typeof fetch);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(batchSizes).toEqual([INDEXNOW_BATCH_SIZE, INDEXNOW_BATCH_SIZE, 5]);
  });

  it("handles missing, corrupt, and transient errors cleanly in StorageSitemapManifestStore", async () => {
    // 404 -> null (baseline initialization)
    const missingStore = new StorageSitemapManifestStore({
      download: async () => {
        const err = new Error("Not found") as Error & { code?: number };
        err.code = 404;
        throw err;
      },
      save: async () => undefined,
    });
    expect(await missingStore.load()).toBeNull();

    // Corrupt JSON -> warns and returns null
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const corruptStore = new StorageSitemapManifestStore({
        download: async () => [Buffer.from("{not-valid-json", "utf8")],
        save: async () => undefined,
      });
      expect(await corruptStore.load()).toBeNull();
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }

    // Transient 500 -> rethrows so existing baseline is not overwritten
    const transientStore = new StorageSitemapManifestStore({
      download: async () => {
        const err = new Error("Backend error") as Error & { code?: number };
        err.code = 500;
        throw err;
      },
      save: async () => undefined,
    });
    await expect(transientStore.load()).rejects.toThrow("Backend error");

    // Round-trip save & load
    let storedPayload = "";
    const roundTripStore = new StorageSitemapManifestStore({
      download: async () => [Buffer.from(storedPayload, "utf8")],
      save: async (data, options) => {
        expect(options?.metadata?.cacheControl).toBe("no-store");
        storedPayload = String(data);
      },
    });
    const manifest = createSitemapManifest(
      { "/map": "", "/map/spots/imax": "2026-01-01T00:00:00.000Z" },
      ["en", "de"]
    );
    await roundTripStore.save(manifest);
    expect(await roundTripStore.load()).toEqual(manifest);
    expect(parseSitemapManifest('{"version":2,"locales":[],"pages":{}}')).toBeNull();
  });
});
