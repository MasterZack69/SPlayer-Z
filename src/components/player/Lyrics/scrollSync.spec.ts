import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, nextTick } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricLine } from "@shared/types/lyrics";
import * as playback from "@/services/playback";
import { usePlaybackTime } from "@/composables/usePlaybackTime";
import AMLLLyrics from "./AMLLLyrics.vue";
import LyricCredit from "./LyricCredit.vue";

vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    lyric: {
      showCredits: false,
      useAMSpring: false,
      amllVerticalSpringMass: 1,
      amllVerticalSpringDamping: 15,
      amllVerticalSpringStiffness: 100,
      amllVerticalSpringSoft: false,
      amllScaleSpringMass: 1,
      amllScaleSpringDamping: 20,
      amllScaleSpringStiffness: 100,
      amllScaleSpringSoft: false,
      amllCleanUnintentionalOverlaps: false,
      amllTryAdvanceStartTime: false,
      amllSyncMainAndBackgroundLines: false,
      amllNormalizeSpaces: false,
      amllResetLineTimestamps: false,
    },
  }),
}));

vi.mock("@/stores/media", () => ({
  useMediaStore: () => ({ lyricAuthors: [], lyricSongwriters: [] }),
}));

vi.mock("@/stores/status", () => ({
  useStatusStore: () => ({ lyricOffsetMs: 0 }),
}));

/** Build 20 sequential lyric lines exceeding the 400px test viewport height. */
const buildLines = (): LyricLine[] =>
  Array.from({ length: 20 }, (_, index) => {
    const startTime = (index + 1) * 1000;
    const endTime = startTime + 900;
    return {
      startTime,
      endTime,
      words: [{ word: `Line ${index + 1}`, startTime, endTime }],
      translatedLyric: "",
      romanLyric: "",
      isBG: false,
      isDuet: false,
    };
  });

describe("AMLL wheel scrolling during playback", () => {
  const frames = new Map<number, FrameRequestCallback>();
  const observers = new Map<
    ResizeObserver,
    { callback: ResizeObserverCallback; targets: Set<Element> }
  >();
  let frameId = 0;
  let now = 0;

  beforeEach(() => {
    now = 0;
    frameId = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(console, "log").mockImplementation(() => {});
    playback.reset();
    playback.setSpeed(1);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    vi.stubGlobal("ResizeObserver", function (callback: ResizeObserverCallback) {
      const targets = new Set<Element>();
      const observer: ResizeObserver = {
        observe: (target) => targets.add(target),
        unobserve: (target) => targets.delete(target),
        disconnect: () => observers.delete(observer),
      };
      observers.set(observer, { callback, targets });
      return observer;
    });
  });

  afterEach(() => {
    frames.clear();
    observers.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** Advance layout observers and animation frames cleanly under mocked time. */
  const stepFrames = async (count: number, stepMs = 16): Promise<void> => {
    for (let i = 0; i < count; i++) {
      await nextTick();
      await flushPromises();
      for (const [observer, { callback, targets }] of observers) {
        callback(
          [...targets].map((target) => {
            const height = target.classList.contains("amll-lyric-player") ? 400 : 60;
            const size = [{ inlineSize: 600, blockSize: height }];
            return {
              target,
              contentRect: new DOMRect(0, 0, 600, height),
              borderBoxSize: size,
              contentBoxSize: size,
              devicePixelContentBoxSize: size,
            };
          }),
          observer,
        );
      }
      now += stepMs;
      const pending = [...frames.values()];
      frames.clear();
      for (const callback of pending) callback(now);
    }
  };

  it("keeps user wheel scroll position despite backward playback convergence and 2x speed", async () => {
    playback.setDuration(30_000);
    playback.setCurrentTime(1_000, { force: true });
    playback.setPlaying(true);

    const wrapper = mount(AMLLLyrics, {
      props: { lyricLines: buildLines(), initialTime: 1_000, playing: true },
      global: { components: { LyricCredit }, mocks: { $t: (key: string) => key } },
    });
    const host = mount(
      defineComponent({
        setup() {
          return usePlaybackTime((currentMs, _dur, _playing, jumped) => {
            wrapper.vm.setCurrentTime(currentMs, jumped);
          });
        },
        template: "<div />",
      }),
    );

    try {
      await stepFrames(4);
      host.vm.start();
      await stepFrames(4);

      const player = wrapper.vm.lyricPlayer!;
      const firstGroup = player.currentLyricGroups[0];
      const playingTop = firstGroup.posY.getCurrentPosition();

      player.getElement().dispatchEvent(new WheelEvent("wheel", { deltaY: 600, cancelable: true }));
      await stepFrames(40);

      const scrolledTop = firstGroup.posY.getCurrentPosition();
      expect(scrolledTop).toBeLessThan(playingTop - 200);

      // Simulate backend IPC reporting slightly behind wall-clock interpolation.
      const interpolated = playback.getCurrentTime();
      playback.setCurrentTime(interpolated - 120);
      await stepFrames(20);

      expect(firstGroup.posY.getCurrentPosition()).toBeLessThan(playingTop - 200);

      // Double speed must not falsely trigger AMLL auto-seek reset.
      playback.setSpeed(2);
      await stepFrames(20);
      expect(firstGroup.posY.getCurrentPosition()).toBeLessThan(playingTop - 200);

      // Even a fast backward seek that finishes before the next RAF frame resets cleanly.
      playback.setSpeed(1);
      playback.setSeeking(true);
      playback.setCurrentTime(1_000);
      playback.setSeeking(false);
      await stepFrames(40);
      expect(player.getCurrentTime()).toBeGreaterThanOrEqual(1_000);
      expect(player.getCurrentTime()).toBeLessThan(2_000);
      expect(firstGroup.posY.getCurrentPosition()).toBeGreaterThan(playingTop - 20);
    } finally {
      host.vm.stop();
      host.unmount();
      wrapper.unmount();
    }
  });
});
