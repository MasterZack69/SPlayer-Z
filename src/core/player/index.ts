import type {
  IpcResponse,
  LoadResult,
  PlaybackFailure,
  PlaybackContext,
  PlaybackTransitionMode,
  PlayerEvent,
  PlayerStopReason,
  Track,
} from "@shared/types/player";
import { TRANSITION_LOOKAHEAD_MS } from "@shared/constants/playback";
import type { TagEditRequest, TagWriteOutcome } from "@shared/types/tagEditor";
import { handleEvent } from "./events";
import type { RepeatMode, ShuffleMode } from "@/stores/status";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import { useStreamingStore } from "@/stores/streaming";
import { useHistoryStore } from "@/stores/history";
import { useLibraryStore } from "@/stores/library";
import * as queue from "@/stores/queue";
import * as playback from "@/services/playback";
import * as lyricLoader from "@/services/lyric/loader";
import * as abLoop from "@/services/abLoop";
import * as autoClose from "@/services/autoClose";
import { getDeviceVolume, setDeviceVolume } from "@/services/deviceVolume";
import { resolveTrackSource, type ResolvedTrackSource } from "@/services/audioSource";
import {
  consumePreloadedTrack,
  disposeNextTrackPreload,
  invalidateNextTrackPreload,
  installNextTrackPreloadWatchers,
  beginPreparedTransition,
  finishPreparedTransition,
  scheduleNextTrackPreload,
} from "@/services/nextTrackPreloader";
import { getNextTrackCandidate } from "./candidate";
import { installPlayStats, onTrackEnded } from "./stats";
import { useFavorite } from "@/composables/useFavorite";
import { extractColorFromUrl } from "@/utils/color";
import { handleError, isSkippableError } from "@/utils/errors";
import { ErrorCode } from "@shared/types/errors";
import { shouldSkipKeywordTrack } from "@/utils/preset/skipKeywords";
import { toast } from "@/composables/useToast";
import i18n from "@/i18n";

/** 加载运行时选项 */
interface LoadRuntimeOptions {
  /** 待消费的原生预载槽位标识，仅用于首次加载尝试 */
  preparedId?: string;
  /** 是否抑制错误提示 */
  suppressErrorToast?: boolean;
  /** 本次播放的来源上下文 */
  context?: PlaybackContext;
  /** 原生交叉过渡已经完成时直接应用其元数据 */
  transitionResult?: IpcResponse<LoadResult>;
  /** Start offset on the track display timeline, in milliseconds. */
  startPosition?: number;
  /** Pre-resolved audio source passed directly to load. */
  resolved?: ResolvedTrackSource;
  /** Preserve AB-loop and recovery intent across mid-track reloads. */
  preservePlayback?: boolean;
}

/** Track-end event deferred until an in-flight native handoff settles. */
interface ActiveTransition {
  id: string;
  token: number;
  ended?: Extract<PlayerEvent, { type: "ended" }>;
}

/** 单次音源兜底过程的重试状态 */
interface SourceRetryState {
  /** 已下载文件加载失败后不再重复命中 */
  skipDownloaded: boolean;
  skipCache: boolean;
  /** 是否已放弃官方在线接口，后续仅尝试插件 */
  skipOfficialOnline: boolean;
  /** 已尝试且需跳过的插件 ID */
  skippedPluginIds: Set<string>;
}

/**
 * Outcome of resolving and loading a track source; failed resolution may keep
 * existing playback while a failed engine load has already replaced the stream.
 */
type LoadSourceResult =
  | { status: "loaded"; source: ResolvedTrackSource }
  | { status: "unresolved" | "failed"; error?: string }
  | { status: "cancelled" };

/** 引擎 load 竞态 token */
let loadToken = 0;
/** loadTrack 竞态 token */
let trackToken = 0;
/** Monotonic revision tracking play/pause user intent across async loads. */
let intentRevision = 0;
/** User play/pause intent kept independent of engine completion or failure states. */
let playRequested: boolean | undefined;
let stoppedByUser = false;
/** Buffered native completion or failure received before `player:load` settles. */
let pendingLoad: { failure?: PlaybackFailure; ended?: number } | undefined;
let activeSourceProvider: ResolvedTrackSource["provider"] | undefined;
let activeTransition: ActiveTransition | undefined;
let lastLoggedTransitionId: string | null = null;
/** Consecutive playback failure count, reset only once playback advances. */
let consecutiveFailures = 0;
/** 连续失败硬上限 */
const MAX_CONSECUTIVE_FAILURES = 5;
/** 失败后跳下一首的节流延迟（毫秒） */
const SKIP_ON_ERROR_DELAY_MS = 1000;

/**
 * Skip failed tracks until the queue-wide failure limit stops playback.
 * @param myToken - Load generation captured when the failure occurred.
 * @param autoPlay - Whether the next track should start playing.
 */
const skipOnFailure = async (myToken: number, autoPlay = true): Promise<void> => {
  consecutiveFailures++;
  if (
    consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ||
    consecutiveFailures >= queue.queueLength.value
  ) {
    const reachedMax = consecutiveFailures >= MAX_CONSECUTIVE_FAILURES;
    consecutiveFailures = 0;
    await onQueueEnded();
    if (reachedMax) {
      handleError(ErrorCode.MAX_CONSECUTIVE_FAILURES);
    } else {
      handleError(ErrorCode.PLAYBACK_FAILED);
    }
    return;
  }
  setTimeout(() => {
    if (myToken === trackToken) nextTrack(playRequested ?? autoPlay, "automatic");
  }, SKIP_ON_ERROR_DELAY_MS);
};

/** load() 的结果；失败时附带错误码与可选 HTTP 状态，跳曲决策交给调用方 */
export type LoadOutcome =
  | { ok: true; track: Track | null }
  | { ok: false; error?: string; httpStatus?: number; position?: number };

/**
 * Reset renderer state for a new track.
 * @param duration - New track duration in milliseconds, or zero if unknown.
 * @param anchor - Active playback anchor, preserving time across handoffs.
 */
const resetForLoad = (duration: number, anchor?: LoadResult["playback"]): void => {
  const status = useStatusStore();
  status.trackLoading = true;
  status.transitioning = false;
  const position = anchor
    ? anchor.position +
      (anchor.state === "playing" ? Math.max(0, Date.now() - anchor.timestamp) * anchor.speed : 0)
    : 0;
  status.position = Math.min(position, duration > 0 ? duration : Infinity);
  status.duration = duration;
  playback.setDuration(duration);
  if (anchor) playback.setSpeed(anchor.speed);
  playback.setPlaying(anchor?.state === "playing");
  playback.setCurrentTime(status.position, { force: true });
};

/**
 * 加载音频源
 * @param source - 音频文件路径或网络地址
 * @param autoPlay - 是否自动播放
 * @param meta - 渲染层下发给主进程的权威 Track（用于 SMTC/托盘）
 * @param options - 加载时的内部控制项，可携带待消费的预载槽位标识
 * @returns 加载成功时返回更新后的歌曲，失败时返回错误信息
 */
