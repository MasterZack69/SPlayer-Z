<script setup lang="ts">
import type { LyricFormat, LyricLine } from "@shared/types/lyrics";
import {
  LyricPlayer as CoreLyricPlayer,
  type LyricLineMouseEvent,
} from "@applemusic-like-lyrics/core";
import { useSettingsStore } from "@/stores/settings";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";
import { getCurrentTime } from "@/services/playback";
import "@applemusic-like-lyrics/core/style.css";
import LyricCredit from "./LyricCredit.vue";
import { isWordTimedLrcBackground } from "@/utils/lyric/background";
import {
  observeLyricMarkdown,
  prepareLyricMarkdown,
  type FormattedLyricLine,
  type LyricTextStyle,
} from "@/utils/lyric/markdown";

const props = withDefaults(
  defineProps<{
    /** 歌词行数据数组 */
    lyricLines: LyricLine[];
    /** Format of the active lyric source. */
    lyricFormat?: LyricFormat | null;
    /** 是否正在播放（默认 true） */
    playing?: boolean;
    /** 激活行在容器中的对齐位置 [0 ~ 1] */
    alignPosition?: number;
    /** 逐字掩码渐变宽度比例 */
    wordFadeWidth?: number;
    /** 是否隐藏已播放行 */
    hidePassedLines?: boolean;
    /** 是否启用逐行模糊效果 */
    enableBlur?: boolean;
    /** 是否显示翻译歌词 */
    showTranslation?: boolean;
    /** 是否显示词内注音 */
    showRuby?: boolean;
    /** 是否显示逐行音译 */
    showRomanization?: boolean;
    /** 是否显示逐词音译 */
    showWordRomanization?: boolean;
    /** 是否始终将背景行置于主行下方 */
    bgAlwaysBelow?: boolean;
    /** 挂载时的初始播放时间（毫秒） */
    initialTime?: number;
  }>(),
  {
    playing: false,
    alignPosition: 0.35,
    wordFadeWidth: 0.5,
    hidePassedLines: false,
    enableBlur: false,
    showTranslation: true,
    showRuby: true,
    showRomanization: true,
    showWordRomanization: true,
    bgAlwaysBelow: false,
    initialTime: 0,
  },
);

interface Emits {
  /** 点击歌词行进行播放进度跳转 */
  (e: "seek", timeMs: number): void;
  /** The initial lyric layout has completed. */
  (e: "ready"): void;
}

const emit = defineEmits<Emits>();

const settings = useSettingsStore();
const media = useMediaStore();
const showCredits = computed(
  () =>
    settings.lyric.showCredits &&
    (media.lyricAuthors.length > 0 || media.lyricSongwriters.length > 0),
);
const status = useStatusStore();

const wrapperRef = ref<HTMLDivElement | null>(null);
const playerRef = ref<CoreLyricPlayer>();
const bottomLineEl = ref<HTMLElement>();

// 播放器是否已初始化完成
const initialized = ref(false);
const contentVisible = ref(false);
// 父组件的冻结标志
const isFrozen = ref(false);
const SCROLL_IDLE_RESET_MS = 3000;

// 冻结期间缓存的待应用歌词
let pendingLyrics: FormattedLyricLine[] | null = null;
let stopMarkdownObserver: (() => void) | undefined;
let lastSyncedTime: number | null = null;
let pendingOffsetSync = false;
let scrollResetTimer: ReturnType<typeof setTimeout> | undefined;
let scrollAbortController: AbortController | undefined;
let scrollHoldUntil = 0;
let allowResetScroll = false;
let pendingScrollReset = false;
let hasTouchMoved = false;
// 页面隐藏状态的响应式跟踪
const isPageHidden = ref(false);
// 之前隐藏的标记，用于检测从隐藏恢复的时刻
const isPreviousHidden = ref(false);

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

