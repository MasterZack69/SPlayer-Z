import {
  prepareNextTrack,
  cancelPreparedTrack,
  takeTransitionReady,
  setCurrentTransitionRange,
  getTransitionEndMs,
} from "@main/services/playerPreload";
import { extname } from "node:path";
import { app, ipcMain, powerMonitor } from "electron";
import { sendToMain } from "@main/utils/broadcast";
import { readFileAutoEncoding } from "@main/utils/encoding";
import { toCacheUrl } from "@main/utils/protocol";
import { toMs } from "@main/utils/time";
import * as mediaService from "@main/services/media";
import { discordPresence } from "@main/services/discord/presence";
import { playerControl } from "@main/services/playerControl";
import * as nowPlaying from "@main/services/nowPlaying";
import * as streamingPlayback from "@main/services/streaming/playback";
import { invalidateStreamingSession } from "@main/services/streaming/adapters/resolve";
import { fetchBytes } from "@main/utils/fetchBytes";
import { getPlayer, resetPlayer, onPlayerCreated, onPlayerReset } from "@main/services/engine";
import {
  cancelPendingReinit,
  pauseForDeviceSwitch,
  setPauseOnDeviceSwitch,
  startDeviceMonitoring,
  stopDeviceMonitoring,
  requestReinit,
} from "@main/services/device";
import {
  setTraySongName,
  setTrayPlayState,
  setTrayPlayMode,
  setTrayLikeState,
} from "@main/services/tray";
import { getMainWindow } from "@main/window";
import { appName } from "@main/utils/config";
import {
  parseArtists,
  parseAlbum,
  parseGenres,
  formatArtists,
  artistNames,
} from "@main/utils/metadata";
import { playerLog } from "@main/utils/logger";
import { store } from "@main/store";
import { updatePowerBlocker, releasePowerBlocker } from "@main/utils/powerBlocker";
import { defaultExclusiveOutput, DesktopVolume } from "@main/services/desktopVolume";
import { ErrorCode } from "@shared/types/errors";
import type {
  Artist,
  LoadOptions,
  PlaybackTransitionMode,
  RepeatMode,
  ShuffleMode,
  PlayerState,
  PlayerStopReason,
  TransitionPreference,
} from "@shared/types/player";
import type { MediaEvent } from "@main/services/media";
import { JsPlayerEvent } from "@splayer/audio-engine";
import type { JsMusicMetadata } from "@splayer/audio-engine";

type AudioEngineModule = typeof import("@splayer/audio-engine");

interface CueRange {
  startMs: number;
  durationMs: number;
}

/** 当前加载的 CUE 分轨范围 */
let activeCueRange: CueRange | null = null;

/** 从 Track 元数据提取 CUE 分轨范围 */
const cueRangeFromTrack = (track: LoadOptions["meta"] | null | undefined): CueRange | null => {
  const start = track?.cueStartMs;
  const end = track?.cueEndMs;
  if (start == null || end == null || end <= start) return null;
  return { startMs: start, durationMs: end - start };
};

/** 引擎绝对时间转换为当前曲目展示时间 */
const toDisplayPositionMs = (positionMs: number): number => {
  if (!activeCueRange) return positionMs;
  return Math.max(0, Math.min(activeCueRange.durationMs, positionMs - activeCueRange.startMs));
};

/** 当前曲目展示时长 */
const toDisplayDurationMs = (durationMs: number): number =>
  activeCueRange?.durationMs ?? durationMs;

/** 展示时间转换为引擎绝对时间 */
const toEnginePositionMs = (positionMs: number): number =>
  activeCueRange ? activeCueRange.startMs + positionMs : positionMs;

/** 返回失败响应，附带日志 */
const fail = (code: ErrorCode, error?: unknown) => {
  if (error) playerLog.error(`${code}:`, error);
  return { success: false as const, error: code };
};

/** 判断原生错误是否为设备错误 */
const isNativeDeviceError = (error: unknown): boolean => String(error).includes("[Device]");
const isNativeSourceNotFoundError = (error: unknown): boolean =>
  String(error).includes("[SourceNotFound]");
const isNativeNetworkError = (error: unknown): boolean =>
  String(error).includes("[NetworkUnreachable]");
const isNativeCancelledError = (error: unknown): boolean => String(error).includes("[Cancelled]");

/** Extract HTTP status preserved across the native boundary. */
const httpStatusFromError = (error: unknown): number | undefined => {
  const msg = error instanceof Error ? error.message : String(error);
  const status = /^\[HttpStatus:(\d{3})\]/.exec(msg)?.[1];
  return status ? Number(status) : undefined;
};

/**
 * Map native playback errors to standard ErrorCode values for UI and recovery.
 * @param error - Native error or runtime failure reason.
 * @returns Classified playback ErrorCode.
 */
