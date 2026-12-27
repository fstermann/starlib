/**
 * SoundCloud API client for the frontend.
 * Calls the SoundCloud API directly using the user's access token.
 * Token management is handled by src/lib/auth.ts.
 */

import createClient from "openapi-fetch";

import type { components, paths } from "@/generated/soundcloud";

import { ensureValidToken } from "./auth";
import { scFetch } from "./soundcloud-rate-limit";

export type SCTrack = components["schemas"]["Track"] & {
  /** Set by the weekly feed parser when the activity was a track-repost
   * rather than an original release. Undefined elsewhere. */
  isRepost?: boolean;
  /** Activity timestamp from the feed: when the track was posted/reposted
   * into the user's feed (distinct from `created_at`, which is when the
   * track itself was uploaded). Only set for feed-derived tracks; in
   * other contexts (likes, playlists) this remains undefined since the
   * SoundCloud API doesn't expose liked-at on those endpoints. */
  addedAt?: string;
};
export type SCPlaylist = components["schemas"]["Playlist"];
export type SCUser = components["schemas"]["User"];

/** Parse a SoundCloud timestamp to epoch ms.
 *
 * Accepts both the legacy `YYYY/MM/DD HH:MM:SS +0000` format and ISO-8601.
 * Returns `null` for missing/unparseable values so callers can branch instead
 * of guarding `NaN`. */
