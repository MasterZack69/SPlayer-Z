import { mount, flushPromises } from "@vue/test-utils";
import { reactive } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LyricLine } from "@shared/types/lyrics";
import { useStatusStore } from "@/stores/status";
import { parsePlaybackLyric } from "@/utils/lyric/parse";
import AMLLLyrics from "./AMLLLyrics.vue";

vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ lyric: { amllNormalizeSpaces: true } }),
}));
vi.mock("@/stores/media", () => ({
  useMediaStore: () => ({ lyricAuthors: [], lyricSongwriters: [] }),
}));
const mockStatus = reactive({ lyricOffsetMs: 0 });
vi.mock("@/stores/status", () => ({ useStatusStore: () => mockStatus }));
vi.mock("@/services/playback", () => ({ getCurrentTime: () => 1500 }));
vi.mock("./LyricCredit.vue", () => ({ default: { template: "<span />" } }));
vi.mock("@vueuse/core", () => ({ useRafFn: () => ({ resume: vi.fn(), pause: vi.fn() }) }));
vi.mock("@applemusic-like-lyrics/core", () => ({
  LyricPlayer: class extends EventTarget {
    [key: string]: unknown;
    element = document.createElement("div");
    currentLyricGroups: { mainLine: unknown; bgLine?: unknown }[] = [];
    constructor() {
      super();
      for (const method of [
        "setAlignPosition",
        "setAlignAnchor",
        "setWordFadeWidth",
        "setHidePassedLines",
        "setEnableBlur",
        "setEnableSpring",
        "setEnableScale",
        "setAlwaysPostpositionBackground",
        "setLinePosYSpringParams",
        "setLineScaleSpringParams",
        "setOptimizeOptions",
        "setEnableAutoSeekDetection",
        "addEventListener",
        "removeEventListener",
        "setCurrentTime",
        "resetScroll",
        "update",
        "resume",
        "pause",
        "dispose",
      ])
        this[method] = vi.fn();
    }
    getElement() {
      return this.element;
    }
    getBottomLineElement() {
      return undefined;
    }
    /** Rebuild line elements as AMLL does when lyrics change. */
    setLyricLines(lines: LyricLine[]) {
      this.element.replaceChildren();
      this.currentLyricGroups = [];
      for (const line of lines) {
        const element = document.createElement("div");
        element.className = line.isBG ? "mock_lyricBgLine" : "mock_lyricLine";
        element.append(document.createElement("div"));
        this.element.append(element);
        const view = { getLine: () => line, getElement: () => element };
        const previous = this.currentLyricGroups.at(-1);
        if (line.isBG && previous) previous.bgLine = view;
        else this.currentLyricGroups.push({ mainLine: view });
      }
    }
  },
}));

/** Build enhanced LRC with one lead and one backing vocal. */
const lyrics = () =>
  parsePlaybackLyric(
    {
      content:
        "[00:01.00]Lead vocal\n[bg:[00:01.00]<00:01.00>Backing <00:02.00>vocals<00:03.00>]\n[00:05.00]Next line",
    },
    "lrc",
  ).lines;