export const load = async (
  source: string,
  autoPlay = true,
  meta?: Track,
  options: LoadRuntimeOptions = {},
): Promise<LoadOutcome> => {
  const status = useStatusStore();
  const token = ++loadToken;
  const revision = intentRevision;
  const pending: NonNullable<typeof pendingLoad> = {};
  pendingLoad = pending;
  // Clear per-track AB-loop state on track switches, keeping it during failure reloads.
  if (!options.preservePlayback) abLoop.reset();
  // 清除上一次 seek 残留
  seekTarget = null;
  playback.setSeeking(false);
  resetForLoad(meta?.duration ?? 0, options.transitionResult?.data?.playback);
  try {
    const result =
      options.transitionResult ??
      (await window.api.player.load(source, {
        autoPlay,
        meta,
        context: options.context,
        preparedId: options.preparedId,
        ...(options.startPosition != null ? { startPosition: options.startPosition } : {}),
        ...(options.preservePlayback ? { preservePlayback: true } : {}),
      }));
    // 竞态保护
    if (token !== loadToken) return { ok: false };
    if (pending.failure && pending.failure.generation === result.data?.generation) {
      const failure = pending.failure;
      lastFailureGeneration = failure.generation;
      status.state = "stopped";
      return {
        ok: false,
        error: failure.error,
        httpStatus: failure.httpStatus,
        position: failure.position,
      };
    }
    if (result.success && result.data) {
      const { detail, mediaInfo } = result.data;
      const media = useMediaStore();
      // 把引擎提取的 mediaInfo 与已有 Track 合并；身份字段保留
      media.enrichTrack(mediaInfo, detail);
      const enriched = media.track;
      // 更新队列中的 Track 元数据
      if (enriched) {
        queue.updateQueueTracks([enriched]);
      }
      // 音频详情就绪后统一加载，服务器缺少歌词时仍可回退内嵌标签
      void lyricLoader.loadForTrack(detail);
      extractColorFromUrl(enriched?.cover ?? null);
      const dur = enriched?.duration ?? mediaInfo.duration;
      status.duration = dur;
      status.state = result.data.playback?.state ?? (autoPlay ? "playing" : "paused");
      status.currentSource = source;
      activeSourceProvider = options.resolved?.provider;
      playback.setDuration(dur);
      playback.setPlaying(status.state === "playing");
      if (result.data.playback) {
        status.speed = result.data.playback.speed;
        status.position = options.transitionResult
          ? playback.getCurrentTime()
          : playback.setCurrentTime(result.data.playback.position, { force: true });
        media.updateLyricIndex(status.position + status.lyricOffsetMs);
      } else if (options.startPosition != null) {
        status.position = playback.setCurrentTime(options.startPosition, { force: true });
      }
      if (revision !== intentRevision) {
        status.trackLoading = false;
        if (playRequested && status.state === "paused") await play();
        else if (playRequested === false && status.state === "playing") await pause();
      }
      if (
        pending.ended !== undefined &&
        pending.ended === result.data.generation &&
        token === loadToken
      ) {
        status.trackLoading = false;
        void handleEvent({ type: "ended", generation: pending.ended });
      }
      return { ok: true, track: enriched };
    }
    status.state = "idle";
    lyricLoader.loadForTrack(null);
    if (result.error && !options.suppressErrorToast) handleError(result.error);
    return { ok: false, error: result.error, httpStatus: result.httpStatus };
  } finally {
    if (pendingLoad === pending) pendingLoad = undefined;
    if (token === loadToken) status.trackLoading = false;
  }
};

/**
 * 记录可继续兜底的音源失败
 * @param resolved - 本次加载使用的音源
 * @param retry - 当前重试状态
 * @returns 是否还有可尝试的后续音源
 */
const markRetryableSourceFailure = (
  resolved: ResolvedTrackSource,
  retry: SourceRetryState,
): boolean => {
  if (resolved.provider === "download" && !retry.skipDownloaded) {
    retry.skipDownloaded = true;
    return true;
  }
  if (resolved.provider === "cache" && !retry.skipCache) {
    retry.skipCache = true;
    return true;
  }
  if (resolved.provider === "official" && !retry.skipOfficialOnline) {
    retry.skipOfficialOnline = true;
    return true;
  }
  if (resolved.provider === "plugin" && resolved.pluginId) {
    retry.skippedPluginIds.add(resolved.pluginId);
    return true;
  }
  return false;
};

/**
 * Determine whether a failed track can refresh its session or URL; self-hosted streaming
 * refreshes only when the server rejects authentication with HTTP 401.
 * @param track - Active track being played.
 * @param failure - Playback error or HTTP status returned by the engine.
 * @returns Whether reloading/re-authenticating the current track is allowed.
 */
const canRefreshUrl = (track: Track, failure: { httpStatus?: number }): boolean => {
  if (track.source === "local") return false;
  if (track.source === "streaming") return failure.httpStatus === 401;
  return failure.httpStatus === 401 || failure.httpStatus === 403;
};

/**
 * Try resolving and loading available sources for the active playback operation.
 * @param track - Track to load.
 * @param options - Runtime options including context, start offset, and failed provider.
 * @returns Loaded source result, failure classification, or cancelled state.
 */
const loadTrackSourceWithFallback = async (
  track: Track,
  options: LoadRuntimeOptions & {
    failedProvider?: ResolvedTrackSource["provider"];
    refreshing?: boolean;
  } = {},
): Promise<LoadSourceResult> => {
  const token = trackToken;
  const retry: SourceRetryState = {
    skipDownloaded: options.failedProvider === "download",
    skipCache: options.failedProvider === "cache",
    skipOfficialOnline: false,
    skippedPluginIds: new Set(),
  };
  let initial = options.resolved;
  let refreshed = options.refreshing ?? false;
  let startPosition = options.startPosition;
  let lastFailure: LoadSourceResult | undefined;
  while (true) {
    useStatusStore().trackLoading = true;
    let resolutionError: string | undefined;
    const preparedId = initial ? options.preparedId : undefined;
    const transitionResult = initial ? options.transitionResult : undefined;
    const resolved =
      initial ??
      (await resolveTrackSource(track, {
        silent: true,
        onError: (error) => {
          resolutionError = error;
        },
        skipDownloaded: retry.skipDownloaded,
        skipOfficialOnline: retry.skipOfficialOnline,
        skipPluginIds: [...retry.skippedPluginIds],
      }));
    initial = undefined;
    if (token !== trackToken) return { status: "cancelled" };
    if (!resolved) return lastFailure ?? { status: "unresolved", error: resolutionError };
    const volumeKey = trackVolumeKey(track);
    if (volumeKey) {
      const saved = readTrackVolume(volumeKey);
      if (saved !== null && saved !== useStatusStore().volume) {
        const applied = await window.api.player.setVolume(saved);
        if (token !== trackToken) return { status: "cancelled" };
        if (applied.success) useStatusStore().volume = saved;
      }
    }
    const result = await load(resolved.source, playRequested ?? true, track, {
      ...options,
      resolved,
      preparedId,
      transitionResult,
      startPosition,
      suppressErrorToast: true,
    });
    if (token !== trackToken) return { status: "cancelled" };
    if (result.ok) {
      if (volumeKey && playRequested !== false)
        writeTrackVolume(volumeKey, useStatusStore().volume);
      return { status: "loaded", source: resolved };
    }
    lastFailure = { status: "failed", error: result.error };
    // Streaming initial-load 401 retry is handled in main; here only recover mid-stream 401s.
    if (
      !refreshed &&
      (track.source !== "streaming" || result.position !== undefined) &&
      canRefreshUrl(track, result)
    ) {
      refreshed = true;
      startPosition = result.position ?? startPosition;
      sourceRecovery = { token, position: startPosition ?? 0, succeeded: true };
      continue;
    }
    if (
      !result.error ||
      !isSkippableError(result.error) ||
      !markRetryableSourceFailure(resolved, retry)
    ) {
      return lastFailure;
    }
  }
};

