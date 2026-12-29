import {
  ANALYSIS_LIST_COLUMNS,
  SONG_LIST_COLUMNS,
  normalizeSongListColumnOrder,
  normalizeSongListHiddenColumns,
} from "@/utils/songListColumns";
import type {
  PlayerSettings,
  LyricSettings,
  AppearanceSettings,
  SidebarNavGroup,
  SidebarPlaylistOrder,
  PresetSettings,
} from "@/types/settings";
import {
  DEFAULT_LYRIC_FORMAT_ORDER,
  DEFAULT_SIDEBAR_NAV_GROUPS,
  SIDEBAR_NAV_PLACEMENT_FIXES,
  SIDEBAR_GROUP_MY_PLAYLISTS,
} from "@/types/settings";
import type { SystemConfig, LocaleCode } from "@shared/types/settings";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { setByPath } from "@shared/utils/path";
import { DEFAULT_SKIP_TRACK_KEYWORDS } from "@/utils/preset/skipKeywords";
import { toast } from "@/composables/useToast";
import i18n from "@/i18n";

/**
 * Retain saved preferences for supported formats and append new ones.
 * @param stored - Previously saved order.
 * @param all - Supported entries in default order.
 * @returns Valid entries in preferred order.
 */
const reconcileOrder = <T>(stored: T[], all: readonly T[]): T[] => {
  const known = stored.filter((item) => all.includes(item));
  const missing = all.filter((item) => !known.includes(item));
  return [...known, ...missing];
};

/**
 * 对账侧边栏导航分组：仅保留已知导航项并去重（空组保留），
 * 新增的导航项补到末组，存档无效时回退默认分组
 * @param stored - 存档分组
 * @returns 对账后的分组
 */
const reconcileNavGroups = (stored: unknown): SidebarNavGroup[] => {
  const all = DEFAULT_SIDEBAR_NAV_GROUPS.flatMap((group) => group.keys);
  const seen = new Set<string>();
  const groups: SidebarNavGroup[] = [];
  for (const raw of Array.isArray(stored) ? stored : []) {
    const record = raw as Partial<SidebarNavGroup> | null;
    if (!Array.isArray(record?.keys)) continue;
    const keys: string[] = [];
    for (const key of record.keys) {
      if (!all.includes(key) || seen.has(key)) continue;
      seen.add(key);
      keys.push(key);
    }
    groups.push({
      name: typeof record.name === "string" ? record.name : "",
      showName: record.showName === true,
      keys,
    });
  }
  if (groups.length === 0)
    return DEFAULT_SIDEBAR_NAV_GROUPS.map((group) => ({ ...group, keys: [...group.keys] }));
  // 新增项按默认布局插到相邻项后面（如「流派」跟在「专辑」之后），找不到锚点才追加到末组
  for (const key of all.filter((item) => !seen.has(item))) {
    placeNavKeyByDefaults(groups, key);
  }
  return groups;
};

/**
 * 把导航项移动到默认布局中的相邻位置（锚定前一个默认项）
 * @param groups - 分组列表（就地修改）
 * @param key - 待放置的导航项
 */
const placeNavKeyByDefaults = (groups: SidebarNavGroup[], key: string): void => {
  const all = DEFAULT_SIDEBAR_NAV_GROUPS.flatMap((group) => group.keys);
  for (let index = all.indexOf(key) - 1; index >= 0; index--) {
    const anchor = all[index];
    for (const group of groups) {
      const position = group.keys.indexOf(anchor);
      if (position < 0) continue;
      group.keys.splice(position + 1, 0, key);
      return;
    }
  }
  groups[groups.length - 1].keys.push(key);
};

/**
 * 对新增导航项做一次性位置校正：
 * 老存档会把新增项追加到末组，这里按默认布局移回相邻位置，之后不再改动
 * @param groups - 分组列表（就地修改）
 * @param placed - 已执行过的校正记录 id 存档
 * @returns 更新后的校正记录 id 列表
 */
const applyNavPlacementFixes = (groups: SidebarNavGroup[], placed: unknown): string[] => {
  const done = new Set(
    (Array.isArray(placed) ? placed : []).filter((key): key is string => typeof key === "string"),
  );
  for (const fix of SIDEBAR_NAV_PLACEMENT_FIXES) {
    if (done.has(fix.id)) continue;
    for (const group of groups) {
      const position = group.keys.indexOf(fix.key);
      if (position >= 0) group.keys.splice(position, 1);
    }
    placeNavKeyByDefaults(groups, fix.key);
    done.add(fix.id);
  }
  // 只保留当前仍在维护的校正记录，顺带清掉早期版本写入的无效标记
  const known = new Set(SIDEBAR_NAV_PLACEMENT_FIXES.map((fix) => fix.id));
  return [...done].filter((id) => known.has(id));
};