const classifyPlaybackError = (error: unknown): ErrorCode => {
  const msg = error instanceof Error ? error.message : String(error);
  if (isNativeCancelledError(error)) {
    return ErrorCode.LOAD_SUPERSEDED;
  }
  if (isNativeDeviceError(error) || /output device|NoDevice|DeviceNotAvailable/i.test(msg)) {
    return ErrorCode.DEVICE_NOT_FOUND;
  }
  if (isNativeSourceNotFoundError(error)) {
    return ErrorCode.FILE_NOT_FOUND;
  }
  const httpStatus = httpStatusFromError(error);
  if (httpStatus === 401 || httpStatus === 403) {
    return ErrorCode.PLAYBACK_FAILED;
  }
  if (httpStatus === 404 || httpStatus === 410) return ErrorCode.FILE_NOT_FOUND;
  if (httpStatus === 416 || msg.startsWith("[RangeUnavailable]")) {
    return ErrorCode.PLAYBACK_FAILED;
  }
  if (httpStatus === 429 || (httpStatus !== undefined && httpStatus >= 500)) {
    return ErrorCode.NETWORK_ERROR;
  }
  if (msg.startsWith("[NetworkTimeout]")) return ErrorCode.NETWORK_TIMEOUT;
  if (msg.startsWith("[DecodeFailed]") || msg.startsWith("[SourceReadFailed]")) {
    return ErrorCode.FILE_DECODE_ERROR;
  }
  if (isNativeNetworkError(error) || httpStatus !== undefined) {
    return ErrorCode.NETWORK_ERROR;
  }
  return ErrorCode.UNKNOWN;
};

let eventPlayer: InstanceType<AudioEngineModule["AudioPlayer"]> | null = null;
/** Engine stops during track changes keep the last published MPRIS track. */
let hasCurrentTrack = false;
let desktopVolume: DesktopVolume | undefined;
let exclusiveOutput: string | null = null;

/**
 * Forward native playback events to Linux media controls and the renderer.
 * @param inst - Active native audio player.
 */
const registerNativeEvents = (inst: InstanceType<AudioEngineModule["AudioPlayer"]>): void => {
  eventPlayer = inst;
  desktopVolume?.refresh();
  inst.onEvent((event: JsPlayerEvent) => {
    if (
      eventPlayer !== inst ||
      (event.generation != null && event.generation !== inst.getPlaybackGeneration())
    ) {
      return;
    }
    switch (event.type) {
      case "stateChanged":
      case "ended":
      case "sourceError": {
        const terminal = event.type !== "stateChanged";
        let playing = false;
        const state =
          terminal || !hasCurrentTrack ? "stopped" : ((event.state ?? "idle") as PlayerState);
        if (terminal) {
          releasePowerBlocker();
        } else {
          // Native callbacks are queued; an old Playing event must not undo a later pause.
          const current = inst.getStatus();
          playing = current.state === "playing" && !current.isFinished;
          updatePowerBlocker(playing);
        }
        setTrayPlayState(state === "playing" ? "playing" : "paused");
        if (hasCurrentTrack && (state === "playing" || state === "paused" || state === "stopped")) {
          mediaService.setPlayState({ status: state === "playing" ? "Playing" : "Paused" });
        }
        nowPlaying.onPlayStateChange(state);
        streamingPlayback.onStreamingState(state);
        const statusEvent = {
          type: "status",
          terminal,
          data: {
            state,
            position: hasCurrentTrack ? toDisplayPositionMs(toMs(inst.getPosition())) : 0,
            duration: hasCurrentTrack ? toDisplayDurationMs(toMs(inst.getDuration())) : 0,
            volume: desktopVolume?.gain ?? inst.getVolume(),
            speed: inst.getSpeed(),
            isFinished: false,
          },
        };
        const { position, duration, speed } = statusEvent.data;
        discordPresence.sync(hasCurrentTrack && playing, position, duration, speed);
        sendToMain("player:event", statusEvent);
        if (event.type === "sourceError") {
          const httpStatus = httpStatusFromError(event.reason);
          if (httpStatus === 401 && streamingServerId) {
            invalidateStreamingSession(streamingServerId);
          }
          sendToMain("player:event", {
            type: "sourceError",
            data: {
              error: classifyPlaybackError(event.reason),
              position: toDisplayPositionMs(toMs(event.position ?? inst.getPosition())),
              generation: event.generation,
              httpStatus,
            },
          });
        }
        if (event.type === "ended") {
          sendToMain("player:event", { type: "ended", generation: event.generation });
        }
        break;
      }
      case "position": {
        if (!hasCurrentTrack) break;
        const posMs = toDisplayPositionMs(toMs(event.position ?? 0));
        const durMs = toDisplayDurationMs(toMs(event.duration ?? 0));
        const speed = inst.getSpeed();
        discordPresence.sync(undefined, posMs, durMs, speed);
        const endPosition = toDisplayPositionMs(
          getTransitionEndMs(
            activeCueRange ? activeCueRange.startMs + durMs : durMs,
            toMs(event.position ?? 0),
            speed,
          ),
        );
        const readyId = takeTransitionReady(endPosition - posMs, speed);
        if (readyId) {
          sendToMain("player:event", {
            type: "transitionReady",
            data: { id: readyId, position: posMs, endPosition },
          });
        }
        const positionEvent = {
          type: "position",
          data: { position: posMs, duration: durMs },
        };
        // 主窗口隐藏时跳过高频推送
        if (getMainWindow()?.isVisible()) sendToMain("player:event", positionEvent);
        mediaService.setTimeline({ currentMs: posMs, totalMs: durMs });
        nowPlaying.onPosition(posMs, true);
        streamingPlayback.onStreamingPosition(posMs);
        break;
      }
      case "transitionChanged": {
        if (event.transitionActive) {
          playerLog.info("曲尾交接点识别", {
            reason:
              event.transitionReason === "quiet"
                ? "持续低能量"
                : event.transitionReason === "eof"
                  ? "当前曲播放结束"
                  : "最迟交接边界",
            plannedFadeSeconds: event.transitionFadeSeconds,
          });
        }
        const transitionEvent = {
          type: "transition",
          data: {
            active: event.transitionActive ?? false,
            mode: event.transitionMode === "gapless" ? "gapless" : "crossfade",
          },
        } as const;
        sendToMain("player:event", transitionEvent);
        break;
      }
      case "fftData": {
        const fftEvent = { type: "fftData", data: event.fftData ?? { ldata: [], rdata: [] } };
        if (getMainWindow()?.isVisible()) sendToMain("player:event", fftEvent);
        break;
      }
      case "outputFailed": {
        releasePowerBlocker();
        // 运行期流错误（CPAL/Rodio），重建输出流恢复播放
        playerLog.warn("检测到音频输出流错误，触发恢复");
        requestReinit(inst);
        break;
      }
      case "outputStalled": {
        releasePowerBlocker();
        // 看门狗：无流错误但长期未消费样本
        playerLog.warn("检测到音频输出停滞，触发恢复");
        requestReinit(inst);
        break;
      }
    }
  });
};