/**
 * Load a track optimistically, allowing only the latest load to take effect.
 * @param track - Track to load; null leaves playback unchanged.
 * @param context - Playback source context for this queue entry.
 * @param autoPlay - Whether to play after loading; false preserves paused recovery.
 * @param options - Optional transition result, restart marker, or start position.
 */
const loadTrack = async (
  track: Track | null,
  context?: PlaybackContext,
  autoPlay = true,
  options: LoadRuntimeOptions & { restart?: boolean } = {},
): Promise<void> => {
  if (!track) return;
  // 跳过指定关键词歌曲
  const settings = useSettingsStore();
  if (
    settings.preset.skipKeywordsSongs &&
    shouldSkipKeywordTrack(track, settings.preset.skipTrackKeywords)
  ) {
    await nextTrack(autoPlay, "automatic");
    return;
  }
  const myToken = invalidatePlaybackOperation();
  const { transitionResult, restart } = options;
  playRequested = autoPlay;
  stoppedByUser = false;
  activeSourceProvider = undefined;
  lastFailureGeneration = undefined;
  // 消费预载结果
  const preloaded = transitionResult ? null : consumePreloadedTrack(track);
  // 乐观更新
  const media = useMediaStore();
  media.setTrack(track);
  media.setPlaybackContext(context);
  lyricLoader.beginLoad();
  resetForLoad(track.duration ?? 0, transitionResult?.data?.playback);
  // 已准备的槽位由原生 load 接管；提前 stop 会连同备用槽一起释放
  if (!transitionResult && !preloaded?.preparedId) void window.api.player.stop();
  const status = useStatusStore();
  try {
    const loaded = await loadTrackSourceWithFallback(track, {
      ...options,
      context,
      resolved: options.resolved ?? preloaded?.source ?? undefined,
      preparedId: preloaded?.preparedId,
    });
    if (loaded.status === "cancelled") return;
    if (loaded.status === "loaded") {
      void useHistoryStore().record(track);
      scheduleNextTrackPreload();
      return;
    }
    if (loaded.status === "unresolved") {
      status.currentSource = null;
      status.state = "idle";
      void window.api.player.stop();
      useMediaStore().setLyric(null, null);
    }
    if (loaded.error && !restart && isSkippableError(loaded.error)) {
      await skipOnFailure(myToken, autoPlay);
    } else if (loaded.error) {
      handleError(loaded.error);
    }
  } finally {
    if (myToken === trackToken) status.trackLoading = false;
  }
};

/**
 * Refresh the current remote source without losing playback position.
 * @param forcePlay - Override playback intent after reloading.
 * @param position - Target timeline position in milliseconds to resume from.
 * @param failedProvider - Failed disk provider to skip during recovery.
 * @param restart - Whether this reload starts a new repeat-one round.
 * @returns Whether loading succeeded or was superseded; false lets callers skip failed sources.
 */
export const reloadCurrentTrack = async (
  forcePlay?: boolean,
  position = Math.round(playback.getCurrentTime()),
  failedProvider?: ResolvedTrackSource["provider"],
  restart = false,
): Promise<boolean> => {
  const media = useMediaStore();
  const track = media.track;
  if (!track || track.source === "local") return false;
  const status = useStatusStore();
  playRequested = forcePlay ?? (status.trackLoading ? playRequested : status.isPlaying) ?? false;
  invalidatePlaybackOperation();
  invalidateNextTrackPreload();
  status.trackLoading = true;
  const loaded = await loadTrackSourceWithFallback(track, {
    context: media.playbackContext,
    startPosition: position,
    failedProvider,
    preservePlayback: !restart,
    refreshing: true,
  });
  if (loaded.status === "cancelled") return true;
  if (loaded.status !== "loaded") {
    status.trackLoading = false;
    if (loaded.error === ErrorCode.LOAD_SUPERSEDED) return false;
    if (loaded.status === "failed") {
      status.state = "paused";
      playback.setPlaying(false);
      status.position = playback.setCurrentTime(position, { force: true });
    }
    handleError(loaded.error ?? ErrorCode.PLAYBACK_FAILED);
    return false;
  }
  scheduleNextTrackPreload();
  return true;
};

/** Guard against repeating recovery for the same source until playback progresses. */
let sourceRecovery: { token: number; position: number; succeeded?: boolean } | null = null;
let lastFailureGeneration: number | undefined;

/**
 * Reset the consecutive failure budget and recovery lock once playback advances.
 * @param position - Current engine position in milliseconds.
 * @param previousPosition - Previously observed display position in milliseconds.
 */
export const confirmPlaybackProgress = (position: number, previousPosition: number): void => {
  if (position > previousPosition) consecutiveFailures = 0;
  if (
    sourceRecovery?.token === trackToken &&
    sourceRecovery.succeeded &&
    position > sourceRecovery.position
  ) {
    sourceRecovery = null;
  }
};

/**
 * Buffer an early `ended` event arriving before `player:load` or an active handoff settles.
 * @param generation - Native playback generation emitted with the completion event.
 */
export const deferTrackEnd = (generation?: number): void => {
  if (activeTransition?.token === trackToken) {
    activeTransition.ended = { type: "ended", generation };
  } else if (pendingLoad) {
    pendingLoad.ended = generation;
  }
};

/** Whether intent allows advancing or restarting playback after a track completes. */
export const shouldContinuePlayback = (): boolean => playRequested !== false;

/**
 * Recover from an input failure on the current source or apply single-track skip policy.
 * @param failure - Classified failure, position, generation, and optional HTTP status.
 * @param restart - Whether the failure occurred during a repeat-one restart command.
 * @returns Whether the active track recovered in place.
 */
export const recoverFromSourceFailure = async (
  failure: Omit<PlaybackFailure, "generation"> & { generation?: number },
  restart = false,
): Promise<boolean> => {
  const track = useMediaStore().track;
  const status = useStatusStore();
  if (!track || stoppedByUser) return false;
  if (status.trackLoading) {
    if (pendingLoad && failure.generation !== undefined) {
      pendingLoad.failure = { ...failure, generation: failure.generation };
    }
    return false;
  }
  if (failure.generation !== undefined) {
    if (failure.generation === lastFailureGeneration) return false;
    lastFailureGeneration = failure.generation;
  }
  const wasPlaying = playRequested ?? (restart || status.isPlaying);
  if (failure.generation !== undefined) {
    status.state = "paused";
    playback.setPlaying(false);
    status.position = playback.setCurrentTime(failure.position, { force: true });
  }
  const error = failure.error;
  const brokenDiskSource =
    (activeSourceProvider === "cache" || activeSourceProvider === "download") &&
    isSkippableError(error)
      ? activeSourceProvider
      : undefined;
  const canReload = brokenDiskSource || canRefreshUrl(track, failure);
  const position = failure.position;
  const progressed =
    failure.generation !== undefined &&
    sourceRecovery?.succeeded &&
    position > sourceRecovery.position;
  if (canReload && (sourceRecovery?.token !== trackToken || progressed)) {
    const pending = reloadCurrentTrack(wasPlaying, position, brokenDiskSource, restart);
    const recovery: NonNullable<typeof sourceRecovery> = { token: trackToken, position };
    sourceRecovery = recovery;
    recovery.succeeded = await pending;
    return recovery.succeeded && recovery.token === trackToken;
  }
  if (
    failure.generation !== undefined &&
    status.repeatMode !== "one" &&
    wasPlaying &&
    isSkippableError(error)
  ) {
    await skipOnFailure(trackToken);
  } else {
    handleError(error);
  }
  return false;
};

