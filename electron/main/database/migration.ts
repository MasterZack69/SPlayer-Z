import type Database from "better-sqlite3";

/** 当前 schema 版本 */
const SCHEMA_VERSION = 11;

type TableInfoRow = { name: string };

/** 判断表是否存在指定列 */
const hasColumn = (d: Database.Database, table: string, column: string): boolean => {
  const rows = d.prepare(`PRAGMA table_info(${table})`).all() as TableInfoRow[];
  return rows.some((r) => r.name === column);
};

/**
 * Upgrade the local library in place.
 * @param d - Open library database.
 */
export const migrate = (d: Database.Database): void => {
  const version = d.pragma("user_version", { simple: true }) as number;
  let v = version;

  // v1 → v2: 添加 file_mtime / file_ctime 列
  if (v < 2) {
    if (!hasColumn(d, "tracks", "file_mtime")) {
      d.exec("ALTER TABLE tracks ADD COLUMN file_mtime INTEGER");
    }
    if (!hasColumn(d, "tracks", "file_ctime")) {
      d.exec("ALTER TABLE tracks ADD COLUMN file_ctime INTEGER");
    }
    v = 2;
  }

  // v2 → v3: 添加 track 列
  if (v < 3) {
    if (!hasColumn(d, "tracks", "track")) {
      d.exec("ALTER TABLE tracks ADD COLUMN track INTEGER");
    }
    v = 3;
  }

  // v3 → v4: 添加 CUE 分轨列
  if (v < 4) {
    if (!hasColumn(d, "tracks", "cue_path")) {
      d.exec("ALTER TABLE tracks ADD COLUMN cue_path TEXT");
    }
    if (!hasColumn(d, "tracks", "cue_audio_path")) {
      d.exec("ALTER TABLE tracks ADD COLUMN cue_audio_path TEXT");
    }
    if (!hasColumn(d, "tracks", "cue_start_ms")) {
      d.exec("ALTER TABLE tracks ADD COLUMN cue_start_ms INTEGER");
    }
    if (!hasColumn(d, "tracks", "cue_end_ms")) {
      d.exec("ALTER TABLE tracks ADD COLUMN cue_end_ms INTEGER");
    }
    v = 4;
  }

  // v4 → v5: 添加流派列
  if (v < 5) {
    if (!hasColumn(d, "tracks", "genres")) {
      // 不设默认值：NULL 表示该曲目尚未解析过流派，扫描器据此触发一次全量回填
      d.exec("ALTER TABLE tracks ADD COLUMN genres TEXT");
    }
    v = 5;
  }

  // v5 → v6: 早期版本给 genres 写入了空数组，无法区分「无流派」与「未解析」，
  // 这里统一清空以触发一次全量回填（扫描器检测到空值会自动降级为全量扫描）
  // 用空串而非 NULL：早期版本建的列可能带 NOT NULL 约束
  if (v < 6) {
    d.exec("UPDATE tracks SET genres = ''");
    v = 6;
  }

  if (v < 7) {
    if (!hasColumn(d, "tracks", "year")) d.exec("ALTER TABLE tracks ADD COLUMN year INTEGER");
    if (!hasColumn(d, "tracks", "year_scanned"))
      d.exec("ALTER TABLE tracks ADD COLUMN year_scanned INTEGER NOT NULL DEFAULT 0");
    v = 7;
  }

  if (v < 8) {
    d.exec("ALTER TABLE tracks ADD COLUMN disc INTEGER");
    d.exec("ALTER TABLE tracks ADD COLUMN disc_title TEXT");
    d.exec("ALTER TABLE tracks ADD COLUMN disc_scanned INTEGER NOT NULL DEFAULT 0");
    v = 8;
  }

  if (v < 9) {
    // NULL distinguishes existing files from a completed scan of an ordinary Dolby mix.
    d.exec("ALTER TABLE tracks ADD COLUMN dolby_atmos INTEGER");
    v = 9;
  }

  if (v < 10) {
    // NULL schedules a one-time tag read for files indexed before advisory support.
    d.exec("ALTER TABLE tracks ADD COLUMN explicit INTEGER");
    v = 10;
  }

  if (v < 11) {
    // Keep existing report filenames while verifying their device-independent identities.
    if (!hasColumn(d, "analysis_verdicts", "source_key"))
      d.exec("ALTER TABLE analysis_verdicts ADD COLUMN source_key TEXT");
    v = 11;
  }

  // 版本无关部分
  // 补 lyric_match_cache.extra 列
  if (!hasColumn(d, "lyric_match_cache", "extra")) {
    d.exec("ALTER TABLE lyric_match_cache ADD COLUMN extra TEXT");
  }

  if (v < SCHEMA_VERSION) v = SCHEMA_VERSION;
  if (v !== version) {
    d.pragma(`user_version = ${v}`);
  }
};