// 处理多语言显隐及音译偏好的本地高效清洗
const processedLyrics = computed(() => {
  if (!props.lyricLines) return [];
  return props.lyricLines.map((line) => {
    const hasWordRoman = line.words.some((w) => Boolean(w.romanWord?.trim()));
    const showWordRomanForLine = props.showWordRomanization && hasWordRoman;
    const showLineRomanForLine = props.showRomanization && !showWordRomanForLine;
    const newLine = {
      ...line,
      translatedLyric: props.showTranslation ? line.translatedLyric : "",
      romanLyric: showLineRomanForLine ? line.romanLyric : "",
    };
    if (line.words) {
      newLine.words = line.words.map((word) => {
        const newWord = { ...word };
        if (!props.showWordRomanization) {
          delete newWord.romanWord;
        }
        if (!props.showRuby) {
          delete newWord.ruby;
        }
        return newWord;
      });
    }
    return prepareLyricMarkdown(newLine, settings.lyric.amllNormalizeSpaces);
  });
});

// 行点击事件回调
const handleLineClick = (event: Event) => {
  const amllEvent = event as LyricLineMouseEvent;
  const lineData = amllEvent.line?.getLine();
  if (lineData && typeof lineData.startTime === "number") {
    emit("seek", lineData.startTime);
    setCurrentTime(lineData.startTime, true);
  }
};

/** Cancel any pending post-scroll auto-align timeout. */
const clearScrollResetTimer = (): void => {
  if (scrollResetTimer !== undefined) {
    clearTimeout(scrollResetTimer);
    scrollResetTimer = undefined;
  }
};

/**
 * Reset AMLL manual scroll state and align back to the active playback time.
 * @param player - Target AMLL player instance.
 */
const resetScrollNow = (player = playerRef.value): void => {
  clearScrollResetTimer();
  scrollHoldUntil = 0;
  pendingScrollReset = false;
  if (!player || !initialized.value) return;
  const targetTime = Math.max(
    Math.round(getCurrentTime() + status.lyricOffsetMs),
    lastSyncedTime ?? 0,
  );
  lastSyncedTime = targetTime;
  allowResetScroll = true;
  try {
    player.resetScroll();
    player.setCurrentTime(targetTime, true);
  } finally {
    allowResetScroll = false;
  }
};

/** Hold user scroll and snap back to the playing line once 3s pass with no scroll events. */
const scheduleScrollReset = (): void => {
  clearScrollResetTimer();
  scrollHoldUntil = performance.now() + SCROLL_IDLE_RESET_MS;
  scrollResetTimer = setTimeout(() => {
    scrollResetTimer = undefined;
    if (!initialized.value || !playerRef.value) return;
    if (isFrozen.value || isPageHidden.value) {
      scrollHoldUntil = 0;
      pendingScrollReset = true;
      return;
    }
    resetScrollNow();
  }, SCROLL_IDLE_RESET_MS);
};

/**
 * Replace AMLL lyric lines and clear any active scroll-hold window.
 * @param player - Target AMLL player instance.
 * @param lines - Formatted lyric lines to display.
 * @param currentTime - Playback time in milliseconds for initial alignment.
 */
const applyLyricLines = (
  player: CoreLyricPlayer,
  lines: FormattedLyricLine[],
  currentTime: number,
): void => {
  clearScrollResetTimer();
  scrollHoldUntil = 0;
  pendingScrollReset = false;
  lastSyncedTime = currentTime;
  allowResetScroll = true;
  try {
    player.setLyricLines(lines, currentTime);
  } finally {
    allowResetScroll = false;
  }
};

/**
 * Apply language tags, safe emphasis, and timed background styling to AMLL groups.
 * @param player - The initialized player whose DOM may have been rebuilt.
 */