/** 恢复播放 */
export const play = async (): Promise<void> => {
  const status = useStatusStore();
  const revision = ++intentRevision;
  playRequested = true;
  stoppedByUser = false;
  if (status.trackLoading) return;
  const recoveryFailed = sourceRecovery?.token === trackToken && sourceRecovery.succeeded === false;
  if (
    (status.state === "stopped" || status.state === "idle" || recoveryFailed) &&
    status.currentTrack
  ) {
    const position = status.position < status.duration ? status.position : 0;
    await loadTrack(status.currentTrack, status.currentPlaybackContext, true, {
      startPosition: position || undefined,
    });
    return;
  }
  const token = trackToken;
  const prev = status.state;
  status.state = "playing";
  playback.setPlaying(true);
  const result = await window.api.player.play();
  if (token !== trackToken || revision !== intentRevision) return;
  if (!result.success) {
    status.state = prev;
    playback.setPlaying(prev === "playing");
    await recoverFromSourceFailure({
      error: result.error ?? ErrorCode.UNKNOWN,
      httpStatus: result.httpStatus,
      position: status.position,
    });
  }
};

/** 自然结束后重播当前歌曲，流媒体重新取址并建立独立会话 */
export const restartCurrentTrack = async (): Promise<void> => {
  const media = useMediaStore();
  const track = media.track;
  if (!track || !shouldContinuePlayback()) return;
  if (track.source === "streaming") {
    await loadTrack(track, media.playbackContext, true, { restart: true });
    return;
  }
  const seeking = seek(0, true);
  const token = trackToken;
  if (!(await seeking) || token !== trackToken || !shouldContinuePlayback()) return;
  const result = await window.api.player.play();
  if (token !== trackToken || !shouldContinuePlayback()) return;
  if (result.success) {
    useStatusStore().state = "playing";
    playback.setPlaying(true);
  } else {
    await recoverFromSourceFailure(
      { error: result.error ?? ErrorCode.UNKNOWN, httpStatus: result.httpStatus, position: 0 },
      true,
    );
  }
};

/** 切换播放/暂停 */
export const togglePlay = (): void => {
  const status = useStatusStore();
  if (status.trackLoading ? playRequested : status.isPlaying) {
    pause();
  } else {
    play();
  }
};

/** 暂停播放 */
export const pause = async (): Promise<void> => {
  const intent = playRequested;
  playRequested = false;
  const revision = ++intentRevision;
  const token = trackToken;
  const status = useStatusStore();
  const prev = status.state;
  status.state = "paused";
  playback.setPlaying(false);
  const result = await window.api.player.pause();
  if (!result.success && token === trackToken && revision === intentRevision) {
    playRequested = intent;
    status.state = prev;
    playback.setPlaying(prev === "playing");
  }
};

/** 作废在途加载和交接，防止迟到响应覆盖用户的新操作。 */
export const invalidatePlaybackOperation = (): number => {
  loadToken++;
  pendingLoad = undefined;
  useStatusStore().transitioning = false;
  return ++trackToken;
};

/**
 * Stop playback and invalidate outstanding loads before releasing the current track.
 * @param reason - Clear the queue and its media only on an explicit queue reset.
 */
export const stop = async (reason?: PlayerStopReason): Promise<void> => {
  playRequested = false;
  stoppedByUser = true;
  activeSourceProvider = undefined;
  const token = invalidatePlaybackOperation();
  invalidateNextTrackPreload();
  const status = useStatusStore();
  status.trackLoading = false;
  if (reason === "clear-queue") {
    status.playIndex = -1;
    queue.clearQueue();
    useMediaStore().clear();
    extractColorFromUrl(null);
    abLoop.reset();
    status.currentSource = null;
    status.duration = 0;
    status.position = 0;
    status.state = "stopped";
    seekTarget = null;
    playback.reset();
  }
  const result = await window.api.player.stop(reason);
  if (token !== trackToken) return;
  if (result.success && reason !== "clear-queue") {
    status.state = "stopped";
    status.position = 0;
    playback.reset();
  }
};

/**
 * seek 目标位置（毫秒），非 null 表示正在 seek，
 * 后端推送的 position 必须接近此值才会被接受
 */
let seekTarget: number | null = null;

/**
 * 判断后端推送的 position 是否已到达 seek 目标附近
 * @param position - 后端推送的播放位置（毫秒）
 * @returns 是否已到达 seek 目标
 */
export const hasReachedSeekTarget = (position: number): boolean => {
  if (seekTarget === null) return true;
  // 容差：后端推送的位置在 seek 目标 ±1s 内视为已到达
  if (Math.abs(position - seekTarget) < 1000) {
    seekTarget = null;
    playback.setSeeking(false);
    return true;
  }
  return false;
};

/** 当前是否正在 seek */
export const isSeeking = (): boolean => seekTarget !== null;

/**
 * Seek to a target playback position.
 * @param posMs - Target timeline position in milliseconds.
 * @param restartRound - Whether repeat-one restart starts a new stats round.
 * @returns Whether seeking succeeded directly or recovered via source reload.
 */
export const seek = async (posMs: number, restartRound = false): Promise<boolean> => {
  const status = useStatusStore();
  // 歌曲加载中 seek 无意义：引擎此刻没有可 seek 的解码线程，
  // 且 seekTarget 残留会让加载完成后的 position 推送被持续丢弃
  if (status.trackLoading) return false;
  const token = invalidatePlaybackOperation();
  const previousPosition = status.position;
  // 先冻结插值，再写入位置
  playback.setSeeking(true);
  status.position = posMs;
  playback.setCurrentTime(posMs);

  // 设置 seek 目标，屏蔽旧 position 推送
  seekTarget = posMs;

  const result = await (restartRound
    ? window.api.player.seek(posMs, true)
    : window.api.player.seek(posMs));
  if (token !== trackToken) return false;
  if (result.success) {
    status.position = posMs;
    playback.setCurrentTime(posMs);
    return true;
  }
  seekTarget = null;
  playback.setSeeking(false);
  status.position = playback.setCurrentTime(previousPosition, { force: true });
  if (result.error !== ErrorCode.LOAD_SUPERSEDED) {
    return recoverFromSourceFailure(
      { error: result.error ?? ErrorCode.UNKNOWN, position: posMs, httpStatus: result.httpStatus },
      restartRound,
    );
  }
  return false;
};

/**
 * 获取当前活跃音频输出设备的 ID
 * 若用户锁定了特定设备，返回该设备 ID；若跟随系统默认，返回当前默认设备的 ID
 */
export const getActiveDeviceId = (): string | null => {
  const settings = useSettingsStore();
  if (settings.player.exclusiveMode)
    return (
      settings.player.exclusiveDevice ??
      useStatusStore().outputDevices.find((d) => d.isDefault && d.id.startsWith("exclusive:"))
        ?.id ??
      null
    );
  if (settings.player.outputDevice) {
    return settings.player.outputDevice;
  }
  const defaultDevice = useStatusStore().outputDevices.find(
    (device) => device.isDefault && !device.id.startsWith("exclusive:"),
  );
  return defaultDevice?.id ?? null;
};

/**
 * 为当前活跃设备恢复已保存的音量
 * 若开启了独立记忆且该设备有记录，恢复并下发；若为新设备，则将当前音量保存为初始记忆
 */
