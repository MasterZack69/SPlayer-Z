import type { Platform } from "./platform";
import type { Track } from "./player";
import type {
  LyricFormat,
  LyricInput,
  LyricLine,
  LyricMetadata,
  LyricResult,
  LyricSpan,
  LyricWord,
} from "lyric-kit";

export type {
  LyricFormat,
  LyricInput,
  LyricLine,
  LyricMetadata,
  LyricResult,
  LyricSpan,
  LyricWord,
};

/** 默认格式优先级 */
export const DEFAULT_LYRIC_FORMAT_ORDER: readonly LyricFormat[] = [
  "ttml",
  "lys",
  "qrc",
  "krc",
  "yrc",
  "lrc",
  "ass",
  "srt",
];

/** 歌词来源 */
export type LyricSource = "external" | "embedded" | "online";

/** 歌词数据 */
export type LyricData = {
  source: LyricSource;
  format: LyricFormat;
  /** 在线歌词所属平台，仅 source=online 时有值 */
  platform?: Platform;
} | null;

/** 平台额外字段 */
export interface LyricMatchExtra {
  /** QM 的 mid */
  mid?: string;
}

/** 歌词匹配结果 */
export interface LyricMatchResult extends LyricInput {
  platform: Platform;
  /** 主歌词格式 */
  format: LyricFormat;
  /** 平台额外字段，netease/kugou 暂未使用 */
  extra?: LyricMatchExtra;
}

/** 歌词匹配 IPC 响应 */
export type LyricMatchResponse =
  { ok: true; data: LyricMatchResult | null } | { ok: false; error: string };

/** TTML 抓取 IPC 响应 */
export type LyricTTMLResponse = { ok: true; data: string | null } | { ok: false; error: string };

/** Local lyric repository IPC response. */
export type LyricTextResponse = { ok: true; data: string | null } | { ok: false; error: string };

/** Lyric IPC bridge exposed to the renderer process. */
export interface LyricsApi {
  /**
   * Match a track against configured local lyric directories.
   * @param track - Track metadata used for matching.
   * @param order - Preferred lyric format order.
   * @returns IPC response carrying raw lyric text or null.
   */
  matchLocalLyric: (track: Track, order: readonly LyricFormat[]) => Promise<LyricTextResponse>;
  /**
   * Open a directory dialog to pick a local lyric folder.
   * @returns Selected folder path or null when canceled.
   */
  pickLyricRepoDir: () => Promise<string | null>;
}
