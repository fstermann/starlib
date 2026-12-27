import type { Page, Route } from "@playwright/test";

import { expect, test } from "./fixtures";

/**
 * SoundCloud rate limits: a 429 pauses and resumes with a countdown toast
 * instead of an error, and profile groups load likes in capped batches that
 * continue on scroll.
 */

const ALICE = {
  id: 42,
  urn: "soundcloud:users:42",
  username: "alice",
  permalink: "alice",
  permalink_url: "https://soundcloud.com/alice",
  avatar_url: null,
  followers_count: 100,
  track_count: 10,
  kind: "user",
};

const LIKES_URL = /api\.soundcloud\.com\/users\/[^/]+\/likes\/tracks/;

function likesPage(route: Route, total: number) {
  const url = new URL(route.request().url());
  const offset = Number(url.searchParams.get("cursor") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 200);
  const end = Math.min(offset + limit, total);
  const collection = Array.from({ length: end - offset }, (_, i) => {
    const id = offset + i + 1;
    return {
      id,
      urn: `soundcloud:tracks:${id}`,
      title: `Liked track ${id}`,
      user: ALICE,
      duration: 200_000,
      created_at: "2024-01-01T00:00:00Z",
      permalink_url: `https://soundcloud.com/alice/t${id}`,
    };
  });
  const next = new URL(url.toString());
  next.searchParams.set("cursor", String(end));
  return route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({
      collection,
      next_href: end < total ? next.toString() : null,
    }),
  });
}

async function setup(page: Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem("access_token", "fake-token");
    window.localStorage.setItem(
      "token_expires_at",
      String(Date.now() + 60 * 60 * 1000),
    );
    window.localStorage.setItem(
      "sc_user",
      JSON.stringify({ id: 1, username: "me", permalink: "me" }),
    );
  });
  await page.route("**/api/profile-groups", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ groups: [], active_group_id: "" }),
    }),
  );
  await page.route(/\/api\/profile-groups\/active$/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "null",
    }),
  );
  await page.route(/api\.soundcloud\.com\/users\?/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([ALICE]),
    }),
  );
  for (const path of [/me\/likes\/tracks/, /me\/playlists/]) {
    await page.route(path, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ collection: [], next_href: null }),
      }),
    );
  }
  await page.route("**/api/metadata/collection/soundcloud-ids", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route("**/api/bpm/soundcloud/bulk", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ bpms: {} }),
    }),
  );
  await page.route("**/api/settings/root-folder", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ root_music_folder: "/music" }),
    }),
  );
}

async function openAliceGroup(page: Page) {
  await page.goto("/library?source=soundcloud&tab=discover");
  await page.getByPlaceholder(/search users or paste/i).fill("alice");
  await page.getByText("alice").first().click();
}

test.describe("SoundCloud rate limits", () => {
  test("a 429 shows a countdown toast, then the likes load", async ({
    page,
  }) => {
    await setup(page);
    let calls = 0;
    await page.route(LIKES_URL, (route) => {
      calls += 1;
      if (calls === 1)
        return route.fulfill({
          status: 429,
          headers: {
            "Retry-After": "2",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Expose-Headers": "Retry-After",
          },
          body: JSON.stringify({ error: "Rate Limit Exceeded" }),
        });
      return likesPage(route, 3);
    });

    await openAliceGroup(page);

    const toast = page.getByText("SoundCloud rate limit reached");
    await expect(toast).toBeVisible();
    await expect(page.getByText(/Resuming in \ds/)).toBeVisible();
    await expect(page.locator("[data-index]").first()).toContainText(
      "Liked track 1",
    );
    await expect(toast).toBeHidden();
    await expect(page.getByText(/rate limit exceeded|failed/i)).toHaveCount(0);
  });

  test("profile group loads 2,000 likes, then more on scroll", async ({
    page,
  }) => {
    await setup(page);
    let likesRequests = 0;
    await page.route(LIKES_URL, (route) => {
      likesRequests += 1;
      return likesPage(route, 5000);
    });

    await openAliceGroup(page);

    await expect.poll(() => likesRequests).toBe(10);
    await expect(page.getByText("Loading…")).toBeHidden();
    // Stays capped while the user doesn't scroll.
    await page.waitForTimeout(500);
    expect(likesRequests).toBe(10);

    await page.locator("[data-index]").first().hover();
    await page.mouse.wheel(0, 1_000_000);
    await expect.poll(() => likesRequests).toBe(20);
  });
});
