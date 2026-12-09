import type {
  PlayerState,
  AudioDevice,
  PlaybackTransitionMode,
  RepeatMode,
  ShuffleMode,
} from "@shared/types/player";
import type { SongListSortKey, SongListSortPreference } from "@/types/list";
export type { RepeatMode, ShuffleMode } from "@shared/types/player";
export type { SortField, SortOrder } from "@/types/list";
import * as queue from "./queue";

export const useStatusStore = defineStore(
  "status",
  () => {
    /** 播放状态 */
    const state = ref<PlayerState>("idle");
    /** 播放位置 */
    const position = ref(0);
    /** 播放时长 */
    const duration = ref(0);
    /** 音频线性增益 */
    const volume = ref(1);
    /** 当前音源 */
    const currentSource = ref<string | null>(null);
    /** 输出设备 */
    const outputDevices = ref<AudioDevice[]>([]);
    /** 歌曲加载 */
    const trackLoading = ref(false);
    /** 原生输出回调正在混合相邻两曲 */
    const transitioning = ref(false);
    /** Active transition handoff mode pushed from native output. */
    const transitionMode = ref<PlaybackTransitionMode>("crossfade");
    /** 全屏播放器展开状态 */
    const isPlayerExpanded = ref(false);
    /** 外层播放队列 */
    const outerQueueOpen = ref(false);
    /** 播放器播放队列 */
    const fullQueueOpen = ref(false);
    /** 搜索弹窗状态 */
    const searchOpen = ref(false);
    /** 音频输出信息弹窗状态 */
    const audioInfoOpen = ref(false);
    /** 全屏播放器是否展示歌词 */
    const showLyric = ref(true);
    /** 当前播放索引 */
    const playIndex = ref(-1);
    /** 循环模式 */
    const repeatMode = ref<RepeatMode>("list");
    /** 随机模式 */
    const shuffleMode = ref<ShuffleMode>("off");
    /** 播放速度（0.5 ~ 2.0） */
    const speed = ref(1.0);
    /** 音调偏移（半音 -12 ~ 12） */
    const pitch = ref(0);
    /** 音调同步：true = 变速保音调（默认） */
    const pitchSync = ref(true);
    /**定时关闭 */
    const autoClose = reactive({
      enable: false,
      duration: 30, // 分钟
      endTime: 0, // Unix ms
      waitSongEnd: false,
      remainTime: 0, // 秒
    });
    /** AB 循环 */
    const abLoop = reactive({
      enable: false,
      pointA: null as number | null,
      pointB: null as number | null,
    });
    /** 当前曲目歌词偏移（ms，正值为歌词提前） */
    const lyricOffsetMs = ref(0);
    /** 设置弹窗上次手动选择的大分类 */
    const settingsCategory = ref("");
    /** Folder tree pane width (px). */
    const folderTreeWidth = ref<number | null>(256);
    /** Persist sorting per page category rather than across the entire app. */
    const sortPreferences = ref<Partial<Record<SongListSortKey, SongListSortPreference>>>({});

    /**
     * Read a category's preference without retaining an entry for the default order.
     * @param key - Song-list page category.
     */
    const getSortPreference = (key: SongListSortKey): SongListSortPreference =>
      sortPreferences.value[key] ?? { field: "none", order: "asc" };

    /**
     * Save sorting for one category, removing redundant default entries.
     * @param key - Song-list page category.
     * @param preference - Selected sorting field and direction.
     */
    const setSortPreference = (key: SongListSortKey, preference: SongListSortPreference): void => {
      const current = getSortPreference(key);
      if (current.field === preference.field && current.order === preference.order) return;
      const next = { ...sortPreferences.value };
      if (preference.field === "none" && preference.order === "asc") delete next[key];
      else next[key] = { ...preference };
      sortPreferences.value = next;
    };
    /** 是否正在播放 */
    const isPlaying = computed(() => state.value === "playing");
    /** 是否暂停 */
    const isPaused = computed(() => state.value === "paused");
    /** 是否加载中 */
    const isLoading = computed(() => trackLoading.value);
    /** 播放进度 */
    const progress = computed(() => (duration.value > 0 ? position.value / duration.value : 0));
    /**
     * 当前播放索引对应的 Track，从队列按 playIndex 实时读取
     * 与 media.track 的区别：playIndex 变化后立即更新，用于 player.ts 决定下一步该 load 哪首
     * media.track 在 load 成功后才更新，用于组件显示已加载完成的歌曲信息
     */
    const currentTrack = computed(() => queue.getTrack(playIndex.value));
    /** 当前队列项对应的播放来源上下文 */
    const currentPlaybackContext = computed(() => queue.getQueueItem(playIndex.value)?.context);

    return {
      state,
      position,
      duration,
      volume,
      currentSource,
      isPlaying,
      isPaused,
      isLoading,
      progress,
      trackLoading,
      transitioning,
      transitionMode,
      isPlayerExpanded,
      outerQueueOpen,
      fullQueueOpen,
      searchOpen,
      audioInfoOpen,
      showLyric,
      outputDevices,
      playIndex,
      repeatMode,
      shuffleMode,
      speed,
      pitch,
      pitchSync,
      autoClose,
      abLoop,
      lyricOffsetMs,
      settingsCategory,
      folderTreeWidth,
      sortPreferences,
      getSortPreference,
      setSortPreference,
      currentTrack,
      currentPlaybackContext,
    };
  },
  {
    persist: {
      storage: localStorage,
      pick: [
        "playIndex",
        "repeatMode",
        "shuffleMode",
        "volume",
        "position",
        "settingsCategory",
        "folderTreeWidth",
        "sortPreferences",
      ],
    },
  },
);