export function parseSCTimestamp(value: string | undefined): number | null {
  if (!value) return null;
  const normalized = value
    .replace(/\//g, "-")
    .replace(" ", "T")
    .replace(" +0000", "Z");
  const t = Date.parse(normalized);
  return Number.isFinite(t) ? t : null;
}

function createSCClient(token: string) {
  const client = createClient<paths>({
    baseUrl: "https://api.soundcloud.com",
    fetch: scFetch,
  });
  client.use({
    onRequest({ request }) {
      request.headers.set("Authorization", `OAuth ${token}`);
      return request;
    },
  });
  return client;
}

async function getClient() {
  const token = await ensureValidToken();
  return createSCClient(token);
}

export async function searchTracks(
  query: string,
  limit = 20,
): Promise<SCTrack[]> {
  const client = await getClient();
  const { data, error } = await client.GET("/tracks", {
    params: { query: { q: query, limit } },
  });
  if (error)
    throw new Error(`SoundCloud search failed: ${JSON.stringify(error)}`);
  return (data as SCTrack[]) ?? [];
}

/** Search tracks long enough to be DJ sets/mixes.
 *
 * Same as ``searchTracks`` but with a minimum-duration filter so short
 * single tracks don't drown out the actual sets. */
export async function searchSets(
  query: string,
  minDurationMs: number,
  limit = 20,
): Promise<SCTrack[]> {
  const client = await getClient();
  const { data, error } = await client.GET("/tracks", {
    params: {
      query: { q: query, limit, duration: { from: minDurationMs } },
    },
  });
  if (error)
    throw new Error(`SoundCloud search failed: ${JSON.stringify(error)}`);
  return (data as SCTrack[]) ?? [];
}

export async function resolveUrl(
  url: string,
): Promise<SCTrack | SCPlaylist | SCUser | null> {
  const client = await getClient();
  const { data, error } = await client.GET("/resolve", {
    params: { query: { url } },
  });
  if (error)
    throw new Error(`SoundCloud resolve failed: ${JSON.stringify(error)}`);
  return data as SCTrack | SCPlaylist | SCUser | null;
}

export async function getTrack(trackUrn: string): Promise<SCTrack | null> {
  const client = await getClient();
  const { data, error } = await client.GET("/tracks/{track_urn}", {
    params: { path: { track_urn: trackUrn } },
  });
  if (error) throw new Error(`Failed to fetch track: ${JSON.stringify(error)}`);
  return (data as SCTrack) ?? null;
}

// Like/unlike go through the backend. SoundCloud's public API doesn't expose
// POST/DELETE on /likes/tracks in its CORS policy, so the browser can't call
// it directly — the backend forwards the request with the user's token.
function trackIdFromUrn(trackUrn: string): number {
  const parts = trackUrn.split(":");
  const id = parseInt(parts[parts.length - 1], 10);
  if (!id) throw new Error(`Invalid track urn: ${trackUrn}`);
  return id;
}

async function likeRequest(trackUrn: string, method: "POST" | "DELETE") {
  const token = await ensureValidToken();
  const trackId = trackIdFromUrn(trackUrn);
  const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
  const resp = await fetch(`${base}/api/soundcloud/tracks/${trackId}/like`, {
    method,
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(
      `${method === "POST" ? "Like" : "Unlike"} failed: ${resp.status} ${body}`,
    );
  }
}

export async function likeTrack(trackUrn: string): Promise<void> {
  await likeRequest(trackUrn, "POST");
}

export async function unlikeTrack(trackUrn: string): Promise<void> {
  await likeRequest(trackUrn, "DELETE");
}

export async function getMe(): Promise<SCUser> {
  const client = await getClient();
  const { data, error } = await client.GET("/me", {});
  if (error) throw new Error(`Failed to fetch user: ${JSON.stringify(error)}`);
  return data as SCUser;
}

export async function createPlaylist(
  title: string,
  trackUrns: string[],
  options?: { description?: string; sharing?: "public" | "private" },
): Promise<SCPlaylist> {
  const client = await getClient();
  const { data, error } = await client.POST("/playlists", {
    body: {
      playlist: {
        title,
        sharing: options?.sharing ?? "private",
        description: options?.description,
        tracks: trackUrns.map((urn) => ({ urn })),
      },
    },
  });
  if (error)
    throw new Error(`Failed to create playlist: ${JSON.stringify(error)}`);
  return data as SCPlaylist;
}

export async function addTracksToPlaylist(
  playlistUrn: string,
  trackUrns: string[],
): Promise<SCPlaylist> {
  const client = await getClient();
  const { data, error } = await client.PUT("/playlists/{playlist_urn}", {
    params: { path: { playlist_urn: playlistUrn } },
    body: { playlist: { tracks: trackUrns.map((urn) => ({ urn })) } },
  });
  if (error)
    throw new Error(`Failed to update playlist: ${JSON.stringify(error)}`);
  return data as SCPlaylist;
}

export async function renamePlaylist(
  playlistUrn: string,
  title: string,
): Promise<SCPlaylist> {
  const client = await getClient();
  const { data, error } = await client.PUT("/playlists/{playlist_urn}", {
    params: { path: { playlist_urn: playlistUrn } },
    body: { playlist: { title } },
  });
  if (error)
    throw new Error(`Failed to rename playlist: ${JSON.stringify(error)}`);
  return data as SCPlaylist;
}

// Delete goes through the backend: SoundCloud's public API doesn't expose
// DELETE on /playlists in its CORS policy, so the browser can't call it
// directly (it fails with a network "Load failed"). The backend forwards the
// request with the user's token — same pattern as like/unlike.
export async function deletePlaylist(playlistUrn: string): Promise<void> {
  const token = await ensureValidToken();
  const parts = playlistUrn.split(":");
  const playlistId = parseInt(parts[parts.length - 1], 10);
  if (!playlistId) throw new Error(`Invalid playlist urn: ${playlistUrn}`);
  const base = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
  const resp = await fetch(`${base}/api/soundcloud/playlists/${playlistId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => "");
    throw new Error(`Failed to delete playlist: ${resp.status} ${body}`);
  }
}

export type SCTracks = components["schemas"]["Tracks"];

export async function getMyLikedTracks(
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  const client = await getClient();
  const { data, error } = await client.GET("/me/likes/tracks", {
    params: {
      query: {
        limit,
        linked_partitioning: true,
        ...(cursor ? { offset: cursor } : {}),
      } as never,
    },
  });
  if (error)
    throw new Error(`Failed to fetch liked tracks: ${JSON.stringify(error)}`);
  return data as SCTracks;
}

export async function getUserLikedTracks(
  userUrn: string,
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  const client = await getClient();
  const { data, error } = await client.GET("/users/{user_urn}/likes/tracks", {
    params: {
      path: { user_urn: userUrn },
      query: {
        limit,
        linked_partitioning: true,
        ...(cursor ? { offset: cursor } : {}),
      } as never,
    },
  });
  if (error)
    throw new Error(
      `Failed to fetch user liked tracks: ${JSON.stringify(error)}`,
    );
  return data as SCTracks;
}

export async function fetchLikesPage(nextHref: string): Promise<SCTracks> {
  const token = await ensureValidToken();
  const resp = await scFetch(nextHref, {
    headers: { Authorization: `OAuth ${token}` },
  });
  if (!resp.ok) throw new Error(`Failed to fetch likes page: ${resp.status}`);
  return (await resp.json()) as SCTracks;
}

// Reposts mirror likes but the public typegen omits the endpoints — call them
// directly with the same response shape (Tracks).
async function fetchRepostsUrl(url: string): Promise<SCTracks> {
  const token = await ensureValidToken();
  const resp = await scFetch(url, {
    headers: { Authorization: `OAuth ${token}` },
  });
  if (!resp.ok) throw new Error(`Failed to fetch reposts: ${resp.status}`);
  return (await resp.json()) as SCTracks;
}

function buildRepostsUrl(path: string, limit: number, cursor?: string): string {
  const url = new URL(`https://api.soundcloud.com${path}`);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("linked_partitioning", "true");
  if (cursor) url.searchParams.set("offset", cursor);
  return url.toString();
}

export async function getMyRepostedTracks(
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  return fetchRepostsUrl(buildRepostsUrl("/me/reposts/tracks", limit, cursor));
}

export async function getUserRepostedTracks(
  userUrn: string,
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  return fetchRepostsUrl(
    buildRepostsUrl(
      `/users/${encodeURIComponent(userUrn)}/reposts/tracks`,
      limit,
      cursor,
    ),
  );
}

export async function fetchRepostsPage(nextHref: string): Promise<SCTracks> {
  return fetchRepostsUrl(nextHref);
}

export async function getMyTracks(
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  const client = await getClient();
  const { data, error } = await client.GET("/me/tracks", {
    params: {
      query: {
        limit,
        linked_partitioning: true,
        ...(cursor ? { offset: cursor } : {}),
      } as never,
    },
  });
  if (error)
    throw new Error(`Failed to fetch my tracks: ${JSON.stringify(error)}`);
  return data as SCTracks;
}

export async function getUserTracks(
  userUrn: string,
  limit = 200,
  cursor?: string,
): Promise<SCTracks> {
  const client = await getClient();
  const { data, error } = await client.GET("/users/{user_urn}/tracks", {
    params: {
      path: { user_urn: userUrn },
      query: {
        limit,
        linked_partitioning: true,
        ...(cursor ? { offset: cursor } : {}),
      } as never,
    },
  });
  if (error)
    throw new Error(`Failed to fetch user tracks: ${JSON.stringify(error)}`);
  return data as SCTracks;
}

export async function fetchTracksPage(nextHref: string): Promise<SCTracks> {
  const token = await ensureValidToken();
  const resp = await scFetch(nextHref, {
    headers: { Authorization: `OAuth ${token}` },
  });
  if (!resp.ok) throw new Error(`Failed to fetch tracks page: ${resp.status}`);
  return (await resp.json()) as SCTracks;
}

export async function getUser(userUrn: string): Promise<SCUser | null> {
  const client = await getClient();
  const { data, error } = await client.GET("/users/{user_urn}", {
    params: { path: { user_urn: userUrn } },
  });
  if (error) throw new Error(`Failed to fetch user: ${JSON.stringify(error)}`);
  return (data as SCUser) ?? null;
}

export async function searchUsers(
  query: string,
  limit = 10,
): Promise<SCUser[]> {
  const token = await ensureValidToken();
  const url = new URL("https://api.soundcloud.com/users");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  const resp = await scFetch(url.toString(), {
    headers: { Authorization: `OAuth ${token}` },
  });
  if (!resp.ok) throw new Error(`User search failed: ${resp.status}`);
  const data = await resp.json();
  return (data?.collection ?? data) as SCUser[];
}

export type SCPlaylists = components["schemas"]["Playlists"];
export type SCActivities = components["schemas"]["Activities"];

/**
 * Fetches one page of the authenticated user's recent track feed.
 *
 * Each returned track keeps its origin `created_at` (upload date) and gains an
 * `addedAt` field carrying the feed activity timestamp — the moment the
 * track or repost surfaced in the feed. Weekly grouping uses `addedAt` so
 * reposts bucket by when they appeared, not when the underlying track was
 * uploaded.
 */
export async function getFeedTracksPage(
  limit = 50,
  nextHref?: string,
): Promise<{ tracks: SCTrack[]; nextHref?: string }> {
  let data: SCActivities;

  if (nextHref) {
    const token = await ensureValidToken();
    const resp = await scFetch(nextHref, {
      headers: { Authorization: `OAuth ${token}` },
    });
    if (!resp.ok) throw new Error(`Failed to fetch feed page: ${resp.status}`);
    data = (await resp.json()) as SCActivities;
  } else {
    const client = await getClient();
    const { data: raw, error } = await client.GET("/me/feed/tracks", {
      params: { query: { limit } as never },
    });
    if (error)
      throw new Error(`Failed to fetch feed: ${JSON.stringify(error)}`);
    data = raw as SCActivities;
  }

  const tracks = (data.collection ?? [])
    .filter(
      (item) =>
        (item.type === "track" || item.type === "track:repost") && item.origin,
    )
    .map((item) => ({
      ...(item.origin as SCTrack),
      addedAt: item.created_at ?? (item.origin as SCTrack).created_at,
      isRepost: item.type === "track:repost",
    }));

  return { tracks, nextHref: data.next_href ?? undefined };
}

export async function getMyPlaylists(
  limit = 50,
  nextHref?: string,
  showTracks = true,
): Promise<SCPlaylists> {
  if (nextHref) {
    const token = await ensureValidToken();
    const resp = await scFetch(nextHref, {
      headers: { Authorization: `OAuth ${token}` },
    });
    if (!resp.ok)
      throw new Error(`Failed to fetch playlists page: ${resp.status}`);
    return (await resp.json()) as SCPlaylists;
  }
  const client = await getClient();
  const { data, error } = await client.GET("/me/playlists", {
    params: {
      query: {
        limit,
        show_tracks: showTracks,
        linked_partitioning: true,
      } as never,
    },
  });
  if (error)
    throw new Error(`Failed to fetch playlists: ${JSON.stringify(error)}`);
  return data as SCPlaylists;
}

export async function getUserPlaylists(
  userUrn: string,
  limit = 50,
  nextHref?: string,
  showTracks = true,
): Promise<SCPlaylists> {
  if (nextHref) {
    const token = await ensureValidToken();
    const resp = await scFetch(nextHref, {
      headers: { Authorization: `OAuth ${token}` },
    });
    if (!resp.ok)
      throw new Error(`Failed to fetch playlists page: ${resp.status}`);
    return (await resp.json()) as SCPlaylists;
  }
  const client = await getClient();
  const { data, error } = await client.GET("/users/{user_urn}/playlists", {
    params: {
      path: { user_urn: userUrn },
      query: {
        limit,
        show_tracks: showTracks,
        linked_partitioning: true,
      } as never,
    },
  });
  if (error)
    throw new Error(`Failed to fetch user playlists: ${JSON.stringify(error)}`);
  return data as SCPlaylists;
}

export async function getPlaylistTracks(
  playlistUrn: string,
  nextHref?: string,
): Promise<SCTracks> {
  if (nextHref) {
    const token = await ensureValidToken();
    const resp = await scFetch(nextHref, {
      headers: { Authorization: `OAuth ${token}` },
    });
    if (!resp.ok)
      throw new Error(`Failed to fetch playlist tracks page: ${resp.status}`);
    return (await resp.json()) as SCTracks;
  }
  const client = await getClient();
  const { data, error } = await client.GET("/playlists/{playlist_urn}/tracks", {
    params: {
      path: { playlist_urn: playlistUrn },
      query: { linked_partitioning: true } as never,
    },
  });
  if (error)
    throw new Error(
      `Failed to fetch playlist tracks: ${JSON.stringify(error)}`,
    );
  return data as SCTracks;
}
