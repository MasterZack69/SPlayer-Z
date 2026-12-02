import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { normalize } from "@main/apis/common/lyric/utils";
import { buildFingerprint, getMatchedId } from "@main/database/lyricMatchCache";
import { store } from "@main/store";
import { readFileAutoEncoding } from "@main/utils/encoding";
import { DEFAULT_LYRIC_FORMAT_ORDER, type LyricFormat } from "@shared/types/lyrics";
import type { Track } from "@shared/types/player";

const SUPPORTED_FORMATS: Record<string, LyricFormat> = {
  ".ttml": "ttml",
  ".lrc": "lrc",
  ".lys": "lys",
  ".ass": "ass",
  ".srt": "srt",
};

const HEAD_SCAN_LENGTH = 4096;
const HEAD_TAG_RE = /^[ \t]*\[(ti|ar):(.+?)\][ \t]*\r?$/gim;

interface Candidate {
  file: string;
  format: LyricFormat;
  artist: string;
}

type RepoIndex = Map<string, Candidate[]>;

interface TTMLMeta {
  name?: string;
  artist?: string;
  ncmIds: string[];
  qqIds: string[];
}

const repositories = new Map<string, { watcher?: FSWatcher; index: Promise<RepoIndex> }>();

const XML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * Decode common named and numeric XML entities found in TTML metadata attributes.
 * @param value - Raw attribute string.
 * @returns Decoded attribute string.
 */
const decodeXmlEntities = (value: string): string =>
  value
    .replace(/&#x([0-9a-f]+);/gi, (full, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&#(\d+);/g, (full, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&(amp|lt|gt|quot|apos);/g, (full, name: string) => XML_ENTITY_MAP[name] ?? full);

/**
 * Extract AMLL metadata entries from the head section of a TTML file.
 * @param text - Raw TTML document content.
 * @returns Parsed title, artist, and any embedded platform IDs.
 */
const extractTtmlMeta = (text: string): TTMLMeta => {
  const bodyAt = text.indexOf("<body");
  const head = bodyAt > 0 ? text.slice(0, bodyAt) : text.slice(0, 8000);
  const meta: TTMLMeta = { ncmIds: [], qqIds: [] };
  for (const tag of head.matchAll(/<amll:meta\b[^>]*>/gi)) {
    const keyMatch = tag[0].match(/\bkey=(?:"([^"]*)"|'([^']*)')/);
    const valMatch = tag[0].match(/\bvalue=(?:"([^"]*)"|'([^']*)')/);
    const key = keyMatch?.[1] ?? keyMatch?.[2];
    const rawValue = valMatch?.[1] ?? valMatch?.[2];
    if (!key || !rawValue) continue;
    const value = decodeXmlEntities(rawValue);
    if (key === "musicName" && !meta.name) meta.name = value;
    else if (key === "artists" && !meta.artist) meta.artist = value;
    else if (key === "ncmMusicId") meta.ncmIds.push(value);
    else if (key === "qqMusicId") meta.qqIds.push(value);
  }
  return meta;
};

/**
 * Append a candidate under the given index key without duplicating the key's list.
 * @param index - Directory index map.
 * @param key - Normalized lookup key.
 * @param candidate - Lyric candidate metadata.
 */
const addCandidate = (index: RepoIndex, key: string, candidate: Candidate): void => {
  const list = index.get(key);
  if (list) list.push(candidate);
  else index.set(key, [candidate]);
};

/**
 * Derive fallback title/artist lookup keys from filename when no metadata tags or numeric ID exist.
 * @param entryName - Lyric filename including extension.
 * @returns Derived title keys and optional normalized artist hint.
 */
const deriveFilenameFallback = (entryName: string): { keys: string[]; artist?: string } => {
  const stem = basename(entryName, extname(entryName)).trim();
  if (!stem) return { keys: [] };
  const keys: string[] = [];
  let artist: string | undefined;
  const sepIdx = stem.indexOf(" - ");
  if (sepIdx > 0) {
    const left = stem.slice(0, sepIdx).trim();
    const right = stem.slice(sepIdx + 3).trim();
    if (left) artist = left;
    const titlePart = normalize(right);
    if (titlePart) keys.push(`title:${titlePart}`);
  }
  const stemKey = normalize(stem);
  if (stemKey && !keys.includes(`title:${stemKey}`)) {
    keys.push(`title:${stemKey}`);
  }
  return { keys, artist };
};

/**
 * Recursively scan a local lyric root directory and build a metadata lookup index.
 * @param root - Lyric library directory path.
 * @returns Built index mapping lookup keys to candidate files.
 */
const buildIndex = async (root: string): Promise<RepoIndex> => {
  const index: RepoIndex = new Map();

  const visit = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(file);
        continue;
      }
      const format = SUPPORTED_FORMATS[extname(entry.name).toLowerCase()];
      if (!entry.isFile() || !format) continue;

      const keys: string[] = [];
      let title: string | undefined;
      let artist: string | undefined;
      if (format === "ttml" || format === "lrc" || format === "lys") {
        const text = await readFileAutoEncoding(file).catch(() => "");
        if (format === "ttml") {
          const meta = extractTtmlMeta(text);
          keys.push(
            ...meta.ncmIds.map((id) => `netease:${id}`),
            ...meta.qqIds.map((id) => `qqmusic:${id}`),
          );
          title = meta.name;
          artist = meta.artist;
        } else {
          for (const [, key, value] of text.slice(0, HEAD_SCAN_LENGTH).matchAll(HEAD_TAG_RE)) {
            if (!value.trim()) continue;
            if (key.toLowerCase() === "ti") title = value;
            else artist = value;
          }
        }
      }

      // Skip numeric filename IDs when platform IDs are already declared inside the TTML header.
      const fileId = entry.name.match(/(?:^|\.)(\d+)\.[^.]+$/)?.[1];
      if (fileId && keys.length === 0) keys.push(`file:${fileId}`);
      const titleKey = normalize(title);
      if (titleKey) keys.push(`title:${titleKey}`);
      if (keys.length === 0) {
        const fallback = deriveFilenameFallback(entry.name);
        keys.push(...fallback.keys);
        if (!artist && fallback.artist) artist = fallback.artist;
      }

      const candidate: Candidate = { file, format, artist: normalize(artist) };
      for (const key of keys) {
        addCandidate(index, key, candidate);
      }
    }
  };

  await visit(root);
  return index;
};

