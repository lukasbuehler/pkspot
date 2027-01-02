// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { CachedSsrAppCheckTokenMinter } from "./ssr-app-check-token";

const appId = "1:294969617102:web:ssr";

describe("CachedSsrAppCheckTokenMinter", () => {
  it("caches fresh tokens and deduplicates concurrent minting", async () => {
    let resolveToken!: (token: {
      token: string;
      expireTimeMillis: number;
    }) => void;
    const delegate = {
      mintToken: vi.fn(
        () =>
          new Promise<{ token: string; expireTimeMillis: number }>((resolve) => {
            resolveToken = resolve;
          }),
      ),
    };
    const minter = new CachedSsrAppCheckTokenMinter(delegate, () => 0);

    const first = minter.mintToken(appId);
    const concurrent = minter.mintToken(appId);
    expect(delegate.mintToken).toHaveBeenCalledOnce();
    expect(delegate.mintToken).toHaveBeenCalledWith(appId);

    resolveToken({ token: "cached", expireTimeMillis: 3_600_000 });
    await expect(Promise.all([first, concurrent])).resolves.toEqual([
      { token: "cached", expireTimeMillis: 3_600_000 },
      { token: "cached", expireTimeMillis: 3_600_000 },
    ]);
    await expect(minter.mintToken(appId)).resolves.toEqual({
      token: "cached",
      expireTimeMillis: 3_600_000,
    });
    expect(delegate.mintToken).toHaveBeenCalledOnce();
  });

  it("refreshes a token before it expires", async () => {
    let now = 0;
    const delegate = {
      mintToken: vi
        .fn()
        .mockResolvedValueOnce({ token: "first", expireTimeMillis: 600_000 })
        .mockResolvedValueOnce({ token: "second", expireTimeMillis: 901_000 }),
    };
    const minter = new CachedSsrAppCheckTokenMinter(delegate, () => now);

    await expect(minter.mintToken(appId)).resolves.toMatchObject({
      token: "first",
    });
    now = 301_000;
    await expect(minter.mintToken(appId)).resolves.toMatchObject({
      token: "second",
    });
    expect(delegate.mintToken).toHaveBeenCalledTimes(2);
  });

  it.each([
    { token: "", expireTimeMillis: 3_600_000 },
    { token: "expired", expireTimeMillis: 0 },
    { token: "bad\u0000token", expireTimeMillis: 3_600_000 },
    { token: "bad-\u2603-token", expireTimeMillis: 3_600_000 },
  ])("rejects invalid tokens returned by an adapter", async (token) => {
    const minter = new CachedSsrAppCheckTokenMinter(
      { mintToken: vi.fn(async () => token) },
      () => 1,
    );

    await expect(minter.mintToken(appId)).rejects.toThrow(
      "token minter returned an invalid token",
    );
  });

  it("retries after a minting failure", async () => {
    const delegate = {
      mintToken: vi
        .fn()
        .mockRejectedValueOnce(new Error("IAM unavailable"))
        .mockResolvedValueOnce({ token: "recovered", expireTimeMillis: 3_600_000 }),
    };
    const minter = new CachedSsrAppCheckTokenMinter(delegate, () => 0);

    await expect(minter.mintToken(appId)).rejects.toThrow("IAM unavailable");
    await expect(minter.mintToken(appId)).resolves.toMatchObject({
      token: "recovered",
    });
  });

  it("isolates cached tokens by app ID", async () => {
    const delegate = {
      mintToken: vi.fn(async (requestedAppId: string) => ({
        token: `token-for-${requestedAppId}`,
        expireTimeMillis: 3_600_000,
      })),
    };
    const minter = new CachedSsrAppCheckTokenMinter(delegate, () => 0);

    await expect(minter.mintToken("app-a")).resolves.toMatchObject({
      token: "token-for-app-a",
    });
    await expect(minter.mintToken("app-b")).resolves.toMatchObject({
      token: "token-for-app-b",
    });
    expect(delegate.mintToken).toHaveBeenCalledTimes(2);
  });

  it("bounds stalled mints with a timeout and clears pending state for subsequent renders", async () => {
    vi.useFakeTimers();
    try {
      const delegate = {
        mintToken: vi
          .fn()
          .mockImplementationOnce(() => new Promise(() => undefined))
          .mockResolvedValueOnce({
            token: "recovered-after-timeout",
            expireTimeMillis: 3_600_000,
          }),
      };
      const minter = new CachedSsrAppCheckTokenMinter(
        delegate,
        () => 0,
        300_000,
        50,
      );

      const stalled = minter.mintToken(appId);
      const rejection = expect(stalled).rejects.toThrow("timed out after 50ms");
      await vi.advanceTimersByTimeAsync(50);
      await rejection;

      await expect(minter.mintToken(appId)).resolves.toMatchObject({
        token: "recovered-after-timeout",
      });
      expect(delegate.mintToken).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