export const applySavedVolumeForActiveDevice = async (): Promise<void> => {
  const settings = useSettingsStore();
  if (!settings.player.rememberDeviceVolume) return;
  const activeId = getActiveDeviceId();
  if (!activeId) return;

  const savedVolume = getDeviceVolume(activeId);
  const status = useStatusStore();
  if (savedVolume !== null) {
    if (Math.abs(savedVolume - status.volume) > 0.001) {
      const result = await window.api.player.setVolume(savedVolume);
      if (result.success) status.volume = savedVolume;
    }
  } else {
    setDeviceVolume(activeId, status.volume);
  }
};

/**
 * 设置音量
 * @param vol - 音量值（0.0 ~ 1.0）
 */
export const setVolume = async (vol: number): Promise<void> => {
  const key = trackVolumeKey(useMediaStore().track);
  const result = await window.api.player.setVolume(vol);
  if (result.success) {
    if (key) writeTrackVolume(key, vol);
    useStatusStore().volume = vol;
    const settings = useSettingsStore();
    if (settings.player.rememberDeviceVolume) {
      const activeId = getActiveDeviceId();
      if (activeId) setDeviceVolume(activeId, vol);
    }
  }
};

/**
 * 设置播放速度
 * @param v - 速度（0.5 ~ 2.0）
 */
export const setSpeed = async (v: number): Promise<void> => {
  const safe = Number.isFinite(v) ? Math.max(0.5, Math.min(2.0, v)) : 1.0;
  const result = await window.api.player.setSpeed(safe);
  if (result.success) {
    useStatusStore().speed = safe;
    // 同步给 playback 时间源，让墙钟插值正确换算到源时间
    playback.setSpeed(safe);
  }
};

/**
 * 设置音调偏移（半音 -12 ~ 12）
 */
export const setPitch = async (n: number): Promise<void> => {
  const safe = Number.isFinite(n) ? Math.max(-12, Math.min(12, Math.round(n))) : 0;
  const result = await window.api.player.setPitch(safe);
  if (result.success) useStatusStore().pitch = safe;
};

/**
 * 设置"音调同步"开关
 * @param on - true = 变速保音调，false = 变速变调
 */
export const setPitchSync = async (on: boolean): Promise<void> => {
  const result = await window.api.player.setPitchSync(on);
  if (result.success) useStatusStore().pitchSync = on;
};

/** 刷新音频输出设备列表 */
export const refreshDevices = async (): Promise<void> => {
  const result = await window.api.player.getOutputDevices();
  if (result.success && result.data) useStatusStore().outputDevices = result.data;
};

let pendingOutput:
  | {
      deviceId: string | null;
      target: string | null;
      pause: boolean;
      done: Promise<void>;
    }
  | undefined;

/**
 * Share overlapping exclusive selections from startup and desktop route changes.
 * @param deviceId - Pinned output ID, or null to follow the desktop default.
 * @returns Completion of device selection and any saved volume restoration.
 */
export const switchDevice = (deviceId: string | null): Promise<void> => {
  const settings = useSettingsStore();
  const status = useStatusStore();
  const pause = settings.player.pauseOnDeviceSwitch && status.state === "playing";
  const exclusive = settings.player.exclusiveMode;
  const target = exclusive
    ? (deviceId ??
      status.outputDevices.find((d) => d.isDefault && d.id.startsWith("exclusive:"))?.id ??
      "exclusive:unselected")
    : deviceId;
  if (
    exclusive &&
    pendingOutput?.target === target &&
    pendingOutput.deviceId === deviceId &&
    pendingOutput.pause === pause
  ) {
    return pendingOutput.done;
  }

  const done: Promise<void> = window.api.player
    .setOutputDevice(target, pause)
    .then(async (result) => {
      if (pendingOutput?.done !== done) return;
      if (!result.success) {
        if (exclusive) toast.error(i18n.global.t("settings.exclusiveUnavailable"));
        return;
      }
      if (exclusive) settings.player.exclusiveDevice = deviceId;
      else settings.player.outputDevice = deviceId;
      const key = trackVolumeKey(useMediaStore().track);
      const saved = key ? readTrackVolume(key) : null;
      if (saved !== null) {
        const applied = await window.api.player.setVolume(saved);
        if (applied.success && pendingOutput?.done === done) status.volume = saved;
      } else if (settings.player.rememberDeviceVolume) {
        await applySavedVolumeForActiveDevice();
      }
    })
    .finally(() => {
      if (pendingOutput?.done === done) pendingOutput = undefined;
    });
  pendingOutput = { deviceId, target, pause, done };
  return done;
};

/** Apply the saved hardware or shared endpoint when the output mode changes. */
export const applyOutputSelection = async (): Promise<void> => {
  const { player } = useSettingsStore();
  await switchDevice(player.exclusiveMode ? player.exclusiveDevice : player.outputDevice);
};

/** Return the persistent identity for the current track and output preferences. */
function trackVolumeKey(track: Track | null): string | null {
  const { player } = useSettingsStore();
  if (!track || !player.exclusiveMode || !player.rememberTrackVolume) return null;
  return (
    "splayer:track-volume:" +
    JSON.stringify([
      track.source,
      track.serverId,
      track.serverRevision,
      track.originalId ?? track.id,
      player.rememberDeviceVolume ? getActiveDeviceId() : null,
    ])
  );
}

/** Save a volume adjustment made through the desktop mixer. */
export function rememberCurrentTrackVolume(volume: number): void {
  const key = trackVolumeKey(useMediaStore().track);
  if (key) writeTrackVolume(key, volume);
}

/** Read the last gain for a track, tolerating unavailable browser storage. */
function readTrackVolume(key: string): number | null {
  try {
    const raw = localStorage.getItem(key);
    const gain = raw === null ? NaN : Number(raw);
    return Number.isFinite(gain) && gain >= 0 && gain <= 1 ? gain : null;
  } catch {
    return null;
  }
}

/** Persist a gain after the player accepts the track or volume change. */
function writeTrackVolume(key: string, gain: number): void {
  try {
    localStorage.setItem(key, String(gain));
  } catch {
    /* Storage quota may be exhausted. */
  }
}

/** Starting position, source context, and optional mode for a new queue. */
export interface PlayFromOptions {
  /** Defaults to the first song, or a random song in shuffle mode. */
  startIndex?: number;
  /** Playback source shared by entries in this queue. */
  context?: PlaybackContext;
  /** Explicitly enable shuffle when replacing the queue. */
  shuffle?: boolean;
}

/**
 * Replace the queue and play from an explicit or mode-appropriate starting position.
 * @param items - Tracks in their original list order.
 * @param options - Starting position, source context, and optional shuffle override.
 */
export const playFrom = async (
  items: readonly Track[],
  { startIndex, context, shuffle }: PlayFromOptions = {},
): Promise<void> => {
  if (items.length === 0) return;
  const status = useStatusStore();
  const media = useMediaStore();
  if (shuffle !== undefined) {
    const mode = shuffle ? "on" : "off";
    if (status.shuffleMode !== mode) {
      status.shuffleMode = mode;
      syncPlayMode();
    }
  }
  const start =
    startIndex ?? (status.shuffleMode === "on" ? Math.floor(Math.random() * items.length) : 0);
  const idx = Math.max(0, Math.min(start, items.length - 1));
  const isSameTrack = media.track?.id === items[idx]?.id;
  queue.setQueue(items, context);
  status.playIndex = idx;
  if (status.shuffleMode === "on") {
    queue.shuffleQueue(status.playIndex);
    status.playIndex = 0;
  }
  if (isSameTrack) {
    if (!status.isPlaying) play();
  } else {
    await loadTrack(status.currentTrack, status.currentPlaybackContext);
  }
};

