import { mount } from "@vue/test-utils";
import { nextTick, reactive, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BottomSpectrum from "./BottomSpectrum.vue";

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  resume: vi.fn(),
  pause: vi.fn(),
  getFftFrame: vi.fn<() => readonly [number[], number[]]>(() => [[], []]),
  rafCallback: null as (() => void) | null,
}));

const visibility = ref<DocumentVisibilityState>("visible");
const status = reactive({ isPlaying: true });

vi.mock("@vueuse/core", async (original) => ({
  ...(await original<typeof import("@vueuse/core")>()),
  useDocumentVisibility: () => visibility,
  useRafFn: (fn: () => void) => {
    mocks.rafCallback = fn;
    return { resume: mocks.resume, pause: mocks.pause };
  },
}));
vi.mock("@/stores/status", () => ({ useStatusStore: () => status }));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ player: { spectrumBarWidth: 4, reverseSpectrum: false } }),
}));
vi.mock("@/services/fftCapture", () => ({ acquireFft: mocks.acquire, releaseFft: mocks.release }));
vi.mock("@/services/playback", () => ({ getFftFrame: mocks.getFftFrame }));

/**
 * Attach a lightweight 2D context and measurable geometry to the mounted canvas.
 * @param canvas - Rendered spectrum canvas element.
 * @returns Mocked canvas rendering calls.
 */
const stubCanvas = (canvas: HTMLCanvasElement) => {
  const ctx = {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    fill: vi.fn(),
    fillStyle: "",
  };
  Object.defineProperty(canvas, "clientWidth", { value: 200, configurable: true });
  Object.defineProperty(canvas, "clientHeight", { value: 80, configurable: true });
  vi.spyOn(canvas, "getContext").mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  return ctx;
};

beforeEach(() => {
  status.isPlaying = true;
  visibility.value = "visible";
  mocks.getFftFrame.mockReturnValue([[], []]);
  mocks.rafCallback = null;
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("spectrum visibility and falloff", () => {
  it("releases capture while hidden and reacquires it only when visible", async () => {
    const wrapper = mount(BottomSpectrum);
    try {
      expect(mocks.acquire).toHaveBeenCalledTimes(1);
      visibility.value = "hidden";
      await nextTick();
      expect(mocks.release).toHaveBeenCalledTimes(1);
      expect(mocks.pause).toHaveBeenCalledOnce();
      visibility.value = "visible";
      await nextTick();
      expect(mocks.acquire).toHaveBeenCalledTimes(2);
      expect(mocks.resume).toHaveBeenCalledTimes(2);
    } finally {
      wrapper.unmount();
    }
    expect(mocks.release).toHaveBeenCalledTimes(2);
  });

  it("releases FFT immediately on pause while visible, lets bars decay to zero, then pauses RAF", async () => {
    vi.useFakeTimers();
    const frame: [number[], number[]] = [
      new Array<number>(128).fill(0.8),
      new Array<number>(128).fill(0.8),
    ];
    mocks.getFftFrame.mockReturnValue(frame);
    const wrapper = mount(BottomSpectrum);
    try {
      const ctx = stubCanvas(wrapper.find("canvas").element as HTMLCanvasElement);
      mocks.rafCallback?.();
      vi.advanceTimersByTime(50);
      mocks.rafCallback?.();
      expect(ctx.roundRect).toHaveBeenCalled();

      ctx.roundRect.mockClear();
      status.isPlaying = false;
      await nextTick();
      expect(mocks.release).toHaveBeenCalledTimes(1);
      expect(mocks.pause).not.toHaveBeenCalled();

      // Paused frames continue drawing the decaying bars until they settle at <= 0.5px.
      mocks.rafCallback?.();
      expect(ctx.roundRect).toHaveBeenCalled();
      expect(mocks.pause).not.toHaveBeenCalled();

      for (let step = 0; step < 80 && mocks.pause.mock.calls.length === 0; step++) {
        mocks.rafCallback?.();
      }
      expect(mocks.pause).toHaveBeenCalledOnce();
    } finally {
      wrapper.unmount();
    }
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("stops RAF immediately without extra FFT release when hidden during pause falloff", async () => {
    const wrapper = mount(BottomSpectrum);
    try {
      status.isPlaying = false;
      await nextTick();
      expect(mocks.release).toHaveBeenCalledTimes(1);
      expect(mocks.pause).not.toHaveBeenCalled();

      visibility.value = "hidden";
      await nextTick();
      expect(mocks.pause).toHaveBeenCalledOnce();
      expect(mocks.release).toHaveBeenCalledTimes(1);
    } finally {
      wrapper.unmount();
    }
  });
});