/**
 * Release directory watchers and cached indexes for directories that were removed or disabled.
 */
export const pruneLocalLyricRepos = (): void => {
  const dirs = store.get("localLyric.enableLocalLyricOverride")
    ? (store.get("localLyric.repoDirs") ?? [])
    : [];
  for (const [dir, repo] of repositories) {
    if (dirs.includes(dir)) continue;
    repo.watcher?.close();
    repositories.delete(dir);
  }
};

/**
 * Close all active directory watchers and clear cached indexes before app shutdown.
 */
export const closeLocalLyricRepos = (): void => {
  for (const repo of repositories.values()) {
    repo.watcher?.close();
  }
  repositories.clear();
};

/**
 * Return a cached or freshly scanned index for a directory, invalidating on recursive changes.
 * @param dir - Lyric library directory path.
 * @returns Directory index promise.
 */
const getIndex = (dir: string): Promise<RepoIndex> => {
  const cached = repositories.get(dir);
  if (cached) return cached.index;

  let watcher: FSWatcher | undefined;
  const entry: { watcher?: FSWatcher; index: Promise<RepoIndex> } = {
    index: Promise.resolve(new Map()),
  };
  const invalidate = (): void => {
    if (repositories.get(dir) === entry) repositories.delete(dir);
    watcher?.close();
  };

  try {
    watcher = watch(dir, { recursive: true, persistent: false }, (event, name) => {
      if (event === "rename" || !name || SUPPORTED_FORMATS[extname(name).toLowerCase()]) {
        invalidate();
      }
    });
    watcher.once("error", invalidate);
    entry.watcher = watcher;
  } catch {
    // Fall back to un-watched scanning when the directory is temporarily unreachable or unsupported.
    return buildIndex(dir);
  }

  entry.index = buildIndex(dir).catch((error) => {
    invalidate();
    throw error;
  });
  repositories.set(dir, entry);
  return entry.index;
};