/** 播放操作代次，加载、停止、跳转和实例重置都会作废旧响应 */
let loadSeq = 0;
let streamingServerId: string | undefined;
onPlayerReset(() => {
  eventPlayer = null;
  discordPresence.clear();
  releasePowerBlocker();
  loadSeq++;
  void streamingPlayback.stopStreamingPlayback();
});

/**
 * Stop the active server track when its session is disconnected or replaced.
 * @param serverId - Server identifier.
 * @returns Completion of the server playback-stop notification.
 */
export const stopStreamingPlayer = (serverId: string): Promise<void> => {
  if (streamingServerId === serverId) {
    discordPresence.clear();
    loadSeq++;
    streamingServerId = undefined;
    cancelPreparedTrack();
    releasePowerBlocker();
    getPlayer().stop();
  }
  return streamingPlayback.stopStreamingPlayback(serverId);
};

/**
 * Publish metadata after a normal load or a prepared transition.
 * @param source - Audio source opened by the engine.
 * @param options - Library metadata and playback context.
 * @param meta - Decoded stream properties.
 * @param seq - Load sequence used to discard stale cover requests.
 * @returns Confirmed playback clock, generation and track details for the renderer.
 */
const completeTrackLoad = (
  source: string,
  options: LoadOptions,
  meta: JsMusicMetadata,
  seq: number,
) => {
  const authoritative = options.meta ?? null;
  const inst = getPlayer();
  const state = inst.getStatus().state as PlayerState;
  const autoPlay = state === "playing";
  const isRemote = authoritative != null && authoritative.source !== "local";
  const remoteCover = isRemote ? (authoritative.coverOriginal ?? authoritative.cover) : undefined;
  const coverFetchUrl =
    remoteCover && /^(https?|streaming-cover):\/\//i.test(remoteCover) ? remoteCover : undefined;
  const coverUrl = coverFetchUrl && /^https?:\/\//i.test(coverFetchUrl) ? coverFetchUrl : undefined;
  const durationMs = toDisplayDurationMs(toMs(meta.duration));
  const startMs = activeCueRange?.startMs ?? 0;
  setCurrentTransitionRange(startMs, startMs + durationMs);
  const displayTitle =
    authoritative?.title ?? (meta.title || source.split(/[/\\]/).pop() || source);
  const artists = authoritative?.artists?.length
    ? authoritative.artists
    : parseArtists(meta.artist ?? "", isRemote ? undefined : store.get("library.artistSeparators"));
  const displayArtists = authoritative ? (authoritative.artists ?? []) : artists;
  const displayAlbum = authoritative?.album?.name ?? parseAlbum(meta.album ?? "")?.name ?? "";
  const localCover = isRemote ? null : (inst.getCoverRaw() ?? null);
  const artistText = formatArtists(displayArtists);
  const header = artistText ? `${displayTitle} - ${artistText}` : displayTitle || appName;
  hasCurrentTrack = true;
  mediaService.setMetadata({
    title: displayTitle,
    artists: artistNames(displayArtists),
    album: displayAlbum,
    coverData: localCover ?? undefined,
    coverUrl,
    durationMs,
  });
  mediaService.setPlayState({ status: autoPlay ? "Playing" : "Paused" });
  getMainWindow()?.setTitle(header);
  setTraySongName(header);
  setTrayPlayState(autoPlay ? "playing" : "paused");
  if (coverFetchUrl) {
    void fetchBytes(coverFetchUrl).then((buf) => {
      if (!buf || seq !== loadSeq) return;
      mediaService.setMetadata({
        title: displayTitle,
        artists: artistNames(displayArtists),
        album: displayAlbum,
        coverData: buf,
        coverUrl,
        durationMs,
      });
    });
  }
  const dolbyAtmos =
    !isRemote &&
    (meta.codec === "eac3" || meta.codec === "truehd") &&
    ((authoritative?.quality?.codec === meta.codec && authoritative.quality.dolbyAtmos) ||
      inst.getStreamInfo().spatialMode === "atmos");
  const quality = {
    ...(dolbyAtmos && { dolbyAtmos: true }),
    sampleRate: meta.originalSampleRate,
    channels: meta.channels,
    bitsPerSample: meta.bitsPerSample,
    bitRate: meta.bitRate,
    codec: meta.codec,
  };
  const playback = {
    position: toDisplayPositionMs(toMs(inst.getPosition())),
    state,
    speed: inst.getSpeed(),
    timestamp: Date.now(),
  };
  discordPresence.setTrack(authoritative?.title || meta.title || "", artistText);
  discordPresence.sync(autoPlay, playback.position, durationMs, playback.speed);
  return {
    success: true as const,
    data: {
      generation: inst.getPlaybackGeneration(),
      playback,
      detail: {
        quality,
        embeddedLyric: meta.embeddedLyric,
        externalLyrics: meta.externalLyrics,
      },
      mediaInfo: {
        title: meta.title || displayTitle,
        explicit: meta.explicit,
        artists,
        album: authoritative?.album ?? parseAlbum(meta.album ?? ""),
        genres: authoritative?.genres?.length ? authoritative.genres : parseGenres(meta.genre),
        duration: durationMs,
        cover: isRemote ? undefined : toCacheUrl(meta.cover),
        quality,
      },
    },
  };
};

