/**
 * Shared fetch for direct SoundCloud API calls. On a 429 it pauses every
 * SoundCloud request until the limit resets, then retries, instead of failing.
 */

// SoundCloud's general budget is a rolling one-minute window.
const FALLBACK_WAIT_MS = 60_000;
// Longer resets are daily caps; waiting those out inside the app makes no sense.
const MAX_AUTO_WAIT_MS = 5 * 60_000;

let rateLimitedUntil = 0;
const listeners = new Set<() => void>();

export class SoundCloudRateLimitError extends Error {
  constructor(public readonly resumeAt: number) {
    const time = new Date(resumeAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    super(`SoundCloud rate limit reached. Try again after ${time}.`);
    this.name = "SoundCloudRateLimitError";
  }
}

export function getRateLimitedUntil(): number {
  return rateLimitedUntil;
}

export function subscribeRateLimit(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function rateLimitWaitMs(headers: Headers, now: number): number {
  const retryAfter = headers.get("Retry-After");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return date - now;
  }
  const resetEpochSeconds = Number(headers.get("X-Ratelimit-Reset"));
  if (resetEpochSeconds > 0) return resetEpochSeconds * 1000 - now;
  return FALLBACK_WAIT_MS;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function scFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const request = new Request(input, init);
  for (;;) {
    // Requests rejected while limited still count against the window, so
    // nothing is sent until it has reset.
    const blockedMs = rateLimitedUntil - Date.now();
    if (blockedMs > 0) await sleep(blockedMs);

    const response = await fetch(request.clone());
    if (response.status !== 429) return response;

    const waitMs = Math.max(
      rateLimitWaitMs(response.headers, Date.now()),
      1000,
    );
    const resumeAt = Date.now() + waitMs;
    if (waitMs > MAX_AUTO_WAIT_MS) throw new SoundCloudRateLimitError(resumeAt);
    rateLimitedUntil = Math.max(rateLimitedUntil, resumeAt);
    listeners.forEach((listener) => listener());
  }
}
