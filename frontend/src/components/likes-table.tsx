"use client";

import {
  closestCenter,
  DndContext,
  DragOverlay,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AudioLines,
  Ban,
  Check,
  ChevronDown,
  Download,
  FolderCheck,
  GripVertical,
  Layers,
  ListPlus,
  ListX,
  Radio,
  Search,
  ShoppingCart,
} from "lucide-react";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  fetchAllPlaylistTracks,
  invalidatePlaylistTracks,
} from "@/app/library/use-playlist-tracks";
import { useUserPlaylists } from "@/app/library/use-user-playlists";
import { CoverPlayButton } from "@/components/cover-play-button";
import { CreatePlaylistDialog } from "@/components/create-playlist-dialog";
import {
  SoundcloudBpmCacheContext,
  SoundcloudBpmCell,
} from "@/components/soundcloud-bpm-cell";
import { SoundcloudLikeButton } from "@/components/soundcloud-like-button";
import { SourceProfileAvatar } from "@/components/source-profile-avatar";
import {
  useTrackDraggable,
  type TrackDragData,
} from "@/components/track-playlist-dnd";
import {
  TrackPlaylistSubmenu,
  type AddToPlaylistResult,
} from "@/components/track-playlist-submenu";
import { TrackQueueMenu } from "@/components/track-queue-menu";
import {
  TrackTable,
  type TrackTableColumn,
} from "@/components/track-table/track-table";
import { Checkbox } from "@/components/ui/checkbox";
import { ContextMenuItem } from "@/components/ui/context-menu";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { keyFromSoundcloud, soundcloudKeyRank } from "@/lib/camelot";
import type { ColumnDef } from "@/lib/columns/types";
import { parseFallbackDownloadUrl } from "@/lib/parse-fallback-download";
import { usePlayer } from "@/lib/player-context";
import type { SourceProfile } from "@/lib/profile-groups";
import { scTrackToPlayerTrack } from "@/lib/sc-player-track";
import { useIsScUnplayable } from "@/lib/sc-unplayable";
import type { RowDensity } from "@/lib/settings";
import {
  addTracksToPlaylist,
  parseSCTimestamp,
  type SCPlaylist,
  type SCTrack,
} from "@/lib/soundcloud";
import {
  getCachedSoundcloudPeaks,
  getCachedSoundcloudStreamUrl,
} from "@/lib/soundcloud-cache";
import { trackSourceHref } from "@/lib/track-breakdown";
import { useKeyNotation } from "@/lib/use-key-notation";
import { useLatestRef } from "@/lib/use-latest-ref";
import { ROW_DENSITY_STYLES, useRowDensity } from "@/lib/use-row-density";
import { cn } from "@/lib/utils";

const ROW_HEIGHT = 48;
const DESCRIPTION_HEIGHT = 120;

type SortKey =
  | "title"
  | "artist"
  | "genre"
  | "duration"
  | "playback_count"
  | "playlist_count"
  | "uploaded"
  | "added"
  | "key_signature"
  | "label_name"
  | "released"
  | "favoritings_count"
  | "reposts_count"
  | "comment_count"
  | "download_count"
  | "user_playback_count"
  | "isrc"
  | "license"
  | "access"
  | "sharing"
  | "metadata_artist";
type SortOrder = "asc" | "desc";

/** A single source of truth for likes-table columns. Drives both the header
 *  row and the per-track body row, making columns drag-reorderable.
 *  Sort is optional (the Links pseudo-column isn't sortable). */
interface LikesCol {
  id: string;
  header: string;
  sortKey?: SortKey;
  required?: boolean;
  /** Columns default to visible; the extended metadata columns opt out so the
   *  table stays readable until the user enables them. */
  defaultVisible?: boolean;
  defaultWidth: number;
  /** Style classes applied to the cell (no width — that's inline). */
  cellClassName: string;
  /** Custom header rendering (e.g. icon + text for Links). Optional. */
  renderHeader?: () => React.ReactNode;
  renderBody: (ctx: {
    track: SCTrack;
    isExpanded: boolean;
    inCollection: boolean;
    isNew: boolean;
    isLiked: boolean;
  }) => React.ReactNode;
}

/** Small ban-circle next to the title when SC's metadata flags a track as
 * unstreamable (rare; catches outright takedowns). The session-discovered
 * unplayable case is already conveyed by the row's play-button switching
 * to a Ban icon, so showing both there would double up. */
function UnstreamableBadge({ track }: { track: SCTrack }) {
  if (track.streamable !== false) return null;
  const reason = "Marked unstreamable by SoundCloud";
  return (
    <span
      className="text-muted-foreground/70 inline-flex shrink-0 items-center"
      title={reason}
      aria-label={reason}
    >
      <Ban className="size-3" />
    </span>
  );
}

