import type { MediaInfo, PlaybackContext, Track, TrackDetail } from "@shared/types/player";
import type { LyricData, LyricFormat, LyricInput, LyricLine } from "@shared/types/lyrics";
import { useSettingsStore } from "@/stores/settings";
import { watchLyricPreference } from "@/services/lyric/loader";
import {
  applyLyricLanguages,
  extractLyricAuthors,
  findLyricIndex,
  normalizeLyricLines,
} from "lyric-kit";
import { parsePlaybackLyric } from "@/utils/lyric/parse";
import { applyLyricExclude } from "@/utils/lyric/lyricStripper";
import { estimateLyricTiming } from "@/utils/lyric/estimatedTiming";
import { applyLyricCjkTransform } from "@/utils/lyric/cjkTransform";

export const useMediaStore = defineStore("media", () => {
  watchLyricPreference();

  /** 当前歌曲轻量信息 */
  const track = shallowRef<Track | null>(null);

  /** 当前播放的来源上下文 */
  const playbackContext = shallowRef<PlaybackContext>();

  /** 当前歌曲详细信息 */
  const detail = shallowRef<TrackDetail | null>(null);

  /** 当前选中的歌词数据 */
  const activeLyric = ref<LyricData>(null);

  /** 当前歌词原始内容 */
  const lyricContent = ref<LyricInput | null>(null);

  /** 歌词是否正在加载 */
  const lyricLoading = ref(false);

  /** 当前歌词行索引，-1 表示无匹配 */
  const lyricIndex = ref(-1);

  /** 当前歌词格式 */
  const lyricFormat = computed((): LyricFormat | null => activeLyric.value?.format ?? null);

  /** 当前歌词解析结果 */
  const parsedLyric = shallowRef<LyricLine[]>([]);

  /** 当前歌词文件制作者列表 */
  const lyricAuthors = ref<string[]>([]);

  /** Songwriters supplied by the active lyric file. */
  const lyricSongwriters = ref<string[]>([]);

  /** 同步当前歌词源到主进程 */
  const syncToMain = (): void => {
    try {
      const payload = {
        track: track.value ? toRaw(track.value) : null,
        lyric: toRaw(parsedLyric.value),
        source: activeLyric.value ? toRaw(activeLyric.value) : null,
      };
      window.api.nowPlaying.update(payload);
    } catch (error) {
      console.error("[media] syncToMain failed", error);
    }
  };

  /**
   * Keep decoded details only while they belong to the selected track.
   * @param newTrack - Track selected for playback.
   * @param newDetail - Decoded details when already available.
   */
  const setTrack = (newTrack: Track, newDetail?: TrackDetail): void => {
    const current = track.value;
    const sameTrack =
      current?.id === newTrack.id &&
      current.source === newTrack.source &&
      current.serverId === newTrack.serverId &&
      current.serverRevision === newTrack.serverRevision;
    detail.value = newDetail ?? (sameTrack ? detail.value : null);
    track.value = newTrack;
  };

  /**
   * 更新当前播放的来源上下文
   * @param context - 播放来源上下文
   */
  const setPlaybackContext = (context?: PlaybackContext): void => {
    playbackContext.value = context;
  };

  /**
   * Merges metadata decoded by audio-engine into the current track.
   *
   * Identity fields (id/source/serverId/originalId/platform/path) are preserved, missing
   * display fields fall back to the decoded values (duration), and quality prefers the
   * engine's decoded value, keeping the list estimate only when decoding reports none. For
   * streaming sources the server-provided
   * cover/title/artist/album are authoritative and are never overwritten by the engine.
   * @param info - Decoded media info from the engine
   * @param newDetail - Refreshed track detail, if any
   */
  const enrichTrack = (info: MediaInfo, newDetail?: TrackDetail): void => {
    if (!track.value) return;
    const isStreaming = track.value.source === "streaming";
    // 标题为文件名去后缀派生（如拖拽播放）时，让位给引擎提取的内嵌标签标题
    const fileName = track.value.path?.split(/[\\/]/).pop() ?? "";
    const stem = fileName.replace(/\.[^.]+$/, "");
    const hasExplicitTitle = !!track.value.title && track.value.title !== stem;
    const hasExplicitArtists = track.value.artists && track.value.artists.length > 0;
    track.value = {
      ...track.value,
      title: hasExplicitTitle ? track.value.title : info.title || track.value.title,
      artists: hasExplicitArtists
        ? track.value.artists
        : info.artists && info.artists.length > 0
          ? info.artists
          : track.value.artists,
      album: track.value.album ?? info.album,
      genres: track.value.genres?.length ? track.value.genres : info.genres,
      duration: track.value.duration > 0 ? track.value.duration : info.duration,
      cover: isStreaming ? track.value.cover : (track.value.cover ?? info.cover),
      quality: info.quality ?? track.value.quality,
    };
    if (newDetail) detail.value = newDetail;
  };

  /**
   * 兜底封面：当前 track 无封面时把插件命中的远端 URL 填进去
   * 同时写 cover 与 coverOriginal，使全屏大图与背景/取色一并补上；已有封面不覆盖
   * @param url - 封面图片 URL
   */
  const patchCover = (url: string): void => {
    if (!track.value) return;
    if (track.value.cover && track.value.coverOriginal) return;
    track.value = {
      ...track.value,
      cover: track.value.cover || url,
      coverOriginal: track.value.coverOriginal || url,
    };
  };

  /** Invalidates pending asynchronous lyric transformations. */
  let transformToken = 0;

  /** Clear lyric metadata while the next source is loading. */
  const resetLyricState = (): void => {
    transformToken++;
    activeLyric.value = null;
    lyricContent.value = null;
    parsedLyric.value = [];
    lyricAuthors.value = [];
    lyricSongwriters.value = [];
    lyricIndex.value = -1;
    lyricLoading.value = true;
    syncToMain();
  };

  // Reparse the original lyrics when conversion or estimated timing changes.
  watch(
    () => [useSettingsStore().lyric.cjkTransform, useSettingsStore().lyric.autoGenerateWordByWord],
    () => {
      if (activeLyric.value && lyricContent.value) {
        setLyric(activeLyric.value, lyricContent.value);
      }
    },
  );

  /**
   * Parse and atomically replace the current playback lyrics.
   * @param source - Lyric origin and format.
   * @param input - Original lyrics and optional auxiliary tracks; null clears lyrics.
   */
  const setLyric = (source: LyricData, input: LyricInput | null): void => {
    const token = ++transformToken;
    let nextLines: LyricLine[] = [];
    let authors: string[] = [];
    let songwriters: string[] = [];
    const settings = useSettingsStore();
    if (source && input) {
      try {
        const result = parsePlaybackLyric(input, source.format, {
          detectBackground: settings.lyric.detectBackgroundLyrics,
          preferredLang: settings.locale,
          cleanKangxi: true,
          extractMetadata: true,
          audioChannels: detail.value?.quality.channels ?? track.value?.quality?.channels,
        });
        nextLines = applyLyricExclude(result.lines, track.value);
        normalizeLyricLines(nextLines);
        if (settings.lyric.autoGenerateWordByWord) {
          nextLines = estimateLyricTiming(nextLines, source.format, track.value?.duration);
        }
        applyLyricLanguages(nextLines);
        authors = result.metadata.authors?.length
          ? result.metadata.authors
          : extractLyricAuthors(input.content, source.format);
        songwriters = result.metadata.songwriters ?? [];
      } catch (e) {
        console.error("[media] parse lyric failed:", e);
        nextLines = [];
      }
    }
    // 解析后无有效行视作无歌词
    const hasContent = nextLines.length > 0;
    activeLyric.value = hasContent ? source : null;
    lyricContent.value = hasContent ? input : null;
    parsedLyric.value = nextLines;
    lyricAuthors.value = hasContent && source && input ? authors : [];
    lyricSongwriters.value = hasContent ? songwriters : [];
    lyricIndex.value = -1;
    lyricLoading.value = false;
    syncToMain();

    // 应用 OpenCC 简繁转换
    const cjkMode = settings.lyric.cjkTransform;
    if (hasContent && cjkMode && cjkMode !== "none") {
      applyLyricCjkTransform(nextLines, cjkMode).then((transformed) => {
        if (token !== transformToken) return;
        parsedLyric.value = transformed;
        syncToMain();
      });
    }
  };

  /**
   * 根据播放时间更新歌词行索引
   * @param time - 播放时间
   */
  const updateLyricIndex = (time: number): void => {
    lyricIndex.value = findLyricIndex(parsedLyric.value, time, lyricIndex.value);
  };

  /** Clear the current track, lyrics and credit metadata. */
  const clear = (): void => {
    transformToken++;
    track.value = null;
    playbackContext.value = undefined;
    detail.value = null;
    activeLyric.value = null;
    lyricContent.value = null;
    parsedLyric.value = [];
    lyricAuthors.value = [];
    lyricSongwriters.value = [];
    lyricLoading.value = false;
    lyricIndex.value = -1;
    syncToMain();
  };

  return {
    track,
    playbackContext,
    detail,
    activeLyric,
    lyricContent,
    lyricFormat,
    parsedLyric,
    lyricAuthors,
    lyricSongwriters,
    lyricLoading,
    lyricIndex,
    setTrack,
    setPlaybackContext,
    enrichTrack,
    patchCover,
    resetLyricState,
    setLyric,
    updateLyricIndex,
    clear,
  };
});
