import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  stop: vi.fn(),
  respondSeek: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    preset: { skipKeywordsSongs: false, skipTrackKeywords: [] },
    player: { transitionMode: "crossfade", transitionPreference: "standard" },
    system: { player: { rememberLastTrack: true } },
    lyric: { cjkTransform: "none" },
  }),
}));
vi.mock("@/stores/streaming", () => ({ useStreamingStore: vi.fn() }));
vi.mock("@/stores/history", () => ({ useHistoryStore: () => ({ record: vi.fn() }) }));
vi.mock("@/stores/library", () => ({ useLibraryStore: vi.fn() }));
vi.mock("localforage", () => ({
  default: { createInstance: () => ({ setItem: async () => null }) },
}));
vi.mock("./stats", () => ({ installPlayStats: vi.fn(), onTrackEnded: vi.fn() }));
vi.mock("@/services/nextTrackPreloader", () => ({
  consumePreloadedTrack: () => null,
  invalidateNextTrackPreload: vi.fn(),
  scheduleNextTrackPreload: vi.fn(),
}));
vi.mock("@/services/lyric/loader", () => ({
  beginLoad: vi.fn(),
  loadForTrack: vi.fn(),
  watchLyricPreference: vi.fn(),
}));
vi.mock("@/services/abLoop", () => ({ reset: vi.fn(), checkLoop: vi.fn() }));
vi.mock("@/services/deviceVolume", () => ({ getDeviceVolume: vi.fn(), setDeviceVolume: vi.fn() }));
vi.mock("@/composables/useFavorite", () => ({ useFavorite: vi.fn() }));
vi.mock("@/composables/useToast", () => ({ toast: { error: mocks.toast } }));
vi.mock("@/composables/useDialog", () => ({ dialog: { alert: async () => undefined } }));
vi.mock("@/utils/color", () => ({ extractColorFromUrl: vi.fn() }));
vi.mock("@/i18n", () => ({
  default: { global: { t: (key: string) => key, te: () => true } },
}));

const tracks: Track[] = ["current", "next", "last"].map((id) => ({
  id,
  title: id,
  source: "streaming",
  serverId: "server",
  originalId: id,
  artists: [{ name: "测试歌手" }],
  duration: 180000,
}));
const oldUrl = "streaming://server/current";
const resumePosition = 42000;
const streamingAuthFailure = {
  type: "sourceError",
  data: {
    error: ErrorCode.PLAYBACK_FAILED,
    position: resumePosition,
    generation: 1,
    httpStatus: 401,
  },
} satisfies PlayerEvent;

