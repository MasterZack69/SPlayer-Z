import path from "node:path";
import type { Track, Artist, Album, AudioQuality } from "@shared/types/player";
import type { AlbumSummary, ArtistSummary, GenreSummary } from "@shared/types/library";
import type { LibraryStats } from "@shared/types/stats";
import { getDb } from "./index";
import { GENRE_ALIASES, normalizeGenre } from "@shared/utils/genre";

/** Apply shared browsing aliases in SQL without rewriting stored genre tags. */
const genreNameSql = `CASE LOWER(TRIM(g.value)) ${Object.entries(GENRE_ALIASES)
  .map(([alias, name]) => `WHEN '${alias}' THEN '${name}'`)
  .join(" ")} ELSE TRIM(g.value) END`;

/** 数据库行类型 */
interface TrackRow {
  id: string;
  path: string;
  cue_path: string | null;
  cue_audio_path: string | null;
  cue_start_ms: number | null;
  cue_end_ms: number | null;
  title: string;
  track?: number;
  disc?: number | null;
  disc_title?: string | null;
  year?: number | null;
  explicit: number | null;
  artists: string;
  album: string | null;
  genres: string | null;
  duration: number;
  cover: string | null;
  codec: string | null;
  dolby_atmos: number | null;
  sample_rate: number | null;
  bit_rate: number | null;
  channels: number | null;
  bits_per_sample: number | null;
  file_size: number;
  file_mtime: number | null;
  file_ctime: number | null;
  scanned_at: number;
}

/**
 * Restore a local track and its scanned audio properties.
 * @param row - Stored library record.
 * @returns Lightweight track for browsing and playback.
 */
const rowToTrack = (row: TrackRow): Track => {
  const quality: AudioQuality | undefined =
    row.codec != null
      ? {
          codec: row.codec,
          ...(row.dolby_atmos === 1 && { dolbyAtmos: true }),
          sampleRate: row.sample_rate ?? 0,
          bitRate: row.bit_rate ?? 0,
          channels: row.channels ?? 0,
          bitsPerSample: row.bits_per_sample ?? 0,
        }
      : undefined;

  return {
    id: row.id,
    source: "local",
    path: row.path,
    cuePath: row.cue_path ?? undefined,
    cueAudioPath: row.cue_audio_path ?? undefined,
    cueStartMs: row.cue_start_ms ?? undefined,
    cueEndMs: row.cue_end_ms ?? undefined,
    title: row.title,
    track: row.track ?? undefined,
    disc: row.disc ?? undefined,
    discTitle: row.disc_title ?? undefined,
    year: row.year ?? undefined,
    explicit: row.explicit === 1,
    artists: JSON.parse(row.artists) as Artist[],
    album: row.album ? (JSON.parse(row.album) as Album) : undefined,
    genres: row.genres ? (JSON.parse(row.genres) as string[]) : [],
    duration: row.duration,
    cover: row.cover ?? undefined,
    fileSize: row.file_size ?? undefined,
    mtime: row.file_mtime ?? undefined,
    ctime: row.file_ctime ?? undefined,
    quality,
  };
};

/** 查询全部曲目（含被 CUE 引用的容器整轨，供扫描器读取时长/封面等） */
export const getAllTracks = (): Track[] => {
  const rows = getDb().prepare("SELECT * FROM tracks").all() as TrackRow[];
  return rows.map(rowToTrack);
};

/**
 * 排除被 CUE 分轨引用的容器整轨文件的 WHERE 片段
 * 容器整轨（如整张原盘 flac）已被虚拟分轨取代，不应在曲库中重复出现
 * @param col - 外层曲目的 path 列（json_each 也有 path 列，带别名时须显式限定）
 */
const excludeCueContainer = (col = "path"): string =>
  `${col} NOT IN (SELECT cue_audio_path FROM tracks WHERE cue_audio_path IS NOT NULL)`;

/** 获取曲目总数（不含 CUE 容器整轨） */
export const getTrackCount = (): number => {
  const row = getDb()
    .prepare(`SELECT COUNT(*) as count FROM tracks WHERE ${excludeCueContainer()}`)
    .get() as { count: number };
  return row.count;
};