/** Resume playback at the prior offset after writing audio tags. */
const resumeAfterTagWrite = async (
  track: Track,
  resumeMs: number,
  wasPlaying: boolean,
): Promise<void> => {
  if (!track.path) return;
  const myToken = invalidatePlaybackOperation();
  invalidateNextTrackPreload();
  playRequested = wasPlaying;
  stoppedByUser = false;
  useMediaStore().setTrack(track);
  lyricLoader.beginLoad();
  const result = await load(track.path, wasPlaying, track, {
    startPosition: resumeMs > 0 ? resumeMs : undefined,
  });
  if (myToken !== trackToken || !result.ok) return;
  scheduleNextTrackPreload();
};

/**
 * 写入本地文件标签并同步各处缓存
 * 目标包含当前播放曲时：记录进度 → 停止释放文件句柄 → 写入 → 重载并恢复进度
 * @param edits - 标签编辑请求（按文件路径）
 * @returns 逐项写入结果；IPC 层失败时返回 null
 */
export const saveTrackTags = async (edits: TagEditRequest[]): Promise<TagWriteOutcome[] | null> => {
  if (edits.length === 0) return [];
  const media = useMediaStore();
  const status = useStatusStore();
  const current = media.track;
  const currentPath = current?.source === "local" ? current.path : undefined;
  const touchesCurrent = !!currentPath && edits.some((edit) => edit.path === currentPath);

  let resumeMs = 0;
  let wasPlaying = false;
  if (touchesCurrent) {
    resumeMs = Math.round(playback.getCurrentTime());
    wasPlaying = status.isPlaying;
    // Release the engine file handle before replacing audio tags.
    await stop();
  }

  const result = await window.api.library.writeTags(edits);
  if (!result.success || !result.data) {
    if (result.error) handleError(result.error);
    // 写入失败也要恢复被停掉的当前曲
    if (touchesCurrent && current) await resumeAfterTagWrite(current, resumeMs, wasPlaying);
    return null;
  }

  const updated = result.data
    .filter((outcome) => outcome.success && outcome.track)
    .map((outcome) => outcome.track!);
  if (updated.length > 0) {
    useLibraryStore().applyTrackUpdates(updated);
    queue.updateQueueTracks(updated);
  }

  if (touchesCurrent && current) {
    const newTrack = updated.find((track) => track.path === currentPath) ?? current;
    await resumeAfterTagWrite(newTrack, resumeMs, wasPlaying);
  }
  return result.data;
};

/**
 * Advance to another queue entry without restarting a lone track on manual skips.
 * @param autoPlay - Whether the destination starts playing.
 * @param trigger - Automatic completion/recovery may wrap a single-entry queue.
 */
export const nextTrack = async (
  autoPlay = true,
  trigger: "manual" | "automatic" = "manual",
): Promise<void> => {
  const status = useStatusStore();
  if (queue.queueLength.value === 0) return;
  if (trigger === "manual" && queue.queueLength.value === 1 && status.playIndex === 0) {
    toast.info(i18n.global.t("player.noOtherTracks"), { duration: 2000, icon: false });
    return;
  }
  // 到末尾了
  if (status.playIndex >= queue.queueLength.value - 1) {
    if (status.shuffleMode === "on" && queue.queueLength.value > 1) {
      // 重新洗牌产生新顺序，当前歌在 index 0，从 1 开始避免重复
      queue.shuffleQueue(status.playIndex);
      status.playIndex = 1;
    } else {
      status.playIndex = 0;
    }
  } else {
    status.playIndex++;
  }
  await loadTrack(status.currentTrack, status.currentPlaybackContext, autoPlay);
};

/** Whether the active track currently owns an in-flight native handoff. */
export const isSmartTransitionActive = (): boolean => activeTransition?.token === trackToken;

/**
 * Ask the native engine to withdraw a pending or unstarted handoff; already-committed
 * transitions still reconcile normally from the IPC response.
 */
export const cancelPendingTransition = (): void => {
  if (activeTransition?.token === trackToken) {
    void window.api.player.cancelPrepared(activeTransition.id).catch(console.warn);
  }
};

/**
 * Hand off to a prepared track near the end of current playback.
 * @param positionMs - Current displayed playback position in milliseconds.
 * @param preparedId - Prepared slot identifier used to reject stale notifications.
 * @param endPositionMs - Effective track end offset in milliseconds when trimmed.
 */
export const trySmartTransition = async (
  positionMs: number,
  preparedId?: string,
  endPositionMs?: number,
): Promise<void> => {
  const settings = useSettingsStore();
  const status = useStatusStore();
  if (
    activeTransition ||
    !status.isPlaying ||
    status.trackLoading ||
    status.repeatMode === "one" ||
    status.abLoop.enable ||
    autoClose.shouldStopAfterCurrentTrack()
  ) {
    return;
  }
  const gapless = settings.player.transitionMode === "none";
  const remainingMs = (gapless ? status.duration : (endPositionMs ?? status.duration)) - positionMs;
  const remainingWallMs = remainingMs / Math.max(status.speed, 0.1);
  if (
    !Number.isFinite(remainingWallMs) ||
    remainingWallMs >
      TRANSITION_LOOKAHEAD_MS[gapless ? "standard" : settings.player.transitionPreference] ||
    remainingWallMs <= 0 ||
    (!gapless && remainingWallMs < 1000)
  )
    return;
  const candidate = getNextTrackCandidate({
    playIndex: status.playIndex,
    queue: queue.queue.value,
    skipKeywordsSongs: settings.preset.skipKeywordsSongs,
    skipTrackKeywords: settings.preset.skipTrackKeywords,
    shuffleMode: status.shuffleMode,
  });
  if (!candidate) return;
  const prepared = beginPreparedTransition(candidate.track, preparedId);
  if (!prepared?.preparedId || !prepared.source) return;
  const shouldLog = lastLoggedTransitionId !== prepared.preparedId;
  if (shouldLog) lastLoggedTransitionId = prepared.preparedId;
  const oldIndex = status.playIndex;
  const oldTrackId = status.currentTrack?.id;
  const token = trackToken;
  const transitionModeArg: PlaybackTransitionMode | undefined = gapless ? "gapless" : undefined;
  const transition: ActiveTransition = { id: prepared.preparedId, token };
  activeTransition = transition;
  let committed: LoadResult | undefined;
  try {
    const result = await window.api.player.transitionPrepared(
      prepared.preparedId,
      prepared.source.source,
      remainingWallMs,
      gapless ? "standard" : settings.player.transitionPreference,
      {
        meta: candidate.track,
        context: status.currentPlaybackContext,
        autoPlay: true,
      },
      ...(transitionModeArg ? [transitionModeArg] : []),
    );
    if (token !== trackToken) {
      if (shouldLog) console.info("[player:transition] 交叉过渡已被新的播放操作取消");
      return;
    }
    if (!result.success || !result.data) {
      if (shouldLog) {
        console.warn(
          "[player:transition] 未能完成曲目交接，等待正常切歌",
          result.error ?? "备用槽位未命中或播放器状态已变化",
        );
      }
      if (result.error) await nextTrack(true, "automatic");
      return;
    }
    if (
      status.playIndex !== oldIndex ||
      status.currentTrack?.id !== oldTrackId ||
      queue.queue.value[candidate.index]?.id !== candidate.track.id
    ) {
      console.warn("[player:transition] 队列或预载槽位已变化，重新加载下一曲");
      await nextTrack(true, "automatic");
      return;
    }
    console.info("[player:transition] 音频交接完成", {
      trackId: candidate.track.id,
      title: candidate.track.title,
    });
    onTrackEnded(false);
    status.playIndex = candidate.index;
    const loading = loadTrack(candidate.track, status.currentPlaybackContext, true, {
      transitionResult: result,
      resolved: prepared.source,
    });
    committed = result.data;
    transition.token = trackToken;
    await loading;
  } finally {
    activeTransition = undefined;
    finishPreparedTransition(prepared.preparedId);
    const ended = transition.ended;
    if (
      ended &&
      transition.token === trackToken &&
      (!committed || (ended.generation != null && ended.generation === committed.generation))
    ) {
      await handleEvent(ended);
    }
  }
};

