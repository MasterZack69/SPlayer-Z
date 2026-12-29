import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  updatePower: vi.fn(),
  releasePower: vi.fn(),
  created: [] as Array<(player: unknown) => void>,
  nativeEvent: (_event: { type: string; state?: string }) => {},
  state: "playing",
  finished: false,
  pause: vi.fn(),
  powerEvents: new Map<string, () => void>(),
  appEvents: new Map<string, Array<() => void>>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  listeners: new Map<string, (...args: unknown[]) => unknown>(),
  mode: vi.fn(),
  trayMode: vi.fn(),
  send: vi.fn(),
  reset: [] as Array<() => void>,
  transition: vi.fn(),
  load: vi.fn(),
  streamInfo: vi.fn(),
  stop: vi.fn(),
  pauseImmediately: vi.fn(),
  seek: vi.fn(),
  metadata: vi.fn(),
  playState: vi.fn(),
  discord: { configure: vi.fn(), setTrack: vi.fn(), sync: vi.fn(), clear: vi.fn() },
  timeline: vi.fn(),
  readServerArtwork: vi.fn(),
  prepareTransition: vi.fn(),
  cancel: vi.fn(),
  streamingPrepare: vi.fn(),
  streamingStart: vi.fn(),
  streamingStop: vi.fn(),
  mediaEvent: (_event: {
    type: string;
    positionMs?: number;
    shuffle?: boolean;
    repeat?: string;
  }) => {},
}));
vi.mock("electron", () => ({
  ipcMain: {
    handle: (name: string, callback: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, callback),
    on: (name: string, callback: (...args: unknown[]) => unknown) =>
      mocks.listeners.set(name, callback),
  },
  powerMonitor: {
    on: (name: string, callback: () => void) => mocks.powerEvents.set(name, callback),
  },
  app: {
    on: (name: string, callback: () => void) => {
      mocks.appEvents.set(name, [...(mocks.appEvents.get(name) ?? []), callback]);
    },
  },
}));
vi.mock("@main/services/engine", () => {
  const player = {
    transitionToPrepared: mocks.transition,
    load: mocks.load,
    getStreamInfo: mocks.streamInfo,
    stop: mocks.stop,
    pause: mocks.pause,
    pauseImmediately: mocks.pauseImmediately,
    reinitOutput: vi.fn().mockResolvedValue(undefined),
    setOutputDevice: vi.fn(),
    setFadeDuration: vi.fn(),
    onEvent: (callback: typeof mocks.nativeEvent) => {
      mocks.nativeEvent = callback;
    },
    seek: mocks.seek,
    getDuration: () => 10,
    getPosition: () => 5,
    getSpeed: () => 1,
    getVolume: () => 1,
    getPlaybackGeneration: () => 1,
    getDefaultDeviceId: () => null,
    supportsDeviceWatcher: () => false,
    stopDeviceWatcher: vi.fn(),
    getCoverRaw: () => null,
    getStatus: () => ({ state: mocks.state, isFinished: mocks.finished }),
  };
  return {
    getPlayer: () => player,
    onPlayerCreated: (callback: (player: unknown) => void) => mocks.created.push(callback),
    onPlayerReset: (callback: () => void) => mocks.reset.push(callback),
    resetPlayer: () => mocks.reset.forEach((callback) => callback()),
  };
});
vi.mock("@main/services/playerPreload", () => ({
  prepareNextTrack: vi.fn(),
  cancelPreparedTrack: mocks.cancel,
  takeTransitionReady: vi.fn(),
  setCurrentTransitionRange: vi.fn(),
  getTransitionEndMs: (end: number) => end,
}));
vi.mock("@main/utils/logger", () => ({
  playerLog: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("@main/services/media", () => ({
  setMetadata: mocks.metadata,
  setPlayMode: mocks.mode,
  setPlayState: mocks.playState,
  setTimeline: mocks.timeline,
  onEvent: (callback: typeof mocks.mediaEvent) => {
    mocks.mediaEvent = callback;
  },
}));
vi.mock("@main/services/discord/presence", () => ({ discordPresence: mocks.discord }));
vi.mock("@main/services/nowPlaying", () => ({
  prepareTransition: mocks.prepareTransition,
  onPlayStateChange: vi.fn(),
}));
vi.mock("@main/utils/broadcast", () => ({ sendToMain: mocks.send }));
vi.mock("@main/utils/encoding", () => ({}));
vi.mock("@main/utils/protocol", () => ({ toCacheUrl: () => undefined }));
vi.mock("@main/utils/config", () => ({ appName: "SPlayer-Z" }));
vi.mock("@main/services/streaming/artwork", () => ({ readServerArtwork: mocks.readServerArtwork }));
vi.mock("@main/utils/powerBlocker", () => ({
  updatePowerBlocker: mocks.updatePower,
  releasePowerBlocker: mocks.releasePower,
}));
vi.mock("@main/services/streaming/playback", () => ({
  prepareStreamingPlayback: mocks.streamingPrepare,
  startStreamingPlayback: mocks.streamingStart,
  stopStreamingPlayback: mocks.streamingStop,
  onStreamingSeek: vi.fn(),
  onStreamingState: vi.fn(),
}));
vi.mock("@main/services/streaming/adapters/resolve", () => ({
  invalidateStreamingSession: vi.fn(),
}));
vi.mock("@main/services/thumbar", () => ({ getThumbar: () => null }));
vi.mock("@main/services/tray", () => ({
  setTraySongName: vi.fn(),
  setTrayPlayState: vi.fn(),
  setTrayPlayMode: mocks.trayMode,
}));
vi.mock("@main/services/thumbnail", () => ({ setTaskbarThumbnailCover: vi.fn() }));
vi.mock("@main/window", () => ({ getMainWindow: () => null }));
vi.mock("@main/store", () => ({
  store: {
    get: (key: string) => (key === "player" ? { fadeEnabled: true, fadeDuration: 200 } : false),
  },
}));

const meta = { title: "Next", duration: 10, artist: "", album: "" };
const options = { meta: { id: "next", title: "Next", source: "local", artists: [] } };

/**
 * 调用注册后的 IPC 处理器，验证原生响应提交顺序
 * @param name - IPC 通道
 * @param args - 通道参数
 * @returns 处理器返回值
 */
const invoke = (name: string, ...args: unknown[]) => mocks.handlers.get(name)!(null, ...args);

describe("交接响应的主进程竞态保护", () => {
  it("routes explicit MPRIS mode requests and publishes renderer state", () => {
    mocks.mediaEvent({ type: "SetShuffle", shuffle: true });
    mocks.mediaEvent({ type: "SetShuffle", shuffle: false });
    mocks.mediaEvent({ type: "SetRepeat", repeat: "Track" });
    mocks.mediaEvent({ type: "SetRepeat", repeat: "None" });
    mocks.mediaEvent({ type: "SetRepeat", repeat: "None" });
    expect(mocks.send.mock.calls).toEqual([
      ["player:event", { type: "setShuffle", data: { mode: "on" } }],
      ["player:event", { type: "setShuffle", data: { mode: "off" } }],
      ["player:event", { type: "setRepeat", data: { mode: "one" } }],
      ["player:event", { type: "setRepeat", data: { mode: "list" } }],
      ["player:event", { type: "setRepeat", data: { mode: "list" } }],
    ]);
    mocks.listeners.get("player:syncPlayMode")!(null, "one", "on");
    expect(mocks.mode).toHaveBeenCalledWith({ shuffle: true, repeat: "Track" });
    expect(mocks.trayMode).toHaveBeenCalledWith("one", "on");
    mocks.listeners.get("player:syncPlayMode")!(null, "list", "off");
    expect(mocks.mode).toHaveBeenLastCalledWith({ shuffle: false, repeat: "List" });
  });

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.handlers.clear();
    mocks.listeners.clear();
    mocks.reset.length = 0;
    mocks.created.length = 0;
    mocks.powerEvents.clear();
    mocks.appEvents.clear();
    mocks.state = "playing";
    mocks.finished = false;
    mocks.seek.mockResolvedValue(undefined);
    mocks.load.mockResolvedValue(meta);
    mocks.streamingPrepare.mockReset().mockResolvedValue(undefined);
    mocks.streamingStop.mockResolvedValue(undefined);
    const { registerPlayerIpc } = await import("./player");
    registerPlayerIpc();
    const { getPlayer } = await import("@main/services/engine");
    mocks.created.forEach((callback) => callback(getPlayer()));
  });

  afterEach(async () => {
    const { stopDeviceMonitoring } = await import("@main/services/device");
    stopDeviceMonitoring();
  });

  it("shares only confirmed playback with Discord and discards stale loads", async () => {
    const loading = Promise.withResolvers<typeof meta>();
    mocks.load.mockReturnValueOnce(loading.promise);
    const previous = invoke("player:load", "/private/first.flac", options);
    expect(mocks.discord.setTrack).not.toHaveBeenCalled();
    await invoke("player:load", "/private/new.flac", {
      meta: { ...options.meta, title: "New", artists: [{ name: "A" }, { name: "B" }] },
    });
    loading.resolve(meta);
    await previous;
    expect(mocks.discord.setTrack).toHaveBeenCalledExactlyOnceWith("New", "A / B");
    expect(mocks.discord.sync).toHaveBeenLastCalledWith(true, 5000, 10000, 1);
    mocks.state = "paused";
    mocks.nativeEvent({ type: "stateChanged", state: "playing" });
    expect(mocks.discord.sync).toHaveBeenLastCalledWith(false, 5000, 10000, 1);
    await invoke("player:stop", "clear-queue");
    expect(mocks.discord.clear).toHaveBeenCalledOnce();
  });

  it("keeps MPRIS stopped after clearing until the next track is published", async () => {
    await invoke("player:load", "first.flac", options);
    mocks.playState.mockClear();
    mocks.stop.mockImplementationOnce(() =>
      mocks.nativeEvent({ type: "stateChanged", state: "stopped" }),
    );
    await invoke("player:stop", "clear-queue");
    mocks.nativeEvent({ type: "stateChanged", state: "stopped" });
    mocks.nativeEvent({ type: "stateChanged", state: "paused" });
    mocks.nativeEvent({ type: "position" });
    expect(mocks.playState).toHaveBeenCalledExactlyOnceWith({ status: "Stopped" });
    expect(mocks.timeline).not.toHaveBeenCalled();
    expect(mocks.send).toHaveBeenLastCalledWith(
      "player:event",
      expect.objectContaining({
        type: "status",
        data: expect.objectContaining({ state: "stopped", position: 0, duration: 0 }),
      }),
    );

    await invoke("player:load", "next.flac", options);
    expect(mocks.playState).toHaveBeenLastCalledWith({ status: "Playing" });
    mocks.nativeEvent({ type: "stateChanged", state: "paused" });
    expect(mocks.playState).toHaveBeenLastCalledWith({ status: "Paused" });
  });

  it("keeps the MPRIS track visible during automatic and manual switches", async () => {
    await invoke("player:load", "first.flac", options);
    mocks.playState.mockClear();
    mocks.metadata.mockClear();
    mocks.nativeEvent({ type: "ended" });
    await invoke("player:stop");
    mocks.nativeEvent({ type: "stateChanged", state: "stopped" });
    expect(mocks.metadata).not.toHaveBeenCalled();
    expect(mocks.playState).toHaveBeenLastCalledWith({ status: "Paused" });
    await invoke("player:load", "next.flac", options);
    expect(mocks.playState).not.toHaveBeenCalledWith({ status: "Stopped" });
    expect(mocks.playState).toHaveBeenLastCalledWith({ status: "Playing" });
  });

  it("rejects direct web playback and handoff before opening the engine", async () => {
    const url = "https://example.invalid/song.flac";
    expect(await invoke("player:load", url, {})).toEqual({
      success: false,
      error: "URL_RESOLVE_FAILED",
    });
    expect(
      await invoke("player:transitionPrepared", "slot", url, 500, "standard", options),
    ).toEqual({ success: false, error: "URL_RESOLVE_FAILED" });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.transition).not.toHaveBeenCalled();
    expect(mocks.streamingPrepare).not.toHaveBeenCalled();
  });

  it("does not fetch or publish public artwork URLs", async () => {
    mocks.streamingPrepare.mockResolvedValueOnce({
      url: "https://server/audio",
      sessionId: "play",
    });
    await invoke("player:load", "streaming://server/song", {
      meta: {
        ...options.meta,
        source: "streaming",
        serverId: "server",
        originalId: "song",
        cover: "https://example.invalid/cover.jpg",
      },
    });
    expect(mocks.readServerArtwork).not.toHaveBeenCalled();
    expect(mocks.metadata).toHaveBeenCalled();
    for (const [metadata] of mocks.metadata.mock.calls) expect(metadata.coverUrl).toBeUndefined();
  });

  it("discards remote artwork that arrives after the queue is cleared", async () => {
    const cover = Promise.withResolvers<Buffer>();
    mocks.readServerArtwork.mockReturnValueOnce(cover.promise);
    mocks.streamingPrepare.mockResolvedValueOnce({
      url: "https://server/audio",
      sessionId: "play",
    });
    await invoke("player:load", "streaming://server/song", {
      meta: {
        ...options.meta,
        source: "streaming",
        serverId: "server",
        originalId: "song",
        cover: "streaming-cover://server/cover",
      },
    });
    expect(mocks.readServerArtwork).toHaveBeenCalledOnce();
    await invoke("player:stop", "clear-queue");
    mocks.metadata.mockClear();
    cover.resolve(Buffer.from("image"));
    await cover.promise;
    expect(mocks.metadata).not.toHaveBeenCalled();
    expect(mocks.discord.setTrack).toHaveBeenCalledExactlyOnceWith("Next", "");
    expect(mocks.discord.clear).toHaveBeenCalledOnce();
  });

  it.each([true, false])("publishes the file advisory (%s) on local loads", async (explicit) => {
    mocks.load.mockResolvedValueOnce({ ...meta, explicit });
    const result = await invoke("player:load", "music.m4a", {
      meta: { ...options.meta, explicit: !explicit },
    });
    expect(result).toMatchObject({ data: { mediaInfo: { explicit } } });
  });

  it.each([
    [true, undefined, true],
    [false, "atmos", true],
    [false, "binaural", false],
  ] as const)(
    "uses the scanned profile (%s) and renderer (%s) for the playing track",
    async (scanned, mode, expected) => {
      mocks.load.mockResolvedValueOnce({ ...meta, codec: "eac3" });
      mocks.streamInfo.mockReturnValue({ spatialMode: mode });
      const result = await invoke("player:load", "music.m4a", {
        meta: { ...options.meta, quality: { codec: "eac3", dolbyAtmos: scanned } },
      });
      const quality = { codec: "eac3", ...(expected && { dolbyAtmos: true }) };
      expect(result).toMatchObject({ data: { detail: { quality }, mediaInfo: { quality } } });
      if (!expected) expect(result).not.toHaveProperty("data.detail.quality.dolbyAtmos", true);
    },
  );

  it.each(["停止", "跳转", "重置", "加载新曲", "系统停止", "系统跳转"])(
    "%s 后不提交迟到的交接元数据",
    async (action) => {
      let finish!: (value: unknown) => void;
      mocks.transition.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const pending = invoke(
        "player:transitionPrepared",
        "slot",
        "next.wav",
        5000,
        "standard",
        options,
      );
      if (action === "系统停止") mocks.mediaEvent({ type: "Stop" });
      if (action === "系统跳转") mocks.mediaEvent({ type: "Seek", positionMs: 1000 });
      if (action === "停止") await invoke("player:stop");
      if (action === "跳转") await invoke("player:seek", 1000);
      if (action === "重置") mocks.reset.forEach((callback) => callback());
      if (action === "加载新曲") await invoke("player:load", "chosen.wav", {});
      mocks.metadata.mockClear();
      finish(meta);
      expect(await pending).toEqual({ success: false });
      expect(mocks.metadata).not.toHaveBeenCalled();
      expect(mocks.prepareTransition).not.toHaveBeenCalled();
    },
  );

  it("停止后忽略旧交接错误，避免渲染端误触发下一曲", async () => {
    let reject!: (error: Error) => void;
    mocks.transition.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const pending = invoke(
      "player:transitionPrepared",
      "slot",
      "next.wav",
      5000,
      "standard",
      options,
    );
    await invoke("player:stop");
    reject(new Error("旧交接超时"));
    expect(await pending).toEqual({ success: false });
  });

  it("仍有效的交接正常更新媒体元数据", async () => {
    mocks.transition.mockResolvedValueOnce(meta);
    expect(
      await invoke("player:transitionPrepared", "slot", "next.wav", 5000, "standard", options),
    ).toMatchObject({ success: true, data: { playback: { state: "playing" } } });
    expect(mocks.metadata).toHaveBeenCalledOnce();
    expect(mocks.prepareTransition).toHaveBeenCalledOnce();
    expect(mocks.discord.setTrack).toHaveBeenCalledExactlyOnceWith("Next", "");
  });

  it("Gapless preserves actual EOF without passing metadata duration as decode end", async () => {
    mocks.transition.mockResolvedValueOnce(meta);
    await invoke(
      "player:transitionPrepared",
      "slot",
      "next.wav",
      5000,
      "standard",
      options,
      "gapless",
    );
    expect(mocks.transition).toHaveBeenCalledWith(
      "slot",
      "next.wav",
      5,
      "standard",
      undefined,
      undefined,
      true,
    );
  });

  it("Gapless CUE tracks retain their explicit end offset", async () => {
    await invoke("player:load", "current.wav", {
      meta: {
        id: "current",
        title: "Current",
        source: "local",
        artists: [],
        cueStartMs: 0,
        cueEndMs: 8000,
      },
    });
    mocks.transition.mockResolvedValueOnce(meta);
    await invoke(
      "player:transitionPrepared",
      "slot",
      "next.wav",
      3000,
      "standard",
      options,
      "gapless",
    );
    expect(mocks.transition).toHaveBeenCalledWith(
      "slot",
      "next.wav",
      3,
      "standard",
      undefined,
      8,
      true,
    );
  });

  it("refreshes an expired server session without exposing the playback URL in metadata", async () => {
    const track = {
      ...options.meta,
      title: "",
      source: "streaming",
      serverId: "server",
      originalId: "song",
    };
    const address = "streaming://server/song";
    const refreshed = { url: "https://server/audio?token=new", sessionId: "new" };
    mocks.streamingPrepare
      .mockResolvedValueOnce({ url: "https://server/audio?token=old", sessionId: "old" })
      .mockResolvedValueOnce(refreshed);
    mocks.load.mockRejectedValueOnce(new Error("[HttpStatus:401]"));
    expect(await invoke("player:load", address, { meta: track })).toMatchObject({ success: true });
    expect(mocks.streamingPrepare.mock.calls).toEqual([
      [track, address],
      [track, address],
    ]);
    expect(mocks.load).toHaveBeenLastCalledWith(refreshed.url, true, undefined, undefined);
    expect(mocks.metadata.mock.calls[0][0].title).toBe("song");
    expect(JSON.stringify(mocks.metadata.mock.calls)).not.toContain("token=");
  });

  it("流媒体加载由主进程解析地址，解码成功后才绑定播放会话", async () => {
    mocks.streamingPrepare.mockResolvedValueOnce({
      url: "https://server/audio",
      sessionId: "new-play",
    });
    const track = {
      id: "server:song",
      originalId: "song",
      serverId: "server",
      source: "streaming",
      title: "歌曲",
      artists: [],
      duration: 10000,
    };
    expect(await invoke("player:load", "streaming://server/song", { meta: track })).toMatchObject({
      success: true,
    });
    expect(mocks.load).toHaveBeenCalledWith("https://server/audio", true, undefined, undefined);
    expect(mocks.streamingStart).toHaveBeenCalledWith(
      track,
      { url: "https://server/audio", sessionId: "new-play" },
      10000,
      true,
    );
  });

  it("停止时作废尚未完成的流媒体地址解析，不能产生迟到播放会话", async () => {
    let finish!: (value: unknown) => void;
    mocks.streamingPrepare.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const track = {
      id: "server:song",
      originalId: "song",
      serverId: "server",
      source: "streaming",
      title: "歌曲",
      artists: [],
      duration: 10000,
    };
    const pending = invoke("player:load", "streaming://server/song", { meta: track });
    await invoke("player:stop");
    finish({ url: "https://server/audio", sessionId: "old-play" });
    expect(await pending).toMatchObject({ success: false });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.streamingStart).not.toHaveBeenCalled();
  });

  it("pauses immediately and notifies renderer when switching output devices if enabled", async () => {
    expect(await invoke("player:setOutputDevice", "speakers", false)).toEqual({ success: true });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await invoke("player:setOutputDevice", "headphones", true)).toEqual({ success: true });
    expect(mocks.pauseImmediately).toHaveBeenCalledOnce();
    expect(mocks.releasePower).toHaveBeenCalled();
    expect(mocks.send).toHaveBeenCalledWith("player:event", { type: "pause" });
  });

  it.each([
    ["[DecodeFailed] invalid audio data", "FILE_DECODE_ERROR"],
    ["[SourceNotFound] HTTP 404", "FILE_NOT_FOUND"],
    ["[NetworkUnreachable] connection refused", "NETWORK_ERROR"],
    ["[Device] output unavailable", "DEVICE_NOT_FOUND"],
    ["[Cancelled] superseded", "LOAD_SUPERSEDED"],
    ["[HttpStatus:403] rejected by server", "PLAYBACK_FAILED"],
    ["[NetworkTimeout] reconnect exhausted", "NETWORK_TIMEOUT"],
    ["unclassified remote error", "UNKNOWN"],
  ])("远程音源保留原生错误分类 %s", async (message, error) => {
    mocks.load.mockRejectedValueOnce(new Error(message));
    mocks.streamingPrepare.mockResolvedValueOnce({
      url: "https://server/audio",
      sessionId: "test",
    });
    const meta = { ...options.meta, source: "streaming", serverId: "server", originalId: "song" };
    expect(await invoke("player:load", "streaming://server/song", { meta })).toMatchObject({
      success: false,
      error,
    });
  });
  it.each(["player:pause", "player:stop"])(
    "%s releases sleep inhibition even if native control fails",
    async (channel) => {
      mocks.pause.mockImplementationOnce(() => {
        throw new Error("device lost");
      });
      mocks.stop.mockImplementationOnce(() => {
        throw new Error("device lost");
      });
      expect(await invoke(channel)).toMatchObject({ success: false });
      expect(mocks.releasePower).toHaveBeenCalled();
    },
  );

  it.each(["ended", "sourceError", "outputFailed", "outputStalled"])(
    "%s releases without waiting for StateChanged",
    (type) => {
      mocks.nativeEvent({ type });
      expect(mocks.releasePower).toHaveBeenCalledOnce();
    },
  );

  it.each(["paused", "stopped", "idle"])(
    "a queued Playing event cannot inhibit sleep when native state is %s",
    (state) => {
      mocks.state = state;
      mocks.nativeEvent({ type: "stateChanged", state: "playing" });
      expect(mocks.updatePower).toHaveBeenLastCalledWith(false);
    },
  );

  it("only inhibits for unfinished playing audio, and ignores reset-instance callbacks", () => {
    mocks.nativeEvent({ type: "stateChanged", state: "playing" });
    expect(mocks.updatePower).toHaveBeenLastCalledWith(true);
    mocks.finished = true;
    mocks.nativeEvent({ type: "stateChanged", state: "playing" });
    expect(mocks.updatePower).toHaveBeenLastCalledWith(false);
    mocks.reset.forEach((callback) => callback());
    expect(mocks.releasePower).toHaveBeenCalled();
    mocks.updatePower.mockClear();
    mocks.nativeEvent({ type: "stateChanged", state: "playing" });
    expect(mocks.updatePower).not.toHaveBeenCalled();
  });

  it.each(["Pause", "Stop"])("MPRIS %s releases inhibition immediately", (type) => {
    mocks.mediaEvent({ type });
    expect(mocks.releasePower).toHaveBeenCalled();
  });

  it("failed loading and system suspend release any existing inhibition", async () => {
    mocks.load.mockRejectedValueOnce(new Error("broken source"));
    await invoke("player:load", "broken.wav", {});
    expect(mocks.releasePower).toHaveBeenCalledTimes(2);
    mocks.releasePower.mockClear();
    mocks.powerEvents.get("suspend")!();
    expect(mocks.releasePower).toHaveBeenCalledOnce();
  });
  it("ignores callbacks after shutdown starts, even before the process exits", () => {
    mocks.appEvents.get("before-quit")![0]();
    expect(mocks.releasePower).toHaveBeenCalled();
    mocks.nativeEvent({ type: "stateChanged", state: "playing" });
    expect(mocks.updatePower).not.toHaveBeenCalled();
  });

  it("a delayed Paused event does not clear a resumed player's inhibitor", () => {
    mocks.state = "playing";
    mocks.nativeEvent({ type: "stateChanged", state: "paused" });
    expect(mocks.updatePower).toHaveBeenLastCalledWith(true);
  });
});
