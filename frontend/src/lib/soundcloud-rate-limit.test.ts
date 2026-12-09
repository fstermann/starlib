import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  getRateLimitedUntil,
  rateLimitWaitMs,
  scFetch,
  SoundCloudRateLimitError,
} from "./soundcloud-rate-limit";

const URL = "https://api.soundcloud.com/me/likes/tracks";

function tooMany(headers: Record<string, string>) {
  return new Response("{}", { status: 429, headers });
}

describe("rateLimitWaitMs", () => {
  const now = 1_000_000;

  it("reads Retry-After seconds", () => {
    expect(rateLimitWaitMs(new Headers({ "Retry-After": "30" }), now)).toBe(
      30_000,
    );
  });

  it("falls back to X-Ratelimit-Reset epoch seconds", () => {
    const headers = new Headers({ "X-Ratelimit-Reset": "1045" });
    expect(rateLimitWaitMs(headers, now)).toBe(45_000);
  });

  it("waits one minute without headers", () => {
    expect(rateLimitWaitMs(new Headers(), now)).toBe(60_000);
  });
});

describe("scFetch", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("waits out a 429 and retries", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tooMany({ "Retry-After": "10" }))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const pending = scFetch(URL);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getRateLimitedUntil()).toBeGreaterThan(Date.now());

    await vi.advanceTimersByTimeAsync(1_000);
    expect((await pending).status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("throws instead of waiting out a long reset", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(tooMany({ "Retry-After": "3600" })),
    );
    // The pause from the previous test is module state; let it run out.
    const rejection = expect(scFetch(URL)).rejects.toBeInstanceOf(
      SoundCloudRateLimitError,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await rejection;
  });
});