/**
 * 跳到队列指定位置并播放
 * 同一首则不重新加载，仅在暂停时恢复播放
 * @param index - 队列位置
 */
export const playAtIndex = async (index: number): Promise<void> => {
  const status = useStatusStore();
  if (index < 0 || index >= queue.queueLength.value) return;
  if (index === status.playIndex) {
    if (!status.isPlaying && useMediaStore().track) play();
    return;
  }
  status.playIndex = index;
  await loadTrack(status.currentTrack, status.currentPlaybackContext);
};

/** Play the previous queue entry, or seek to the beginning when it is the only entry. */
export const prevTrack = async (): Promise<void> => {
  const status = useStatusStore();
  if (queue.queueLength.value === 0) return;
  if (queue.queueLength.value === 1 && status.playIndex === 0) {
    await seek(0, true);
    return;
  }
  status.playIndex = status.playIndex > 0 ? status.playIndex - 1 : queue.queueLength.value - 1;
  await loadTrack(status.currentTrack, status.currentPlaybackContext);
};

/** 队列播放结束，通知主进程停止并更新状态 */
const onQueueEnded = async (): Promise<void> => {
  const token = invalidatePlaybackOperation();
  invalidateNextTrackPreload();
  const status = useStatusStore();
  status.trackLoading = false;
  playback.setPlaying(false);
  playback.reset();
  // 通知主进程停止音频引擎
  await window.api.player.stop();
  if (token !== trackToken) return;
  status.state = "stopped";
  status.position = status.duration;
};

/** 同步播放模式到主进程 */
const syncPlayMode = (): void => {
  const status = useStatusStore();
  window.api.player.syncPlayMode(status.repeatMode, status.shuffleMode);
};

/**
 * Set the repeat mode.
 * @param mode - Repeat the list or the current track.
 * @param resync - Publish the effective mode even when unchanged.
 */
export const setRepeatMode = (mode: RepeatMode, resync = false): void => {
  const status = useStatusStore();
  if (status.repeatMode === mode) {
    if (resync) syncPlayMode();
    return;
  }
  status.repeatMode = mode;
  if (mode === "one") cancelPendingTransition();
  syncPlayMode();
  toast.info(i18n.global.t(`player.repeatMode.${mode}`), { icon: false });
};

/** 循环切换循环模式：list → one → list */
export const cycleRepeatMode = (): void => {
  const status = useStatusStore();
  const cycle: RepeatMode[] = ["list", "one"];
  const nextIndex = (cycle.indexOf(status.repeatMode) + 1) % cycle.length;
  setRepeatMode(cycle[nextIndex]);
};

/** 切换随机模式 */
export const toggleShuffleMode = (): void => {
  const status = useStatusStore();
  setShuffleMode(status.shuffleMode === "on" ? "off" : "on");
};

/**
 * Set shuffle, preserving the current track and original queue order.
 * @param mode - Whether shuffle is on or off.
 * @param resync - Publish the effective mode even when unchanged or locked.
 */
export const setShuffleMode = (mode: ShuffleMode, resync = false): void => {
  const status = useStatusStore();
  if (status.shuffleMode === mode) {
    if (resync) syncPlayMode();
    return;
  }
  status.shuffleMode = mode;
  if (mode === "on") {
    // 洗牌，当前歌置顶
    queue.shuffleQueue(status.playIndex);
    status.playIndex = 0;
  } else {
    // 恢复原始顺序，定位到当前歌在原始队列中的位置
    const track = status.currentTrack;
    if (track) {
      status.playIndex = queue.unshuffleQueue(track.id);
    } else {
      queue.unshuffleQueue("");
    }
  }
  syncPlayMode();
  toast.info(i18n.global.t(`player.shuffleMode.${mode}`), { icon: false });
};

/**
 * Remove a queue entry, clearing the media session only for the final entry.
 * @param index - Position of the entry to remove.
 */
export const removeFromQueue = async (index: number): Promise<void> => {
  const status = useStatusStore();
  if (!Number.isInteger(index) || index < 0 || index >= queue.queueLength.value) return;
  if (queue.queueLength.value === 1) return stop("clear-queue");
  const isCurrentPlaying = index === status.playIndex;
  queue.removeFromQueue(index);
  if (index < status.playIndex) {
    // 移除的在当前歌之前，索引前移
    status.playIndex--;
  } else if (isCurrentPlaying) {
    // 索引越界则回到首位
    if (status.playIndex >= queue.queueLength.value) status.playIndex = 0;
    await loadTrack(status.currentTrack, status.currentPlaybackContext);
  }
};

/**
 * 文件删除后同步队列：移除被删曲目，当前播放曲被删则切下一首（队列空则停止）
 * @param ids - 被删除的 Track id 列表
 */
export const purgeDeletedTracks = async (ids: readonly string[]): Promise<void> => {
  const currentId = useMediaStore().track?.id;
  // 先移除非当前曲：若先删当前曲，自动切到的下一首可能也在删除列表里，造成连环重载
  for (const id of ids) {
    if (id === currentId) continue;
    const index = queue.findTrackIndex(id);
    if (index !== -1) await removeFromQueue(index);
  }
  if (currentId && ids.includes(currentId)) {
    const index = queue.findTrackIndex(currentId);
    if (index !== -1) await removeFromQueue(index);
  }
};

/**
 * 插入歌曲到队列指定位置，自动调整 playIndex
 * 队列中已有同 ID 歌曲时移动到目标位置
 * @param item - 要插入的歌曲
 * @param afterIndex - 插入到此索引之后，默认为当前播放位置之后
 * @param context - 播放来源上下文
 * @returns 歌曲在队列中的实际索引
 */
export const insertToQueue = (
  item: Track,
  afterIndex?: number,
  context?: PlaybackContext,
): number => {
  const status = useStatusStore();
  const len = queue.queue.value.length;
  const raw = afterIndex ?? status.playIndex + 1;
  const existingIdx = queue.findTrackIndex(item.id);
  if (existingIdx !== -1) {
    queue.updateQueueItem(existingIdx, item, context);
    // 移动：目标需 clamp 到 length-1
    const safeAt = Math.max(0, Math.min(raw, len - 1));
    if (existingIdx === safeAt) return existingIdx;
    moveInQueue(existingIdx, safeAt);
    return safeAt;
  }
  // 插入：可以追加到末尾，clamp 到 length
  const safeAt = Math.max(0, Math.min(raw, len));
  queue.insertToQueue(item, safeAt, context);
  if (safeAt <= status.playIndex) status.playIndex++;
  return safeAt;
};

/**
 * 批量插入曲目，一次性切片落盘，避免逐首插入的卡顿
 * 跳过队列中已存在的（含当前播放曲目）与传入列表内部的重复
 * @param items - 要插入的曲目
 * @param position - 插入到当前曲目之后或队列末尾
 * @param context - 播放来源上下文
 * @returns 实际插入的数量
 */