/**
 * Compute how closely a candidate artist string matches the target track artists.
 * @param candidateArtist - Normalized artist metadata from the lyric file.
 * @param trackArtists - Normalized artists from the track.
 * @returns Lower rank is a closer match (0 exact, 1 partial, 2 mismatch or untagged).
 */
const computeArtistRank = (candidateArtist: string, trackArtists: string[]): number => {
  if (trackArtists.length === 0) return 0;
  if (!candidateArtist) return 2;
  if (
    trackArtists.some((artist) => artist === candidateArtist) ||
    candidateArtist === trackArtists.join("")
  ) {
    return 0;
  }
  if (
    trackArtists.some(
      (artist) => artist.includes(candidateArtist) || candidateArtist.includes(artist),
    )
  ) {
    return 1;
  }
  return 2;
};

/**
 * Match a track against configured local lyric directories by ID, title/artist, or local cache.
 * @param track - Track metadata to match.
 * @param order - Preferred lyric format order.
 * @returns Raw content of the best readable lyric file, or null if none matched.
 */
export const matchLocalLyric = async (
  track: Track,
  order: readonly LyricFormat[] = DEFAULT_LYRIC_FORMAT_ORDER,
): Promise<string | null> => {
  const dirs = store.get("localLyric.repoDirs") ?? [];
  if (!store.get("localLyric.enableLocalLyricOverride") || dirs.length === 0) return null;

  const indexes = await Promise.all(dirs.map(getIndex));
  if (indexes.every((index) => index.size === 0)) return null;

  const attempted = new Set<string>();
  const ranks = order.length > 0 ? order : DEFAULT_LYRIC_FORMAT_ORDER;
  const trackArtists = track.artists.map((artist) => normalize(artist.name)).filter(Boolean);

  const readMatch = async (keys: string[], matchArtists: string[] = []): Promise<string | null> => {
    const candidates: Candidate[] = [];
    for (const index of indexes) {
      for (const key of keys) {
        const files = index.get(key);
        if (files) candidates.push(...files);
      }
    }
    candidates.sort((a, b) => {
      const aFormatRank = ranks.indexOf(a.format);
      const bFormatRank = ranks.indexOf(b.format);
      return (
        computeArtistRank(a.artist, matchArtists) - computeArtistRank(b.artist, matchArtists) ||
        (aFormatRank < 0 ? ranks.length : aFormatRank) -
          (bFormatRank < 0 ? ranks.length : bFormatRank)
      );
    });
    for (const { file } of candidates) {
      if (attempted.has(file)) continue;
      attempted.add(file);
      const text = await readFileAutoEncoding(file).catch(() => "");
      if (text.trim()) return text;
    }
    return null;
  };

  const readById = (platform: "netease" | "qqmusic", id: string, extraId?: string) => {
    const keys = [`${platform}:${id}`];
    if (extraId) keys.push(`${platform}:${extraId}`);
    const numericId = platform === "qqmusic" && extraId && /^\d+$/.test(extraId) ? extraId : id;
    if (/^\d+$/.test(numericId)) keys.push(`file:${numericId}`);
    return readMatch(keys);
  };

  if (track.source === "netease" || track.source === "qqmusic") {
    const hit = await readById(
      track.source,
      track.id,
      track.source === "qqmusic" ? track.extId : undefined,
    );
    if (hit) return hit;
  }

  const titleKey = normalize(track.title);
  if (titleKey) {
    const titleHit = await readMatch([`title:${titleKey}`], trackArtists);
    if (titleHit) return titleHit;
  }

  const fingerprint = buildFingerprint(track);
  for (const platform of ["netease", "qqmusic"] as const) {
    const match = getMatchedId(fingerprint, platform);
    if (!match) continue;
    const hit = await readById(platform, match.platformId, match.extra?.mid);
    if (hit) return hit;
  }
  return null;
};