const LIKES_COLUMNS: LikesCol[] = [
  {
    id: "source",
    header: "",
    defaultWidth: 32,
    cellClassName: "shrink-0 flex items-center",
    renderBody: ({ track }) => (
      <SourceProfileAvatar
        sources={(track as { __sources?: SourceProfile[] }).__sources}
      />
    ),
  },
  {
    id: "playlist_count",
    header: "Playlists",
    sortKey: "playlist_count",
    defaultWidth: 72,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{playlistCount(track) ?? "—"}</>,
  },
  {
    id: "title",
    header: "Title",
    sortKey: "title",
    required: true,
    defaultWidth: 320,
    cellClassName: "flex min-w-0 shrink-0 items-center gap-1.5",
    renderBody: ({ track, isExpanded, isNew }) => (
      <>
        <UnstreamableBadge track={track} />
        {isNew && (
          <span className="shrink-0 rounded bg-[var(--brand-soft)] px-1 py-0.5 text-xs leading-none font-semibold text-[var(--brand)]">
            NEW
          </span>
        )}
        <span
          className={`truncate text-xs leading-tight font-medium ${isExpanded ? "text-primary" : ""}`}
        >
          {track.title || "—"}
        </span>
      </>
    ),
  },
  {
    id: "artist",
    header: "Artist",
    sortKey: "artist",
    defaultWidth: 200,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.user?.username || "—"}</>,
  },
  {
    id: "genre",
    header: "Genre",
    sortKey: "genre",
    defaultWidth: 96,
    cellClassName: "text-muted-foreground shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.genre || "—"}</>,
  },
  {
    id: "duration",
    header: "Length",
    sortKey: "duration",
    defaultWidth: 64,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatDuration(track.duration)}</>,
  },
  {
    id: "bpm",
    header: "BPM",
    defaultWidth: 56,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => (
      <SoundcloudBpmCell
        trackId={extractId(track)}
        metadataBpm={track.bpm ?? null}
      />
    ),
  },
  {
    id: "playback_count",
    header: "Plays",
    sortKey: "playback_count",
    defaultWidth: 64,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.playback_count)}</>,
  },
  {
    id: "uploaded",
    header: "Uploaded",
    sortKey: "uploaded",
    defaultWidth: 96,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatDate(track.created_at)}</>,
  },
  {
    id: "added",
    header: "Added",
    sortKey: "added",
    defaultWidth: 96,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatDate(track.addedAt)}</>,
  },
  {
    id: "key_signature",
    header: "Key",
    sortKey: "key_signature",
    defaultVisible: false,
    defaultWidth: 64,
    cellClassName: "text-muted-foreground shrink-0 truncate text-xs",
    renderBody: ({ track }) => <SoundcloudKeyCell track={track} />,
  },
  {
    id: "label_name",
    header: "Label",
    sortKey: "label_name",
    defaultVisible: false,
    defaultWidth: 140,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.label_name || "—"}</>,
  },
  {
    id: "metadata_artist",
    header: "Metadata artist",
    sortKey: "metadata_artist",
    defaultVisible: false,
    defaultWidth: 160,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.metadata_artist || "—"}</>,
  },
  {
    id: "tag_list",
    header: "Tags",
    defaultVisible: false,
    defaultWidth: 200,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => {
      const tags = parseTagList(track.tag_list);
      if (!tags.length) return <>—</>;
      return <span title={tags.join(", ")}>{tags.join(", ")}</span>;
    },
  },
  {
    id: "released",
    header: "Released",
    sortKey: "released",
    defaultVisible: false,
    defaultWidth: 96,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatRelease(track)}</>,
  },
  {
    id: "favoritings_count",
    header: "Likes",
    sortKey: "favoritings_count",
    defaultVisible: false,
    defaultWidth: 64,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.favoritings_count)}</>,
  },
  {
    id: "reposts_count",
    header: "Reposts",
    sortKey: "reposts_count",
    defaultVisible: false,
    defaultWidth: 72,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.reposts_count)}</>,
  },
  {
    id: "comment_count",
    header: "Comments",
    sortKey: "comment_count",
    defaultVisible: false,
    defaultWidth: 80,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.comment_count)}</>,
  },
  {
    id: "download_count",
    header: "Downloads",
    sortKey: "download_count",
    defaultVisible: false,
    defaultWidth: 84,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.download_count)}</>,
  },
  {
    id: "user_playback_count",
    header: "My plays",
    sortKey: "user_playback_count",
    defaultVisible: false,
    defaultWidth: 72,
    cellClassName:
      "text-muted-foreground shrink-0 text-right text-xs tabular-nums",
    renderBody: ({ track }) => <>{formatPlays(track.user_playback_count)}</>,
  },
  {
    id: "downloadable",
    header: "DL",
    defaultVisible: false,
    defaultWidth: 40,
    cellClassName: "text-muted-foreground shrink-0 flex justify-center",
    renderBody: ({ track }) =>
      track.downloadable || track.download_url ? (
        <Check className="text-primary size-3.5" aria-label="Downloadable" />
      ) : (
        <>—</>
      ),
  },
  {
    id: "access",
    header: "Access",
    sortKey: "access",
    defaultVisible: false,
    defaultWidth: 80,
    cellClassName: "text-muted-foreground shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.access || "—"}</>,
  },
  {
    id: "sharing",
    header: "Sharing",
    sortKey: "sharing",
    defaultVisible: false,
    defaultWidth: 72,
    cellClassName: "text-muted-foreground shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.sharing || "—"}</>,
  },
  {
    id: "license",
    header: "License",
    sortKey: "license",
    defaultVisible: false,
    defaultWidth: 110,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.license || "—"}</>,
  },
  {
    id: "isrc",
    header: "ISRC",
    sortKey: "isrc",
    defaultVisible: false,
    defaultWidth: 120,
    cellClassName: "text-muted-foreground shrink-0 truncate text-xs",
    renderBody: ({ track }) => <>{track.isrc || "—"}</>,
  },
  {
    id: "description",
    header: "Description",
    defaultVisible: false,
    defaultWidth: 240,
    cellClassName: "text-muted-foreground min-w-0 shrink-0 truncate text-xs",
    renderBody: ({ track }) => {
      // Collapse newlines — SC descriptions are multi-line and a raw value
      // would blow out the single-line row.
      const text = track.description?.replace(/\s+/g, " ").trim();
      if (!text) return <>—</>;
      return <span title={track.description}>{text}</span>;
    },
  },
  {
    id: "links",
    header: "Links",
    defaultWidth: 84,
    cellClassName: "shrink-0",
    renderHeader: () => (
      <div className="flex items-center justify-center gap-1">
        <FolderCheck className="size-3 opacity-50" />
        <span className="text-xs opacity-50">Links</span>
      </div>
    ),
    renderBody: ({ track, inCollection, isLiked }) => (
      <div
        className={`flex items-center justify-between ${inCollection ? "opacity-35" : ""}`}
      >
        <div
          className="flex size-5 items-center justify-center"
          title={inCollection ? "In collection" : undefined}
        >
          {inCollection && <FolderCheck className="text-primary size-3.5" />}
        </div>
        <TooltipProvider>
          {track.urn ? (
            <SoundcloudLikeButton trackUrn={track.urn} initialLiked={isLiked} />
          ) : (
            <div className="size-5" />
          )}
          <DownloadMenu track={track} />
          <LinkMenu
            options={searchOptions(track)}
            triggerIcon={<Search className="size-3" />}
            tooltip="Search stores"
            triggerClassName="flex size-5 items-center justify-center opacity-40 transition-opacity hover:opacity-100"
            testId="sc-search"
          />
        </TooltipProvider>
      </div>
    ),
  },
];

// "source" (Discover with 2+ group members) and "playlist_count" (playlist
// picks view) are opt-in; excluded from the standard column-prefs vocabulary
// so they don't appear in the visibility menu and don't get auto-shown for
// callers that don't pass an `isColumnVisible` predicate.
const OPT_IN_COLUMNS = new Set(["source", "playlist_count"]);
export const LIKES_COLUMN_DEFS: ColumnDef[] = LIKES_COLUMNS.filter(
  (c) => !OPT_IN_COLUMNS.has(c.id),
).map((c) => ({
  id: c.id,
  header: c.header,
  required: c.required,
  defaultVisible: c.defaultVisible,
}));

const LIKES_COLUMNS_BY_ID = new Map(LIKES_COLUMNS.map((c) => [c.id, c]));

/** Projection of LIKES_COLUMNS into TrackTable's column shape. TrackTable owns
 *  identity, ordering, widths, and the sortable header chrome; the renderRow
 *  body looks each column back up via LIKES_COLUMNS_BY_ID for its renderBody. */
const TRACK_TABLE_COLUMNS: TrackTableColumn[] = LIKES_COLUMNS.map((c) => ({
  id: c.id,
  header: c.header,
  defaultWidth: c.defaultWidth,
  sortKey: c.sortKey,
  required: c.required,
  className: c.cellClassName,
  renderHeader: c.renderHeader,
}));

