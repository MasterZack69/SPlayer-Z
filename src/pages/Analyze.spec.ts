import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioAnalysis } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
import en from "@/i18n/locales/en-US.json";
import { analysisTrack } from "@/services/analysisSelection";
import Analyze from "./Analyze.vue";

const sampleTrack: Track = {
  id: "track-1",
  title: "Test Track",
  source: "local",
  artists: [{ name: "Test Artist" }],
  duration: 180_000,
  path: "/music/test.flac",
};

/**
 * Create a baseline analysis payload for verdict rendering tests.
 * @param overrides - Fields overriding the lossless baseline.
 * @returns Complete audio analysis payload.
 */
const buildAnalysis = (overrides: Partial<AudioAnalysis> = {}): AudioAnalysis => ({
  sampleRate: 44_100,
  channels: 2,
  bitDepth: 16,
  bitRate: 900_000,
  codec: "flac",
  durationMs: 180_000,
  peakDb: -0.5,
  rmsDb: -14.2,
  crestDb: 13.7,
  clippedSamples: 0,
  verdict: "genuine",
  verdictConfidence: 90,
  sectionsJudged: 10,
  sectionsAgreeing: 9,
  columns: 2,
  bins: 2,
  spectrogram: new Uint8Array(4),
  ...overrides,
});

const analyzeMock = vi.fn();
const cancelMock = vi.fn().mockResolvedValue(undefined);
let wrapper: VueWrapper | null = null;

/**
 * Mount the analysis page with English translations and stubbed icons.
 * @returns Mounted wrapper after async analysis resolves.
 */
const mountPage = async (): Promise<VueWrapper> => {
  const mounted = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      stubs: { IconLucideMusic2: true },
    },
  });
  wrapper = mounted;
  await flushPromises();
  return mounted;
};

beforeEach(() => {
  vi.clearAllMocks();
  analysisTrack.value = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  Object.assign(window, { api: { analysis: { analyze: analyzeMock, cancel: cancelMock } } });
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  analysisTrack.value = null;
  vi.unstubAllGlobals();
});

describe("Analyze page checksum presentation", () => {
  it("omits checksum status text when the FLAC checksum matches", async () => {
    analyzeMock.mockResolvedValue(buildAnalysis({ checksumVerified: true }));
    analysisTrack.value = sampleTrack;

    const mounted = await mountPage();
    const verdictText = mounted.find(".verdict-card").text();

    expect(verdictText).toContain(en.analysis.verdicts.genuine);
    expect(verdictText.toLowerCase()).not.toContain("checksum");
  });

  it("shows the damaged verdict detail when the FLAC checksum differs", async () => {
    analyzeMock.mockResolvedValue(
      buildAnalysis({
        verdict: "damaged",
        checksumVerified: false,
        verdictConfidence: 100,
      }),
    );
    analysisTrack.value = sampleTrack;

    const mounted = await mountPage();
    const verdictText = mounted.find(".verdict-card").text();

    expect(verdictText).toContain(en.analysis.verdicts.damaged);
    expect(verdictText).toContain(en.analysis.verdictDetails.damaged);
  });
});
