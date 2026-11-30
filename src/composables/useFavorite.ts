import type { Track } from "@shared/types/player";
import { useLibraryStore } from "@/stores/library";
import { toast } from "@/composables/useToast";
import i18n from "@/i18n";
import { useStreamingStore } from "@/stores/streaming";

/**
 * 记一次收藏变更
 * @param track - 歌曲
 * @param liked - 是否已收藏
 */
const recordFavoriteChange = (track: Track, liked: boolean): void => {
  window.api.stats.recordFavorite({ track, action: liked ? "add" : "remove" });
};

/**
 * 提供按歌曲来源分发的收藏状态与操作
 * @returns 收藏状态查询与切换方法
 */
export const useFavorite = () => {
  const library = useLibraryStore();
  const streaming = useStreamingStore();
  const t = (key: string): string => i18n.global.t(key);

  /**
   * 当前 Track 是否已收藏
   * @param track - 歌曲
   * @returns 是否已收藏
   */
  const isLiked = (track: Track | null | undefined): boolean => {
    if (!track) return false;
    if (track.source === "local") return library.isLiked(track.id);
    if (track.source === "streaming") return streaming.isFavorite(track);
    return false;
  };

  /**
   * 是否支持收藏
   * @param track - 歌曲
   * @returns 是否支持收藏
   */
  const isSupported = (track: Track | null | undefined): boolean => {
    if (!track) return false;
    if (track.source === "local") return true;
    if (track.source === "streaming")
      return Boolean(
        track.serverId &&
        track.originalId &&
        streaming.servers.some((server) => server.id === track.serverId),
      );
    return false;
  };

  /**
   * 切换收藏
   * @param track - 歌曲
   * @returns 是否切换成功
   */
  const toggle = async (track: Track | null | undefined): Promise<void> => {
    if (!track) return;
    if (track.source === "streaming") {
      try {
        const favorite = await streaming.toggleFavorite(track);
        if (favorite === null) return;
        recordFavoriteChange(track, favorite);
        toast.success(t(favorite ? "liked.toast.added" : "liked.toast.removed"));
      } catch {
        toast.error(t("liked.toast.failed"));
      }
      return;
    }
    if (track.source === "local") {
      const next = library.toggleLike(track.id);
      recordFavoriteChange(track, next);
      toast.success(t(next ? "liked.toast.added" : "liked.toast.removed"));
      return;
    }
    toast.warning(t("liked.toast.unsupported"));
  };

  return { isLiked, isSupported, toggle };
};