/** 随机取一首曲目，库为空时返回 null */
export const getRandomTrack = (): Track | null => {
  const row = getDb()
    .prepare(`SELECT * FROM tracks WHERE ${excludeCueContainer()} ORDER BY RANDOM() LIMIT 1`)
    .get() as TrackRow | undefined;
  return row ? rowToTrack(row) : null;
};

/** 随机取多首曲目 */
export const getRandomTracks = (limit: number): Track[] => {
  const safe = Math.max(0, Math.min(limit | 0, 500));
  if (safe === 0) return [];
  const rows = getDb()
    .prepare(`SELECT * FROM tracks WHERE ${excludeCueContainer()} ORDER BY RANDOM() LIMIT ?`)
    .all(safe) as TrackRow[];
  return rows.map(rowToTrack);
};

/** 用于增量扫描比对的文件记录 */
export interface FileRecord {
  path: string;
  mtime: number;
  size: number;
  forceScan?: boolean;
}

/**
 * Keep all real files for removal detection and flag incomplete metadata.
 * @returns File identities and incremental scan decisions.
 */
export const getFileRecords = (): FileRecord[] => {
  return getDb()
    .prepare(
      `SELECT path, COALESCE(file_mtime, 0) AS mtime, file_size AS size,
        (year_scanned = 0 OR disc_scanned = 0 OR explicit IS NULL OR
          (dolby_atmos IS NULL AND codec IN ('eac3', 'truehd'))) AS pending
       FROM tracks WHERE cue_path IS NULL`,
    )
    .all()
    .map((row) => {
      const record = row as FileRecord & { pending: number | null };
      return {
        path: record.path,
        mtime: record.mtime,
        size: record.size,
        forceScan: record.pending === 1,
      };
    });
};

/** 批量插入/更新的扫描结果 */
export interface UpsertTrack {
  id: string;
  path: string;
  cuePath?: string;
  cueAudioPath?: string;
  cueStartMs?: number;
  cueEndMs?: number;
  title: string;
  track?: number;
  disc?: number | null;
  discTitle?: string | null;
  year?: number | null;
  explicit: boolean;
  artists: Artist[];
  album?: Album;
  /** 流派列表（已解析拆分） */
  genres?: string[];
  duration: number;
  cover?: string;
  codec?: string;
  dolbyAtmos?: boolean;
  sampleRate?: number;
  bitRate?: number;
  channels?: number;
  bitsPerSample?: number;
  fileSize: number;
  mtime: number;
  ctime: number;
}

/**
 * Store scanned tags and mark completed metadata reads in one transaction.
 * @param tracks - Scanner or tag-editor results.
 */