beforeEach(() => {
  useStatusStore().lyricOffsetMs = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    queueMicrotask(() => callback(0));
    return 1;
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("AMLL timed background styling", () => {
  it("tags only timed LRC backing lines and clears tags when the source format changes", async () => {
    const wrapper = mount(AMLLLyrics, { props: { lyricLines: lyrics(), lyricFormat: "lrc" } });
    await flushPromises();
    const background = wrapper.get(".mock_lyricBgLine");
    expect(background.classes()).toContain("lp-word-timed-background");
    expect(wrapper.findAll(".lp-word-timed-background")).toHaveLength(1);
    await wrapper.setProps({ lyricFormat: "ttml" });
    expect(background.classes()).not.toContain("lp-word-timed-background");
    await wrapper.setProps({ lyricFormat: "lrc" });
    expect(background.classes()).toContain("lp-word-timed-background");
    wrapper.unmount();
  });

  it("reapplies styling after a deferred lyric rebuild without brightening plain background lines", async () => {
    const wrapper = mount(AMLLLyrics, { props: { lyricLines: [], lyricFormat: "lrc" } });
    await flushPromises();
    (wrapper.vm as unknown as { freeze: () => void }).freeze();
    await wrapper.setProps({ lyricLines: lyrics() });
    expect(wrapper.find(".lp-word-timed-background").exists()).toBe(false);
    (wrapper.vm as unknown as { resume: () => void }).resume();
    await flushPromises();
    expect(wrapper.find(".lp-word-timed-background").exists()).toBe(true);
    const plain = lyrics().map((line) =>
      line.isBG
        ? {
            ...line,
            words: [{ word: "Backing vocals", startTime: line.startTime, endTime: line.endTime }],
          }
        : line,
    );
    await wrapper.setProps({ lyricLines: plain });
    expect(wrapper.find(".lp-word-timed-background").exists()).toBe(false);
    wrapper.unmount();
  });

  it("suppresses non-seek backward jitter while still honoring explicit seeks and lyric offsets", async () => {
    const wrapper = mount(AMLLLyrics, {
      props: { lyricLines: lyrics(), lyricFormat: "lrc", initialTime: 1500, playing: true },
    });
    await flushPromises();
    const vm = wrapper.vm as unknown as {
      setCurrentTime: (time: number, isSeek?: boolean) => void;
      lyricPlayer: {
        setEnableAutoSeekDetection: ReturnType<typeof vi.fn>;
        setCurrentTime: ReturnType<typeof vi.fn>;
      };
    };
    const core = vm.lyricPlayer;
    expect(core.setEnableAutoSeekDetection).toHaveBeenCalledWith(false);
    core.setCurrentTime.mockClear();

    vm.setCurrentTime(1600.4);
    expect(core.setCurrentTime).toHaveBeenLastCalledWith(1600, false);

    vm.setCurrentTime(1585);
    expect(core.setCurrentTime).toHaveBeenCalledTimes(1);

    vm.setCurrentTime(1610);
    expect(core.setCurrentTime).toHaveBeenLastCalledWith(1610, false);

    vm.setCurrentTime(900, true);
    expect(core.setCurrentTime).toHaveBeenLastCalledWith(900, true);

    vm.setCurrentTime(950);
    expect(core.setCurrentTime).toHaveBeenLastCalledWith(950, false);

    useStatusStore().lyricOffsetMs = -500;
    await flushPromises();
    expect(core.setCurrentTime).toHaveBeenLastCalledWith(1000, true);
    wrapper.unmount();
  });

  it("resets scroll after 3s of no scroll events for both wheel and touch interactions", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    try {
      const wrapper = mount(AMLLLyrics, {
        props: { lyricLines: lyrics(), lyricFormat: "lrc", initialTime: 1500, playing: true },
      });
      await flushPromises();
      const vm = wrapper.vm as unknown as {
        lyricPlayer: {
          getElement: () => HTMLElement;
          resetScroll: ReturnType<typeof vi.fn>;
          setCurrentTime: ReturnType<typeof vi.fn>;
        };
      };
      const core = vm.lyricPlayer;
      const el = core.getElement();
      const resetSpy = vi.spyOn(core, "resetScroll");
      core.setCurrentTime.mockClear();

      // Wheel scroll schedules reset for 3s; a follow-up scroll pushes the deadline out by 3s.
      el.dispatchEvent(new Event("wheel"));
      vi.advanceTimersByTime(2_000);
      expect(resetSpy).not.toHaveBeenCalled();

      el.dispatchEvent(new Event("wheel"));
      vi.advanceTimersByTime(2_999);
      expect(resetSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(resetSpy).toHaveBeenCalledTimes(1);
      expect(core.setCurrentTime).toHaveBeenLastCalledWith(1500, true);

      // Active touch drags pause the 3s countdown until all fingers lift.
      resetSpy.mockClear();
      el.dispatchEvent(new Event("touchstart"));
      el.dispatchEvent(new Event("touchmove"));
      vi.advanceTimersByTime(4_000);
      expect(resetSpy).not.toHaveBeenCalled();

      const touchEnd = new Event("touchend") as Event & { touches: unknown[] };
      Object.defineProperty(touchEnd, "touches", { value: [] });
      el.dispatchEvent(touchEnd);
      vi.advanceTimersByTime(2_999);
      expect(resetSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(resetSpy).toHaveBeenCalledTimes(1);
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
