export const SONG_LIST_COLUMNS = [
  "index",
  "title",
  "album",
  "genre",
  "year",
  "actions",
  "duration",
  "size",
] as const;

export const ANALYSIS_LIST_COLUMNS = [
  "index",
  "title",
  "verdict",
  "codec",
  "bitDepth",
  "sampleRate",
  "masteringScore",
  "drMeter",
] as const;

export type SongListColumn = (typeof SONG_LIST_COLUMNS | typeof ANALYSIS_LIST_COLUMNS)[number];

export const SONG_LIST_COLUMN_LABELS: Record<SongListColumn, string> = {
  index: "settings.songListColumns.index",
  title: "songList.title",
  album: "songList.album",
  genre: "songList.genre",
  year: "year.singular",
  actions: "songList.actions",
  duration: "songList.duration",
  size: "songList.size",
  verdict: "analysis.verdictColumn",
  codec: "quality.codec",
  bitDepth: "quality.bitDepth",
  sampleRate: "quality.sampleRate",
  masteringScore: "analysis.mastering.title",
  drMeter: "analysis.levels.drMeter",
};

export const SONG_LIST_COLUMN_WIDTHS: Record<SongListColumn, string> = {
  index: "2rem",
  title: "minmax(0, 1.5fr)",
  album: "minmax(0, 1fr)",
  genre: "minmax(0, 0.7fr)",
  year: "4rem",
  actions: "3rem",
  duration: "4rem",
  size: "4.5rem",
  verdict: "9.5rem",
  codec: "7rem",
  bitDepth: "4.75rem",
  sampleRate: "5.75rem",
  masteringScore: "8rem",
  drMeter: "4.5rem",
};

/** Keep known columns once and append newly introduced columns in default order.
 * @param saved - Persisted column order.
 * @param columns - Available columns in their default order.
 * @returns A complete order containing only built-in columns.
 */
export const normalizeSongListColumnOrder = (
  saved: unknown,
  columns: readonly SongListColumn[],
): SongListColumn[] => {
  const ordered = Array.isArray(saved)
    ? [...new Set(saved.filter((column): column is SongListColumn => columns.includes(column)))]
    : [];
  return [...ordered, ...columns.filter((column) => !ordered.includes(column))];
};

/** Remove unknown hidden columns and keep the title available.
 * @param saved - Persisted visibility exclusions.
 * @param columns - Columns available in this layout.
 * @returns Valid optional columns to hide.
 */
export const normalizeSongListHiddenColumns = (
  saved: unknown,
  columns: readonly SongListColumn[],
): SongListColumn[] =>
  columns.filter((column) => column !== "title" && Array.isArray(saved) && saved.includes(column));