const processLyricLanguage = (player = playerRef.value) => {
  stopMarkdownObserver?.();
  stopMarkdownObserver = undefined;
  const lyricGroups = player?.currentLyricGroups;
  if (!player || !Array.isArray(lyricGroups) || lyricGroups.length === 0) return;
  const targets = new Map<HTMLElement, LyricTextStyle[]>();

  for (const group of lyricGroups) {
    for (const line of [group.mainLine, group.bgLine]) {
      const lyricLine = line?.getLine();
      const lyricLineElement = line?.getElement();
      if (!lyricLine || !lyricLineElement) continue;

      lyricLineElement.classList.toggle(
        "lp-word-timed-background",
        isWordTimedLrcBackground(lyricLine, props.lyricFormat),
      );

      const styles = (lyricLine as FormattedLyricLine).inlineStyles;
      if (styles) {
        [styles.main, styles.translation, styles.romanization].forEach((ranges, index) => {
          const element = lyricLineElement.children[index];
          if (ranges.length && element instanceof HTMLElement) targets.set(element, ranges);
        });
      }
      const lyricMainLineElement = lyricLineElement.firstChild;
      if (lyricMainLineElement instanceof HTMLElement) {
        const language = (lyricLine as LyricLine).language;
        if (language) lyricMainLineElement.lang = language;
        else lyricMainLineElement.removeAttribute("lang");
      }
    }
  }
  stopMarkdownObserver = observeLyricMarkdown(player.getElement(), targets);
};

/**
 * Synchronize display and spring settings with AMLL.
 * @param player - The player receiving the current preferences.
 */
const syncPlayerOptions = (player = playerRef.value): void => {
  if (!player) return;
  player.setAlignPosition(props.alignPosition);
  player.setAlignAnchor(props.alignPosition > 0.4 ? "center" : "top");
  player.setWordFadeWidth(props.wordFadeWidth);
  player.setHidePassedLines(props.hidePassedLines);
  player.setEnableBlur(props.enableBlur);

  const useSpring = settings.lyric.useAMSpring;
  player.setEnableSpring(useSpring);
  player.setEnableScale(settings.lyric.enableScale);
  player.setAlwaysPostpositionBackground(props.bgAlwaysBelow ?? false);
  player.setLinePosYSpringParams({
    mass: settings.lyric.amllVerticalSpringMass,
    damping: settings.lyric.amllVerticalSpringDamping,
    stiffness: settings.lyric.amllVerticalSpringStiffness,
    soft: settings.lyric.amllVerticalSpringSoft,
  });
  player.setLineScaleSpringParams({
    mass: settings.lyric.amllScaleSpringMass,
    damping: settings.lyric.amllScaleSpringDamping,
    stiffness: settings.lyric.amllScaleSpringStiffness,
    soft: settings.lyric.amllScaleSpringSoft,
  });
};

const { resume: resumeRaf, pause: pauseRaf } = useRafFn(
  ({ delta }) => {
    playerRef.value?.update(delta);
  },
  { immediate: false },
);

// 页面隐藏时停止渲染循环，恢复时校准时间线
const handleVisibility = () => {
  const hidden = document.hidden;
  isPageHidden.value = hidden; // 更新响应式隐藏状态
  if (hidden) {
    pauseRaf();
    playerRef.value?.pause();
    isPreviousHidden.value = true;
  } else if (isPreviousHidden.value && !isFrozen.value && playerRef.value) {
    // 从隐藏恢复
    if (pendingScrollReset) resetScrollNow();
    else setCurrentTime(getCurrentTime() + status.lyricOffsetMs, true);
    isPreviousHidden.value = false;
  }
};