function formatDuration(ms: number | undefined): string {
  if (ms == null) return "—";
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Render an SC timestamp as `DD.MM.YYYY`; em-dash for missing/unparseable. */
function formatDate(value: string | undefined): string {
  const t = parseSCTimestamp(value);
  if (t == null) return "—";
  const d = new Date(t);
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}.${mm}.${d.getFullYear()}`;
}

/** SoundCloud key in the notation chosen in Settings; unparseable values
 *  show as SoundCloud sent them. */
function SoundcloudKeyCell({ track }: { track: SCTrack }) {
  const notation = useKeyNotation();
  const key = keyFromSoundcloud(track.key_signature);
  if (!key) return <>{track.key_signature || "—"}</>;
  return <>{notation === "camelot" ? key.camelot : key.name}</>;
}

/** Shared-playlist count set on playlist-picks tracks; undefined elsewhere. */
function playlistCount(track: SCTrack): number | undefined {
  return (track as { __playlistCount?: number }).__playlistCount;
}

function dateValue(value: string | undefined): number {
  return parseSCTimestamp(value) ?? 0;
}

/** Sort value per key. String accessors sort alphabetically, numeric ones
 *  numerically; missing values collapse to `""`/`0` so they group together. */
const SORT_ACCESSORS: Record<SortKey, (t: SCTrack) => string | number> = {
  title: (t) => t.title ?? "",
  artist: (t) => t.user?.username ?? "",
  genre: (t) => t.genre ?? "",
  duration: (t) => t.duration ?? 0,
  playback_count: (t) => t.playback_count ?? 0,
  playlist_count: (t) => playlistCount(t) ?? 0,
  uploaded: (t) => dateValue(t.created_at),
  added: (t) => dateValue(t.addedAt),
  key_signature: (t) => soundcloudKeyRank(t.key_signature),
  label_name: (t) => t.label_name ?? "",
  released: releaseValue,
  favoritings_count: (t) => t.favoritings_count ?? 0,
  reposts_count: (t) => t.reposts_count ?? 0,
  comment_count: (t) => t.comment_count ?? 0,
  download_count: (t) => t.download_count ?? 0,
  user_playback_count: (t) => t.user_playback_count ?? 0,
  isrc: (t) => t.isrc ?? "",
  license: (t) => t.license ?? "",
  access: (t) => t.access ?? "",
  sharing: (t) => t.sharing ?? "",
  metadata_artist: (t) => t.metadata_artist ?? "",
};

/** Split SoundCloud's `tag_list` (space-separated, quotes around multi-word
 *  tags) into individual tags. */
function parseTagList(value: string | undefined): string[] {
  if (!value) return [];
  return Array.from(value.matchAll(/"([^"]*)"|(\S+)/g))
    .map((m) => (m[1] ?? m[2] ?? "").trim())
    .filter(Boolean);
}

/** Release date from SC's split `release_year`/`release_month`/`release_day`
 *  fields. Falls back to just the year when month/day are missing. */
function formatRelease(track: SCTrack): string {
  const { release_year: y, release_month: m, release_day: d } = track;
  if (!y) return "—";
  if (!m) return String(y);
  const mm = String(m).padStart(2, "0");
  if (!d) return `${mm}.${y}`;
  return `${String(d).padStart(2, "0")}.${mm}.${y}`;
}

function releaseValue(track: SCTrack): number {
  const { release_year: y, release_month: m, release_day: d } = track;
  if (!y) return 0;
  return y * 10000 + (m ?? 0) * 100 + (d ?? 0);
}

function formatPlays(count: number | undefined): string {
  if (count == null) return "—";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return String(count);
}

function extractId(track: SCTrack): number {
  if (!track.urn) return 0;
  const parts = track.urn.split(":");
  return parseInt(parts[parts.length - 1], 10) || 0;
}

function artworkUrl(track: SCTrack): string | null {
  const url = track.artwork_url;
  if (!url) return null;
  return api.proxyImageUrl(url);
}

function searchQuery(track: SCTrack): string {
  const artist = track.user?.username ?? "";
  const title = track.title ?? "";
  return `${artist} ${title}`.trim();
}

function purchaseIcon(url: string): { src: string; alt: string } | null {
  try {
    const host = new URL(url).hostname;
    if (host.includes("hypeddit"))
      return { src: "/icons/hypeddit.svg", alt: "Hypeddit" };
    if (host.includes("bandcamp"))
      return { src: "/icons/bandcamp.svg", alt: "Bandcamp" };
    if (host.includes("beatport"))
      return { src: "/icons/beatport.svg", alt: "Beatport" };
  } catch {
    /* invalid url */
  }
  return null;
}

interface LinkOption {
  href: string;
  label: string;
  icon: React.ReactNode;
  /** Detected store logo, when the URL points at a known platform. */
  logo?: { src: string; alt: string };
}

function logoIcon(
  logo: { src: string; alt: string } | null,
  fallback: React.ReactNode,
): React.ReactNode {
  return logo ? (
    <img src={logo.src} alt={logo.alt} className="size-3" />
  ) : (
    fallback
  );
}

/** Every distinct download/purchase link for a track: the direct download, a
 *  store link parsed from the description, and any purchase link. Deduped by
 *  URL so a description that just restates the purchase link isn't listed twice. */
function downloadOptions(track: SCTrack): LinkOption[] {
  const opts: LinkOption[] = [];
  const seen = new Set<string>();
  const add = (o: LinkOption) => {
    if (seen.has(o.href)) return;
    seen.add(o.href);
    opts.push(o);
  };
  if (track.download_url) {
    add({
      href: track.download_url,
      label: "Direct download",
      icon: <Download className="size-3" />,
    });
  }
  const fallback = parseFallbackDownloadUrl(track.description);
  if (fallback) {
    const logo = purchaseIcon(fallback);
    add({
      href: fallback,
      label: logo ? `${logo.alt} (in description)` : "Link in description",
      icon: logoIcon(logo, <Download className="size-3" />),
      logo: logo ?? undefined,
    });
  }
  if (track.purchase_url) {
    const logo = purchaseIcon(track.purchase_url);
    add({
      href: track.purchase_url,
      label: track.purchase_title || (logo ? `Buy on ${logo.alt}` : "Buy"),
      icon: logoIcon(logo, <ShoppingCart className="size-3" />),
      logo: logo ?? undefined,
    });
  }
  return opts;
}

/** Bandcamp + Beatport store searches for a track (always both). */
function searchOptions(track: SCTrack): LinkOption[] {
  const q = encodeURIComponent(searchQuery(track));
  return [
    {
      href: `https://bandcamp.com/search?q=${q}`,
      label: "Bandcamp",
      icon: <img src="/icons/bandcamp.svg" alt="Bandcamp" className="size-3" />,
    },
    {
      href: `https://www.beatport.com/search?q=${q}`,
      label: "Beatport",
      icon: <img src="/icons/beatport.svg" alt="Beatport" className="size-3" />,
    },
  ];
}

/** Render a cluster of related external links behind a single icon: nothing
 *  when empty, a plain link for one option, or a popover selector for several. */
