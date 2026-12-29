import type { Track, TrackDetail } from "@shared/types/player";
import type { LyricData, LyricInput } from "@shared/types/lyrics";
import { detectFormat } from "lyric-kit";
import { useSettingsStore } from "@/stores/settings";
import { DEFAULT_LYRIC_FORMAT_ORDER } from "@/types/settings";
import { requestStreamingLyric } from "./request";

export interface ResolvedLyric {
  source: NonNullable<LyricData>;
  input: LyricInput;
}
export type LocalLyric = { source: NonNullable<LyricData>; content: string };

/**
 * 从内嵌标签提取歌词
 * @param detail - 当前歌曲详情
 * @returns 内嵌歌词或 null
 */
export const embeddedLyricFromDetail = (detail: TrackDetail | null): LocalLyric | null =>
  detail?.embeddedLyric
    ? {
        source: { source: "embedded", format: detectFormat(detail.embeddedLyric) },
        content: detail.embeddedLyric,
      }
    : null;

/**
 * Prepare metadata for local lyric matching across IPC.
 * @param track - Track whose metadata may contain reactive proxies.
 * @returns Plain track fields used by the local matcher.
 */
const toPlainTrack = (track: Track): Track => ({
  id: track.id,
  source: track.source,
  serverId: track.serverId,
  originalId: track.originalId,
  title: track.title,
  artists: track.artists.map((artist) => ({ id: artist.id, name: artist.name })),
  album: track.album ? { id: track.album.id, name: track.album.name } : undefined,
  duration: track.duration,
  path: track.path,
});

/**
 * Match lyrics for a track from configured local lyric directories.
 * @param track - Track metadata used for matching.
 * @param shouldContinue - Callback checked before accepting async results.
 * @returns Matched external lyric or null when disabled or unmatched.
 */
export const resolveLocalRepoLyric = async (
  track: Track,
  shouldContinue: () => boolean = () => true,
): Promise<ResolvedLyric | null> => {
  const settings = useSettingsStore();
  if (!settings.system?.localLyric?.enableLocalLyricOverride) return null;
  const order = settings.lyric?.lyricFormatOrder ?? DEFAULT_LYRIC_FORMAT_ORDER;
  try {
    const resp = await window.api.lyrics.matchLocalLyric(toPlainTrack(track), [...order]);
    if (!resp.ok || !resp.data?.trim() || !shouldContinue()) return null;
    return {
      source: { source: "external", format: detectFormat(resp.data) },
      input: { content: resp.data },
    };
  } catch (err) {
    console.warn("[localLyric] matchLocalLyric failed:", err);
    return null;
  }
};

/**
 * 仅从曲目所属的自托管服务器读取歌词
 * @param track - 服务器曲目
 * @returns 服务器歌词或 null
 */
export const resolveStreamingLyric = async (track: Track): Promise<ResolvedLyric | null> => {
  const text = await requestStreamingLyric(track);
  return text?.trim()
    ? { source: { source: "external", format: detectFormat(text) }, input: { content: text } }
    : null;
};

/**
 * 解析服务器歌词并丢弃过期响应
 * @param track - 服务器曲目
 * @param shouldContinue - 响应是否仍然有效
 * @returns 服务器歌词或 null
 */
export const resolveStreamingByPreference = async (
  track: Track,
  shouldContinue: () => boolean = () => true,
): Promise<ResolvedLyric | null> => {
  const lyric = await resolveStreamingLyric(track);
  return shouldContinue() ? lyric : null;
};

/**
 * Preload local lyric library overrides first, then configured media-server lyrics.
 * @param track - Next track candidate.
 * @param shouldContinue - Validity predicate checked after each async step.
 * @returns Resolved lyric from local lyric library or media server, or null.
 */
export const resolveLyricForPreload = async (
  track: Track,
  shouldContinue: () => boolean,
): Promise<ResolvedLyric | null> => {
  if (track.source !== "local" && track.source !== "streaming") return null;
  const repoLyric = await resolveLocalRepoLyric(track, shouldContinue);
  if (repoLyric) return repoLyric;
  if (!shouldContinue() || track.source !== "streaming") return null;
  return resolveStreamingByPreference(track, shouldContinue);
};