onMounted(async () => {
  if (!wrapperRef.value) return;
  const player = new CoreLyricPlayer();
  playerRef.value = player;

  // Keep user-scrolled position intact for the full 3s idle window against AMLL's 500ms auto-resume.
  const nativeResetScroll = player.resetScroll.bind(player);
  player.resetScroll = () => {
    if (!allowResetScroll && performance.now() < scrollHoldUntil) return;
    nativeResetScroll();
  };

  const el = player.getElement();
  el.style.width = "100%";
  el.style.height = "100%";
  wrapperRef.value.appendChild(el);

  scrollAbortController = new AbortController();
  const scrollSignal = scrollAbortController.signal;
  el.addEventListener("wheel", scheduleScrollReset, { passive: true, signal: scrollSignal });
  el.addEventListener(
    "touchstart",
    () => {
      clearScrollResetTimer();
      hasTouchMoved = false;
      if (performance.now() < scrollHoldUntil) {
        scrollHoldUntil = Number.POSITIVE_INFINITY;
      }
    },
    { passive: true, signal: scrollSignal },
  );
  el.addEventListener(
    "touchmove",
    () => {
      clearScrollResetTimer();
      hasTouchMoved = true;
      scrollHoldUntil = Number.POSITIVE_INFINITY;
    },
    { passive: true, signal: scrollSignal },
  );
  const onTouchEnd = (event: TouchEvent) => {
    if (event.touches.length > 0) return;
    if (hasTouchMoved || scrollHoldUntil === Number.POSITIVE_INFINITY) {
      hasTouchMoved = false;
      scheduleScrollReset();
    }
  };
  el.addEventListener("touchend", onTouchEnd, { passive: true, signal: scrollSignal });
  el.addEventListener("touchcancel", onTouchEnd, { passive: true, signal: scrollSignal });

  const bottomEl = player.getBottomLineElement();
  if (bottomEl) {
    bottomEl.classList.add("lp-line", "lp-credit");
    bottomLineEl.value = bottomEl;
  }

  player.addEventListener("line-click", handleLineClick);

  player.setOptimizeOptions({
    cleanUnintentionalOverlaps: settings.lyric.amllCleanUnintentionalOverlaps,
    tryAdvanceStartTime: settings.lyric.amllTryAdvanceStartTime,
    syncMainAndBackgroundLines: settings.lyric.amllSyncMainAndBackgroundLines,
    normalizeSpaces: settings.lyric.amllNormalizeSpaces,
    resetLineTimestamps: settings.lyric.amllResetLineTimestamps,
  });
  syncPlayerOptions(player);
  // Rely on explicit seek flags so clock convergence jitter or speed > 1.5x does not reset scroll.
  player.setEnableAutoSeekDetection(false);
  document.addEventListener("visibilitychange", handleVisibility);

  await nextTick();
  await nextFrame();
  // RAF 回调先于 ResizeObserver，再等一帧让 Core 获得容器尺寸
  await nextFrame();
  if (playerRef.value !== player) return;

  const currentTime = Math.round(props.initialTime);
  if (props.playing) player.resume();
  else player.pause();
  // 等待期间可能更新歌词，使用此时的最新数据避免再次重建视图
  pendingLyrics = null;
  applyLyricLines(player, processedLyrics.value, currentTime);
  allowResetScroll = true;
  try {
    player.setCurrentTime(currentTime, true);
  } finally {
    allowResetScroll = false;
  }
  player.update(0);
  processLyricLanguage(player);
  initialized.value = true;
  contentVisible.value = true;
  emit("ready");
});

onUnmounted(() => {
  stopMarkdownObserver?.();
  clearScrollResetTimer();
  scrollAbortController?.abort();
  scrollAbortController = undefined;
  scrollHoldUntil = 0;
  pendingScrollReset = false;
  hasTouchMoved = false;
  document.removeEventListener("visibilitychange", handleVisibility);
  pauseRaf();
  initialized.value = false;
  contentVisible.value = false;
  lastSyncedTime = null;
  pendingOffsetSync = false;
  if (playerRef.value) {
    playerRef.value.removeEventListener("line-click", handleLineClick);
    playerRef.value.dispose();
    playerRef.value = undefined;
    bottomLineEl.value = undefined;
  }
});