function LinkMenu({
  options,
  triggerIcon,
  tooltip,
  triggerClassName,
  testId,
}: {
  options: LinkOption[];
  triggerIcon: React.ReactNode;
  tooltip: string;
  triggerClassName: string;
  testId: string;
}) {
  if (options.length === 0) return <div className="size-5" />;
  if (options.length === 1) {
    const only = options[0];
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={only.href}
            target="_blank"
            rel="noopener noreferrer"
            className={triggerClassName}
            onClick={(e) => e.stopPropagation()}
            data-testid={testId}
          >
            {triggerIcon}
          </a>
        </TooltipTrigger>
        <TooltipContent>{only.label}</TooltipContent>
      </Tooltip>
    );
  }
  // No Tooltip on the multi-link trigger: a hover tooltip fights the popover
  // for the same pointer target. The chevron badge + title carry the affordance.
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(triggerClassName, "relative")}
          onClick={(e) => e.stopPropagation()}
          data-testid={testId}
          aria-label={tooltip}
          title={tooltip}
        >
          {triggerIcon}
          {/* Badge signalling the icon opens a menu of several links. */}
          <ChevronDown
            className="bg-background absolute -right-1 -bottom-1 size-2 rounded-full"
            strokeWidth={3}
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={2}
        className="w-auto min-w-0 p-1"
        onClick={(e) => e.stopPropagation()}
      >
        {options.map((opt) => (
          <a
            key={`${opt.href}${opt.label}`}
            href={opt.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            data-testid={`${testId}-option`}
            className="hover:bg-accent flex items-center gap-2 rounded-sm px-2 py-1 text-xs whitespace-nowrap transition-colors"
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              {opt.icon}
            </span>
            {opt.label}
          </a>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** Download/purchase links behind one icon. The trigger keeps the detected
 *  store logo (Bandcamp/Beatport/Hypeddit) when there is one, falling back to
 *  a generic download glyph, so the source stays recognizable at a glance. */
function DownloadMenu({ track }: { track: SCTrack }) {
  const options = downloadOptions(track);
  const logo = options.find((o) => o.logo)?.logo;
  return (
    <LinkMenu
      options={options}
      triggerIcon={
        logo ? (
          <img src={logo.src} alt={logo.alt} className="size-3.5" />
        ) : (
          <Download className="size-3" />
        )
      }
      tooltip="Downloads"
      triggerClassName="text-muted-foreground hover:text-foreground flex size-5 items-center justify-center transition-colors"
      testId="sc-download"
    />
  );
}

/** A column enriched with its resolved pixel width. */
type ResolvedLikesCol = LikesCol & { width: number };

interface TrackRowProps {
  track: SCTrack;
  isSelected: boolean;
  isExpanded: boolean;
  inCollection: boolean;
  isLiked: boolean;
  isNew?: boolean;
  onToggleSelect: (shiftKey: boolean) => void;
  onExpand: () => void;
  /** Install the queue starting at this row and begin playback. */
  onStartPlay: () => Promise<void> | void;
  /** Append this track to the end of the play queue. */
  onAddToQueue: () => void;
  /** Insert this track right after the current one. */
  onPlayNext: () => void;
  /** When set, the row's context menu gains "Open track station" — navigate to
   *  the track-station stream seeded by this track. */
  onOpenStation?: () => void;
  /** When set, the row's context menu gains "Open playlist picks" — tracks
   *  ranked by how many of this track's playlists contain them. */
  onOpenPlaylistPicks?: () => void;
  /** When set, the row's context menu gains "Add to playlist" (submenu of the
   *  user's own playlists) and "Create playlist" (SoundCloud view only).
   *  `createCount` is how many tracks the create action would use — the current
   *  checkbox selection when this row is part of it, otherwise just this row. */
  addToPlaylist?: {
    trackUrns: string[];
    playlists: SCPlaylist[];
    loading: boolean;
    onAdd: (playlist: SCPlaylist) => Promise<AddToPlaylistResult>;
    createCount: number;
    onCreatePlaylist: () => void;
  };
  /** When set, the row's context menu gains a "Remove from playlist" item
   *  (shown only when viewing one of the user's own playlists). Acts on the
   *  selection when this row is part of it; `count` is how many. */
  removeFromPlaylist?: {
    count: number;
    onRemove: () => void;
  };
  density: RowDensity;
  /** Columns filtered and ordered per user preferences, with resolved widths. */
  visibleColumns: ResolvedLikesCol[];
  /** When set, the row renders a drag handle and participates in SortableContext. */
  dragHandle?: {
    attributes: React.HTMLAttributes<HTMLButtonElement>;
    listeners: React.DOMAttributes<HTMLButtonElement> | undefined;
    isDragging: boolean;
  };
  /** When set, the whole row can be dragged onto a playlist drop target. */
  playlistDrag?: TrackDragData;
}

type RowDragListeners = React.DOMAttributes<HTMLDivElement> | undefined;

function TrackRowInner({
  track,
  isSelected,
  isExpanded,
  inCollection,
  isLiked,
  isNew,
  onToggleSelect,
  onExpand,
  onStartPlay,
  onAddToQueue,
  onPlayNext,
  onOpenStation,
  onOpenPlaylistPicks,
  addToPlaylist,
  removeFromPlaylist,
  density,
  visibleColumns,
  dragHandle,
  rowDragListeners,
  isRowDragging,
}: TrackRowProps & {
  rowDragListeners?: RowDragListeners;
  isRowDragging?: boolean;
}) {
  const imgUrl = artworkUrl(track);
  const scTrackId = extractId(track);
  const { activeTrack } = usePlayer();
  const isCurrent = activeTrack?.filePath === `soundcloud:${scTrackId}`;
  const unplayable = useIsScUnplayable(scTrackId || null);
  const router = useRouter();

  // Hover prefetch: warm the stream URL + peaks cache after a short dwell.
  // Eliminates the 500–700ms cold SC resolve for rows the user is about
  // to click. Cancelled if the mouse leaves before the dwell elapses.
  const hoverTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wavUrl = track.waveform_url ?? undefined;
  const onPointerEnter = useCallback(() => {
    if (hoverTimeoutRef.current) return;
    hoverTimeoutRef.current = setTimeout(() => {
      hoverTimeoutRef.current = null;
      if (scTrackId) {
        getCachedSoundcloudStreamUrl(scTrackId).catch(() => {});
      }
      if (wavUrl) {
        getCachedSoundcloudPeaks(wavUrl, 800).catch(() => {});
      }
    }, 120);
  }, [scTrackId, wavUrl]);
  const onPointerLeave = useCallback(() => {
    if (hoverTimeoutRef.current) {
      clearTimeout(hoverTimeoutRef.current);
      hoverTimeoutRef.current = null;
    }
  }, []);

  return (
    <TrackQueueMenu
      onPlayNext={onPlayNext}
      onAddToQueue={onAddToQueue}
      disabled={unplayable}
      extraItems={
        scTrackId > 0 ||
        onOpenStation ||
        onOpenPlaylistPicks ||
        addToPlaylist ||
        removeFromPlaylist ? (
          <>
            {scTrackId > 0 && (
              <ContextMenuItem
                data-testid="open-in-breakdown"
                disabled={unplayable}
                onSelect={() =>
                  router.push(
                    trackSourceHref({ kind: "soundcloud", id: scTrackId }),
                  )
                }
                className="text-xs"
              >
                <AudioLines className="size-3.5" />
                Open in Breakdown
              </ContextMenuItem>
            )}
            {onOpenStation && (
              <ContextMenuItem
                data-testid="open-station"
                onSelect={onOpenStation}
                className="text-xs"
              >
                <Radio className="size-3.5" />
                Open track station
              </ContextMenuItem>
            )}
            {onOpenPlaylistPicks && (
              <ContextMenuItem
                data-testid="open-playlist-picks"
                onSelect={onOpenPlaylistPicks}
                className="text-xs"
              >
                <Layers className="size-3.5" />
                Open playlist picks
              </ContextMenuItem>
            )}
            {addToPlaylist && (
              <>
                <TrackPlaylistSubmenu
                  trackUrns={addToPlaylist.trackUrns}
                  playlists={addToPlaylist.playlists}
                  loading={addToPlaylist.loading}
                  onAdd={addToPlaylist.onAdd}
                />
                <ContextMenuItem
                  data-testid="playlist-create"
                  onSelect={addToPlaylist.onCreatePlaylist}
                  className="text-xs"
                >
                  <ListPlus className="size-3.5" />
                  {addToPlaylist.createCount > 1
                    ? `Create playlist (${addToPlaylist.createCount})`
                    : "Create playlist"}
                </ContextMenuItem>
              </>
            )}
            {removeFromPlaylist && (
              <ContextMenuItem
                data-testid="playlist-remove"
                variant="destructive"
                onSelect={removeFromPlaylist.onRemove}
                className="text-xs"
              >
                <ListX className="size-3.5" />
                {removeFromPlaylist.count > 1
                  ? `Remove from playlist (${removeFromPlaylist.count})`
                  : "Remove from playlist"}
              </ContextMenuItem>
            )}
          </>
        ) : undefined
      }
    >
      <div>
        <div
          role="row"
          tabIndex={0}
          aria-current={isCurrent ? "true" : undefined}
          className={`group border-border flex ${ROW_DENSITY_STYLES[density].row} cursor-pointer items-center gap-2 border-b px-3 transition-colors select-none ${isCurrent ? "bg-[var(--brand-soft)]" : isSelected || isExpanded ? "bg-[var(--surface-3)]" : "hover:bg-[var(--surface-3)]"} ${dragHandle?.isDragging || isRowDragging ? "opacity-40" : ""}`}
          {...rowDragListeners}
          onClick={onExpand}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
          onKeyDown={(e) => {
            if (e.key === "Enter") onExpand();
            if (e.key === " ") {
              e.preventDefault();
              onToggleSelect(e.shiftKey);
            }
          }}
        >
          {/* Drag handle */}
          {dragHandle && (
            <button
              {...dragHandle.attributes}
              {...dragHandle.listeners}
              tabIndex={-1}
              aria-label="Drag to reorder"
              data-testid="likes-row-drag-handle"
              onClick={(e) => e.stopPropagation()}
              className="text-muted-foreground/50 hover:text-foreground flex size-4 shrink-0 cursor-grab items-center justify-center opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
            >
              <GripVertical className="size-3" />
            </button>
          )}

          {/* Checkbox */}
          <div
            className="flex w-6 shrink-0 cursor-pointer items-center justify-center self-stretch"
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect(e.shiftKey);
            }}
          >
            <Checkbox
              checked={isSelected}
              className="pointer-events-none size-3.5"
            />
          </div>

          {/* Artwork with hover play/pause overlay — streams via the backend
            HLS endpoint when playback starts. */}
          <CoverPlayButton
            artworkUrl={imgUrl}
            isCurrent={isCurrent}
            onStartPlay={scTrackId ? onStartPlay : undefined}
            unplayable={unplayable}
            label={track.title ?? undefined}
            className={ROW_DENSITY_STYLES[density].cover}
          />

          {/* Reorderable column cells */}
          {visibleColumns.map((col) => (
            <div
              key={col.id}
              data-column-id={col.id}
              className={col.cellClassName}
              style={{ width: col.width }}
            >
              {col.renderBody({
                track,
                isExpanded,
                inCollection,
                isLiked,
                isNew: isNew ?? false,
              })}
            </div>
          ))}
        </div>

        {/* Expanded detail: description */}
        {isExpanded && track.description && (
          <div className="border-border bg-muted border-b px-3 py-2">
            <p className="text-muted-foreground max-w-prose text-xs whitespace-pre-line">
              {track.description}
            </p>
          </div>
        )}
      </div>
    </TrackQueueMenu>
  );
}

function SortableTrackRow(props: TrackRowProps & { sortableId: string }) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: props.sortableId });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  return (
    <div ref={setNodeRef} style={style}>
      <TrackRowInner
        {...props}
        dragHandle={{ attributes, listeners, isDragging }}
      />
    </div>
  );
}

