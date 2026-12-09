import { useCallback, useEffect, useRef, useState } from "react";

import {
  mergeGroupedLikes,
  type GroupedTrack,
  type ProfileGroup,
  type SourceProfile,
} from "@/lib/profile-groups";
import {
  fetchLikesPage,
  getUserLikedTracks,
  type SCTrack,
} from "@/lib/soundcloud";

interface UseGroupLikesResult {
  tracks: GroupedTrack[];
  loading: boolean;
  hasMore: boolean;
  loadMore: () => void;
  error: string | null;
}

const PAGE_SIZE = 200;
/** Likes fetched per batch across the whole group, split evenly by member. */
export const GROUP_LIKES_BATCH_SIZE = 2000;

interface MemberLikes {
  source: SourceProfile;
  tracks: SCTrack[];
  /** `undefined` before the first page, `null` once the member is exhausted. */
  nextHref: string | null | undefined;
}

function withLimit(href: string, limit: number): string {
  const url = new URL(href);
  url.searchParams.set("limit", String(limit));
  return url.toString();
}

async function fetchMemberBatch(
  member: MemberLikes,
  quota: number,
  isCancelled: () => boolean,
  onPage: () => void,
): Promise<void> {
  let fetched = 0;
  while (fetched < quota && member.nextHref !== null && !isCancelled()) {
    const limit = Math.min(PAGE_SIZE, quota - fetched);
    const resp =
      member.nextHref === undefined
        ? await getUserLikedTracks(member.source.user_urn, limit)
        : await fetchLikesPage(withLimit(member.nextHref, limit));
    if (isCancelled()) return;
    const page = resp.collection ?? [];
    member.tracks = member.tracks.concat(page);
    member.nextHref = page.length > 0 ? (resp.next_href ?? null) : null;
    fetched += page.length;
    onPage();
  }
}

/** Fetches each ProfileGroup member's likes in batches of
 * {@link GROUP_LIKES_BATCH_SIZE} total and merges them via
 * `mergeGroupedLikes`. `loadMore` fetches the next batch. */
export function useGroupLikes(group: ProfileGroup | null): UseGroupLikesResult {
  const [tracks, setTracks] = useState<GroupedTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const membersRef = useRef<MemberLikes[]>([]);
  const generationRef = useRef(0);
  const loadingRef = useRef(false);

  // Stable string key that changes only when the relevant member set changes,
  // so the effect doesn't refire on group-name edits.
  const memberKey = group
    ? `${group.id ?? ""}|${(group.members ?? [])
        .map((m) => m.user_urn)
        .join(",")}`
    : "";

  const [fetchedKey, setFetchedKey] = useState<string | null>(null);
  if (memberKey !== fetchedKey) {
    setFetchedKey(memberKey);
    setTracks([]);
    setLoading((group?.members ?? []).length > 0);
    setHasMore(false);
    setError(null);
  }

  const loadBatch = useCallback(() => {
    const generation = generationRef.current;
    const isCancelled = () => generation !== generationRef.current;
    const active = membersRef.current.filter((m) => m.nextHref !== null);
    if (active.length === 0 || loadingRef.current) return;
    const quota = Math.max(
      1,
      Math.floor(GROUP_LIKES_BATCH_SIZE / active.length),
    );

    loadingRef.current = true;
    setLoading(true);
    const publish = () => setTracks(mergeGroupedLikes(membersRef.current));
    Promise.all(
      active.map((m) => fetchMemberBatch(m, quota, isCancelled, publish)),
    )
      .catch((err) => {
        if (isCancelled()) return;
        setError(err instanceof Error ? err.message : "Failed to load likes");
      })
      .finally(() => {
        if (isCancelled()) return;
        loadingRef.current = false;
        setLoading(false);
        setHasMore(membersRef.current.some((m) => m.nextHref !== null));
      });
  }, []);

  useEffect(() => {
    generationRef.current += 1;
    loadingRef.current = false;
    membersRef.current = (group?.members ?? []).map((m) => ({
      source: {
        user_urn: m.user_urn,
        username: m.username,
        avatar_url: m.avatar_url ?? null,
      },
      tracks: [],
      nextHref: undefined,
    }));
    loadBatch();
    return () => {
      generationRef.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberKey, loadBatch]);

  return { tracks, loading, hasMore, loadMore: loadBatch, error };
}