// 同步播放/冻结状态到 Core 及渲染循环
watchEffect(() => {
  const player = playerRef.value;
  if (!player || !initialized.value) return;

  const playing = props.playing;
  const frozen = isFrozen.value;
  const hidden = isPageHidden.value; // 使用响应式隐藏状态

  if (!frozen && !hidden) {
    // 只要未冻结且可见，就持续运行 RAF 维持渲染（即使暂停也要保持画面）
    resumeRaf();
    if (playing) {
      player.resume();
    } else {
      player.pause();
    }
  } else {
    pauseRaf();
    player.pause();
  }
});

watch(
  () => [
    props.alignPosition,
    props.wordFadeWidth,
    props.hidePassedLines,
    props.enableBlur,
    props.bgAlwaysBelow,
    settings.lyric.useAMSpring,
    settings.lyric.enableScale,
    settings.lyric.amllVerticalSpringMass,
    settings.lyric.amllVerticalSpringDamping,
    settings.lyric.amllVerticalSpringStiffness,
    settings.lyric.amllVerticalSpringSoft,
    settings.lyric.amllScaleSpringMass,
    settings.lyric.amllScaleSpringDamping,
    settings.lyric.amllScaleSpringStiffness,
    settings.lyric.amllScaleSpringSoft,
  ],
  () => syncPlayerOptions(),
);

// 监听处理完的歌词数据变动
watch(processedLyrics, (newLyrics) => {
  if (!playerRef.value) return;
  if (!initialized.value || isFrozen.value) {
    pendingLyrics = newLyrics;
  } else {
    const currentTime = Math.round(getCurrentTime() + status.lyricOffsetMs);
    applyLyricLines(playerRef.value, newLyrics, currentTime);
    processLyricLanguage();
  }
});

// Explicit offset adjustments may step playback backward and must re-anchor AMLL immediately.
watch(
  () => status.lyricOffsetMs,
  () => {
    if (!initialized.value || isFrozen.value) {
      pendingOffsetSync = true;
      return;
    }
    setCurrentTime(getCurrentTime() + status.lyricOffsetMs, true);
  },
);

// A source-format change must also remove styling from reused lyric elements.
watch(
  () => props.lyricFormat,
  () => processLyricLanguage(),
);

// 监听歌词优化配置变动并更新 Core
watch(
  () => ({
    cleanUnintentionalOverlaps: settings.lyric.amllCleanUnintentionalOverlaps,
    tryAdvanceStartTime: settings.lyric.amllTryAdvanceStartTime,
    syncMainAndBackgroundLines: settings.lyric.amllSyncMainAndBackgroundLines,
    normalizeSpaces: settings.lyric.amllNormalizeSpaces,
    resetLineTimestamps: settings.lyric.amllResetLineTimestamps,
  }),
  (options) => {
    if (!playerRef.value) return;
    playerRef.value.setOptimizeOptions(options);
    if (processedLyrics.value.length > 0 && !isFrozen.value) {
      processLyricLanguage();
    }
  },
  { deep: true },
);

/**
 * Push playback time to AMLL while filtering non-seek backward jitter so manual scroll is kept.
 * @param time - Target playback time in milliseconds.
 * @param isSeek - Whether this update represents an explicit timeline jump.
 */
const setCurrentTime = (time: number, isSeek = false) => {
  if (!Number.isFinite(time) || !playerRef.value) return;
  const normalizedTime = Math.round(time);
  if (!isSeek && lastSyncedTime !== null && normalizedTime < lastSyncedTime) return;
  lastSyncedTime = normalizedTime;
  if (isSeek) {
    clearScrollResetTimer();
    scrollHoldUntil = 0;
    pendingScrollReset = false;
    allowResetScroll = true;
    try {
      playerRef.value.setCurrentTime(normalizedTime, true);
    } finally {
      allowResetScroll = false;
    }
    return;
  }
  playerRef.value.setCurrentTime(normalizedTime, false);
};

// 隐藏界面或休眠时调用
const freeze = () => {
  isFrozen.value = true;
};