export const insertManyToQueue = (
  items: readonly Track[],
  position: "next" | "end" = "next",
  context?: PlaybackContext,
): number => {
  if (items.length === 0) return 0;
  const status = useStatusStore();
  const seen = new Set(queue.queue.value.map((track) => track.id));
  const fresh: Track[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    fresh.push(item);
  }
  if (fresh.length === 0) return 0;
  const insertAt = position === "end" ? queue.queue.value.length : status.playIndex + 1;
  queue.insertManyToQueue(fresh, insertAt, context);
  return fresh.length;
};

/**
 * 插入歌曲到当前位置之后并立即播放
 * 如果是当前正在播放的歌曲则继续播放，不重新加载
 */
export const playNow = async (item: Track, context?: PlaybackContext): Promise<void> => {
  const status = useStatusStore();
  const media = useMediaStore();
  // 同一首歌且已成功加载
  if (media.track?.id === item.id && status.currentSource) {
    if (!status.isPlaying) play();
    return;
  }
  status.playIndex = insertToQueue(item, undefined, context);
  await loadTrack(item, context);
};

/**
 * 将本地音频文件路径转为轻量 Track 对象
 * @param filePath - 本地音频绝对路径
 */
export const createLocalTrack = (filePath: string): Track => {
  const fileName = filePath.split(/[/\\]/).pop() || filePath;
  const title = fileName.replace(/\.[^/.]+$/, "");
  return {
    id: `local:${filePath}`,
    title,
    artists: [],
    source: "local",
    path: filePath,
    duration: 0,
  };
};

/**
 * 直接播放一个本地音频文件
 * @param filePath - 本地音频绝对路径
 */
export const playFile = async (filePath: string): Promise<void> => {
  const item = createLocalTrack(filePath);
  await playNow(item, {
    originId: "local-file",
    originType: "track",
    originName: "本地文件",
  });
};

/**
 * 批量播放多个本地音频文件
 * @param filePaths - 本地音频绝对路径列表
 */
export const playFiles = async (filePaths: string[]): Promise<void> => {
  if (filePaths.length === 0) return;
  const tracks = filePaths.map(createLocalTrack);
  await playFrom(tracks, {
    context: {
      originId: "local-files",
      originType: "track",
      originName: "本地文件",
    },
  });
};

/**
 * Reorder a queue entry while preserving the current track and playback position.
 * @param fromIndex - Existing queue position.
 * @param toIndex - Destination position after removal of the source entry.
 */
export const moveInQueue = (fromIndex: number, toIndex: number): void => {
  const length = queue.queueLength.value;
  if (!Number.isInteger(fromIndex) || !Number.isInteger(toIndex)) return;
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= length ||
    toIndex >= length
  )
    return;
  const status = useStatusStore();
  queue.moveInQueue(fromIndex, toIndex);
  // Keep the active entry selected even when another entry crosses it.
  if (status.playIndex === fromIndex) {
    status.playIndex = toIndex;
  } else if (fromIndex < status.playIndex && toIndex >= status.playIndex) {
    status.playIndex--;
  } else if (fromIndex > status.playIndex && toIndex <= status.playIndex) {
    status.playIndex++;
  }
};

let unsubscribe: (() => void) | null = null;
let initialized = false;

/** 初始化播放器 */
export const initPlayer = async (): Promise<void> => {
  if (initialized) return;
  initialized = true;
  console.log("[player] init");
  // 先从主进程同步后端配置，确保 system 设置可用
  const settings = useSettingsStore();
  await settings.syncSystem();
  // 流媒体 store 必须在恢复队列前就绪，否则队列里的 streaming track 拿不到 cfg
  await useStreamingStore().init();
  await queue.restoreQueue();
  const status = useStatusStore();
  // 兼容移除“不循环”前持久化的旧状态
  if ((status.repeatMode as string) === "off") status.repeatMode = "list";
  // 恢复上次的音量和播放模式到主进程
  await window.api.player.setVolume(status.volume);
  syncPlayMode();
  const { loudnessNormalization, equalizer } = settings.system.player;
  // 应用音量均衡配置
  await window.api.player.setNormalizationEnabled(loudnessNormalization ?? false);
  // 应用均衡器配置
  if (equalizer) {
    await window.api.player.setEqualizerBands([...equalizer.bands]);
    await window.api.player.setPreampGain(equalizer.preamp);
    await window.api.player.setEqualizerEnabled(equalizer.enabled);
  }
  // 先订阅事件，确保 load 触发播放后 position 事件能被接收
  if (unsubscribe) unsubscribe();
  unsubscribe = window.api.player.onEvent(handleEvent);
  // 刷新设备列表并恢复上次选择的输出设备
  await refreshDevices();
  await window.api.player.setPauseOnDeviceSwitch(settings.player.pauseOnDeviceSwitch);
  if (settings.player.exclusiveMode) await applyOutputSelection();
  else if (settings.player.outputDevice) {
    // 1.0.0 及更早版本存的是显示名，就地换成稳定 ID；设备当前不在线时保留原值等下次启动
    const legacy = useStatusStore().outputDevices.find(
      (device) => device.name === settings.player.outputDevice,
    );
    if (legacy) settings.player.outputDevice = legacy.id;
    await window.api.player.setOutputDevice(settings.player.outputDevice);
  }
  // Exclusive device selection already applied track or device memory.
  if (settings.player.rememberDeviceVolume && !settings.player.exclusiveMode) {
    await applySavedVolumeForActiveDevice();
  }
  // 安装播放统计累加器
  installPlayStats();
  // 订阅主进程下发的歌词偏移变化
  const media = useMediaStore();
  // 当前歌曲喜欢状态变化时同步到托盘菜单
  const fav = useFavorite();
  watch(
    () => fav.isLiked(media.track),
    (liked) => window.api.player.syncLikeState(liked),
    { immediate: true },
  );
  window.api.nowPlaying.onLyricOffsetChange(({ offsetMs }) => {
    status.lyricOffsetMs = offsetMs;
    media.updateLyricIndex(playback.getCurrentTime() + offsetMs);
  });
  // 获取歌曲偏移
  try {
    const snap = await window.api.nowPlaying.requestSnapshot();
    status.lyricOffsetMs = snap.lyricOffsetMs;
  } catch (error) {
    console.error("[player] requestSnapshot failed", error);
  }
  // 下一首预载的监听器
  installNextTrackPreloadWatchers();
  scheduleNextTrackPreload();
};

/** Restore the saved last track and its optional playback position. */
export const restoreLastTrack = async (): Promise<void> => {
  const status = useStatusStore();
  const settings = useSettingsStore();
  const media = useMediaStore();
  const lastTrack = status.currentTrack;
  if (!lastTrack) {
    status.state = "idle";
    return;
  }
  const token = invalidatePlaybackOperation();
  playRequested = settings.system.player.autoPlay;
  const lastPosition = status.position;
  status.trackLoading = true;
  media.setTrack(lastTrack);
  media.setPlaybackContext(status.currentPlaybackContext);
  lyricLoader.beginLoad();
  try {
    const loaded = await loadTrackSourceWithFallback(lastTrack, {
      context: status.currentPlaybackContext,
      startPosition:
        settings.system.player.rememberLastTrack && lastPosition > 0 ? lastPosition : undefined,
    });
    if (loaded.status === "cancelled") return;
    if (loaded.status !== "loaded") {
      status.state = "idle";
      status.position = playback.setCurrentTime(lastPosition, { force: true });
    }
  } finally {
    if (token === trackToken) status.trackLoading = false;
  }
};

/** 清理事件订阅 */
export const disposePlayer = (): void => {
  disposeNextTrackPreload();
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
};
