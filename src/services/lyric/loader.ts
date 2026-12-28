import type { TrackDetail } from "@shared/types/player";
import type { LyricData, LyricFormat, LyricInput } from "@shared/types/lyrics";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { DEFAULT_LYRIC_FORMAT_ORDER } from "@/types/settings";
import { embeddedLyricFromDetail, resolveLocalRepoLyric, resolveStreamingLyric } from "./resolve";
import { consumePreloadedLyric } from "./preload";

let currentToken = 0;

/**
 * 从外部歌词列表中选出最优格式的索引
 * @param lyrics - 外部歌词列表
 * @param priority - 自定义格式优先级
 * @returns 最优格式的索引，无可用歌词时返回 -1
 */
const bestExternalIndex = (
  lyrics: { format: LyricFormat }[],
  priority?: readonly LyricFormat[],
): number => {
  if (lyrics.length === 0) return -1;
  const order = priority && priority.length > 0 ? priority : DEFAULT_LYRIC_FORMAT_ORDER;
  let bestIdx = 0;
  let bestPriority = order.length;
  for (let i = 0; i < lyrics.length; i++) {
    const p = order.indexOf(lyrics[i].format);
    const rank = p === -1 ? order.length : p;
    if (rank < bestPriority) {
      bestPriority = rank;
      bestIdx = i;
    }
  }
  return bestIdx;
};

/**
 * 读取本地歌词
 * @param detail - 歌曲详细信息
 */
const readLocal = async (
  detail: TrackDetail,
): Promise<{ source: NonNullable<LyricData>; content: string } | null> => {
  const order = useSettingsStore().lyric.lyricFormatOrder ?? DEFAULT_LYRIC_FORMAT_ORDER;
  const idx = bestExternalIndex(detail.externalLyrics, order);
  if (idx !== -1) {
    const ext = detail.externalLyrics[idx];
    const result = await window.api.player.readLyricFile(ext.path);
    if (!result.success || !result.data?.trim()) return embeddedLyricFromDetail(detail);
    return { source: { source: "external", format: ext.format }, content: result.data };
  }
  return embeddedLyricFromDetail(detail);
};

/**
 * Discard lyrics that resolve after the track was replaced or cleared.
 * @param token - Generation that requested the lyrics.
 * @param source - Selected lyric source.
 * @param input - Resolved lyric content.
 */
const commit = (token: number, source: LyricData, input: LyricInput | null): void => {
  if (token !== currentToken) return;
  const media = useMediaStore();
  if (source && !media.track) return;
  media.setLyric(source, input);
};

/**
 * 开始歌词加载并清除上一首的状态
 * @returns 当前加载标识
 */
export const beginLoad = (): number => {
  currentToken++;
  useMediaStore().resetLyricState();
  return currentToken;
};

/**
 * Load local lyric library matches, media-server lyrics, sidecar files, or embedded lyrics.
 * @param detail - Track details with sidecars and embedded lyrics.
 */
export const loadForTrack = async (detail: TrackDetail | null): Promise<void> => {
  const token = beginLoad();
  const media = useMediaStore();
  const track = media.track;
  if (!track || (track.source !== "local" && track.source !== "streaming")) {
    commit(token, null, null);
    return;
  }
  try {
    const preloaded = await consumePreloadedLyric(track);
    if (token !== currentToken) return;
    if (preloaded.hit) {
      commit(token, preloaded.lyric.source, preloaded.lyric.input);
      return;
    }
    const repoHit = await resolveLocalRepoLyric(track, () => token === currentToken);
    if (token !== currentToken) return;
    if (repoHit) {
      commit(token, repoHit.source, repoHit.input);
      return;
    }
    if (track.source === "streaming") {
      const resolved = await resolveStreamingLyric(track);
      if (token !== currentToken) return;
      if (resolved) {
        commit(token, resolved.source, resolved.input);
        return;
      }
    }
    const local = detail ? await readLocal(detail) : null;
    if (token !== currentToken) return;
    commit(token, local?.source ?? null, local ? { content: local.content } : null);
  } catch (err) {
    console.error("[lyricLoader] 本地歌词加载失败", err);
    const embedded = embeddedLyricFromDetail(detail);
    commit(token, embedded?.source ?? null, embedded ? { content: embedded.content } : null);
  }
};

/** Reload current lyrics only when preference fields affecting lyric resolution change. */
export const watchLyricPreference = (): void => {
  const settings = useSettingsStore();
  watch(
    [
      () => settings.lyric.lyricFormatOrder.join(","),
      () => settings.lyric.detectBackgroundLyrics,
      () => settings.system?.localLyric?.enableLocalLyricOverride ?? false,
      () => JSON.stringify(settings.system?.localLyric?.repoDirs ?? []),
    ],
    () => {
      void loadForTrack(useMediaStore().detail);
    },
  );
};