export const upsertTracks = (tracks: UpsertTrack[]): void => {
  if (tracks.length === 0) return;
  const d = getDb();
  const stmt = d.prepare(`
    INSERT OR REPLACE INTO tracks
      (id, path, cue_path, cue_audio_path, cue_start_ms, cue_end_ms, title, track, year, year_scanned,
       disc, disc_title, disc_scanned, explicit, artists, album, genres, duration, cover, codec,
       dolby_atmos, sample_rate, bit_rate, channels, bits_per_sample, file_size, file_mtime, file_ctime, scanned_at)
    VALUES
      (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const now = Date.now();
  const tx = d.transaction(() => {
    for (const t of tracks) {
      stmt.run(
        t.id,
        t.path,
        t.cuePath ?? null,
        t.cueAudioPath ?? null,
        t.cueStartMs ?? null,
        t.cueEndMs ?? null,
        t.title,
        t.track ?? null,
        t.year ?? null,
        t.disc ?? null,
        t.discTitle ?? null,
        Number(t.explicit),
        JSON.stringify(t.artists),
        t.album ? JSON.stringify(t.album) : null,
        JSON.stringify(t.genres ?? []),
        t.duration,
        t.cover ?? null,
        t.codec ?? null,
        t.dolbyAtmos == null ? null : Number(t.dolbyAtmos),
        t.sampleRate ?? null,
        t.bitRate ?? null,
        t.channels ?? null,
        t.bitsPerSample ?? null,
        t.fileSize,
        t.mtime,
        t.ctime,
        now,
      );
    }
  });
  tx();
};

/** 查询指定目录下的 CUE 虚拟曲目路径 */
export const getCueTrackPathsByDirs = (dirs: string[]): string[] => {
  if (dirs.length === 0) return [];
  const rows: { path: string }[] = [];
  const stmt = getDb().prepare("SELECT path FROM tracks WHERE cue_path LIKE ?");
  for (const dir of dirs) {
    const prefix = dir.endsWith("/") || dir.endsWith("\\") ? dir : dir + path.sep;
    rows.push(...(stmt.all(prefix + "%") as { path: string }[]));
  }
  return rows.map((row) => row.path);
};

/** 批量删除曲目（按路径） */
export const deleteTracksByPaths = (paths: string[]): void => {
  if (paths.length === 0) return;
  const d = getDb();
  const removeMemberships = d.prepare(
    `DELETE FROM playlist_tracks
     WHERE playlist_id IN (SELECT id FROM playlists WHERE type = 'local')
       AND track_id IN (
         SELECT id FROM tracks WHERE path = ? OR cue_audio_path = ? OR cue_path = ?
       )`,
  );
  const stmt = d.prepare("DELETE FROM tracks WHERE path = ? OR cue_audio_path = ? OR cue_path = ?");
  const tx = d.transaction(() => {
    for (const p of paths) {
      removeMemberships.run(p, p, p);
      stmt.run(p, p, p);
    }
  });
  tx();
};

/** Search indexed song text and calendar years with literal wildcard escaping.
 * @param query - User-supplied search text.
 */
export const searchTracks = (query: string): Track[] => {
  const escaped = query.replace(/[%_\\]/g, "\\$&");
  const pattern = `%${escaped}%`;
  const rows = getDb()
    .prepare(
      `SELECT * FROM tracks
       WHERE (title LIKE ? ESCAPE '\\' OR artists LIKE ? ESCAPE '\\' OR album LIKE ? ESCAPE '\\' OR genres LIKE ? ESCAPE '\\' OR CAST(year AS TEXT) LIKE ? ESCAPE '\\')
         AND ${excludeCueContainer()}`,
    )
    .all(pattern, pattern, pattern, pattern, pattern) as TrackRow[];
  return rows.map(rowToTrack);
};

/** 删除指定目录下的所有曲目 */
export const deleteTracksByDir = (dir: string): void => {
  const prefix = dir.endsWith("/") || dir.endsWith("\\") ? dir : dir + path.sep;
  const patterns = [prefix + "%", prefix + "%", prefix + "%"];
  const database = getDb();
  database.transaction(() => {
    database
      .prepare(
        `DELETE FROM playlist_tracks
         WHERE playlist_id IN (SELECT id FROM playlists WHERE type = 'local')
           AND track_id IN (
             SELECT id FROM tracks WHERE path LIKE ? OR cue_path LIKE ? OR cue_audio_path LIKE ?
           )`,
      )
      .run(...patterns);
    database
      .prepare("DELETE FROM tracks WHERE path LIKE ? OR cue_path LIKE ? OR cue_audio_path LIKE ?")
      .run(...patterns);
  })();
};

/** 专辑列表 */
export const getAlbumList = (): AlbumSummary[] => {
  const rows = getDb()
    .prepare(
      `SELECT
         json_extract(album, '$.name') AS name,
         MAX(CASE WHEN cover IS NOT NULL THEN cover END) AS cover,
         MAX(artists) AS artists,
         COUNT(*) AS trackCount,
         json_group_array(DISTINCT year) AS years
       FROM tracks
       WHERE album IS NOT NULL AND json_extract(album, '$.name') IS NOT NULL
         AND ${excludeCueContainer()}
       GROUP BY name`,
    )
    .all() as {
    name: string;
    cover: string | null;
    artists: string;
    trackCount: number;
    years: string;
  }[];
  return rows.map((row) => ({
    name: row.name,
    cover: row.cover ?? undefined,
    years: (JSON.parse(row.years) as (number | null)[])
      .filter((year): year is number => year !== null)
      .sort((a, b) => a - b),
    artist: (JSON.parse(row.artists) as Artist[]).map((a) => a.name).join(" / "),
    trackCount: row.trackCount,
  }));
};

/** 歌手列表 */
export const getArtistList = (): ArtistSummary[] => {
  const rows = getDb()
    .prepare(
      `SELECT
         json_extract(a.value, '$.name') AS name,
         COUNT(DISTINCT t.id) AS trackCount,
         MAX(CASE WHEN t.cover IS NOT NULL THEN t.cover END) AS cover
       FROM tracks t, json_each(t.artists) a
       WHERE json_extract(a.value, '$.name') IS NOT NULL
         AND TRIM(json_extract(a.value, '$.name')) != ''
         AND ${excludeCueContainer("t.path")}
       GROUP BY name`,
    )
    .all() as { name: string; trackCount: number; cover: string | null }[];
  return rows.map((row) => ({
    name: row.name,
    trackCount: row.trackCount,
    cover: row.cover ?? undefined,
  }));
};

/**
 * Group local genres by browsing label, counting each track only once.
 * @param ignoreMusicGenre - Exclude the exact generic Music label.
 */
export const getGenreList = (ignoreMusicGenre = true): GenreSummary[] => {
  const rows = getDb()
    .prepare(
      `SELECT
         MIN(${genreNameSql}) AS name,
         COUNT(DISTINCT t.id) AS trackCount,
         MAX(CASE WHEN t.cover IS NOT NULL THEN t.cover END) AS cover
       FROM tracks t, json_each(COALESCE(NULLIF(t.genres, ''), '[]')) g
       WHERE g.value IS NOT NULL
         AND TRIM(g.value) != ''
         AND (? = 0 OR LOWER(TRIM(g.value)) != 'music')
         AND ${excludeCueContainer("t.path")}
       GROUP BY LOWER(${genreNameSql})
       ORDER BY trackCount DESC, name`,
    )
    .all(Number(ignoreMusicGenre)) as { name: string; trackCount: number; cover: string | null }[];
  return rows.map((row) => ({
    name: row.name,
    trackCount: row.trackCount,
    cover: row.cover ?? undefined,
  }));
};

/**
 * Retrieve local tracks under a canonical genre or any supported alias.
 * @param genreName - Genre tag or browsing label.
 * @param ignoreMusicGenre - Exclude the exact generic Music label.
 * @returns Distinct matching tracks with their original genre metadata.
 */
export const getGenreTracks = (genreName: string, ignoreMusicGenre = true): Track[] => {
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT t.* FROM tracks t, json_each(COALESCE(NULLIF(t.genres, ''), '[]')) g
       WHERE LOWER(${genreNameSql}) = LOWER(?)
         AND (? = 0 OR LOWER(TRIM(g.value)) != 'music')
         AND ${excludeCueContainer("t.path")}`,
    )
    .all(normalizeGenre(genreName), Number(ignoreMusicGenre)) as TrackRow[];
  return rows.map(rowToTrack);
};

