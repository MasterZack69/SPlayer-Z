/**
 * Unified external playback-control entry point (MPRIS / system media keys).
 * Delegates play, pause, stop, and seek intents to the renderer while direct
 * volume and position queries read from the native engine.
 */

import { randomUUID } from "node:crypto";
import { getMainWindow } from "@main/window";
import { getPlayer } from "@main/services/engine";
import { sendToMain } from "@main/utils/broadcast";
import { toMs } from "@main/utils/time";
import type { ShuffleMode, RepeatMode, Track, PlayerEvent } from "@shared/types/player";

/**
 * Route external seek requests through the renderer so source recovery is shared.
 * @param positionMs - Target position in milliseconds.
 * @returns Resolves when the renderer completes the seek or rejects on failure/timeout.
 */
const seek = async (positionMs: number): Promise<void> => {
  const window = getMainWindow();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error("Playback window is unavailable");
  }
  const requestId = randomUUID();
  const channel = `player:seek-response:${requestId}`;
  const ipc = window.webContents.ipc;
  const success = await new Promise<boolean>((resolve, reject) => {
    const timer = setTimeout(() => {
      ipc.removeListener(channel, receive);
      reject(new Error("Playback seek timed out"));
    }, 60000);
    /**
     * Resolve the pending external seek request when the renderer replies.
     * @param _event - Main window IPC event.
     * @param result - Whether the seek succeeded.
     */
    const receive = (_event: Electron.IpcMainEvent, result: boolean): void => {
      clearTimeout(timer);
      resolve(result);
    };
    ipc.once(channel, receive);
    const event: PlayerEvent = { type: "seekTo", data: { position: positionMs, requestId } };
    window.webContents.send("player:event", event);
  });
  if (!success) throw new Error("Playback seek failed");
};

export const playerControl = {
  /** Delegate external play to renderer recovery flow. */
  play: (): void => sendToMain("player:event", { type: "play" }),
  /** Delegate external pause so in-flight recovery updates pause intent. */
  pause: (): void => sendToMain("player:event", { type: "pause" }),
  /** Delegate external stop to cancel any in-flight loading or recovery. */
  stop: (): void => sendToMain("player:event", { type: "stop" }),
  next: (): void => sendToMain("player:event", { type: "next" }),
  prev: (): void => sendToMain("player:event", { type: "prev" }),
  setShuffle: (mode: ShuffleMode): void =>
    sendToMain("player:event", { type: "setShuffle", data: { mode } }),
  setRepeat: (mode: RepeatMode): void =>
    sendToMain("player:event", { type: "setRepeat", data: { mode } }),
  playTrack: (track: Track): void =>
    sendToMain("player:event", { type: "playTrack", data: { track } }),
  addToQueue: (tracks: Track[], position: "next" | "end"): void =>
    sendToMain("player:event", { type: "addToQueue", data: { tracks, position } }),
  seek,
  setVolume: (volume: number): void => getPlayer().setVolume(volume),
  /** 当前播放进度（毫秒） */
  getPosition: (): number => toMs(getPlayer().getPosition()),
};