/** Register playback IPC and native state handling. */
export const registerPlayerIpc = (): void => {
  discordPresence.configure(store.get("media"));
  ipcMain.handle(
    "player:prepareNext",
    (
      _event,
      id: string,
      source: string,
      startMs?: number,
      preference?: TransitionPreference,
      options?: { mode?: PlaybackTransitionMode },
    ) => prepareNextTrack(id, source, startMs, preference, options),
  );
  ipcMain.handle("player:cancelPrepared", (_event, id: string) => cancelPreparedTrack(id));
  ipcMain.handle(
    "player:transitionPrepared",
    async (
      _event,
      id: string,
      source: string,
      remainingMs: number,
      preference: TransitionPreference,
      options: LoadOptions = {},
      mode: PlaybackTransitionMode = "crossfade",
    ) => {
      const seq = loadSeq;
      const current = getPlayer();
      try {
        const streamingSource =
          options.meta?.source === "streaming"
            ? await streamingPlayback.prepareStreamingPlayback(options.meta, source)
            : undefined;
        if (seq !== loadSeq || current !== getPlayer()) return { success: false };
        playerLog.info("开始寻找曲尾交接点", {
          to: options.meta?.title,
          preference,
          mode,
          remainingMs: Math.round(remainingMs),
        });
        const fallbackEndMs = activeCueRange
          ? activeCueRange.startMs + activeCueRange.durationMs
          : toMs(current.getDuration());
        const endMs =
          mode === "gapless"
            ? fallbackEndMs
            : getTransitionEndMs(fallbackEndMs, toMs(current.getPosition()), current.getSpeed());
        const remainingSeconds =
          Math.max(0, endMs - toMs(current.getPosition())) / 1000 / current.getSpeed();
        const currentEndSeconds = mode === "gapless" && !activeCueRange ? undefined : endMs / 1000;
        const meta = await current.transitionToPrepared(
          id,
          source,
          remainingSeconds,
          preference,
          options.meta?.cueEndMs == null ? undefined : options.meta.cueEndMs / 1000,
          currentEndSeconds,
          mode === "gapless" ? true : undefined,
        );
        if (seq !== loadSeq || current !== getPlayer()) return { success: false };
        if (!meta) {
          playerLog.info("交叉过渡未启动，等待正常切歌");
          return { success: false };
        }
        playerLog.info("曲尾交接已接续", { to: options.meta?.title, mode });
        activeCueRange = cueRangeFromTrack(options.meta);
        streamingServerId =
          options.meta?.source === "streaming" ? options.meta.serverId : undefined;
        void streamingPlayback.stopStreamingPlayback();
        const completedSeq = ++loadSeq;
        cancelPreparedTrack(id);
        const result = completeTrackLoad(source, options, meta, completedSeq);
        const { playback } = result.data;
        streamingPlayback.startStreamingPlayback(
          options.meta,
          streamingSource,
          result.data.mediaInfo.duration,
          playback.state === "playing",
        );
        if (options.meta) nowPlaying.prepareTransition(options.meta.id, playback);
        mediaService.setTimeline({
          currentMs: playback.position,
          totalMs: result.data.mediaInfo.duration,
        });
        return result;
      } catch (error) {
        cancelPreparedTrack(id);
        if (seq !== loadSeq || current !== getPlayer()) return { success: false };
        playerLog.warn("曲尾交接失败，转为正常切歌", {
          mode,
          source,
          error: error instanceof Error ? error.message : String(error),
        });
        return fail(ErrorCode.UNKNOWN, error);
      }
    },
  );
  // 注册实例创建/重建时的回调
  onPlayerCreated(registerNativeEvents);
  onPlayerCreated(startDeviceMonitoring);
  // Sync main-managed fade duration when creating or recreating the player instance.
  onPlayerCreated((inst) => {
    const { fadeEnabled, fadeDuration } = store.get("player");
    inst.setFadeDuration(fadeEnabled ? fadeDuration : 0);
  });
  // 加载音频文件
  ipcMain.handle("player:load", async (_event, source: string, options: LoadOptions = {}) => {
    cancelPendingReinit();
    releasePowerBlocker();
    const autoPlay = options.autoPlay ?? true;
    const authoritative = options.meta ?? null;
    const cueRange = cueRangeFromTrack(authoritative);
    activeCueRange = cueRange;
    setCurrentTransitionRange();
    const seq = ++loadSeq;
    streamingServerId = authoritative?.source === "streaming" ? authoritative.serverId : undefined;
    void streamingPlayback.stopStreamingPlayback();
    if (!options.preparedId) cancelPreparedTrack();
    try {
      const inst = getPlayer();
      if (exclusiveOutput && inst.getSelectedDeviceName() !== exclusiveOutput) {
        await inst.setOutputDevice(exclusiveOutput);
        if (seq !== loadSeq) return fail(ErrorCode.LOAD_SUPERSEDED);
      }
      if (authoritative?.source === "streaming" && !options.preparedId) inst.stop();
      let streamingSource =
        options.meta?.source === "streaming"
          ? await streamingPlayback.prepareStreamingPlayback(options.meta, source)
          : undefined;
      if (seq !== loadSeq || inst !== getPlayer()) return fail(ErrorCode.LOAD_SUPERSEDED);
      source = streamingSource?.url ?? source;
      const loadingEvent = {
        type: "status",
        data: {
          state: "loading",
          position: 0,
          duration: 0,
          volume: desktopVolume?.gain ?? inst.getVolume(),
          speed: inst.getSpeed(),
          isFinished: false,
        },
      };
      sendToMain("player:event", loadingEvent);
      // 在线封面原图 URL
      const remoteCover =
        authoritative && authoritative.source !== "local"
          ? (authoritative.coverOriginal ?? authoritative.cover)
          : undefined;
      const coverFetchUrl =
        remoteCover && /^(https?|streaming-cover):\/\//i.test(remoteCover)
          ? remoteCover
          : undefined;
      const coverUrl =
        coverFetchUrl && /^https?:\/\//i.test(coverFetchUrl) ? coverFetchUrl : undefined;
      /**
       * Publish the pending track while its decoder opens.
       * @param title - Display title.
       * @param artists - Credited artists.
       * @param album - Album title.
       * @param coverData - Embedded artwork, when available.
       * @param durationMs - Display duration in milliseconds.
       */
      const applyDisplay = (
        title: string,
        artists: Artist[],
        album: string,
        coverData: Buffer | undefined,
        durationMs: number,
      ): void => {
        const artistText = formatArtists(artists);
        const header = artistText ? `${title} - ${artistText}` : title || appName;
        hasCurrentTrack = true;
        mediaService.setMetadata({
          title,
          artists: artistNames(artists),
          album,
          coverData,
          coverUrl,
          durationMs,
        });
        mediaService.setPlayState({ status: autoPlay ? "Playing" : "Paused" });
        getMainWindow()?.setTitle(header);
        setTraySongName(header);
        setTrayPlayState(autoPlay ? "playing" : "paused");
      };
      // 流媒体乐观更新
      if (authoritative) {
        applyDisplay(
          authoritative.title || source.split(/[/\\]/).pop() || source,
          authoritative.artists ?? [],
          authoritative.album?.name ?? "",
          undefined,
          authoritative.duration ?? 0,
        );
      } else {
        applyDisplay(source.split(/[/\\]/).pop() || source, [], "", undefined, 0);
      }
      const meta = await (async () => {
        const start =
          cueRange || options.startPosition != null
            ? toEnginePositionMs(options.startPosition ?? 0) / 1000
            : undefined;
        try {
          return await inst.load(source, autoPlay, options.preparedId, start);
        } catch (error) {
          if (
            !streamingSource ||
            !authoritative?.serverId ||
            options.preservePlayback ||
            httpStatusFromError(error) !== 401 ||
            seq !== loadSeq
          )
            throw error;
          invalidateStreamingSession(authoritative.serverId);
          streamingSource = await streamingPlayback.prepareStreamingPlayback(authoritative, source);
          if (seq !== loadSeq) throw new Error("[Cancelled]");
          source = streamingSource!.url;
          return inst.load(source, autoPlay, undefined, start);
        }
      })().finally(() => {
        if (options.preparedId) cancelPreparedTrack(options.preparedId);
      });
      if (seq !== loadSeq || inst !== getPlayer()) return fail(ErrorCode.LOAD_SUPERSEDED);
      playerLog.debug(`加载成功: ${authoritative?.title ?? meta.title ?? source}`);
      const result = completeTrackLoad(source, options, meta, seq);
      streamingPlayback.startStreamingPlayback(
        options.meta,
        streamingSource,
        result.data.mediaInfo.duration,
        result.data.playback.state === "playing",
      );
      return result;
    } catch (error) {
      if (seq !== loadSeq) return fail(ErrorCode.LOAD_SUPERSEDED);
      activeCueRange = null;
      releasePowerBlocker();
      const code = classifyPlaybackError(error);
      return { ...fail(code, error), httpStatus: httpStatusFromError(error) };
    }
  });

  // 恢复播放
  ipcMain.handle("player:play", async () => {
    try {
      await getPlayer().play();
      return { success: true };
    } catch (error) {
      releasePowerBlocker();
      const httpStatus = httpStatusFromError(error);
      if (httpStatus === 401 && streamingServerId) invalidateStreamingSession(streamingServerId);
      return { ...fail(classifyPlaybackError(error), error), httpStatus };
    }
  });

  // 暂停播放
  ipcMain.handle("player:pause", () => {
    releasePowerBlocker();
    try {
      getPlayer().pause();
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  ipcMain.handle("player:stop", (_event, reason?: PlayerStopReason) => {
    discordPresence.clear();
    releasePowerBlocker();
    loadSeq++;
    void streamingPlayback.stopStreamingPlayback();
    if (reason === "clear-queue") {
      hasCurrentTrack = false;
      mediaService.setPlayState({ status: "Stopped" });
    }
    try {
      cancelPreparedTrack();
      cancelPendingReinit();
      activeCueRange = null;
      setCurrentTransitionRange();
      getPlayer().stop();
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 跳转到指定播放位置
  ipcMain.handle("player:seek", async (_event, positionMs: number) => {
    const seq = ++loadSeq;
    try {
      const enginePositionMs = toEnginePositionMs(positionMs);
      const positionSecs = enginePositionMs / 1000;
      await getPlayer().seek(positionSecs);
      if (seq !== loadSeq) return fail(ErrorCode.LOAD_SUPERSEDED);
      streamingPlayback.onStreamingSeek(positionMs);
      const totalMs = toDisplayDurationMs(toMs(getPlayer().getDuration()));
      discordPresence.sync(undefined, positionMs, totalMs, getPlayer().getSpeed(), true);
      mediaService.setTimeline({
        currentMs: positionMs,
        totalMs,
        seeked: true,
      });
      return { success: true };
    } catch (error) {
      if (seq !== loadSeq) return fail(ErrorCode.LOAD_SUPERSEDED);
      const httpStatus = httpStatusFromError(error);
      if (httpStatus === 401 && streamingServerId) invalidateStreamingSession(streamingServerId);
      return { ...fail(classifyPlaybackError(error), error), httpStatus };
    }
  });

  // Exclusive writes publish the confirmed mixer level through the desktop volume callback.
  ipcMain.handle("player:setVolume", async (_event, volume: number) => {
    try {
      if (!Number.isFinite(volume) || volume < 0 || volume > 1)
        throw new RangeError("Invalid volume");
      if (desktopVolume?.gain !== undefined) return { success: await desktopVolume.set(volume) };
      getPlayer().setVolume(volume);
      mediaService.setVolume(volume);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  ipcMain.handle("player:setPauseOnDeviceSwitch", (_event, enabled: boolean) => {
    setPauseOnDeviceSwitch(enabled);
    return { success: true };
  });

  // 获取当前音量
  ipcMain.handle("player:getVolume", () => {
    return { success: true, data: desktopVolume?.gain ?? getPlayer().getVolume() };
  });

  // 设置暂停/恢复时的渐变时长（毫秒），0 表示禁用
  ipcMain.handle("player:setFadeDuration", (_event, durationMs: number) => {
    try {
      getPlayer().setFadeDuration(durationMs);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 获取当前渐变时长（毫秒）
  ipcMain.handle("player:getFadeDuration", () => {
    return { success: true, data: getPlayer().getFadeDuration() };
  });

  // 获取当前播放状态快照（转毫秒）
  ipcMain.handle("player:getStatus", () => {
    const raw = getPlayer().getStatus();
    return {
      success: true,
      data: {
        state: raw.state,
        position: toDisplayPositionMs(toMs(raw.position)),
        duration: toDisplayDurationMs(toMs(raw.duration)),
        volume: desktopVolume?.gain ?? raw.volume,
        speed: getPlayer().getSpeed(),
        isFinished: raw.isFinished,
      },
    };
  });

  // 获取当前真实的音频流与输出参数
  ipcMain.handle("player:getStreamInfo", () => {
    try {
      return { success: true, data: getPlayer().getStreamInfo() };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 重建音频输出设备
  ipcMain.handle("player:reinit", async () => {
    try {
      await getPlayer().reinitOutput();
      return { success: true };
    } catch (error) {
      return fail(
        isNativeDeviceError(error) ? ErrorCode.DEVICE_INIT_FAILED : ErrorCode.UNKNOWN,
        error,
      );
    }
  });

  // 启用/禁用音量均衡
  ipcMain.handle("player:setNormalizationEnabled", (_event, enabled: boolean) => {
    try {
      getPlayer().setNormalizationEnabled(enabled);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 启用/禁用均衡器
  ipcMain.handle("player:setEqualizerEnabled", (_event, enabled: boolean) => {
    try {
      getPlayer().setEqualizerEnabled(enabled);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 更新均衡器频段增益（dB 数组，长度 10）
  ipcMain.handle("player:setEqualizerBands", (_event, gainsDb: number[]) => {
    try {
      getPlayer().setEqualizerBands(gainsDb);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 设置前级增益（dB）
  ipcMain.handle("player:setPreampGain", (_event, preampDb: number) => {
    try {
      getPlayer().setPreampGain(preampDb);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 设置播放速度（0.5 ~ 2.0），引擎侧自动 clamp
  ipcMain.handle("player:setSpeed", (_event, speed: number) => {
    try {
      getPlayer().setSpeed(speed);
      mediaService.setRate(speed);
      nowPlaying.onSpeedChange(speed);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 设置音调偏移（半音 -12 ~ 12），引擎侧自动 clamp
  ipcMain.handle("player:setPitch", (_event, semitones: number) => {
    try {
      getPlayer().setPitch(semitones);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 设置"音调同步"开关（true = 变速保音调）
  ipcMain.handle("player:setPitchSync", (_event, sync: boolean) => {
    try {
      getPlayer().setPitchSync(sync);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 启用/禁用 FFT 频谱推送（前端组件挂载时启用，卸载时禁用）
  ipcMain.handle("player:setFftEnabled", (_event, enabled: boolean) => {
    try {
      getPlayer().setFftEnabled(enabled);
      return { success: true };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 获取 FFT 频谱数据（128 个频段，值域 0.0 ~ 1.0）
  ipcMain.handle("player:getFftData", () => {
    return { success: true, data: getPlayer().getFftData() };
  });

  // 按需读取外部歌词文件内容
  // 后缀白名单：该通道只服务歌词文件，防止被当成任意文件读取接口
  // 必须与引擎扫描列表一致（native/audio-engine/src/metadata.rs 的 LYRIC_EXTENSIONS）
  const LYRIC_FILE_EXTS = new Set([
    ".ttml",
    ".lys",
    ".qrc",
    ".krc",
    ".yrc",
    ".lrc",
    ".ass",
    ".srt",
  ]);
  ipcMain.handle("player:readLyricFile", async (_event, filePath: string) => {
    try {
      const ext = extname(filePath).toLowerCase();
      if (!LYRIC_FILE_EXTS.has(ext)) {
        return fail(ErrorCode.UNKNOWN, new Error(`不支持的歌词文件类型: ${ext}`));
      }
      const content = await readFileAutoEncoding(filePath);
      return { success: true, data: content };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 获取当前歌曲的原始高清封面（base64 data URL）
  // 用于全屏播放器等需要高清封面的场景，按需调用，不缓存
  ipcMain.handle("player:getCoverRaw", () => {
    try {
      const inst = getPlayer();
      const raw = inst.getCoverRaw();
      if (!raw) return { success: true, data: null };
      // 转为 base64 data URL，用完即丢，不持有引用
      const base64 = Buffer.from(raw).toString("base64");
      return { success: true, data: `data:image/jpeg;base64,${base64}` };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 获取所有音频输出设备
  ipcMain.handle("player:getOutputDevices", async () => {
    try {
      const devices = getPlayer().getOutputDevices();
      if (devices.some(({ id }) => id.startsWith("exclusive:"))) {
        const target = await defaultExclusiveOutput(devices).catch(() => undefined);
        const device = devices.find(({ id }) => id === target);
        if (device) device.isDefault = true;
      }
      return { success: true, data: devices };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 获取系统默认输出设备名称
  ipcMain.handle("player:getDefaultDeviceName", () => {
    try {
      return { success: true, data: getPlayer().getDefaultDeviceName() ?? null };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // 切换输出设备（传设备 ID，null 使用系统默认）
  ipcMain.handle(
    "player:setOutputDevice",
    async (_event, deviceId: string | null, pauseBeforeSwitch = false) => {
      try {
        cancelPendingReinit();
        if (pauseBeforeSwitch) pauseForDeviceSwitch(getPlayer());
        const player = getPlayer();
        exclusiveOutput = deviceId?.startsWith("exclusive:") ? deviceId : null;
        await player.setOutputDevice(deviceId ?? undefined);
        const previousGain = desktopVolume?.gain;
        desktopVolume?.stop();
        desktopVolume = undefined;
        if (deviceId?.startsWith("exclusive:alsa:hw:")) {
          desktopVolume = new DesktopVolume(deviceId, (volume, pcmGain, remember) => {
            eventPlayer?.setVolume(pcmGain);
            mediaService.setVolume(volume);
            sendToMain("player:event", { type: "desktopVolume", data: { volume, remember } });
          });
          await desktopVolume
            .start()
            ?.catch((error) => playerLog.warn("Desktop mixer unavailable", error));
        } else if (previousGain !== undefined) {
          player.setVolume(previousGain);
        }
        return { success: true };
      } catch (error) {
        return fail(
          isNativeDeviceError(error) ? ErrorCode.DEVICE_INIT_FAILED : ErrorCode.UNKNOWN,
          error,
        );
      }
    },
  );

  // 获取当前选择的输出设备名称
  ipcMain.handle("player:getSelectedDeviceName", () => {
    try {
      return { success: true, data: getPlayer().getSelectedDeviceName() ?? null };
    } catch (error) {
      return fail(ErrorCode.UNKNOWN, error);
    }
  });

  // Publish renderer playback modes to the tray and Linux media controls.
  ipcMain.on("player:syncPlayMode", (_event, repeat: RepeatMode, shuffle: ShuffleMode) => {
    setTrayPlayMode(repeat, shuffle);
    mediaService.setPlayMode({
      shuffle: shuffle === "on",
      repeat: repeat === "one" ? "Track" : "List",
    });
  });

  // 渲染进程同步当前歌曲喜欢状态到托盘与缩略图工具栏
  ipcMain.on("player:syncLikeState", (_event, liked: boolean) => {
    setTrayLikeState(liked);
  });

  // 转发渲染端发起的播放控制
  ipcMain.on("player:dispatch", (_event, type: string) => {
    sendToMain("player:event", { type });
  });

  // 系统媒体事件处理
  mediaService.onEvent((event: MediaEvent) => {
    try {
      // Mode changes belong to the renderer queue and need no audio engine initialization.
      if (event.type === "SetShuffle") {
        if (event.shuffle != null) playerControl.setShuffle(event.shuffle ? "on" : "off");
        return;
      }
      if (event.type === "SetRepeat") {
        // This player has no repeat-off mode. Use repeat-all deterministically.
        if (event.repeat != null)
          playerControl.setRepeat(event.repeat === "Track" ? "one" : "list");
        return;
      }
      const inst = getPlayer();
      switch (event.type) {
        case "Play":
          playerControl.play();
          break;
        case "Pause":
          releasePowerBlocker();
          playerControl.pause();
          break;
        case "Stop":
          releasePowerBlocker();
          loadSeq++;
          playerControl.stop();
          break;
        case "Seek":
          if (event.positionMs != null) {
            loadSeq++;
            sendToMain("player:event", { type: "seekTo", data: { position: event.positionMs } });
          }
          break;
        case "SetVolume":
          if (event.volume != null) {
            if (0 <= event.volume && event.volume <= 1) {
              if (desktopVolume?.gain !== undefined) {
                void desktopVolume
                  .set(event.volume, true)
                  .catch((error) => playerLog.warn("Desktop volume write failed", error));
                break;
              }
              inst.setVolume(event.volume);
              mediaService.setVolume(event.volume);
              sendToMain("player:event", {
                type: "status",
                data: {
                  state: inst.getStatus().state as PlayerState,
                  position: toDisplayPositionMs(toMs(inst.getPosition())),
                  duration: toDisplayDurationMs(toMs(inst.getDuration())),
                  volume: event.volume,
                  speed: inst.getSpeed(),
                  isFinished: false,
                },
              });
            } else {
              playerLog.warn(`无效的音量值: ${event.volume}`);
            }
          }
          break;
        case "SetRate":
          if (event.rate != null) {
            if (0.5 <= event.rate && event.rate <= 2.0) {
              inst.setSpeed(event.rate);
              mediaService.setRate(event.rate);
              nowPlaying.onSpeedChange(event.rate);
              sendToMain("player:event", {
                type: "status",
                data: {
                  state: inst.getStatus().state as PlayerState,
                  position: toDisplayPositionMs(toMs(inst.getPosition())),
                  duration: toDisplayDurationMs(toMs(inst.getDuration())),
                  volume: desktopVolume?.gain ?? inst.getVolume(),
                  speed: event.rate,
                  isFinished: false,
                },
              });
            } else {
              playerLog.warn(`无效的播放速率值: ${event.rate}`);
            }
          }
          break;
        case "NextTrack":
          sendToMain("player:event", { type: "next" });
          break;
        case "PrevTrack":
          sendToMain("player:event", { type: "prev" });
          break;
      }
    } catch {}
  });
  // Pause native playback and sync renderer intent when entering system suspend.
  powerMonitor.on("suspend", () => {
    releasePowerBlocker();
    try {
      getPlayer().pause();
      playerControl.pause();
      playerLog.info("系统进入睡眠，已暂停播放");
    } catch (error) {
      playerLog.warn("睡眠时暂停播放失败:", error);
    }
  });
  // 系统休眠唤醒后重建音频输出设备
  const resumeHandler = async (): Promise<void> => {
    const inst = getPlayer();
    // 延迟重试：系统唤醒后音频子系统可能需要时间恢复
    const MAX_RETRIES = 3;
    const RETRY_DELAYS = [500, 1500, 3000];
    for (let i = 0; i < MAX_RETRIES; i++) {
      await new Promise((r) => setTimeout(r, RETRY_DELAYS[i]));
      try {
        await inst.reinitOutput();
        playerLog.info(`唤醒后重建音频输出成功（第 ${i + 1} 次尝试）`);
        return;
      } catch (error) {
        playerLog.warn(`重建音频输出第 ${i + 1} 次失败:`, error);
      }
    }
    // 全部重试失败，销毁损坏的实例
    playerLog.error("重建音频输出全部失败，销毁播放器实例");
    resetPlayer();
    stopDeviceMonitoring();
    const stoppedEvent = {
      type: "status",
      data: { state: "stopped", position: 0, duration: 0, volume: 1, speed: 1, isFinished: false },
    };
    sendToMain("player:event", stoppedEvent);
  };
  powerMonitor.on("resume", resumeHandler);
  // 退出前停止设备监听并释放休眠抑制
  app.on("before-quit", () => {
    discordPresence.clear();
    desktopVolume?.stop();
    desktopVolume = undefined;
    eventPlayer = null;
    stopDeviceMonitoring();
    releasePowerBlocker();
  });
  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void Promise.race([
      streamingPlayback.stopStreamingPlayback(),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]).finally(() => app.quit());
  });
};