function PlaylistDraggableTrackRow(
  props: TrackRowProps & { dragId: string; playlistDrag: TrackDragData },
) {
  const { dragId, ...rest } = props;
  const { listeners, setNodeRef, isDragging } = useTrackDraggable(
    dragId,
    props.playlistDrag,
  );
  return (
    <div ref={setNodeRef}>
      <TrackRowInner
        {...rest}
        rowDragListeners={listeners as RowDragListeners}
        isRowDragging={isDragging}
      />
    </div>
  );
}

function TrackRow(
  props: TrackRowProps & { sortableId?: string; dragId: string },
) {
  const { sortableId, dragId, ...rest } = props;
  if (sortableId) {
    return <SortableTrackRow {...rest} sortableId={sortableId} />;
  }
  if (rest.playlistDrag) {
    return (
      <PlaylistDraggableTrackRow
        {...rest}
        dragId={dragId}
        playlistDrag={rest.playlistDrag}
      />
    );
  }
  return <TrackRowInner {...rest} />;
}

interface LikesTableProps {
  tracks: SCTrack[];
  selectedIds: Set<number>;
  onToggleSelect: (id: number) => void;
  onRangeSelect: (ids: number[]) => void;
  onSelectAll: () => void;
  onDeselectAll: () => void;
  collectionIds?: Set<number>;
  /** Pre-fetched cached BPMs (track id → bpm). When provided, the table uses
   *  it instead of making its own bulk request — pass it when a parent already
   *  fetched BPMs (e.g. to drive a BPM filter) so there's a single source. */
  bpmCache?: Map<number, number>;
  /** IDs of tracks the authenticated user has liked. When a track's id is in
   *  this set, the like button renders as active. */
  likedIds?: Set<number>;
  newTrackUrns?: Set<string>;
  /** Per-column visibility. When omitted, all columns render. */
  isColumnVisible?: (id: string) => boolean;
  /** User-chosen column order by id. */
  columnOrder?: string[];
  /** Persist a new column order. */
  onColumnOrderChange?: (ids: string[]) => void;
  /** User-resized widths (px) by column id. Missing = use default. */
  columnWidths?: Record<string, number>;
  /** Persist a width on resize commit. */
  onColumnWidthChange?: (id: string, width: number) => void;
  /** Reset a single column's width to its default (double-click handle). */
  onColumnWidthReset?: (id: string) => void;
  /** When provided, rows become drag-reorderable. Called with the new URN order
   *  after each drag. Enabling this forces the natural track order (sort is
   *  cleared and sort controls are disabled). */
  onReorderTracks?: (orderedUrns: string[]) => void;
  /** Reports the current *visible* URN order (after sort). Fires whenever
   *  the sorted display changes so callers can save whatever the user sees. */
  onVisibleOrderChange?: (orderedUrns: string[]) => void;
  /** When set, each row's context menu gains "Open track station", called with
   *  the row's track so the caller can navigate to its station. */
  onOpenStation?: (track: SCTrack) => void;
  /** When set, each row's context menu gains "Open playlist picks", called
   *  with the row's track. */
  onOpenPlaylistPicks?: (track: SCTrack) => void;
  /** Opt-in: add an "Add to playlist" submenu to each row's context menu,
   *  targeting the authenticated user's own SoundCloud playlists. */
  showAddToPlaylist?: boolean;
  /** Rows become draggable onto playlist drop targets of an enclosing
   *  TrackPlaylistDndProvider. Requires `showAddToPlaylist`. */
  dragToPlaylist?: boolean;
  /** When set, each row's context menu gains "Remove from playlist" acting on
   *  this playlist. Only pass when viewing one of the user's own playlists.
   *  `onRemoved` fires after a successful remove so the caller can drop the
   *  row from the displayed list. */
  removeFromPlaylist?: {
    playlistUrn: string;
    onRemoved: (trackUrn: string) => void;
  };
  /** Called when the user scrolls to within a few rows of the list's end. */
  onNearEnd?: () => void;
}

