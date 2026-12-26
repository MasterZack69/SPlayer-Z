import { useSettingsStore } from "@/stores/settings";
import { useMediaStore } from "@/stores/media";
import { findLyricIndex } from "lyric-kit";
import { formatTime } from "@/utils/time";

/**
 * Provide lyric previews and snap targets for synchronized tracks.
 * @returns Progress tooltip and seek helpers.
 */
export const useProgressLyric = () => {
  const settingsStore = useSettingsStore();
  const mediaStore = useMediaStore();

  /**
   * Find a synchronized lyric preview.
   * @param time - Playback position in milliseconds.
   * @returns The preview text or null when there is no matching cue.
   */
  const getLyricAtTime = (time: number): string | null => {
    const lyrics = mediaStore.parsedLyric;
    if (!lyrics.length || mediaStore.untimedLyric) return null;

    const index = findLyricIndex(lyrics, time);
    if (index === -1) return null;

    const line = lyrics[index];
    // 获取歌词文本
    const text = line.words?.map((w) => w.word).join("") || line.translatedLyric || "";
    if (!text) return null;

    // 截断过长的歌词
    return text.length > 30 ? text.slice(0, 30) + "..." : text;
  };

  /**
   * 格式化进度条提示信息
   * @param time - 播放时间（毫秒）
   * @returns 格式化的提示文本
   */
  const formatTooltip = (time: number): string => {
    const timeStr = formatTime(time);
    if (!settingsStore.player.showProgressLyric) return timeStr;
    const lyric = getLyricAtTime(time);
    return lyric ? `${timeStr} / ${lyric}` : timeStr;
  };

  /**
   * Snap a seek to a nearby lyric cue when available.
   * @param time - Requested position in milliseconds.
   * @returns The cue time or the original position.
   */
  const snapToNearestLyric = (time: number): number => {
    if (!settingsStore.player.snapToLyric) return time;

    const lyrics = mediaStore.parsedLyric;
    if (!lyrics.length || mediaStore.untimedLyric) return time;

    const currentIdx = findLyricIndex(lyrics, time);

    // 优先检查下一行（预备开始）
    const nextIdx = currentIdx + 1;
    if (nextIdx < lyrics.length) {
      const nextLine = lyrics[nextIdx];
      // 距离下一行开头 2.5 秒内，吸附到下一行
      if (nextLine.startTime - time <= 2500) {
        return nextLine.startTime;
      }
    }

    // 检查当前行（重新开始）
    if (currentIdx !== -1) {
      const currentLine = lyrics[currentIdx];
      const offset = time - currentLine.startTime;
      // 距离当前行开头 10 秒内，吸附到当前行
      if (offset <= 10000) {
        return currentLine.startTime;
      }
    }

    return time;
  };

  return {
    formatTooltip,
    snapToNearestLyric,
  };
};