// 恢复播放和滚动测量
const resume = () => {
  if (!initialized.value) {
    isFrozen.value = false;
    return;
  }
  const currentTime = Math.round(getCurrentTime() + status.lyricOffsetMs);
  if (pendingLyrics) {
    if (playerRef.value) applyLyricLines(playerRef.value, pendingLyrics, currentTime);
    processLyricLanguage();
    pendingLyrics = null;
    pendingOffsetSync = false;
  } else if (pendingScrollReset) {
    resetScrollNow();
    pendingOffsetSync = false;
  } else if (pendingOffsetSync) {
    pendingOffsetSync = false;
    setCurrentTime(currentTime, true);
  }
  isFrozen.value = false;
};

defineExpose({
  setCurrentTime,
  freeze,
  resume,
  lyricPlayer: playerRef,
});
</script>

<template>
  <div ref="wrapperRef" class="amll-lyrics-container" :class="contentVisible ? 'is-visible' : ''" />
  <Teleport v-if="bottomLineEl && showCredits" :to="bottomLineEl">
    <slot name="bottom">
      <LyricCredit />
    </slot>
  </Teleport>
</template>

<style scoped>
.amll-lyrics-container {
  width: 100%;
  height: 100%;
  position: relative;
  overflow: hidden;
  user-select: none;
  opacity: 0;
  transition: opacity 120ms cubic-bezier(0.2, 0, 0, 1);
}

.amll-lyrics-container.is-visible {
  opacity: 1;
}

:deep(.amll-lyric-player) {
  --amll-lp-font-size: 1em;
  --amll-lp-color: var(--lp-color, #fff);
  width: 100%;
  height: 100%;
}

/* Keep word-timed LRC backing vocals readable without changing their word masks. */
:deep([class*="lyricBgLine"].lp-word-timed-background) {
  opacity: 0.8;
}

/* AMLL core 将副行字号硬编码为 max(.5em, 10px)，此处改用应用侧配置 */
:deep([class*="lyricSubLine"]) {
  font-size: var(--lp-sub-font-size, max(0.5em, 10px));
}

:deep(:lang(zh)) {
  font-family: var(--lyric-font-zh, inherit);
}

:deep(:lang(ja)) {
  font-family: var(--lyric-font-ja, inherit);
}

:deep(:lang(ko)) {
  font-family: var(--lyric-font-ko, inherit);
}

:deep(:lang(und-Latn)) {
  font-family: var(--lyric-font-latin, inherit);
}

:deep(.lp-line.lp-credit) {
  position: absolute !important;
  left: 0 !important;
  width: 100% !important;
  max-width: 100% !important;
  box-sizing: border-box !important;
  margin: 0 !important;
  padding-top: 0.5em !important;
  padding-left: var(--lyric-line-padding-x, 1em) !important;
  padding-right: var(--lyric-line-padding-x, 1em) !important;
  text-align: left !important;
  display: flex !important;
  align-items: center !important;
  justify-content: flex-start !important;
  font-size: inherit !important;
  line-height: 1.4 !important;
  pointer-events: auto !important;
  z-index: 10 !important;
  background: none !important;
  background-color: transparent !important;
  box-shadow: none !important;
  border: none !important;
  outline: none !important;
  contain: none !important;
  overflow: visible !important;
}

:deep(.lp-line.lp-credit:hover),
:deep(.lp-line.lp-credit:active),
:deep([class*="bottomLine"]),
:deep([class*="bottomLine"]:hover),
:deep([class*="bottomLine"]:active) {
  background: none !important;
  background-color: transparent !important;
  box-shadow: none !important;
  border: none !important;
  outline: none !important;
}

@media (max-width: 990px) {
  :deep(.lp-line.lp-credit) {
    padding-left: var(--lyric-line-padding-x, 1em) !important;
    padding-right: var(--lyric-line-padding-x, 1em) !important;
  }
}
</style>