const NEAR_END_ROWS = 50;

export function LikesTable({
  tracks,
  selectedIds,
  onToggleSelect,
  onRangeSelect,
  onSelectAll,
  onDeselectAll,
  collectionIds,
  bpmCache: externalBpmCache,
  likedIds,
  newTrackUrns,
  isColumnVisible,
  columnOrder,
  onColumnOrderChange,
  columnWidths,
  onColumnWidthChange,
  onColumnWidthReset,
  onReorderTracks,
  onVisibleOrderChange,
  onOpenStation,
  onOpenPlaylistPicks,
  showAddToPlaylist,
  dragToPlaylist,
  removeFromPlaylist,
  onNearEnd,
}: LikesTableProps) {
  const reorderEnabled = !!onReorderTracks;
  const { playQueue, currentTrack, reconcileUpcoming, enqueue, playNext } =
    usePlayer();

  // "Add to playlist" submenu (SoundCloud view only). The user's own playlists
  // are shared with the SoundCloud view's list via a module-level cache, so
  // this is a cache hit rather than a second fetch.
  const {
    playlists: myPlaylists,
    loading: playlistsLoading,
    reload: reloadPlaylists,
  } = useUserPlaylists(showAddToPlaylist ? "me" : null);
  const handleAddToPlaylist = useCallback(
    async (
      playlist: SCPlaylist,
      tracksToAdd: SCTrack[],
    ): Promise<AddToPlaylistResult> => {
      if (!playlist.urn) return "error";
      const targetUrns = tracksToAdd
        .map((t) => t.urn)
        .filter((u): u is string => u != null);
      if (targetUrns.length === 0) return "error";
      try {
        // SoundCloud's playlist PUT *replaces* the track set, so read the
        // existing tracks first (cached, shared with the playlist view) and
        // append to them — the playlist metadata carries no tracks.
        const existing = await fetchAllPlaylistTracks(playlist.urn);
        const existingUrns = existing
          .map((t) => t.urn)
          .filter((u): u is string => u != null);
        const existingSet = new Set(existingUrns);
        const toAdd = targetUrns.filter((u) => !existingSet.has(u));
        if (toAdd.length === 0) {
          toast.info(
            targetUrns.length === 1
              ? `Already in "${playlist.title}"`
              : `All ${targetUrns.length} tracks already in "${playlist.title}"`,
          );
          return "exists";
        }
        const updated = await addTracksToPlaylist(playlist.urn, [
          ...existingUrns,
          ...toAdd,
        ]);
        invalidatePlaylistTracks(playlist.urn);
        reloadPlaylists();
        const url = (updated as Record<string, unknown>).permalink_url as
          string | undefined;
        toast.success(
          toAdd.length === 1
            ? `Added to "${playlist.title}"`
            : `Added ${toAdd.length} tracks to "${playlist.title}"`,
          {
            action: url
              ? { label: "Open", onClick: () => window.open(url, "_blank") }
              : undefined,
          },
        );
        return "added";
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to add to playlist",
        );
        return "error";
      }
    },
    [reloadPlaylists],
  );

  // "Remove from playlist" — only wired when the caller is viewing one of the
  // user's own playlists (see the `removeFromPlaylist` prop). Reads the current
  // track set, drops the target, and writes the rest back.
  const removePlaylistUrn = removeFromPlaylist?.playlistUrn;
  const notifyRemoved = removeFromPlaylist?.onRemoved;
  const handleRemoveFromPlaylist = useCallback(
    async (tracksToRemove: SCTrack[]) => {
      if (!removePlaylistUrn) return;
      const targetUrns = tracksToRemove
        .map((t) => t.urn)
        .filter((u): u is string => u != null);
      if (targetUrns.length === 0) return;
      const targetSet = new Set(targetUrns);
      try {
        const existing = await fetchAllPlaylistTracks(removePlaylistUrn);
        const kept = existing
          .map((t) => t.urn)
          .filter((u): u is string => u != null && !targetSet.has(u));
        await addTracksToPlaylist(removePlaylistUrn, kept);
        invalidatePlaylistTracks(removePlaylistUrn);
        targetUrns.forEach((u) => notifyRemoved?.(u));
        reloadPlaylists();
        toast.success(
          targetUrns.length === 1
            ? `Removed "${tracksToRemove[0].title ?? "track"}" from playlist`
            : `Removed ${targetUrns.length} tracks from playlist`,
        );
      } catch (err) {
        toast.error(
          err instanceof Error ? err.message : "Failed to remove from playlist",
        );
      }
    },
    [removePlaylistUrn, notifyRemoved, reloadPlaylists],
  );

  // "Create playlist" from the row context menu. Seeded with the tracks chosen
  // at right-click time (selection or single row) and rendered once below.
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [createTracks, setCreateTracks] = useState<SCTrack[]>([]);
  const openCreatePlaylist = useCallback((tracksForPlaylist: SCTrack[]) => {
    setCreateTracks(tracksForPlaylist);
    setCreateDialogOpen(true);
  }, []);

  // Mirror the current track into a ref so the reconcile effect can read it
  // without making it a dependency — otherwise reconciling (which changes
  // `currentTrack`'s reference) would re-trigger the effect and loop. This
  // effect is declared before the reconcile effect, so the ref is fresh by the
  // time reconcile runs on the same render.
  const currentTrackRef = useRef(currentTrack);
  useEffect(() => {
    currentTrackRef.current = currentTrack;
  }, [currentTrack]);

  // Pre-fill cached BPMs for all tracks in this table in a single bulk
  // request, rather than making one GET per visible row. The map survives
  // re-renders; cells read it via SoundcloudBpmCacheContext. A parent can
  // instead supply `externalBpmCache` (e.g. the SoundCloud library, which
  // fetches BPMs once to drive its BPM filter) — then we skip our own fetch.
  const [internalBpmCache, setInternalBpmCache] = useState<Map<number, number>>(
    new Map(),
  );
  const bpmCache = externalBpmCache ?? internalBpmCache;
  useEffect(() => {
    if (externalBpmCache) return;
    const ids: number[] = [];
    for (const t of tracks) {
      if (t.urn) {
        const parts = t.urn.split(":");
        const id = parseInt(parts[parts.length - 1], 10);
        if (id > 0) ids.push(id);
      }
    }
    if (ids.length === 0) return;
    let cancelled = false;
    api
      .getSoundcloudBpmsBulk(ids)
      .then((resp) => {
        if (cancelled) return;
        const next = new Map<number, number>();
        for (const [k, v] of Object.entries(resp.bpms)) next.set(Number(k), v);
        setInternalBpmCache(next);
      })
      .catch(() => {
        /* Prefill is best-effort; cells fall back to metadata + Detect button. */
      });
    return () => {
      cancelled = true;
    };
  }, [tracks, externalBpmCache]);

  const colVisible = React.useCallback(
    (id: string) => {
      // Opt-in columns only render when the caller explicitly returns true
      // from isColumnVisible. Without this guard, callers that don't pass a
      // predicate would see an empty column on every row.
      if (OPT_IN_COLUMNS.has(id)) return isColumnVisible?.(id) === true;
      if (isColumnVisible) return isColumnVisible(id);
      // No predicate (e.g. the weekly view): fall back to the column's own
      // default so the extended metadata columns stay hidden.
      return LIKES_COLUMNS_BY_ID.get(id)?.defaultVisible !== false;
    },
    [isColumnVisible],
  );
  // Reference column list used by the DragOverlay (which lives outside
  // TrackTable). TrackTable's renderRow body uses its own resolved
  // visibleColumns (which can pick up an in-progress resize via live widths);
  // a drag overlay rendered during a *resize* is not possible in practice
  // (row DnD and column resize use different sensors), so a single stable
  // projection here is fine.
  const visibleColumns = React.useMemo<ResolvedLikesCol[]>(() => {
    const byId = new Map(LIKES_COLUMNS.map((c) => [c.id, c]));
    const seen = new Set<string>();
    const ordered: LikesCol[] = [];
    for (const id of columnOrder ?? []) {
      const c = byId.get(id);
      if (c && !seen.has(id)) {
        ordered.push(c);
        seen.add(id);
      }
    }
    for (const c of LIKES_COLUMNS) {
      if (!seen.has(c.id)) ordered.push(c);
    }
    return ordered
      .filter((c) => colVisible(c.id))
      .map((c) => ({
        ...c,
        width: columnWidths?.[c.id] ?? c.defaultWidth,
      }));
  }, [columnOrder, colVisible, columnWidths]);
  const [sortBy, setSortBy] = useState<SortKey | null>(null);
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const lastSelectedIndexRef = useRef<number | null>(null);

  const sortedTracks = useMemo(() => {
    if (!sortBy) return tracks;
    const accessor = SORT_ACCESSORS[sortBy];
    const sorted = [...tracks].sort((a, b) => {
      const va = accessor(a);
      const vb = accessor(b);
      const cmp =
        typeof va === "string"
          ? va.localeCompare(vb as string)
          : va - (vb as number);
      return sortOrder === "asc" ? cmp : -cmp;
    });
    return sorted;
  }, [tracks, sortBy, sortOrder]);

  // Tracks currently checkbox-selected — the "Create playlist" context action
  // uses these when the right-clicked row is part of the selection.
  const selectedTracks = useMemo(
    () => sortedTracks.filter((t) => selectedIds.has(extractId(t))),
    [sortedTracks, selectedIds],
  );

  // Row reordering is only active when no column sort is applied — otherwise
  // the user's drag target (sorted position) wouldn't map to a meaningful
  // underlying order.
  const reorderable = reorderEnabled && !sortBy;

  // Build a PlayerTrack queue from the currently visible (sorted) SC tracks
  // and start playback at `index`. The clicked row's URL is fetched in
  // parallel with peaks + waveform init rather than serialised before the UI
  // updates.
  const handleStartPlay = useCallback(
    (index: number) => {
      playQueue(
        sortedTracks.map((t) => scTrackToPlayerTrack(t, bpmCache)),
        index,
      );
    },
    [sortedTracks, playQueue, bpmCache],
  );

  // Keep autoplay in step with the filtered/sorted view. The queue is a
  // snapshot taken when playback starts, so a filter applied mid-playback
  // would otherwise keep autoplaying tracks the user just filtered out. When
  // the currently playing track is still visible here (so this table owns the
  // queue), re-derive the upcoming tail from the current visible order after
  // it — leaving the current entry and its index untouched so playback never
  // restarts.
  useEffect(() => {
    const current = currentTrackRef.current;
    if (!current) return;
    const pos = sortedTracks.findIndex(
      (t) => `soundcloud:${extractId(t)}` === current.filePath,
    );
    if (pos < 0) return;
    reconcileUpcoming(
      sortedTracks.slice(pos + 1).map((t) => scTrackToPlayerTrack(t, bpmCache)),
    );
  }, [sortedTracks, bpmCache, reconcileUpcoming]);

  // Report the current visible order (after sort) to callers so they can save
  // whatever the user currently sees.
  const sortedUrnsKey = useMemo(
    () => sortedTracks.map((t) => t.urn ?? "").join("|"),
    [sortedTracks],
  );
  React.useEffect(() => {
    if (!onVisibleOrderChange) return;
    const urns = sortedTracks.map((t) => t.urn).filter((u): u is string => !!u);
    onVisibleOrderChange(urns);
  }, [sortedUrnsKey, sortedTracks, onVisibleOrderChange]);

  const sortableIds = useMemo(
    () =>
      reorderable ? sortedTracks.map((t, i) => t.urn ?? `__idx_${i}`) : [],
    [reorderable, sortedTracks],
  );

  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  );
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const activeDragTrack = useMemo(
    () =>
      activeDragId
        ? (sortedTracks.find(
            (t, i) => (t.urn ?? `__idx_${i}`) === activeDragId,
          ) ?? null)
        : null,
    [activeDragId, sortedTracks],
  );

  function handleReorderDragStart(e: DragStartEvent) {
    setActiveDragId(String(e.active.id));
  }

  function handleReorderDragEnd(e: DragEndEvent) {
    setActiveDragId(null);
    const { active, over } = e;
    if (!over || active.id === over.id || !onReorderTracks) return;
    const ids = sortableIds;
    const oldIdx = ids.indexOf(String(active.id));
    const newIdx = ids.indexOf(String(over.id));
    if (oldIdx < 0 || newIdx < 0) return;
    const nextIds = arrayMove(ids, oldIdx, newIdx).filter(
      (id) => !id.startsWith("__idx_"),
    );
    onReorderTracks(nextIds);
  }

  const density = useRowDensity();
  // Variable row height: expanded rows render an inline description, so the
  // estimator returns a taller value for the currently-expanded row.
  const estimateRowSize = useCallback(
    (index: number) => {
      const rowHeight =
        density === "comfortable"
          ? ROW_HEIGHT
          : ROW_DENSITY_STYLES[density].height;
      const track = sortedTracks[index];
      const id = track ? extractId(track) : 0;
      if (id !== expandedId) return rowHeight;
      if (!track?.description) return rowHeight;
      return rowHeight + 16 + DESCRIPTION_HEIGHT;
    },
    [sortedTracks, expandedId, density],
  );

  // TrackTable's onSort fires with a string (the column's sortKey). LikesCol's
  // sortKey is the typed SortKey, so the cast is safe here.
  function handleSort(key: string) {
    const col = key as SortKey;
    if (col !== sortBy) {
      setSortBy(col);
      setSortOrder("asc");
    } else if (sortOrder === "asc") {
      setSortOrder("desc");
    } else {
      setSortBy(null);
      setSortOrder("asc");
    }
  }

  function handleExpand(track: SCTrack) {
    const id = extractId(track);
    setExpandedId((prev) => (prev === id ? null : id));
  }

  // Stable callback, so the table only reports real scroll movement.
  const nearEndRef = useLatestRef({ onNearEnd, count: sortedTracks.length });
  const handleVisibleRangeChange = useCallback(
    ({ end }: { start: number; end: number }) => {
      const { onNearEnd, count } = nearEndRef.current;
      if (onNearEnd && end >= count - NEAR_END_ROWS) onNearEnd();
    },
    [nearEndRef],
  );

  const someSelected = selectedIds.size > 0;
  const allSelected =
    sortedTracks.length > 0 &&
    sortedTracks.every((t) => {
      const id = extractId(t);
      return id != null && selectedIds.has(id);
    });

  const table = (
    <TrackTable<SCTrack>
      items={sortedTracks}
      columns={TRACK_TABLE_COLUMNS}
      estimateRowSize={estimateRowSize}
      onVisibleRangeChange={handleVisibleRangeChange}
      getItemKey={(index, item) => item?.urn ?? `__idx_${index}`}
      sortBy={sortBy}
      sortOrder={sortOrder}
      onSort={handleSort}
      columnOrder={columnOrder}
      onColumnOrderChange={onColumnOrderChange}
      columnWidths={columnWidths}
      onColumnWidthChange={onColumnWidthChange}
      onColumnWidthReset={onColumnWidthReset}
      isColumnVisible={colVisible}
      headerClassName="gap-2 px-3"
      renderHeaderLead={() => (
        <>
          {reorderable && <div className="size-4 shrink-0" aria-hidden />}
          <div
            className="flex w-6 shrink-0 items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <Checkbox
              checked={
                allSelected ? true : someSelected ? "indeterminate" : false
              }
              onCheckedChange={(checked) =>
                checked ? onSelectAll() : onDeselectAll()
              }
              aria-label="Select all"
              className={cn(
                "size-3.5 cursor-pointer",
                "data-[state=indeterminate]:bg-primary data-[state=indeterminate]:border-primary data-[state=indeterminate]:text-primary-foreground",
                allSelected &&
                  "data-[state=checked]:bg-primary data-[state=checked]:border-primary",
              )}
            />
          </div>
          <div
            className={cn("shrink-0", ROW_DENSITY_STYLES[density].spacer)}
            aria-hidden
          />
        </>
      )}
      renderRow={({ item, index, visibleColumns: tableCols }) => {
        if (!item) return null;
        const track = item;
        const id = extractId(track);
        const sortableId = reorderable
          ? (track.urn ?? `__idx_${index}`)
          : undefined;
        // Project TrackTable's resolved columns back into LikesCol shape so
        // the row keeps its existing renderBody-per-column logic.
        const rowCols: ResolvedLikesCol[] = tableCols
          .map((col) => {
            const lc = LIKES_COLUMNS_BY_ID.get(col.id);
            if (!lc) return null;
            return { ...lc, width: col.width };
          })
          .filter((v): v is ResolvedLikesCol => v !== null);
        // Tracks the playlist actions operate on: the checkbox selection when
        // this row is part of it, otherwise just this row.
        const rowTargets =
          id != null && selectedIds.has(id) ? selectedTracks : [track];
        return (
          <TrackRow
            sortableId={sortableId}
            dragId={`track-drag:${track.urn ?? index}`}
            track={track}
            isSelected={selectedIds.has(id)}
            isExpanded={expandedId === id}
            inCollection={collectionIds?.has(id) ?? false}
            isLiked={likedIds?.has(id) ?? track.user_favorite === true}
            isNew={
              newTrackUrns
                ? track.urn
                  ? newTrackUrns.has(track.urn)
                  : false
                : undefined
            }
            onToggleSelect={(shiftKey) => {
              if (shiftKey && lastSelectedIndexRef.current !== null) {
                const start = Math.min(lastSelectedIndexRef.current, index);
                const end = Math.max(lastSelectedIndexRef.current, index);
                const rangeIds = sortedTracks
                  .slice(start, end + 1)
                  .map(extractId)
                  .filter(Boolean);
                onRangeSelect(rangeIds);
              } else {
                onToggleSelect(id);
                lastSelectedIndexRef.current = index;
              }
            }}
            onExpand={() => handleExpand(track)}
            onStartPlay={() => handleStartPlay(index)}
            onAddToQueue={() => enqueue(scTrackToPlayerTrack(track, bpmCache))}
            onPlayNext={() => playNext(scTrackToPlayerTrack(track, bpmCache))}
            onOpenStation={
              onOpenStation ? () => onOpenStation(track) : undefined
            }
            onOpenPlaylistPicks={
              onOpenPlaylistPicks ? () => onOpenPlaylistPicks(track) : undefined
            }
            addToPlaylist={
              showAddToPlaylist
                ? {
                    // Act on the whole checkbox selection when this row is part
                    // of it, otherwise just this row.
                    trackUrns: rowTargets
                      .map((t) => t.urn)
                      .filter((u): u is string => u != null),
                    playlists: myPlaylists,
                    loading: playlistsLoading,
                    onAdd: (playlist) =>
                      handleAddToPlaylist(playlist, rowTargets),
                    createCount: rowTargets.length,
                    onCreatePlaylist: () => openCreatePlaylist(rowTargets),
                  }
                : undefined
            }
            playlistDrag={
              showAddToPlaylist && dragToPlaylist
                ? {
                    tracks: rowTargets,
                    onAdd: (playlist) =>
                      handleAddToPlaylist(playlist, rowTargets),
                  }
                : undefined
            }
            removeFromPlaylist={
              removeFromPlaylist
                ? {
                    count: rowTargets.length,
                    onRemove: () => handleRemoveFromPlaylist(rowTargets),
                  }
                : undefined
            }
            density={density}
            visibleColumns={rowCols}
          />
        );
      }}
    />
  );

  return (
    <SoundcloudBpmCacheContext.Provider value={bpmCache}>
      {reorderable ? (
        <DndContext
          sensors={dndSensors}
          collisionDetection={closestCenter}
          onDragStart={handleReorderDragStart}
          onDragEnd={handleReorderDragEnd}
          onDragCancel={() => setActiveDragId(null)}
        >
          <SortableContext
            items={sortableIds}
            strategy={verticalListSortingStrategy}
          >
            {table}
          </SortableContext>
          <DragOverlay>
            {activeDragTrack ? (
              <div className="bg-[var(--surface-2)] opacity-95 shadow-lg">
                <TrackRowInner
                  track={activeDragTrack}
                  isSelected={false}
                  isExpanded={false}
                  inCollection={false}
                  isLiked={false}
                  isNew={false}
                  onToggleSelect={() => undefined}
                  onExpand={() => undefined}
                  onStartPlay={() => undefined}
                  onAddToQueue={() => undefined}
                  onPlayNext={() => undefined}
                  density={density}
                  visibleColumns={visibleColumns}
                  dragHandle={{
                    attributes: {},
                    listeners: undefined,
                    isDragging: false,
                  }}
                />
              </div>
            ) : null}
          </DragOverlay>
        </DndContext>
      ) : (
        table
      )}
      {showAddToPlaylist && (
        <CreatePlaylistDialog
          tracks={createTracks}
          open={createDialogOpen}
          onOpenChange={setCreateDialogOpen}
        />
      )}
    </SoundcloudBpmCacheContext.Provider>
  );
}