/**
 * Loads every track of an album.
 *
 * The explicit ordering matters: rows arrive in parallel-scan completion order, so without
 * ORDER BY the album would list its tracks in random order. Missing track numbers go last,
 * and equal numbers fall back to the file path.
 * @param albumName - Album name
 * @returns Tracks of the album
 */
export const getAlbumTracks = (albumName: string): Track[] => {
  const rows = getDb()
    .prepare(
      `SELECT * FROM tracks WHERE json_extract(album, '$.name') = ? AND ${excludeCueContainer()}
       ORDER BY track IS NULL, track, path`,
    )
    .all(albumName) as TrackRow[];
  return rows.map(rowToTrack);
};

/** 按歌手名获取全部曲目 */
export const getArtistTracks = (artistName: string): Track[] => {
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT t.* FROM tracks t, json_each(t.artists) a
       WHERE LOWER(json_extract(a.value, '$.name')) = LOWER(?)
         AND ${excludeCueContainer("t.path")}`,
    )
    .all(artistName) as TrackRow[];
  return rows.map(rowToTrack);
};

/**
 * Read authoritative library counts, duration, size, and audio formats.
 * @param ignoreMusicGenre - Exclude Music from the distinct genre count.
 */
export const getLibraryStats = (ignoreMusicGenre = true): LibraryStats => {
  const d = getDb();
  const aggregate = d
    .prepare(
      `SELECT COUNT(*) AS trackCount,
              COALESCE(SUM(duration), 0) AS totalDurationMs,
              COALESCE(SUM(file_size), 0) AS totalFileSize
       FROM tracks
       WHERE ${excludeCueContainer()}`,
    )
    .get() as { trackCount: number; totalDurationMs: number; totalFileSize: number };

  const albumRow = d
    .prepare(
      `SELECT COUNT(DISTINCT json_extract(album, '$.name')) AS count
       FROM tracks
       WHERE album IS NOT NULL AND json_extract(album, '$.name') IS NOT NULL
         AND ${excludeCueContainer()}`,
    )
    .get() as { count: number };

  const artistRow = d
    .prepare(
      `SELECT COUNT(DISTINCT json_extract(a.value, '$.name')) AS count
       FROM tracks t, json_each(t.artists) a
       WHERE json_extract(a.value, '$.name') IS NOT NULL
         AND TRIM(json_extract(a.value, '$.name')) != ''
         AND ${excludeCueContainer("t.path")}`,
    )
    .get() as { count: number };

  const genreRow = d
    .prepare(
      `SELECT COUNT(DISTINCT LOWER(${genreNameSql})) AS count
       FROM tracks t, json_each(COALESCE(NULLIF(t.genres, ''), '[]')) g
       WHERE g.value IS NOT NULL
         AND TRIM(g.value) != ''
         AND (? = 0 OR LOWER(TRIM(g.value)) != 'music')
         AND ${excludeCueContainer("t.path")}`,
    )
    .get(Number(ignoreMusicGenre)) as { count: number };

  const codecs = d
    .prepare(
      `SELECT LOWER(TRIM(COALESCE(codec, ''))) AS codec, COUNT(*) AS count
       FROM tracks
       WHERE ${excludeCueContainer()}
       GROUP BY 1
       ORDER BY count DESC, codec`,
    )
    .all() as LibraryStats["codecs"];

  return {
    trackCount: aggregate.trackCount,
    albumCount: albumRow.count,
    artistCount: artistRow.count,
    genreCount: genreRow.count,
    totalDurationMs: aggregate.totalDurationMs,
    totalFileSize: aggregate.totalFileSize,
    codecs,
  };
};

/**
 * 是否存在尚未解析过流派的曲目
 * 空值（NULL 或空串）表示该曲目还没解析过流派，用于触发一次全量扫描回填历史曲目
 * @returns 存在待回填曲目时返回 true
 */
export const hasTracksMissingGenres = (): boolean => {
  const row = getDb()
    .prepare("SELECT EXISTS(SELECT 1 FROM tracks WHERE genres IS NULL OR genres = '') AS missing")
    .get() as { missing: number };
  return row.missing === 1;
};

/** 按 ID 批量获取曲目 */
export const getTracksByIds = (ids: string[]): Track[] => {
  if (ids.length === 0) return [];
  const placeholders = ids.map(() => "?").join(",");
  const rows = getDb()
    .prepare(`SELECT * FROM tracks WHERE id IN (${placeholders})`)
    .all(...ids) as TrackRow[];
  return rows.map(rowToTrack);
};

/**
 * Find unchanged CUE sheets that still need metadata from their audio files.
 * @returns Virtual track paths awaiting a metadata refresh.
 */
export const getPendingMetadataPaths = (): Set<string> =>
  new Set(
    (
      getDb()
        .prepare(
          "SELECT path FROM tracks WHERE cue_path IS NOT NULL AND (year_scanned = 0 OR disc_scanned = 0 OR explicit IS NULL)",
        )
        .all() as { path: string }[]
    ).map((row) => row.path),
  );
