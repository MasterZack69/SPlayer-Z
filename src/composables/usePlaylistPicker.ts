import type { Track } from "@shared/types/player";

/** Return local playlist picker state and the action that opens it. */
export const usePlaylistPicker = () => {
  /** 弹窗开关 */
  const open = ref(false);
  /** 待添加曲目 */
  const tracks = shallowRef<Track[]>([]);

  /**
   * Open the picker for tracks from the local library.
   * @param items - Selection to add to a playlist.
   */
  const openPicker = (items: Track[]): void => {
    if (items.length === 0) return;
    if (items.some((track) => track.source !== "local")) return;
    tracks.value = items;
    open.value = true;
  };

  return { open, tracks, openPicker };
};
