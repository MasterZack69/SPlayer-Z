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
export type LyricSource = "external" | "embedded";

/** 歌词数据 */
export type LyricData = {
  source: LyricSource;
  format: LyricFormat;
} | null;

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