/**
 * 对账侧边栏隐藏键：仅保留有效的导航项、歌单分组与歌单路由键，首页不可隐藏
 * @param stored - 存档隐藏键
 * @returns 对账后的隐藏键
 */
const reconcileHiddenKeys = (stored: string[]): string[] => {
  const valid = new Set([
    ...DEFAULT_SIDEBAR_NAV_GROUPS.flatMap((group) => group.keys),
    SIDEBAR_GROUP_MY_PLAYLISTS,
  ]);
  return stored.filter((key) => key !== "/" && (valid.has(key) || key.startsWith("/collection/")));
};

/**
 * Restore the saved order of local playlists.
 * @param stored - Playlist preferences from the previous session.
 * @returns Only valid local playlist route keys.
 */
const reconcilePlaylistOrder = (stored: unknown): SidebarPlaylistOrder => {
  const order = (stored as Partial<SidebarPlaylistOrder> | null)?.myLocal;
  return {
    myLocal: Array.isArray(order)
      ? order.filter(
          (key) => typeof key === "string" && key.startsWith("/collection/local/playlist/"),
        )
      : [],
  };
};

export const useSettingsStore = defineStore(
  "settings",
  () => {
    /** 界面语言 */
    const locale = ref<LocaleCode>("en-US");

    /** 外观 */
    const appearance = reactive<AppearanceSettings>({
      layoutMode: "default",
      songListStyle: "comfortable",
      songListColumnOrder: [...SONG_LIST_COLUMNS],
      songListHiddenColumns: [],
      analysisListColumnOrder: [...ANALYSIS_LIST_COLUMNS],
      analysisListHiddenColumns: [],
      routeTransition: "fade",
      seamlessTransition: false,
      reduceMotion: false,
      sidebarCollapsed: false,
      sidebarPlaylistCover: false,
      sidebarNavGroups: DEFAULT_SIDEBAR_NAV_GROUPS.map((group) => ({
        ...group,
        keys: [...group.keys],
      })),
      sidebarHiddenKeys: [],
      sidebarNavPlacementFixes: [],
      sidebarKeepEmptyDivider: false,
      sidebarNameWithDivider: false,
      sidebarPlaylistOrder: { myLocal: [] },
      closeAction: "hide",
      rememberCloseChoice: false,
      fontFamily: "",
      showPerformanceMonitor: false,
    });

    const systemMotion = usePreferredReducedMotion();
    const reducedMotion = computed(
      () => appearance.reduceMotion || systemMotion.value === "reduce",
    );

    /** 播放器 */
    const player = reactive<PlayerSettings>({
      playerBgType: "blur",
      playerBgRenderer: "mesh",
      playerBgFps: 30,
      playerBgFlowSpeed: 4,
      playerBgRenderScale: 0.5,
      playerBgFreezeOnPause: false,
      playerBgTitaniumPaletteAlgorithm: "auto",
      playerBgTitaniumGrain: 0.7,
      playerBgTitaniumSparkle: 0.75,
      playerBgTitaniumSheen: 0.5,
      playerBgTitaniumMetalness: 0.35,
      playerBgTitaniumCrestShiftMs: 2000,
      playerBgTitaniumDithering: true,
      coverLayout: "default",
      coverLyricRatio: 0.45,
      autoCenterCover: true,
      showGenre: true,
      followCoverColor: true,
      autoImmersive: true,
      outputDevice: null,
      pauseOnDeviceSwitch: false,
      rememberDeviceVolume: false,
      exclusiveMode: false,
      exclusiveDevice: null as string | null,
      rememberTrackVolume: false,
      enableSpectrum: false,
      spectrumBarWidth: 4,
      reverseSpectrum: false,
      timeFormat: "current-total",
      showProgressTooltip: true,
      showProgressLyric: false,
      snapToLyric: false,
      showLyricInBar: true,
      barLyricMode: "translation",
      preloadNextTrack: false,
      transitionMode: "none",
      transitionPreference: "standard",
      searchPlayBehavior: "current",
    });

    /** Miscellaneous display and playback preferences. */
    const preset = reactive<PresetSettings>({
      ignoreMusicGenre: true,
      hideHomeStats: false,
      skipKeywordsSongs: false,
      skipTrackKeywords: [...DEFAULT_SKIP_TRACK_KEYWORDS],
      hideQualityTag: false,
      hideExplicitTag: false,
      showSubtitle: true,
    });

    /** 歌词 */
    const lyric = reactive<LyricSettings>({
      lyricFormatOrder: [...DEFAULT_LYRIC_FORMAT_ORDER],
      detectBackgroundLyrics: true,
      autoGenerateWordByWord: false,
      cjkTransform: "none",
      adaptiveFontSize: true,
      fontSize: 48,
      translationFontSize: 22,
      fontWeight: 700,
      showCredits: true,
      fontFamily: "",
      fontFamilyLatin: "",
      fontFamilyJapanese: "",
      fontFamilyKorean: "",
      fontFamilyChinese: "",
      showTranslation: true,
      showRuby: true,
      showRomanization: true,
      showWordRomanization: true,
      enableScale: true,
      bgAlwaysBelow: false,
      enableBlur: false,
      hidePassedLines: false,
      alignPosition: 0.35,
      wordFadeWidth: 0.5,
      enableExcludeLyrics: true,
      excludeLyricsUserKeywords: [],
      excludeLyricsUserRegexes: [],
      useAMSpring: true,
      amllVerticalSpringMass: 1,
      amllVerticalSpringDamping: 15,
      amllVerticalSpringStiffness: 100,
      amllVerticalSpringSoft: false,
      amllScaleSpringMass: 1,
      amllScaleSpringDamping: 20,
      amllScaleSpringStiffness: 100,
      amllScaleSpringSoft: false,
      amllCleanUnintentionalOverlaps: true,
      amllTryAdvanceStartTime: true,
      amllSyncMainAndBackgroundLines: true,
      amllNormalizeSpaces: true,
      amllResetLineTimestamps: true,
    });

    const defaultPreferences = structuredClone({
      locale: locale.value,
      appearance: toRaw(appearance),
      player: toRaw(player),
      preset: toRaw(preset),
      lyric: toRaw(lyric),
    });

    /** Reset renderer preferences while keeping main-managed system settings separate. */
    const $reset = (): void => {
      const defaults = structuredClone(defaultPreferences);
      locale.value = defaults.locale;
      Object.assign(appearance, defaults.appearance);
      Object.assign(player, defaults.player);
      Object.assign(preset, defaults.preset);
      Object.assign(lyric, defaults.lyric);
    };

    /** 系统配置 - 传递主进程 */
    const system = reactive<SystemConfig>(structuredClone(defaultSystemConfig));

    /**
     * Reconcile a reactive settings mirror with a main-process snapshot without replacing equal fields.
     * @param target - Current reactive mirror object.
     * @param source - Authoritative configuration object or section from main.
     */
    const deepAssign = (target: object, source: object): void => {
      const current = target as Record<string, unknown>;
      const incoming = source as Record<string, unknown>;
      for (const key of Object.keys(current)) {
        if (!Object.hasOwn(incoming, key)) delete current[key];
      }
      for (const key of Object.keys(incoming)) {
        const next = incoming[key];
        const cur = current[key];
        if (
          next &&
          typeof next === "object" &&
          !Array.isArray(next) &&
          cur &&
          typeof cur === "object" &&
          !Array.isArray(cur)
        ) {
          deepAssign(cur, next);
        } else if (
          Array.isArray(next) && Array.isArray(cur)
            ? JSON.stringify(cur) !== JSON.stringify(next)
            : cur !== next
        ) {
          current[key] = next;
        }
      }
    };

    let pendingWrites = Promise.resolve();
    let readSequence = 0;
    let latestApplied = 0;

    /**
     * Serialize main-process configuration writes so rapid edits apply in order.
     * @param write - Persisting write operation to run after prior writes settle.
     * @returns Result of the queued write operation.
     */
    const queueWrite = <T>(write: () => Promise<T>): Promise<T> => {
      const result = pendingWrites.then(write);
      pendingWrites = result.then(
        () => {},
        () => {},
      );
      return result;
    };

    /**
     * Apply a confirmed configuration snapshot while ignoring stale reads.
     * @param target - Reactive mirror to update.
     * @param snapshot - Authoritative snapshot from main.
     * @param revision - Sequence captured when initiating an async read.
     */
    const applySystemConfig = <T extends object>(
      target: T,
      snapshot: NoInfer<T>,
      revision = ++readSequence,
    ): void => {
      if (revision < latestApplied) return;
      latestApplied = revision;
      deepAssign(target, snapshot);
    };

    /** Fetch main-process configuration after all queued writes have settled. */
    const syncSystem = async (): Promise<void> => {
      await pendingWrites;
      const request = ++readSequence;
      try {
        applySystemConfig(system, await window.api.config.getAll(), request);
      } catch (error) {
        console.error("[settings] config.getAll failed", error);
      }
    };

    /**
     * Persist a main-process setting and update the local mirror after disk flush succeeds.
     * @param keyPath - Dot-delimited path in SystemConfig.
     * @param value - Value to persist.
     * @returns Whether saving succeeded.
     */
    const setSystem = async (keyPath: string, value: unknown): Promise<boolean> => {
      try {
        const next = structuredClone(toRaw(value));
        await queueWrite(async () => {
          await window.api.config.set(keyPath, next);
          latestApplied = ++readSequence;
          setByPath(system, keyPath, next);
        });
        return true;
      } catch (error) {
        console.error("[settings] config.set failed", keyPath, error);
        toast.error(i18n.global.t("settings.saveFailed"));
        return false;
      }
    };

    /** Reset main-process configuration and apply the persisted defaults snapshot. */
    const resetSystem = (): Promise<void> =>
      queueWrite(async () => applySystemConfig(system, await window.api.config.reset()));

    /**
     * Restore a main-process configuration backup and apply the migrated snapshot.
     * @param config - Main-process configuration object from backup.
     */
    const restoreSystem = (config: unknown): Promise<void> =>
      queueWrite(async () => applySystemConfig(system, await window.api.config.replaceAll(config)));

    return {
      locale,
      appearance,
      reducedMotion,
      player,
      preset,
      lyric,
      system,
      syncSystem,
      setSystem,
      resetSystem,
      restoreSystem,
      $reset,
    };
  },
  {
    persist: {
      storage: localStorage,
      pick: ["locale", "appearance", "player", "preset", "lyric"],
      afterHydrate: ({ store }) => {
        const { lyric, appearance, preset, player } = store as unknown as {
          lyric: LyricSettings;
          appearance: AppearanceSettings;
          preset: PresetSettings;
          player: PlayerSettings;
        };
        if (!["lyric", "translation", "word"].includes(player.barLyricMode))
          player.barLyricMode = "translation";
        if (!["default", "fullscreen", "lyrics", "am"].includes(player.coverLayout))
          player.coverLayout = "default";
        if (typeof lyric.autoGenerateWordByWord !== "boolean") lyric.autoGenerateWordByWord = false;
        if (player.transitionMode !== "crossfade") player.transitionMode = "none";
        if (
          player.transitionPreference !== "conservative" &&
          player.transitionPreference !== "eager"
        ) {
          player.transitionPreference = "standard";
        }
        // Exclude retired controls from the next settings snapshot.
        for (const key of ["playerBgBeat", "songLevel", "allowTrialPlay", "showPlaybackSource"]) {
          delete (player as unknown as Record<string, unknown>)[key];
        }
        if (!["mesh", "isolation", "titanium"].includes(player.playerBgRenderer)) {
          player.playerBgRenderer = "mesh";
        }
        delete (preset as unknown as Record<string, unknown>).hideVipTag;
        for (const key of [
          "lyricSourcePreference",
          "lyricSourceOrder",
          "smartPreferOnline",
          "preferPluginLyric",
          "lyricBlendMode",
          "engine",
          "alignment",
          "inactiveAlpha",
          "enableWordHighlight",
          "enableFloatAnimation",
          "enableEmphasizeEffect",
          "springPreset",
          "springMass",
          "springDamping",
          "springStiffness",
        ]) {
          delete (lyric as unknown as Record<string, unknown>)[key];
        }
        if (typeof lyric.detectBackgroundLyrics !== "boolean") {
          lyric.detectBackgroundLyrics = true;
        }
        if (typeof preset.ignoreMusicGenre !== "boolean") preset.ignoreMusicGenre = true;
        if (typeof preset.hideHomeStats !== "boolean") preset.hideHomeStats = false;
        if (!Array.isArray(preset.skipTrackKeywords)) {
          preset.skipTrackKeywords = [...DEFAULT_SKIP_TRACK_KEYWORDS];
        }
        lyric.lyricFormatOrder = reconcileOrder(lyric.lyricFormatOrder, DEFAULT_LYRIC_FORMAT_ORDER);
        appearance.songListColumnOrder = normalizeSongListColumnOrder(
          appearance.songListColumnOrder,
          SONG_LIST_COLUMNS,
        );
        appearance.songListHiddenColumns = normalizeSongListHiddenColumns(
          appearance.songListHiddenColumns,
          SONG_LIST_COLUMNS,
        );
        appearance.analysisListColumnOrder = normalizeSongListColumnOrder(
          appearance.analysisListColumnOrder,
          ANALYSIS_LIST_COLUMNS,
        );
        appearance.analysisListHiddenColumns = normalizeSongListHiddenColumns(
          appearance.analysisListHiddenColumns,
          ANALYSIS_LIST_COLUMNS,
        );
        appearance.sidebarNavGroups = reconcileNavGroups(appearance.sidebarNavGroups ?? []);
        appearance.sidebarNavPlacementFixes = applyNavPlacementFixes(
          appearance.sidebarNavGroups,
          appearance.sidebarNavPlacementFixes,
        );
        appearance.sidebarHiddenKeys = reconcileHiddenKeys(appearance.sidebarHiddenKeys ?? []);
        appearance.sidebarPlaylistOrder = reconcilePlaylistOrder(appearance.sidebarPlaylistOrder);
      },
    },
  },
);