let player: typeof import("./index");
let events: typeof import("./events");
let playback: typeof import("@/services/playback");
let status: ReturnType<typeof import("@/stores/status").useStatusStore>;
let media: ReturnType<typeof import("@/stores/media").useMediaStore>;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  const { createPinia, setActivePinia } = await import("pinia");
  setActivePinia(createPinia());
  Object.assign(window, {
    api: {
      player: {
        load: mocks.load,
        play: mocks.play,
        pause: mocks.pause,
        seek: mocks.seek,
        stop: mocks.stop,
        respondSeek: mocks.respondSeek,
      },
      nowPlaying: { update: vi.fn() },
    },
  });
  mocks.load.mockResolvedValue({
    success: true,
    data: { detail: {}, mediaInfo: { duration: 180000 } },
  });
  mocks.play.mockResolvedValue({ success: true });
  mocks.pause.mockResolvedValue({ success: true });
  mocks.seek.mockResolvedValue({ success: true });
  mocks.stop.mockResolvedValue({ success: true });
  const queue = await import("@/stores/queue");
  queue.setQueue(tracks);
  status = (await import("@/stores/status")).useStatusStore();
  media = (await import("@/stores/media")).useMediaStore();
  media.setTrack(tracks[0]!);
  status.playIndex = 0;
  status.state = "paused";
  status.position = resumePosition;
  status.duration = 180000;
  status.currentSource = oldUrl;
  playback = await import("@/services/playback");
  playback.setDuration(180000);
  playback.setCurrentTime(resumePosition, { force: true });
  playback.setPlaying(false);
  player = await import("./index");
  events = await import("./events");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("Self-hosted streaming and offline source recovery", () => {
  it("reloads streaming identity atomically at the resume position on paused 401 failure", async () => {
    await events.handleEvent(streamingAuthFailure);
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(
      "streaming://server/current",
      expect.objectContaining({
        autoPlay: false,
        startPosition: resumePosition,
        preservePlayback: true,
      }),
    );
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(status.state).toBe("paused");
    expect(status.position).toBe(resumePosition);
  });

  it("reloads and resumes playing atomically when 401 occurs during playback", async () => {
    await player.play();
    await events.handleEvent(streamingAuthFailure);
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(
      "streaming://server/current",
      expect.objectContaining({
        autoPlay: true,
        startPosition: resumePosition,
        preservePlayback: true,
      }),
    );
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(mocks.play).toHaveBeenCalledOnce();
    expect(status.state).toBe("playing");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("ignores duplicate native failures for the same generation and recovers only once without progress", async () => {
    await events.handleEvent(streamingAuthFailure);
    await events.handleEvent(streamingAuthFailure);
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();

    // A different generation at the same position without progress refuses another reload loop.
    await events.handleEvent({
      type: "sourceError",
      data: { ...streamingAuthFailure.data, generation: 2 },
    });
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(`errors.${ErrorCode.PLAYBACK_FAILED}`);

    // Once playback advances past the failure position, a later 401 may recover again.
    await events.handleEvent({
      type: "position",
      data: { position: resumePosition + 5000, duration: 180000 },
    });
    await events.handleEvent({
      type: "sourceError",
      data: { ...streamingAuthFailure.data, position: resumePosition + 5000, generation: 3 },
    });
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("skips streaming track on skippable non-401 error and toasts on non-skippable error", async () => {
    await player.play();
    await events.handleEvent({
      type: "sourceError",
      data: {
        error: ErrorCode.PLAYBACK_FAILED,
        position: resumePosition,
        generation: 1,
        httpStatus: 403,
      },
    });
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(`errors.${ErrorCode.PLAYBACK_FAILED}`);
    expect(status.state).toBe("paused");

    mocks.toast.mockClear();
    await player.play();
    await events.handleEvent({
      type: "sourceError",
      data: { error: ErrorCode.FILE_NOT_FOUND, position: resumePosition, generation: 2 },
    });
    await vi.advanceTimersByTimeAsync(1000);
    expect(media.track?.id).toBe("next");
  });

  it("does not restart playback when stopped while recovery load is in flight", async () => {
    await player.play();
    mocks.play.mockClear();
    let finish!: (result: unknown) => void;
    mocks.load.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const recovery = events.handleEvent(streamingAuthFailure);
    await vi.advanceTimersByTimeAsync(0);
    await player.stop();
    finish({ success: true, data: { detail: {}, mediaInfo: { duration: 180000 } } });
    await recovery;
    expect(mocks.play).not.toHaveBeenCalled();
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(status.state).toBe("stopped");
  });

  it("applies the latest pause then play intent issued during recovery load", async () => {
    const pending = Promise.withResolvers<unknown>();
    await player.play();
    mocks.load.mockReturnValueOnce(pending.promise);
    const recovery = events.handleEvent(streamingAuthFailure);
    await vi.advanceTimersByTimeAsync(0);
    await player.pause();
    await player.play();
    pending.resolve({
      success: true,
      data: {
        detail: {},
        mediaInfo: { duration: 180000 },
        playback: {
          position: resumePosition,
          state: "paused",
          speed: 1,
          timestamp: Date.now(),
        },
      },
    });
    await recovery;
    expect(mocks.play).toHaveBeenCalledTimes(2);
    expect(status.state).toBe("playing");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each([1, 2])(
    "recovers early in-flight failure only when generation matches (%s)",
    async (generation) => {
      mocks.load.mockImplementationOnce(async () => {
        await events.handleEvent(streamingAuthFailure);
        return { success: true, data: { generation, detail: {}, mediaInfo: { duration: 180000 } } };
      });
      await player.nextTrack();
      expect(mocks.load).toHaveBeenCalledTimes(
        generation === streamingAuthFailure.data.generation ? 2 : 1,
      );
      expect(status.state).toBe("playing");
      expect(mocks.toast).not.toHaveBeenCalled();
    },
  );

  it("advances once when a very short track ends before load settles", async () => {
    mocks.load.mockImplementationOnce(async () => {
      await events.handleEvent({ type: "ended", generation: 7 });
      return { success: true, data: { generation: 7, detail: {}, mediaInfo: { duration: 1 } } };
    });
    await player.nextTrack();
    await vi.advanceTimersByTimeAsync(0);
    expect(media.track?.id).toBe("last");
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("routes external seekTo through recovery and reports completion", async () => {
    await player.play();
    mocks.seek.mockResolvedValueOnce({
      success: false,
      error: ErrorCode.PLAYBACK_FAILED,
      httpStatus: 401,
    });
    await events.handleEvent({ type: "seekTo", data: { position: 65000, requestId: "seek-1" } });
    expect(mocks.load).toHaveBeenCalledWith(
      "streaming://server/current",
      expect.objectContaining({ autoPlay: true, startPosition: 65000 }),
    );
    expect(mocks.respondSeek).toHaveBeenCalledExactlyOnceWith("seek-1", true);
  });
});
