import { mount } from "@vue/test-utils";
import { getWordSweepProgress } from "lyric-kit";
import { nextTick, reactive, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PlayerBarLyric from "./PlayerBarLyric.vue";

let currentTime = 2000;
let nextFrameId = 1;
const frameCallbacks = new Map<number, FrameRequestCallback>();
const canceledFrames: number[] = [];
const getCurrentTime = vi.fn(() => currentTime);
const resizeCallbacks: Array<() => void> = [];
const mountedWrappers: Array<ReturnType<typeof mount>> = [];

const state = reactive({
  isPlaying: true,
  isPlayerExpanded: false,
  lyricOffsetMs: 0,
  position: 2000,
});
const settings = reactive({ player: { showLyricInBar: true, barLyricMode: "translation" } });
const media = reactive({
  lyricIndex: 0,
  lyricFormat: "lrc",
  parsedLyric: [
    {
      startTime: 1000,
      endTime: 5000,
      isBG: false,
      isDuet: false,
      translatedLyric: "Translated",
      romanLyric: "",
      words: [
        { word: "Hi ", startTime: 1000, endTime: 3000 },
        { word: "there", startTime: 3000, endTime: 5000 },
      ],
    },
  ],
});
const visibility = ref("visible");
vi.mock("@/services/playback", () => ({ getCurrentTime: () => getCurrentTime() }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => state }));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => settings }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => media }));
vi.mock("@vueuse/core", async (original) => ({
  ...(await original<typeof import("@vueuse/core")>()),
  useDocumentVisibility: () => visibility,
  useResizeObserver: (_targets: unknown, callback: () => void) => {
    resizeCallbacks.push(callback);
  },
}));

/**
 * Flush one queued animation frame snapshot.
 */
const flushFrame = (): void => {
  const callbacks = Array.from(frameCallbacks.entries());
  frameCallbacks.clear();
  for (const [, callback] of callbacks) {
    callback(performance.now());
  }
};

beforeEach(() => {
  currentTime = 2000;
  nextFrameId = 1;
  frameCallbacks.clear();
  canceledFrames.length = 0;
  resizeCallbacks.length = 0;
  getCurrentTime.mockClear();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = nextFrameId++;
    frameCallbacks.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    canceledFrames.push(id);
    frameCallbacks.delete(id);
  });
  state.isPlaying = true;
  state.isPlayerExpanded = false;
  state.lyricOffsetMs = 0;
  settings.player.showLyricInBar = true;
  settings.player.barLyricMode = "translation";
  visibility.value = "visible";
});

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0)) {
    wrapper.unmount();
  }
  vi.unstubAllGlobals();
});

/**
 * Mount PlayerBarLyric and register it for cleanup after each test.
 * @returns Mounted component wrapper.
 */
const mountLyric = (): ReturnType<typeof mount> => {
  const wrapper = mount(PlayerBarLyric, { slots: { default: "Artist" } });
  mountedWrappers.push(wrapper);
  return wrapper;
};

describe("player bar lyrics", () => {
  it("switches between translation, original and word highlighting", async () => {
    const wrapper = mountLyric();
    expect(wrapper.text()).toContain("Hi there（Translated）");
    settings.player.barLyricMode = "lyric";
    await nextTick();
    expect(wrapper.text()).toBe("Hi there");
    settings.player.barLyricMode = "word";
    await nextTick();
    expect(wrapper.findAll(".bar-word")).toHaveLength(2);
    expect(wrapper.find(".bar-word").attributes("style")).toContain("--progress: 0.5");
    visibility.value = "hidden";
    await nextTick();
    expect(wrapper.find(".bar-word").attributes("style")).toContain("--progress: 1");
    settings.player.showLyricInBar = false;
    await nextTick();
    expect(wrapper.text()).toBe("Artist");
    wrapper.unmount();
  });

  it("syncs scroll transform and word progress from one frame timestamp and skips unchanged writes", async () => {
    settings.player.barLyricMode = "word";
    state.lyricOffsetMs = 1000;
    const wrapper = mountLyric();
    const viewport = wrapper.find("div").element as HTMLElement;
    const content = wrapper.find("span").element as HTMLElement;
    Object.defineProperty(viewport, "clientWidth", { configurable: true, value: 100 });
    Object.defineProperty(content, "scrollWidth", { configurable: true, value: 200 });
    getCurrentTime.mockClear();
    for (const callback of resizeCallbacks) callback();
    await nextTick();

    const words = wrapper.findAll(".bar-word").map((item) => item.element as HTMLElement);
    const [firstWord, secondWord] = media.parsedLyric[0].words;
    // Initial frame reads 2000 + 1000 = 3000ms: halfway across the 1000-5000ms line.
    expect(getCurrentTime).toHaveBeenCalledTimes(1);
    expect(content.style.transform).toBe("translateX(-50px)");
    expect(words[0].style.getPropertyValue("--progress")).toBe(
      String(getWordSweepProgress(firstWord, 1000, 3000)),
    );
    expect(words[1].style.getPropertyValue("--progress")).toBe(
      String(getWordSweepProgress(secondWord, 1000, 3000)),
    );

    const setPropertySpy = vi.spyOn(words[0].style, "setProperty");
    const transformSetSpy = vi.spyOn(content.style, "setProperty");
    flushFrame();
    expect(getCurrentTime).toHaveBeenCalledTimes(2);
    expect(setPropertySpy).not.toHaveBeenCalled();
    expect(transformSetSpy).not.toHaveBeenCalled();

    currentTime = 3000;
    flushFrame();
    expect(getCurrentTime).toHaveBeenCalledTimes(3);
    expect(transformSetSpy).toHaveBeenCalledTimes(1);
    expect(content.style.transform).toBe("translateX(-75px)");
    expect(words[1].style.getPropertyValue("--progress")).toBe(
      String(getWordSweepProgress(secondWord, 1000, 4000)),
    );

    Object.defineProperty(content, "scrollWidth", { configurable: true, value: 80 });
    for (const callback of resizeCallbacks) callback();
    await nextTick();
    expect(content.style.transform).toBe("");
  });

  it("cancels scheduled frames on hide, expand, pause, and unmount", async () => {
    settings.player.barLyricMode = "word";
    const wrapper = mountLyric();
    expect(frameCallbacks.size).toBe(1);

    visibility.value = "hidden";
    await nextTick();
    expect(frameCallbacks.size).toBe(0);
    expect(canceledFrames.length).toBeGreaterThan(0);

    visibility.value = "visible";
    await nextTick();
    expect(frameCallbacks.size).toBe(1);

    state.isPlayerExpanded = true;
    await nextTick();
    expect(frameCallbacks.size).toBe(0);

    state.isPlayerExpanded = false;
    await nextTick();
    expect(frameCallbacks.size).toBe(1);

    state.isPlaying = false;
    await nextTick();
    expect(frameCallbacks.size).toBe(0);

    state.isPlaying = true;
    await nextTick();
    expect(frameCallbacks.size).toBe(1);

    wrapper.unmount();
    expect(frameCallbacks.size).toBe(0);
  });
});
